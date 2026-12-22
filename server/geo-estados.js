// VAL Geomap — base de imóveis por estado, carregada sob demanda.
//
// O motor principal (server/geo-inteligencia.js com data/geo) tem a base do RS e responde tudo que não é de um estado
// (Brasil, VAL, carteira, cadastro). Cada estado com base própria fica em data/geo/estados/<UF>/ e ganha um motor só
// dele na primeira consulta; quando passa do limite de estados na memória (GEO_ESTADOS_NA_MEMORIA, padrão 1), o que
// ficou mais tempo sem uso sai (a memória volta no próximo ciclo do coletor). A carga de um estado leva de segundos a
// um minuto, conforme o tamanho; enquanto isso as consultas daquele estado esperam a mesma carga.
//
// De que estado é a consulta: ?uf=; o código IBGE do município (na rota ou em ?municipio=); o centro da janela
// (?bbox=) ou o ponto (?lat=&lng=), pela divisa dos estados do IBGE; o código do CAR, que traz a UF (CAR:MS-…); nos
// vínculos (POST), o primeiro imóvel. Parcela SIGEF pelo ID (não traz a UF): o principal e depois os carregados.
//
// Bucket (opcional): com GEO_BUCKET_* o servidor lê estados/indice.json (feito por scripts/geo-estados-bucket.mjs) e
// cada estado dali é baixado para o cache em disco na primeira consulta (teto GEO_ESTADOS_CACHE_MB, sai a cópia usada
// há mais tempo). Estados em GEO_ESTADOS_SEM_MEMORIA (padrão BA,MG, os maiores) ficam como "aguardando memória":
// a base existe, mas o servidor não abre até ter memória para eles.
import fs from 'node:fs'
import path from 'node:path'
import { ufDoCodigo, ufPorSigla } from './geo-brasil.js'

// rotas que nunca são de um estado só
const SO_PRINCIPAL = new Set(['brasil', 'ia', 'val', 'status', 'fontes', 'carteira', 'carteira-risco', 'unidades', 'documentos', 'ficha-produtor', 'estados'])

// divisa dos estados (public/limites-uf.json): caixa de cada UF e ponto dentro do polígono
export function criarLocalizadorUF(geo) {
  const anel = (pt, r) => { let d = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d } return d }
  const ufs = (geo?.features || []).map(f => {
    const g = f.geometry, polis = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    let b = [180, 90, -180, -90]; for (const p of polis) for (const [x, y] of p[0]) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y }
    return { uf: String(f.properties?.uf || f.properties?.sigla || '').toUpperCase(), polis, b }
  }).filter(x => x.uf)
  return (lng, lat) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
    for (const u of ufs) {
      if (lng < u.b[0] || lng > u.b[2] || lat < u.b[1] || lat > u.b[3]) continue
      if (u.polis.some(p => anel([lng, lat], p[0]) && !p.slice(1).some(h => anel([lng, lat], h)))) return u.uf
    }
    return null
  }
}

