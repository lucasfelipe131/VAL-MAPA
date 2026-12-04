// VAL Geomap — rastros de nomes com lugar: o que liga um nome de fazenda, sobrenome ou nome a um ponto no mapa e ao
// imóvel (CAR/SIGEF) em que ele cai. Para a busca por nome achar a área mesmo sem o nome no registro do imóvel.
//
//   node --max-old-space-size=4096 scripts/geo-rastros.mjs --cnefe <43_RS.zip|43_RS.csv> [--osm <fazendas-rs.json>]
//
// Fontes:
//   CNEFE 2022 (IBGE, Censo Demográfico): os estabelecimentos agropecuários (espécie 3) e os de outras finalidades com
//     cara de agro (armazém, silo, granja…), com o nome do estabelecimento como o recenseador anotou (o da fazenda, o do
//     dono ou o da família) e o ponto. Baixar: ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/
//     Censo_Demografico_2022/Arquivos_CNEFE/CSV/UF/43_RS.zip (247 MB). Também viram rastro as estradas e localidades
//     rurais com nome próprio ("Estrada dos Schwingel", "Linha Hoppe"): o centro dos estabelecimentos nelas e os imóveis.
//   OpenStreetMap (ODbL): fazendas, granjas, estâncias, sítios e cabanhas com nome no RS, pela API Overpass.
//
// Fica fora: número do endereço, complemento, CPF, telefone. Descrições de atividade ("cultivo de milho", "aviário",
// "sem nome") não identificam ninguém: o estabelecimento só vira rastro de nome se sobrar alguma palavra própria.
// Gera data/geo/rastros-nomes.tsv.gz (1ª linha: cabeçalho JSON; depois "tipo TAB nome TAB município TAB lat TAB lng TAB
// detalhe TAB ids dos imóveis"). Tipos: c = estabelecimento do Censo, o = OpenStreetMap, v = estrada, l = localidade.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cadaImovel, poligonos, gravarTsv } from './geo-grade.mjs'
import { tokensNome, slugNome } from '../server/geo-inteligencia.js'
import { ATIVIDADES_RASTRO, PALAVRAS_LUGAR } from '../server/geo-rastros.js'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirGeo = path.join(raiz, 'data', 'geo')
const args = process.argv.slice(2)
const arg = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null }
const arqCnefe = arg('--cnefe'), arqOsm = arg('--osm')
if (!arqCnefe || !fs.existsSync(arqCnefe)) { console.error('Uso: node scripts/geo-rastros.mjs --cnefe <43_RS.zip|csv> [--osm <fazendas-rs.json>]'); process.exit(1) }
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// palavras que identificam (tira as genéricas de nome e as de atividade/lugar)
const proprias = (s, extra = ATIVIDADES_RASTRO) => tokensNome(s).filter(t => !extra.has(t))
const limpo = s => String(s || '').replace(/\s+/g, ' ').trim()
const AGRO_OUTROS = /\b(FAZ|FAZENDA|GRANJA|ESTANCIA|SITIO|CHACARA|CABANHA|AGROPECUARIA|AGRICOLA|HARAS|RANCHO|AVIARIO|POCILGA|ESTABULO|SILO|ARMAZEM|SECADOR|TAMBO|LAVOURA|PROPRIEDADE)\b/

