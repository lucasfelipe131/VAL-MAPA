#!/usr/bin/env node
// VAL Geomap — base de imóveis (CAR e SIGEF) de um estado inteiro, para a carga por estado do servidor
// (server/geo-estados.js). Gera data/geo/estados/<UF>/imoveis-<uf>-N.ndjson.gz no mesmo formato da base do RS.
//
//   node scripts/geo-estado.mjs <UF> --baixar <pasta>    páginas do CAR (GeoServer do SICAR, camada sicar_imoveis_<uf>)
//                                                         e do SIGEF (Geoportal do INCRA, uf_id = código da UF), 1.000
//                                                         registros por página, 3 em paralelo; retoma o que faltar
//   node scripts/geo-estado.mjs <UF> --montar <pasta>    junta as páginas: tira o CAR cancelado, liga cada parcela SIGEF
//                                                         ao CAR que a contém, passa matrícula, cartório e nome da parcela
//                                                         ao CAR e grava as partes (abaixo de 90 MB, o limite do GitHub
//                                                         é 100 MB) com o cabeçalho: municípios (malha do IBGE) e mercado
//                                                         (PAM do IBGE com a safrinha, data/geo/brasil)
//
// O que a base do RS tem e esta ainda não: área consolidada do CAR (CSV do SICAR), camadas socioambientais
// (scripts/geo-camadas.mjs), MapBiomas, relevo, solos e crédito por imóvel. O servidor funciona sem elas e avisa.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { ufPorSigla, resumoCultura } from '../server/geo-brasil.js'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const [siglaArg, acao, pasta, ...resto] = process.argv.slice(2)
const uf = ufPorSigla(siglaArg)
if (!uf || !['--baixar', '--montar'].includes(acao) || !pasta) {
  console.error('Uso: node scripts/geo-estado.mjs <UF> --baixar <pasta>  |  node scripts/geo-estado.mjs <UF> --montar <pasta> [--saida <pasta das bases>]')
  process.exit(1)
}
const iSaida = resto.indexOf('--saida'), dirBases = iSaida >= 0 && resto[iSaida + 1] ? path.resolve(resto[iSaida + 1]) : path.join(raiz, 'data', 'geo', 'estados')
const sg = uf.sigla.toLowerCase()
const FONTES = {
  car: { base: 'https://geoserver.car.gov.br/geoserver/sicar/wfs', camada: `sicar:sicar_imoveis_${sg}`, campo: 'cod_municipio_ibge', ordem: 'cod_imovel' },
  sigef: { base: 'https://geoportal.incra.gov.br/geoserver/ows', camada: 'geonode:sigef_geo', campo: 'municipio_id', ordem: 'parcela_codigo' }
}
const PAG = 1000, PARALELO = Number(process.env.GEO_PARALELO || 3)

