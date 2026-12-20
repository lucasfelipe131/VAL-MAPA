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

export function createGeoEstados({ principal, dirEstados, criarMotor, ufPrincipal = 'RS', maxNaMemoria = 1, limitesUF = null, agora = () => Date.now(), log = console.log }) {
  const ufDoPonto = criarLocalizadorUF(limitesUF)
  const motores = new Map()   // UF → { geo, criadoEm, usadoEm }
  let cacheDisp = null, cacheEm = 0
  // estados com base própria: pastas data/geo/estados/<UF> com algum imoveis*.ndjson.gz (lista refeita a cada minuto)
  function disponiveis() {
    if (cacheDisp && agora() - cacheEm < 60000) return cacheDisp
    let ufs = []
    try {
      ufs = fs.readdirSync(dirEstados, { withFileTypes: true }).filter(d => d.isDirectory() && ufPorSigla(d.name) && d.name.toUpperCase() !== ufPrincipal)
        .filter(d => fs.readdirSync(path.join(dirEstados, d.name)).some(n => /^imoveis.*\.ndjson\.gz$/.test(n))).map(d => d.name.toUpperCase()).sort()
    } catch { ufs = [] }
    cacheEm = agora()
    return (cacheDisp = ufs)
  }
  function motor(uf) {
    let m = motores.get(uf)
    if (!m) {
      while (motores.size >= Math.max(1, maxNaMemoria)) {
        const [velho] = [...motores.entries()].sort((a, b) => a[1].usadoEm - b[1].usadoEm)[0]
        motores.delete(velho); log(`Carga por estado: ${velho} saiu da memória para entrar ${uf}`)
      }
      m = { geo: criarMotor(uf), criadoEm: agora(), usadoEm: agora() }
      motores.set(uf, m); log(`Carga por estado: carregando ${uf}`)
    }
    m.usadoEm = agora()
    return m.geo
  }
  const motorPara = uf => (uf && uf !== ufPrincipal && disponiveis().includes(uf) ? motor(uf) : principal)

  async function handle(ctx) {
    const { request, response, url, segments, json, readBody } = ctx
    const rota = segments[2] || ''
    if (rota === 'estados' && request.method === 'GET') {
      const mb = v => Math.round(v / 1048576), mem = process.memoryUsage()
      return json(response, 200, { principal: ufPrincipal, disponiveis: disponiveis(), naMemoria: [...motores.entries()].map(([uf, m]) => ({ uf, desde: new Date(m.criadoEm).toISOString(), usadoEm: new Date(m.usadoEm).toISOString() })), limite: maxNaMemoria,
        memoriaMB: { total: mb(mem.rss), heap: mb(mem.heapUsed), heapReservado: mb(mem.heapTotal), foraDoHeap: mb(mem.external + mem.arrayBuffers) } })
    }
    // vínculos: o imóvel do corpo diz o estado; o corpo é lido uma vez e repassado
    let corpo = null, ler = readBody
    if (rota === 'vinculos' && request.method === 'POST') { corpo = await readBody(request); ler = async () => corpo }
    const uf = ufDaConsulta({ url, segments, corpo }, ufDoPonto)
    const alvo = motorPara(uf), ctxAlvo = { ...ctx, readBody: ler }
    try {
      return await alvo.handle(ctxAlvo)
    } catch (e) {
      // parcela SIGEF pelo ID: tenta nos estados que estão na memória
      const id = segments[3] ? decodeURIComponent(segments[3]) : ''
      if ((e.statusCode || e.status) === 404 && /^SIGEF:/.test(id) && alvo === principal) {
        for (const [, m] of motores) {
          try { const r = await m.geo.handle(ctxAlvo); m.usadoEm = agora(); return r } catch (e2) { if ((e2.statusCode || e2.status) !== 404) throw e2 }
        }
      }
      throw e
    }
  }
  // para a VAL do motor principal: o motor de um estado com base própria, já carregado (soCarregado: só se já estiver
  // na memória, para não carregar um estado inteiro atrás de uma marcação)
  async function outroEstado(uf, { soCarregado = false } = {}) {
    if (!disponiveis().includes(uf) || (soCarregado && !motores.has(uf))) return null
    const g = motor(uf); await g.carregarAsync(); return g
  }
  return { handle, disponiveis, naMemoria: () => [...motores.keys()], motor, outroEstado, ufDoPonto, ufDaConsulta: ctx => ufDaConsulta(ctx, ufDoPonto) }
}