// --- 1) CNEFE: estabelecimentos rurais ------------------------------------------------------------------------
const pontos = []   // { tipo, nome, mun, lat, lng, det, ids, via, loc }
const entrada = /\.zip$/i.test(arqCnefe) ? spawn('unzip', ['-p', arqCnefe]).stdout : fs.createReadStream(arqCnefe)
entrada.setEncoding('latin1')
let cab = null, lidos = 0, rurais = 0
for await (const l of readline.createInterface({ input: entrada, crlfDelay: Infinity })) {
  if (!cab) { cab = l.split(';'); continue }
  if (++lidos % 500000 === 0) process.stdout.write(`\r  CNEFE: ${(lidos / 1e6).toFixed(1)} milhões de endereços`)
  const c = l.split(';'), esp = c[28], d = limpo(c[29])
  if (esp !== '3' && !(esp === '6' && AGRO_OUTROS.test(d))) continue
  const lat = Number(c[25]), lng = Number(c[26]); if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
  rurais++
  const via = limpo([c[10], c[11], c[12]].filter(Boolean).join(' ')), loc = limpo(c[9])
  pontos.push({ tipo: proprias(d).length ? 'c' : '', nome: d, mun: c[2], lat, lng, nv: Number(c[27]) || 9, via, viaNome: limpo(c[12]), loc, ids: [] })
}
console.log(`\rCNEFE: ${lidos} endereços, ${rurais} estabelecimentos rurais, ${pontos.filter(p => p.tipo).length} com nome próprio (${seg()})`)

// --- 2) OpenStreetMap -------------------------------------------------------------------------------------------
const LUGARES_OSM = new Set(['city', 'town', 'village', 'suburb', 'neighbourhood', 'quarter', 'municipality', 'district', 'borough', 'city_block', 'plot'])
const PREFIXO_FAZENDA = /^(fazenda|faz|granja|estancia|sitio|chacara|cabanha|agropecuaria|haras|rancho|recanto)\b/
if (arqOsm && fs.existsSync(arqOsm)) {
  const j = JSON.parse(fs.readFileSync(arqOsm, 'utf8')); let n = 0
  for (const e of j.elements || []) {
    const t = e.tags || {}, nome = limpo(t.name), lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon
    if (!nome || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (LUGARES_OSM.has(t.place) || ['residential', 'commercial', 'retail', 'industrial', 'recreation_ground'].includes(t.landuse)) continue
    if ((t.place === 'hamlet' || t.place === 'locality') && !PREFIXO_FAZENDA.test(slugNome(nome))) continue
    if (!proprias(nome).length) continue
    pontos.push({ tipo: 'o', nome, mun: '', lat, lng, nv: 1, det: t.place || t.landuse || t.building || 'nome', ids: [] }); n++
  }
  console.log(`OpenStreetMap: ${n} fazendas, granjas e sítios com nome (${seg()})`)
}

// --- 3) em que imóvel cada ponto cai (grade de 0,01°) -------------------------------------------------------------
const CEL = 0.01, grade = new Map()
pontos.forEach((p, i) => { if (p.nv > 3) return; const k = `${Math.floor(p.lng / CEL)}|${Math.floor(p.lat / CEL)}`; let l = grade.get(k); if (!l) grade.set(k, (l = [])); l.push(i) })
const anelContem = (x, y, anel) => { let d = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) d = !d } return d }
const contem = (geom, x, y) => poligonos(geom).some(p => anelContem(x, y, p[0]) && !p.slice(1).some(h => anelContem(x, y, h)))
let ligados = 0
const n = cadaImovel(dirGeo, (props, g) => {
  const [w, s, e, nn] = props.b; let geom = null
  for (let cx = Math.floor(w / CEL); cx <= Math.floor(e / CEL); cx++) for (let cy = Math.floor(s / CEL); cy <= Math.floor(nn / CEL); cy++) {
    for (const i of grade.get(`${cx}|${cy}`) || []) {
      const p = pontos[i]
      if (p.lng < w || p.lng > e || p.lat < s || p.lat > nn) continue
      geom ||= JSON.parse(g)
      if (contem(geom, p.lng, p.lat)) { if (!p.ids.length) ligados++; if (p.ids.length < 4) p.ids.push(props.id); if (!p.mun && props.mun) p.mun = props.mun }
    }
  }
})
console.log(`imóveis: ${n} lidos; ${ligados} de ${pontos.length} pontos caem dentro de algum imóvel (${seg()})`)
// município do ponto do OSM que não caiu em imóvel: pela malha do IBGE
const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
for (const p of pontos) if (!p.mun) p.mun = malha.features.find(f => contem(f.geometry, p.lng, p.lat))?.properties.code || ''
// o CAR primeiro (a parcela SIGEF vai junto), depois as parcelas
const ordenarIds = ids => [...ids].sort((a, b) => (a.startsWith('CAR:') ? 0 : 1) - (b.startsWith('CAR:') ? 0 : 1))