// ---------------------------------------------------------------------------------------------- baixar
// Município por município: com o filtro do município a página sai em ~2 s; paginar o estado inteiro (startIndex alto)
// faz o servidor reordenar tudo a cada página e chega a 40 s no fim do PR. Cada município fica marcado quando termina
// (m-<código>.ok), e rodar de novo retoma de onde parou.
if (acao === '--baixar') {
  const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', `${uf.sigla}.json`), 'utf8'))
  const cods = malha.features.map(f => String(f.properties.code)).sort()
  const url = (f, cod, inicio) => `${f.base}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${f.camada}&srsName=EPSG:4326&outputFormat=application/json&count=${PAG}&startIndex=${inicio}&sortBy=${f.ordem}&CQL_FILTER=${encodeURIComponent(`${f.campo}=${cod}`)}`
  async function pedir(u, tentativas = 8) {
    for (let t = 1; t <= tentativas; t++) {
      try {
        const r = await fetch(u, { headers: { 'User-Agent': 'VAL-Geomap/1.0 (base de imoveis por estado)' }, signal: AbortSignal.timeout(300000) })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const txt = await r.text(), j = JSON.parse(txt)
        if (!Array.isArray(j.features)) throw new Error('resposta sem features')
        return { txt, n: j.features.length }
      } catch (e) { console.log(`    tentativa ${t}: ${e.message}`); await new Promise(s => setTimeout(s, 5000 * t)) }
    }
    throw new Error(`falhou ${u}`)
  }
  for (const [nome, f] of Object.entries(FONTES)) {
    const dir = path.join(pasta, 'paginas', nome); fs.mkdirSync(dir, { recursive: true })
    const feitos = new Set(fs.readdirSync(dir).filter(n => n.endsWith('.ok')).map(n => n.slice(2, -3)))
    const faltam = cods.filter(c => !feitos.has(c))
    console.log(`${uf.sigla} ${nome}: ${cods.length} municípios, faltam ${faltam.length}`)
    const t0 = Date.now(); let ok = 0, registros = 0
    const trabalhador = async () => {
      while (faltam.length) {
        const cod = faltam.shift()
        for (let k = 0; ; k++) {
          const { txt, n } = await pedir(url(f, cod, k * PAG))
          const arq = path.join(dir, `m-${cod}-${String(k).padStart(3, '0')}.json`)
          fs.writeFileSync(`${arq}.tmp`, txt); fs.renameSync(`${arq}.tmp`, arq)
          registros += n
          if (n < PAG) break
        }
        fs.writeFileSync(path.join(dir, `m-${cod}.ok`), '')
        if (++ok % 25 === 0) console.log(`  ${nome}: ${ok}/${cods.length} municípios, ${registros} registros (${Math.round((Date.now() - t0) / 1000)} s)`)
      }
    }
    await Promise.all(Array.from({ length: PARALELO }, trabalhador))
    fs.writeFileSync(path.join(pasta, `${nome}.json`), JSON.stringify({ municipios: cods.length, baixadoEm: new Date().toISOString(), camada: f.camada, filtro: `${f.campo} por município` }))
  }
  console.log('fim')
}