// UF da consulta (null = do motor principal)
export function ufDaConsulta({ url, segments, corpo = null }, ufDoPonto = () => null) {
  const q = url.searchParams, rota = segments[2] || '', id = segments[3] ? decodeURIComponent(segments[3]) : ''
  if (SO_PRINCIPAL.has(rota)) return null
  const sigla = v => ufPorSigla(v)?.sigla || null
  if (q.get('uf')) return sigla(q.get('uf'))
  if (rota === 'municipio' && id) {
    if (/^\d{7}$/.test(id)) return ufDoCodigo(id)?.sigla || null
    const m = id.match(/(?:\s*[-/,(]\s*|\s+)([A-Za-z]{2})\)?$/)
    return m ? sigla(m[1]) : null
  }
  for (const k of ['municipio', 'municipios', 'codigo']) { const v = String(q.get(k) || '').split(',')[0].trim(); if (/^\d{7}$/.test(v)) return ufDoCodigo(v)?.sigla || null }
  const car = s => String(s || '').match(/^CAR:([A-Z]{2})-/)?.[1] || null
  const doId = car(id) || car(q.get('id')) || car(String(q.get('ids') || '').split(',')[0]) || car(corpo?.imovelId) || car(Array.isArray(corpo?.imovelIds) ? corpo.imovelIds[0] : null)
  if (doId) return doId
  const bbox = String(q.get('bbox') || '').split(',').map(Number)
  if (bbox.length === 4 && bbox.every(Number.isFinite)) return ufDoPonto((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
  const lat = Number(q.get('lat')), lng = Number(q.get('lng'))
  if (q.get('lat') && q.get('lng') && Number.isFinite(lat) && Number.isFinite(lng)) return ufDoPonto(lng, lat)
  return null
}

export function createGeoEstados({ principal, dirEstados, criarMotor, ufPrincipal = 'RS', maxNaMemoria = 1, limitesUF = null, agora = () => Date.now(), log = console.log,
  bucket = null, dirCache = null, semMemoria = [], cacheMaxMB = 4096, indiceACada = 10 * 60000,
  ociosoMs = 0, coletar = () => {} }) {
  const ufDoPonto = criarLocalizadorUF(limitesUF)
  const motores = new Map()   // UF → { geo, criadoEm, usadoEm }
  const aguardam = new Set(semMemoria.map(s => String(s).trim().toUpperCase()).filter(Boolean))
  let cacheDisp = null, cacheEm = 0
  // estados com base própria: pastas data/geo/estados/<UF> com algum imoveis*.ndjson.gz (lista refeita a cada minuto)
  function locais() {
    if (cacheDisp && agora() - cacheEm < 60000) return cacheDisp
    let ufs = []
    try {
      ufs = fs.readdirSync(dirEstados, { withFileTypes: true }).filter(d => d.isDirectory() && ufPorSigla(d.name) && d.name.toUpperCase() !== ufPrincipal)
        .filter(d => fs.readdirSync(path.join(dirEstados, d.name)).some(n => /^imoveis.*\.ndjson\.gz$/.test(n))).map(d => d.name.toUpperCase()).sort()
    } catch { ufs = [] }
    cacheEm = agora()
    return (cacheDisp = ufs)
  }
  // estados no bucket (estados/indice.json, feito pelo construtor): relido a cada indiceACada; um estado que mudou
  // sai da memória e é baixado de novo na próxima consulta
  let indice = null, indiceEm = 0, lendoIndice = null
  async function lerIndice() {
    if (!bucket) return null
    if (lendoIndice) return lendoIndice
    lendoIndice = (async () => {
      try {
        const novo = await bucket.lerJson('estados/indice.json')
        if (novo?.estados) {
          for (const [uf, m] of motores) if (indice?.estados?.[uf] && novo.estados[uf]?.geradoEm !== indice.estados[uf].geradoEm && !locais().includes(uf)) { soltar(uf); log(`Carga por estado: ${uf} tem base nova no bucket`) }
          indice = novo
        }
      } catch (e) { log(`Carga por estado: índice do bucket indisponível (${e.message.slice(0, 120)})`) }
      indiceEm = agora(); lendoIndice = null
      return indice
    })()
    return lendoIndice
  }
  const doBucket = () => {
    if (bucket && agora() - indiceEm > indiceACada) lerIndice()
    return Object.keys(indice?.estados || {}).map(u => u.toUpperCase()).filter(u => ufPorSigla(u) && u !== ufPrincipal)
  }
  const todos = () => [...new Set([...locais(), ...doBucket()])].sort()
  const disponiveis = () => todos().filter(u => !aguardam.has(u))
  const aguardandoMemoria = () => todos().filter(u => aguardam.has(u))

  // pasta da base de um estado: a do repositório (data/geo/estados/<UF>) ou a cópia do bucket em dirCache/<UF>
  const baixando = new Map()
  const versaoDe = dir => { try { return fs.readFileSync(path.join(dir, '.versao'), 'utf8') } catch { return '' } }
  async function pastaDe(uf) {
    if (locais().includes(uf)) return path.join(dirEstados, uf)
    const info = indice?.estados?.[uf]
    if (!info || !bucket || !dirCache) throw new Error(`base de ${uf} indisponível`)
    const dir = path.join(dirCache, uf), versao = `${info.geradoEm}|${info.arquivos.map(a => `${a.nome}:${a.bytes}`).join(',')}`
    if (versaoDe(dir) === versao) { try { fs.utimesSync(path.join(dir, '.versao'), new Date(), new Date()) } catch {} return dir }
    if (!baixando.has(uf)) {
      baixando.set(uf, (async () => {
        const t = agora()
        abrirEspaco(info.bytes, uf)
        fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
        for (const a of info.arquivos) await bucket.baixarPara(`estados/${uf}/${a.nome}`, path.join(dir, a.nome))
        fs.writeFileSync(path.join(dir, '.versao'), versao)
        log(`Carga por estado: ${uf} baixado do bucket (${Math.round(info.bytes / 1048576)} MB em ${Math.round((agora() - t) / 1000)} s)`)
        return dir
      })().finally(() => baixando.delete(uf)))
    }
    return baixando.get(uf)
  }
  // o cache em disco tem teto (cacheMaxMB): sai a cópia usada há mais tempo que não está na memória
  function abrirEspaco(bytes, uf) {
    let copias = []
    try {
      copias = fs.readdirSync(dirCache, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== uf).map(d => {
        const dir = path.join(dirCache, d.name)
        let tam = 0; for (const n of fs.readdirSync(dir)) tam += fs.statSync(path.join(dir, n)).size
        let uso = 0; try { uso = fs.statSync(path.join(dir, '.versao')).mtimeMs } catch {}
        return { uf: d.name, dir, tam, uso }
      })
    } catch { return }
    let total = copias.reduce((s, c) => s + c.tam, 0) + bytes
    for (const c of copias.sort((a, b) => a.uso - b.uso)) {
      if (total <= cacheMaxMB * 1048576) break
      if (motores.has(c.uf) || baixando.has(c.uf)) continue
      fs.rmSync(c.dir, { recursive: true, force: true }); total -= c.tam; log(`Carga por estado: cópia de ${c.uf} apagada do disco (teto do cache)`)
    }
  }

  // tira um estado da memória: a conta de fundo dele (embargos) para, senão segura a base inteira e disputa o servidor
  function soltar(uf) {
    const m = motores.get(uf); motores.delete(uf)
    m?.pronto.then(g => g.encerrar?.(), () => {})
  }
  // uma carga por vez: duas bases entrando juntas com o RS passam do limite de memória do servidor. Quem troca de estado
  // sem esperar entra na fila; uma carga que falha não prende as outras.
  let fila = Promise.resolve()
  function naFila(fazer) {
    const vez = fila.then(fazer)
    fila = vez.then(() => {}, () => {})   // sem o resultado: a fila guardaria o motor, e o estado parado não sairia da memória
    return vez
  }

  // motor de um estado (carga sob demanda; acima do limite, sai o que está há mais tempo sem uso). As consultas do
  // estado esperam a mesma criação.
  async function motor(uf) {
    let m = motores.get(uf)
    if (!m) {
      while (motores.size >= Math.max(1, maxNaMemoria)) {
        const [velho] = [...motores.entries()].sort((a, b) => a[1].usadoEm - b[1].usadoEm)[0]
        soltar(velho); log(`Carga por estado: ${velho} saiu da memória para entrar ${uf}`)
      }
      const p = naFila(async () => {
        const dir = await pastaDe(uf)
        log(`Carga por estado: carregando ${uf}`)
        const g = criarMotor(uf, dir); await g.carregarAsync?.()
        return g
      })
      m = { geo: null, pronto: p, criadoEm: agora(), usadoEm: agora() }
      motores.set(uf, m)
      p.then(g => { m.geo = g }, () => { if (motores.get(uf) === m) motores.delete(uf) })
    }
    m.usadoEm = agora()
    return m.geo || m.pronto
  }
  const motorPara = async uf => (uf && uf !== ufPrincipal && disponiveis().includes(uf) ? motor(uf) : principal)

  async function handle(ctx) {
    const { request, response, url, segments, json, readBody } = ctx
    const rota = segments[2] || ''
    if (rota === 'estados' && request.method === 'GET') {
      const mb = v => Math.round(v / 1048576), mem = process.memoryUsage()
      if (bucket && !indiceEm) await lerIndice()
      return json(response, 200, { principal: ufPrincipal, disponiveis: disponiveis(), aguardandoMemoria: aguardandoMemoria(),
        naMemoria: [...motores.entries()].map(([uf, m]) => ({ uf, desde: new Date(m.criadoEm).toISOString(), usadoEm: new Date(m.usadoEm).toISOString(), pronto: !!m.geo })), limite: maxNaMemoria,
        bucket: bucket ? { ligado: true, estados: Object.keys(indice?.estados || {}).length, atualizadoEm: indice?.atualizadoEm || null } : { ligado: false },
        memoriaMB: { total: mb(mem.rss), heap: mb(mem.heapUsed), heapReservado: mb(mem.heapTotal), foraDoHeap: mb(mem.external + mem.arrayBuffers) } })
    }
    // vínculos: o imóvel do corpo diz o estado; o corpo é lido uma vez e repassado
    let corpo = null, ler = readBody
    if (rota === 'vinculos' && request.method === 'POST') { corpo = await readBody(request); ler = async () => corpo }
    const uf = ufDaConsulta({ url, segments, corpo }, ufDoPonto)
    if (bucket && !indiceEm && uf) await lerIndice()
    let alvo
    try { alvo = await motorPara(uf) } catch (e) {
      log(`Carga por estado: ${uf} não carregou (${e.message.slice(0, 160)})`)
      throw Object.assign(new Error(`A base de imóveis de ${uf} não pôde ser carregada agora. Tente de novo em instantes.`), { statusCode: 503, publico: true })
    }
    const ctxAlvo = { ...ctx, readBody: ler }
    const emUso = [...motores.values()].find(m => m.geo === alvo)
    if (emUso) emUso.pedidos = (emUso.pedidos || 0) + 1
    try {
      return await alvo.handle(ctxAlvo)
    } catch (e) {
      // parcela SIGEF pelo ID: tenta nos estados que estão na memória
      const id = segments[3] ? decodeURIComponent(segments[3]) : ''
      if ((e.statusCode || e.status) === 404 && /^SIGEF:/.test(id) && alvo === principal) {
        for (const [, m] of motores) {
          if (!m.geo) continue
          try { const r = await m.geo.handle(ctxAlvo); m.usadoEm = agora(); return r } catch (e2) { if ((e2.statusCode || e2.status) !== 404) throw e2 }
        }
      }
      throw e
    } finally {
      if (emUso) { emUso.pedidos--; emUso.usadoEm = agora() }
    }
  }
  // para a VAL do motor principal: o motor de um estado com base própria, já carregado (soCarregado: só se já estiver
  // na memória, para não carregar um estado inteiro atrás de uma marcação)
  async function outroEstado(uf, { soCarregado = false } = {}) {
    if (!disponiveis().includes(uf) || (soCarregado && !motores.has(uf))) return null
    if (soCarregado && !motores.get(uf)?.geo) return null
    const g = await motor(uf); await g.carregarAsync(); return g
  }
  // estado parado por ociosoMs sai da memória (0 = nunca): a próxima consulta dele carrega de novo, da cópia em disco.
  // Quem está carregando ou respondendo fica. coletar() pede a coleta: sem consultas o Node não recolhe por conta própria.
  async function soltarOciosos() {
    if (!(ociosoMs > 0)) return []
    const parados = [...motores].filter(([, m]) => m.geo && !m.pedidos && agora() - m.usadoEm >= ociosoMs)
    for (const [uf, m] of parados) {
      motores.delete(uf); m.geo.encerrar?.()
      log(`Carga por estado: ${uf} saiu da memória (${Math.round((agora() - m.usadoEm) / 60000)} min sem uso)`)
    }
    // a coleta espera esta função acabar: aqui dentro, parados ainda aponta para o motor e nada seria liberado
    if (parados.length) setImmediate(coletar)
    return parados.map(([uf]) => uf)
  }
  if (ociosoMs > 0) setInterval(soltarOciosos, 60000).unref()
  if (bucket) lerIndice()
  return { handle, disponiveis, aguardandoMemoria, lerIndice, pastaDe, naMemoria: () => [...motores.keys()], motor, outroEstado, soltarOciosos, ufDoPonto, ufDaConsulta: ctx => ufDaConsulta(ctx, ufDoPonto) }
}