// --- 4) estradas e localidades com nome próprio: centro dos estabelecimentos e os imóveis em que eles estão -------------
function agrupar(chave, rotulo) {
  const g = new Map()
  for (const p of pontos) {
    if (p.tipo === 'o') continue
    const k = chave(p); if (!k) continue
    let a = g.get(k); if (!a) g.set(k, (a = { nome: rotulo(p), mun: p.mun, sx: 0, sy: 0, n: 0, ids: new Map(), lat0: 90, lat1: -90, lng0: 180, lng1: -180 }))
    a.sx += p.lng; a.sy += p.lat; a.n++; a.lat0 = Math.min(a.lat0, p.lat); a.lat1 = Math.max(a.lat1, p.lat); a.lng0 = Math.min(a.lng0, p.lng); a.lng1 = Math.max(a.lng1, p.lng)
    for (const id of p.ids) a.ids.set(id, (a.ids.get(id) || 0) + 1)
  }
  return [...g.values()].filter(a => a.n >= 2)
}
const viaPropria = p => (p.viaNome && proprias(p.viaNome, PALAVRAS_LUGAR).length ? `${p.mun}|${slugNome(p.via)}` : '')
const locPropria = p => (p.loc && proprias(p.loc, PALAVRAS_LUGAR).length ? `${p.mun}|${slugNome(p.loc)}` : '')
const vias = agrupar(viaPropria, p => p.via), locais = agrupar(locPropria, p => p.loc)
console.log(`estradas com nome próprio: ${vias.length}; localidades: ${locais.length} (${seg()})`)

// --- 5) grava ---------------------------------------------------------------------------------------------------------
const r5 = v => Math.round(v * 1e5) / 1e5, sem = s => String(s).replace(/[\t\n]/g, ' ')
const linhas = []
for (const p of pontos) if (p.tipo) linhas.push([p.tipo, sem(p.nome), p.mun, r5(p.lat), r5(p.lng), sem(p.tipo === 'o' ? p.det : [p.loc, p.via].filter(Boolean).join(' · ')), ordenarIds(p.ids).join(',')].join('\t'))
const kmDe = a => Math.round(Math.max((a.lat1 - a.lat0) * 111, (a.lng1 - a.lng0) * 98) * 10) / 10
for (const [tipo, lista] of [['v', vias], ['l', locais]]) for (const a of lista) {
  const ids = [...a.ids].sort((x, y) => y[1] - x[1]).slice(0, 30).map(x => x[0])
  linhas.push([tipo, sem(a.nome), a.mun, r5(a.sy / a.n), r5(a.sx / a.n), `${a.n}|${kmDe(a)}`, ordenarIds(ids).join(',')].join('\t'))
}
const contagem = { censo: pontos.filter(p => p.tipo === 'c').length, osm: pontos.filter(p => p.tipo === 'o').length, estradas: vias.length, localidades: locais.length }
const fontes = { censo: 'IBGE, CNEFE do Censo Demográfico 2022 (estabelecimentos agropecuários do RS)', osm: '© colaboradores do OpenStreetMap (ODbL), API Overpass' }
const tam = gravarTsv(path.join(dirGeo, 'rastros-nomes.tsv.gz'), { fontes, contagem, geradoEm: new Date().toISOString() }, linhas)
console.log(`gravado data/geo/rastros-nomes.tsv.gz: ${linhas.length} rastros, ${(tam / 1048576).toFixed(1)} MB (${seg()})`, contagem)