// ---------------------------------------------------------------------------------------------- montar
if (acao === '--montar') {
  // geometria: 5 casas (~1 m, como a base do RS), polígono simples quando o multipolígono tem uma parte só
  const r5 = v => Math.round(v * 1e5) / 1e5
  const anelLimpo = a => { const o = []; for (const [x, y] of a) { const p = [r5(x), r5(y)]; const u = o[o.length - 1]; if (!u || u[0] !== p[0] || u[1] !== p[1]) o.push(p) } if (o.length && (o[0][0] !== o[o.length - 1][0] || o[0][1] !== o[o.length - 1][1])) o.push(o[0]); return o.length >= 4 ? o : null }
  function geometria(g) {
    if (!g) return null
    const ps = (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).map(p => p.map(anelLimpo)).filter(p => p[0]).map(p => p.filter(Boolean))
    return !ps.length ? null : ps.length === 1 ? { type: 'Polygon', coordinates: ps[0] } : { type: 'MultiPolygon', coordinates: ps }
  }
  const polis = g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)
  const areaAssinada = a => { let s = 0; for (let i = 0, j = a.length - 1; i < a.length; j = i++) s += (a[j][0] - a[i][0]) * (a[j][1] + a[i][1]); return s / 2 }
  const anelDentro = (pt, anel) => { let d = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d } return d }
  const dentro = (pt, g) => polis(g).some(p => anelDentro(pt, p[0]) && !p.slice(1).some(h => anelDentro(pt, h)))
  // ponto garantidamente dentro do polígono (o mesmo de scripts/geo-build.mjs)
  function pontoInterno(g) {
    const p = polis(g).reduce((a, b) => (Math.abs(areaAssinada(b[0])) > Math.abs(areaAssinada(a[0])) ? b : a))
    const anel = p[0]; let A = 0, cx = 0, cy = 0
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const f = anel[j][0] * anel[i][1] - anel[i][0] * anel[j][1]; A += f; cx += (anel[j][0] + anel[i][0]) * f; cy += (anel[j][1] + anel[i][1]) * f }
    const c = A ? [cx / (3 * A), cy / (3 * A)] : anel[0]
    if (dentro(c, g)) return c.map(r5)
    const y = c[1], xs = []
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi) }
    xs.sort((a, b) => a - b)
    return (xs.length >= 2 ? [(xs[0] + xs[1]) / 2, y] : c).map(r5)
  }
  function bbox(g) { let b = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of polis(g)) for (const [x, y] of p[0]) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y } return b }
  const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0 }
  const dia = v => (v ? String(v).slice(0, 10) : '')

  const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', `${uf.sigla}.json`), 'utf8'))
  const MUNICIPIOS = Object.fromEntries(malha.features.map(f => [String(f.properties.code), f.properties.name]))
  const lerPaginas = nome => { const dir = path.join(pasta, 'paginas', nome); return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /^(p-\d+|m-\d+-\d+)\.json$/.test(n)).sort().map(n => path.join(dir, n)) : [] }

  // CAR: sem os cancelados; um registro por código (as páginas podem repetir na borda)
  const t0 = Date.now(), cars = new Map(), sigs = new Map()
  let lidosCar = 0, cancelados = 0, lidosSig = 0, sigCancel = 0, semGeom = 0
  for (const arq of lerPaginas('car')) {
    for (const f of JSON.parse(fs.readFileSync(arq, 'utf8')).features) {
      lidosCar++
      const p = f.properties || {}
      if (!p.cod_imovel || cars.has(p.cod_imovel)) continue
      if (/^CA/i.test(p.status_imovel || '') || /cancelad/i.test(p.condicao || '')) { cancelados++; continue }
      const g = geometria(f.geometry); if (!g) { semGeom++; continue }
      cars.set(p.cod_imovel, { r: { id: `CAR:${p.cod_imovel}`, f: 'CAR', car: p.cod_imovel, a: num(p.area), ac: 0, st: p.condicao || '', mf: num(p.m_fiscal), tp: p.tipo_imovel || '', dc: dia(p.dat_criacao), mun: String(p.cod_municipio_ibge || ''), c: pontoInterno(g) }, gs: JSON.stringify(g), b: bbox(g) })
    }
  }
  for (const arq of lerPaginas('sigef')) {
    for (const f of JSON.parse(fs.readFileSync(arq, 'utf8')).features) {
      lidosSig++
      const p = f.properties || {}
      if (!p.parcela_codigo || sigs.has(p.parcela_codigo)) continue
      if (/cancel/i.test(`${p.status || ''} ${p.situacao_informada || ''}`)) { sigCancel++; continue }
      const g = geometria(f.geometry); if (!g) { semGeom++; continue }
      const st = /^REGISTRADA$/i.test(p.situacao_informada || '') ? 'REGISTRADA' : (p.status || p.situacao_informada || '')
      sigs.set(p.parcela_codigo, { r: { id: `SIGEF:${p.parcela_codigo}`, f: 'SIGEF', parcela: p.parcela_codigo, a: num(p.area_hectares), ac: 0, mat: String(p.registro_matricula || '').trim(), cns: String(p.registro_cns || '').trim(), nome: String(p.nome_area || '').trim(), st, incra: p.codigo_imovel || '', nat: p.natureza || '', dr: dia(p.data_registro), mun: String(p.municipio_id || ''), c: pontoInterno(g) }, gs: JSON.stringify(g), b: bbox(g) })
    }
  }
  console.log(`${uf.sigla}: ${cars.size} CAR (de ${lidosCar} lidos, ${cancelados} cancelados), ${sigs.size} parcelas SIGEF (de ${lidosSig}, ${sigCancel} canceladas), ${semGeom} sem geometria (${((Date.now() - t0) / 1000).toFixed(0)} s)`)

  // SIGEF × CAR: a parcela fica ligada ao menor CAR que contém o ponto interno dela e que não é menor que ela
  // (uma parcela bem maior que o CAR é sobreposição parcial: fica solta e soma por conta própria)
  const CEL = 0.05, grade = new Map()
  for (const x of cars.values()) {
    for (let i = Math.floor(x.b[0] / CEL); i <= Math.floor(x.b[2] / CEL); i++) for (let j = Math.floor(x.b[1] / CEL); j <= Math.floor(x.b[3] / CEL); j++) { const k = `${i}|${j}`; let l = grade.get(k); if (!l) grade.set(k, (l = [])); l.push(x) }
  }
  let ligadas = 0
  for (const s of sigs.values()) {
    s.c = s.r.c
    const cand = grade.get(`${Math.floor(s.c[0] / CEL)}|${Math.floor(s.c[1] / CEL)}`) || []
    let melhor = null
    for (const x of cand) {
      const [o, sl, l, n] = x.b
      if (s.c[0] < o || s.c[0] > l || s.c[1] < sl || s.c[1] > n) continue
      if (s.r.a > (x.r.a || 0) * 1.15) continue
      if (!dentro(s.c, JSON.parse(x.gs))) continue
      if (!melhor || x.r.a < melhor.r.a) melhor = x
    }
    if (!melhor) continue
    s.r.lk = melhor.r.id; ligadas++
    ;(melhor.sig ||= []).push(s)
  }
  // o CAR recebe matrícula, cartório e nome das parcelas de dentro (como o recorte do RS)
  for (const x of cars.values()) {
    if (!x.sig) continue
    const mats = [...new Set(x.sig.flatMap(s => s.r.mat.split(/[;,]/).map(m => m.trim()).filter(Boolean)))]
    if (mats.length) x.r.mat = mats.join('; ')
    const cns = x.sig.map(s => s.r.cns).filter(Boolean); if (cns.length) x.r.cns = cns.join(';')
    x.r.sig = x.sig.map(s => s.r.parcela).join('; ')
    const nome = x.sig.slice().sort((a, b) => b.r.a - a.r.a).find(s => s.r.nome)?.r.nome; if (nome) x.r.nome = nome
  }
  console.log(`  ${ligadas} parcelas SIGEF ligadas a um CAR`)

  // mercado por município: área do ano mais recente e rendimentos (ano bom, médio, seca) da PAM; milho = 1ª safra,
  // milho2 = safrinha (o motor soma a safrinha sobre a terra de verão); sem os dados de custeio do SICOR por enquanto
  const pam = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(raiz, 'data', 'geo', 'brasil', 'pam-municipios.json.gz'))).toString('utf8'))
  const mercado = {}
  for (const [cod, nome] of Object.entries(MUNICIPIOS)) {
    const x = pam.municipios[cod]; if (!x?.c) continue
    let iRec = -1; for (const l of Object.values(x.c)) l.forEach(([a, p], i) => { if ((a > 0 || p > 0) && i > iRec) iRec = i })
    if (iRec < 0) continue
    const cu = k => { const y = resumoCultura(x.c[k], iRec); return y ? [Math.round(y.areaHa), +y.rendBom.toFixed(2), +y.rendMedio.toFixed(2), +y.rendSeca.toFixed(2), 0, 0, 0, 0, 0, 0] : null }
    const zero = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const temSafras = x.c.milho1 || x.c.milho2
    const m = { soja: cu('soja') || zero, milho: (temSafras ? cu('milho1') : cu('milho')) || zero, trigo: cu('trigo') || zero }
    if (temSafras && cu('milho2')) m.milho2 = cu('milho2')
    mercado[nome] = m
  }

  // gravação em partes: por município, até ~350 MB sem compressão (~70–90 MB comprimido)
  // a ordem dos campos segue a da base do RS (c e b por último)
  const linhaDe = x => { const { c, ...r } = x.r; r.c = c; r.b = x.b.map(r5); for (const k of Object.keys(r)) if (r[k] === '' || (r[k] === 0 && !['a', 'ac'].includes(k))) delete r[k]; return `${JSON.stringify(r)}\t${x.gs}` }
  const porMun = new Map()
  for (const x of [...cars.values(), ...sigs.values()]) { if (!MUNICIPIOS[x.r.mun]) continue; if (!porMun.has(x.r.mun)) porMun.set(x.r.mun, []); porMun.get(x.r.mun).push(x) }
  const dirSaida = path.join(dirBases, uf.sigla)
  fs.mkdirSync(dirSaida, { recursive: true })
  for (const f of fs.readdirSync(dirSaida)) if (/^imoveis-.*\.ndjson\.gz$/.test(f)) fs.rmSync(path.join(dirSaida, f))
  const metaCar = JSON.parse(fs.readFileSync(path.join(pasta, 'car.json'), 'utf8')), metaSig = JSON.parse(fs.readFileSync(path.join(pasta, 'sigef.json'), 'utf8'))
  const cabDe = (munsParte, cont) => ({
    v: 1, geradoEm: new Date().toISOString(), regiao: `${uf.nome} (${uf.sigla})`, uf: uf.sigla,
    fontes: [
      `CAR: GeoServer público do SICAR (camada ${metaCar.camada}), sem cancelados, baixado em ${metaCar.baixadoEm.slice(0, 10)}`,
      `SIGEF: Geoportal do INCRA (camada geonode:sigef_geo, ${metaSig.filtro}), com matrícula, cartório (CNS) e nome da área, baixado em ${metaSig.baixadoEm.slice(0, 10)}`,
      `Mercado: ${pam.fonte} (${pam.referencia}), com o milho de 1ª e 2ª safra`,
      'Sem área consolidada do CAR, camadas socioambientais, MapBiomas, relevo, solos e crédito por imóvel nesta base'
    ],
    municipios: Object.fromEntries(munsParte.map(c => [c, MUNICIPIOS[c]])), mercado: Object.fromEntries(munsParte.filter(c => mercado[MUNICIPIOS[c]]).map(c => [MUNICIPIOS[c], mercado[MUNICIPIOS[c]]])),
    contagem: cont, camadas: null
  })
  const LIMITE = 350e6
  let parte = 0, buf = [], munsParte = [], bytes = 0, cont = { car: 0, sigef: 0 }
  const gravar = () => {
    if (!buf.length) return
    const arq = path.join(dirSaida, `imoveis-${sg}-${++parte}.ndjson.gz`)
    fs.writeFileSync(arq, zlib.gzipSync(Buffer.from([JSON.stringify(cabDe(munsParte, cont)), ...buf].join('\n')), { level: 9 }))
    const mb = fs.statSync(arq).size / 1048576
    console.log(`  ${path.relative(raiz, arq)}: ${munsParte.length} municípios, ${cont.car} CAR, ${cont.sigef} SIGEF, ${mb.toFixed(1)} MB`)
    if (mb > 95) throw new Error(`${arq} passou de 95 MB: diminua LIMITE`)
    buf = []; munsParte = []; bytes = 0; cont = { car: 0, sigef: 0 }
  }
  // municípios sem imóvel também entram no cabeçalho (a ficha e o panorama mostram zero, não "fora da base")
  const todos = Object.keys(MUNICIPIOS).sort()
  for (const cod of todos) {
    for (const x of porMun.get(cod) || []) { const l = linhaDe(x); buf.push(l); bytes += l.length; x.r.f === 'CAR' ? cont.car++ : cont.sigef++ }
    munsParte.push(cod)
    if (bytes > LIMITE) gravar()
  }
  gravar()
  console.log(`${uf.sigla}: ${parte} parte(s) em ${path.relative(raiz, dirSaida)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`)
}
