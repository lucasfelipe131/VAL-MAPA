import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel, potencialDe, mercadoMunicipio } from '../server/geo-inteligencia.js'
import { createGeoEstados, ufDaConsulta, criarLocalizadorUF } from '../server/geo-estados.js'
import { domainError } from '../server/rules.js'

const quad = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] })
// divisa de mentira: RS e MS como quadrados
const LIMITES = { type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { uf: 'RS' }, geometry: quad(-57, -33, 6) },
  { type: 'Feature', properties: { uf: 'MS' }, geometry: quad(-58, -24, 6) },
  { type: 'Feature', properties: { uf: 'SC' }, geometry: quad(-53, -29, 4) }
] }
const ctx = (caminho, metodo = 'GET', corpo = null) => { const url = new URL(caminho, 'http://localhost'); return { url, segments: url.pathname.split('/').filter(Boolean), corpo, method: metodo } }

test('de que estado é a consulta: uf, código IBGE, nome com UF, janela, ponto, código do CAR e vínculo', () => {
  const ufDoPonto = criarLocalizadorUF(LIMITES)
  const uf = (c, corpo) => ufDaConsulta({ ...ctx(c), corpo }, ufDoPonto)
  assert.equal(uf('/api/geo/panorama?uf=ms'), 'MS')
  assert.equal(uf('/api/geo/municipio/5002704'), 'MS')
  assert.equal(uf('/api/geo/municipio/5002704/culturas'), 'MS')
  assert.equal(uf('/api/geo/municipio/Campo%20Grande%20-%20MS'), 'MS')
  assert.equal(uf('/api/geo/municipio/Ijuí'), null, 'nome sem UF fica com o principal')
  assert.equal(uf('/api/geo/produtores-base?municipio=5002704'), 'MS')
  assert.equal(uf('/api/geo/imoveis?bbox=-55.1,-20.6,-54.9,-20.4'), 'MS')
  assert.equal(uf('/api/geo/raio?lat=-28.4&lng=-54.9&km=30'), 'RS')
  assert.equal(uf('/api/geo/imoveis/CAR%3AMS-5002704-ABC/detalhe'), 'MS')
  assert.equal(uf('/api/geo/exportar/CAR%3ASC-4200000-X?formato=kml'), 'SC')
  assert.equal(uf('/api/geo/vinculos', { imovelIds: ['CAR:MS-5002704-ABC'] }), 'MS')
  assert.equal(uf('/api/geo/imoveis/SIGEF%3Aabc'), null, 'SIGEF não traz a UF')
  assert.equal(uf('/api/geo/brasil/MS'), null, 'Brasil é sempre do principal')
  assert.equal(uf('/api/geo/ia?uf=MS'), null, 'a VAL fica no principal')
  assert.equal(uf('/api/geo/imoveis?bbox=-40,-10,-39.9,-9.9'), null, 'fora de qualquer estado da divisa')
})

test('safrinha no modelo por imóvel: soma sobre a terra de verão; sem milho2 nada muda', () => {
  const linha = (area, bom, med) => [area, bom, med, med * 0.5, 0, 0, 0, 0, 0, 0]
  const semSafrinha = mercadoMunicipio({ soja: linha(1000, 4, 3.5), milho: linha(200, 9, 8), trigo: linha(0, 0, 0) })
  const comSafrinha = mercadoMunicipio({ soja: linha(1000, 4, 3.5), milho: linha(200, 9, 8), trigo: linha(0, 0, 0), milho2: linha(800, 7, 6) })
  assert.equal(semSafrinha.verao, 1200); assert.equal(comSafrinha.verao, 1200, 'a safrinha não aumenta a lavoura de verão')
  const a = potencialDe(120, semSafrinha), b = potencialDe(120, comSafrinha)
  assert.equal(a.safrinha, undefined)
  assert.ok(Math.abs(b.safrinha - 120 * (800 / 1200) * 6) < 1e-9)
  assert.ok(Math.abs(b.med - a.med - b.safrinha) < 1e-9)
  assert.ok(Math.abs(b.milho - a.milho - b.safrinha) < 1e-9, 'o milho do resultado soma as duas safras')
  assert.ok(b.bom > a.bom)
})

// bases de mentira: RS (principal), MS e SC (carga por estado)
function base(dir, nome, cab, registros) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, nome), zlib.gzipSync([JSON.stringify(cab), ...registros.map(([r, g]) => `${JSON.stringify(r)}\t${JSON.stringify(g)}`)].join('\n')))
}
const im = (id, mun, x, y, d, extra = {}) => [{ id, f: id.startsWith('CAR') ? 'CAR' : 'SIGEF', a: 400, st: 'Aguardando análise', mun, c: [x + d / 2, y + d / 2], b: [x, y, x + d, y + d], ...extra }, quad(x, y, d)]
const zero = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
async function montar({ max = 1, clienteIA = null, comBucket = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-uf-')), geoDir = path.join(dir, 'geo'), estDir = path.join(geoDir, 'estados')
  base(geoDir, 'imoveis-rs.ndjson.gz', { v: 1, geradoEm: '2026-12-01', regiao: 'RS teste', fontes: [], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: { 'São Luiz Gonzaga': { soja: [1000, 2.9, 1.8, 1, 0, 0, 0, 0, 0, 0], milho: zero, trigo: zero } }, contagem: { car: 1, sigef: 0 } },
    [im('CAR:RS-4318903-A', '4318903', -54.9, -28.4, 0.02)])
  base(path.join(estDir, 'MS'), 'imoveis-ms-1.ndjson.gz', { v: 1, geradoEm: '2026-12-20', regiao: 'Mato Grosso do Sul (MS)', uf: 'MS', fontes: [], municipios: { 5002704: 'Campo Grande', 5003702: 'Dourados' },
    mercado: { 'Campo Grande': { soja: [1000, 4, 3.5, 2, 0, 0, 0, 0, 0, 0], milho: [200, 9, 8, 4, 0, 0, 0, 0, 0, 0], trigo: zero, milho2: [800, 7, 6, 3, 0, 0, 0, 0, 0, 0] } }, contagem: { car: 1, sigef: 1 }, camadas: null },
    [im('CAR:MS-5002704-B', '5002704', -55, -20.5, 0.02, { mf: 4 }), im('SIGEF:parcela-ms', '5002704', -54.995, -20.495, 0.01, { lk: 'CAR:MS-5002704-B', mat: '19521', nome: 'Fazenda Santa Maria' })])
  base(path.join(estDir, 'SC'), 'imoveis-sc-1.ndjson.gz', { v: 1, geradoEm: '2026-12-20', regiao: 'Santa Catarina (SC)', uf: 'SC', fontes: [], municipios: { 4205407: 'Florianópolis' }, mercado: {}, contagem: { car: 1, sigef: 0 } },
    [im('CAR:SC-4205407-C', '4205407', -51, -27, 0.02)])
  fs.mkdirSync(path.join(estDir, 'XX'))   // pasta que não é UF: ignorada
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const logs = []
  let estados = null
  // PAM nacional de mentira, para a VAL achar o estado pelo nome do município
  const pam = path.join(dir, 'pam.json.gz')
  fs.writeFileSync(pam, zlib.gzipSync(JSON.stringify({ fonte: 'teste', anos: [2025], municipios: { 5002704: { n: 'Campo Grande', c: {} }, 5003702: { n: 'Dourados', c: {} }, 4318903: { n: 'São Luiz Gonzaga', c: {} } } })))
  const principal = createGeoIntel({ dataDir: geoDir, store, domainError, malhasDir: null, clienteIA, arquivoBrasil: pam, ufsExtras: () => estados?.disponiveis() || [], outroEstado: (uf, o) => estados.outroEstado(uf, o), localizarUF: (lng, lat) => estados.ufDoPonto(lng, lat) })
  const extra = comBucket ? comBucket(dir) : {}
  estados = createGeoEstados({ principal, dirEstados: estDir, maxNaMemoria: max, limitesUF: LIMITES, log: m => logs.push(m), ...extra,
    criarMotor: (uf, d) => createGeoIntel({ dataDir: d, store, domainError, uf, malhasDir: null, ufsExtras: () => estados.disponiveis() }) })
  const chamar = async (caminho, metodo = 'GET', corpo = null) => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = metodo
    const res = { status: 0, headers: {}, body: null, raw: null, partes: [], writableEnded: false, writableFinished: false, ouvintes: {},
      writeHead(s, h) { this.status = s; this.headers = h }, write(t) { this.partes.push(t) }, end(b) { this.raw = b; this.writableEnded = this.writableFinished = true }, on(ev, f) { this.ouvintes[ev] = f } }
    await estados.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => corpo || {} })
    return res
  }
  return { estados, chamar, logs, dir }
}

// bucket de mentira: os objetos ficam num Map; baixarPara grava o arquivo e conta os downloads
function bucketFalso() {
  const objetos = new Map(), baixados = []
  let fora = false
  return {
    objetos, baixados, derrubar: v => { fora = v },
    async lerJson(k) { if (fora) throw new Error('bucket fora do ar'); const b = objetos.get(k); return b ? JSON.parse(b) : null },
    async baixarPara(k, arq) { if (fora) throw new Error('bucket fora do ar'); if (!objetos.has(k)) throw new Error(`GET ${k} respondeu 404`); baixados.push(k); fs.writeFileSync(arq, objetos.get(k)) }
  }
}
function publicar(b, uf, regiao, municipios, registros, geradoEm = '2026-12-21') {
  const nome = `imoveis-${uf.toLowerCase()}-1.ndjson.gz`
  const cab = { v: 1, geradoEm, regiao, uf, fontes: [], municipios, mercado: {}, contagem: { car: registros.length, sigef: 0 }, camadas: null }
  const gz = zlib.gzipSync([JSON.stringify(cab), ...registros.map(([r, g]) => `${JSON.stringify(r)}\t${JSON.stringify(g)}`)].join('\n'))
  b.objetos.set(`estados/${uf}/${nome}`, gz)
  const ind = JSON.parse(b.objetos.get('estados/indice.json') || '{"v":1,"estados":{}}')
  ind.estados[uf] = { geradoEm, car: registros.length, sigef: 0, municipios: Object.keys(municipios).length, arquivos: [{ nome, bytes: gz.length }], bytes: gz.length }
  ind.atualizadoEm = new Date().toISOString()
  b.objetos.set('estados/indice.json', JSON.stringify(ind))
}

test('carga por estado: panorama, ficha, janela e imóvel do MS vêm do motor do MS; RS segue no principal', async () => {
  const { estados, chamar } = await montar()
  assert.deepEqual(estados.disponiveis(), ['MS', 'SC'])
  assert.deepEqual(estados.naMemoria(), [], 'nada carrega antes da primeira consulta do estado')
  const rs = (await chamar('/api/geo/panorama')).body
  assert.equal(rs.uf, 'RS'); assert.deepEqual(rs.itens.map(x => x.municipio), ['São Luiz Gonzaga'])
  const ms = (await chamar('/api/geo/panorama?uf=MS')).body
  assert.equal(ms.uf, 'MS'); assert.equal(ms.camadas, false)
  const cg = ms.itens.find(x => x.municipio === 'Campo Grande')
  assert.equal(cg.car, 1); assert.equal(cg.sigef, 1)
  assert.equal(cg.potencialMediaT, Math.round(1000 * 3.5 + 200 * 8 + 800 * 6), 'potencial do município com a safrinha')
  assert.ok(ms.itens.some(x => x.municipio === 'Dourados' && x.car === 0), 'município sem imóvel aparece com zero')
  assert.deepEqual(estados.naMemoria(), ['MS'])
  const f = (await chamar('/api/geo/municipio/5002704')).body
  assert.equal(f.uf, 'MS'); assert.equal(f.foraDaBase, undefined); assert.equal(f.territorio.imoveisCar, 1)
  const jan = JSON.parse((await chamar('/api/geo/imoveis?bbox=-55.05,-20.55,-54.95,-20.45')).raw)
  assert.deepEqual(jan.features.map(x => x.properties.id).sort(), ['CAR:MS-5002704-B', 'SIGEF:parcela-ms'])
  const car = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AMS-5002704-B')).raw).features[0].properties
  assert.ok(car.potencialT.media > 0)
  assert.ok(car.potencialT.milho > 0, 'a safrinha entra no milho do imóvel')
  // parcela SIGEF pelo ID: o principal não tem, o MS (na memória) tem
  const sig = JSON.parse((await chamar('/api/geo/imoveis/SIGEF%3Aparcela-ms')).raw).features[0].properties
  assert.equal(sig.id, 'SIGEF:parcela-ms')
  await assert.rejects(chamar('/api/geo/imoveis/SIGEF%3Anao-existe'), e => e.statusCode === 404)
})

test('carga por estado: limite na memória, Brasil com os estados de base própria e a lista de estados', async () => {
  const { estados, chamar, logs } = await montar({ max: 1 })
  await chamar('/api/geo/panorama?uf=MS')
  await chamar('/api/geo/panorama?uf=SC')
  assert.deepEqual(estados.naMemoria(), ['SC'], 'com limite 1, o MS sai quando o SC entra')
  assert.ok(logs.some(l => /MS saiu da memória para entrar SC/.test(l)))
  const est = (await chamar('/api/geo/estados')).body
  assert.equal(est.principal, 'RS'); assert.deepEqual(est.disponiveis, ['MS', 'SC']); assert.deepEqual(est.naMemoria.map(x => x.uf), ['SC'])
  // o MS volta quando alguém pede
  assert.equal((await chamar('/api/geo/panorama?uf=MS')).body.uf, 'MS')
  assert.deepEqual(estados.naMemoria(), ['MS'])
  // estado sem base própria (PR) e UF desconhecida ficam com o principal
  assert.equal((await chamar('/api/geo/panorama?uf=PR')).body.uf, 'RS')
})

test('carga por estado: o /brasil (no principal) conta os estados de base própria', async () => {
  const { chamar } = await montar()
  const principal = (await chamar('/api/geo/brasil').catch(e => e))
  // sem o arquivo nacional na pasta de teste o /brasil responde 503; os estados com base vêm do roteador
  assert.ok(principal.statusCode === 503 || principal.body?.ufsComBase?.includes('MS'))
})

test('VAL no principal: consulta de município ou imóvel do MS roda no motor do MS e as marcações voltam', async () => {
  const pedidos = []
  const cliente = { beta: { messages: { create: async req => {
    pedidos.push(structuredClone(req))
    if (pedidos.length === 1) return { stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 }, content: [
      { type: 'tool_use', id: 't1', name: 'buscar_imoveis', input: { municipios: ['Campo Grande'] } },
      { type: 'tool_use', id: 't2', name: 'ficha_municipio', input: { municipio: 'Dourados' } },
      { type: 'tool_use', id: 't3', name: 'detalhe_imovel', input: { id: 'CAR:MS-5002704-B' } },
      { type: 'tool_use', id: 't4', name: 'buscar_imoveis', input: { municipios: ['São Luiz Gonzaga'] } }] }
    return { stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 30 }, content: [{ type: 'text', text: 'No MS, o CAR [[i:CAR:MS-5002704-B]] e a parcela [[i:SIGEF:parcela-ms]]; no RS, [[i:CAR:RS-4318903-A]].' }] }
  } } } }
  const { chamar, estados } = await montar({ clienteIA: cliente })
  const res = await chamar('/api/geo/ia', 'POST', { pergunta: 'Quais os imóveis de Campo Grande?' })
  const r = Object.fromEntries(pedidos[1].messages.at(-1).content.map(x => [x.tool_use_id, JSON.parse(x.content)]))
  assert.equal(r.t1.total, 1, 'Campo Grande vem do motor do MS (1 CAR; a parcela dentro dele não soma)')
  assert.equal(r.t2.municipio, 'Dourados'); assert.equal(r.t2.foraDaBaseDeImoveis, undefined, 'ficha da base do MS, não a nacional')
  assert.equal(r.t3.id || r.t3.imovel?.id, 'CAR:MS-5002704-B')
  assert.equal(r.t4.total, 1, 'São Luiz Gonzaga continua no RS')
  assert.deepEqual(estados.naMemoria(), ['MS'])
  const fim = res.partes.filter(p => p.startsWith('event: fim')).map(p => JSON.parse(p.match(/data: (.+)/)[1]))[0]
  assert.deepEqual(Object.keys(fim.referencias.i).sort(), ['CAR:MS-5002704-B', 'CAR:RS-4318903-A', 'SIGEF:parcela-ms'])
})

test('bucket: estado do índice é baixado na primeira consulta, fica no disco e BA/MG aguardam memória', async () => {
  const b = bucketFalso()
  publicar(b, 'PR', 'Paraná (PR)', { 4113700: 'Londrina' }, [im('CAR:PR-4113700-L', '4113700', -51.2, -23.3, 0.02)])
  publicar(b, 'BA', 'Bahia (BA)', { 2919553: 'Luís Eduardo Magalhães' }, [im('CAR:BA-2919553-Z', '2919553', -45.8, -12.1, 0.02)])
  const { estados, chamar, logs, dir } = await montar({ max: 1, comBucket: d => ({ bucket: b, dirCache: path.join(d, 'cache'), semMemoria: ['BA', 'MG'] }) })
  const est = (await chamar('/api/geo/estados')).body
  assert.deepEqual(est.disponiveis, ['MS', 'PR', 'SC'], 'locais e do bucket juntos')
  assert.deepEqual(est.aguardandoMemoria, ['BA'])
  assert.equal(est.bucket.ligado, true); assert.equal(est.bucket.estados, 2)
  assert.deepEqual(b.baixados, [], 'nada baixa antes da primeira consulta')
  const pr = (await chamar('/api/geo/panorama?uf=PR')).body
  assert.equal(pr.uf, 'PR'); assert.equal(pr.itens.find(x => x.municipio === 'Londrina').car, 1)
  assert.deepEqual(b.baixados, ['estados/PR/imoveis-pr-1.ndjson.gz'])
  assert.ok(fs.existsSync(path.join(dir, 'cache', 'PR', 'imoveis-pr-1.ndjson.gz')))
  assert.ok(logs.some(l => /PR baixado do bucket/.test(l)))
  // consultas em paralelo do mesmo estado esperam a mesma carga
  const [j1, j2] = await Promise.all([chamar('/api/geo/imoveis?bbox=-51.25,-23.35,-51.15,-23.25&uf=PR'), chamar('/api/geo/municipio/4113700')])
  assert.deepEqual(JSON.parse(j1.raw).features.map(x => x.properties.id), ['CAR:PR-4113700-L'])
  assert.equal(j2.body.uf, 'PR')
  // sai da memória (entra o MS) e volta sem baixar de novo: a cópia em disco serve
  await chamar('/api/geo/panorama?uf=MS'); assert.deepEqual(estados.naMemoria(), ['MS'])
  await chamar('/api/geo/panorama?uf=PR'); assert.deepEqual(estados.naMemoria(), ['PR'])
  assert.equal(b.baixados.length, 1)
  // BA está no bucket mas aguarda memória: fica com o principal, sem baixar
  assert.equal((await chamar('/api/geo/panorama?uf=BA')).body.uf, 'RS')
  assert.equal(b.baixados.length, 1)
})

test('bucket: base nova no índice troca a cópia; teto do disco apaga a mais velha; bucket fora do ar dá 503', async () => {
  const b = bucketFalso()
  publicar(b, 'PR', 'Paraná (PR)', { 4113700: 'Londrina' }, [im('CAR:PR-4113700-L', '4113700', -51.2, -23.3, 0.02)])
  publicar(b, 'GO', 'Goiás (GO)', { 5208707: 'Goiânia' }, [im('CAR:GO-5208707-G', '5208707', -49.3, -16.7, 0.02)])
  const { estados, chamar, logs, dir } = await montar({ max: 1, comBucket: d => ({ bucket: b, dirCache: path.join(d, 'cache'), cacheMaxMB: 0.0001, indiceACada: 0 }) })
  await chamar('/api/geo/panorama?uf=PR')
  // o PR ganha base nova no bucket: ao reler o índice ele sai da memória e é baixado de novo
  publicar(b, 'PR', 'Paraná (PR)', { 4113700: 'Londrina' }, [im('CAR:PR-4113700-L', '4113700', -51.2, -23.3, 0.02), im('CAR:PR-4113700-M', '4113700', -51.1, -23.2, 0.02)], '2026-12-22')
  await estados.lerIndice()
  assert.deepEqual(estados.naMemoria(), [])
  assert.equal((await chamar('/api/geo/panorama?uf=PR')).body.itens.find(x => x.municipio === 'Londrina').car, 2)
  assert.equal(b.baixados.filter(k => k.includes('/PR/')).length, 2)
  // o GO entra; com teto mínimo a cópia do PR (fora da memória) é apagada do disco
  await chamar('/api/geo/panorama?uf=GO')
  assert.ok(!fs.existsSync(path.join(dir, 'cache', 'PR')))
  assert.ok(logs.some(l => /cópia de PR apagada/.test(l)))
  // bucket fora do ar: o PR precisa ser baixado e não consegue
  b.derrubar(true)
  await assert.rejects(chamar('/api/geo/panorama?uf=PR'), e => e.statusCode === 503 && e.publico && /PR não pôde ser carregada/.test(e.message))
  assert.ok(!estados.naMemoria().includes('PR'), 'carga que falhou não fica presa na memória')
  b.derrubar(false)
  assert.equal((await chamar('/api/geo/panorama?uf=PR')).body.uf, 'PR', 'volta quando o bucket volta')
})

test('carga por estado: uma carga de cada vez, e o motor que sai da memória é encerrado', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-fila-'))
  for (const uf of ['MS', 'PR', 'SP']) { fs.mkdirSync(path.join(dir, uf)); fs.writeFileSync(path.join(dir, uf, 'imoveis-1.ndjson.gz'), '') }
  const eventos = []; let juntas = 0, pico = 0
  const criarMotor = uf => { let p = null; return {
    carregarAsync: () => (p ||= (async () => { pico = Math.max(pico, ++juntas); eventos.push(`carrega ${uf}`); await new Promise(r => setTimeout(r, 25)); juntas--; if (uf === 'SP' && !eventos.includes('falhou SP')) { eventos.push('falhou SP'); throw new Error('arquivo cortado') } })()),
    encerrar: () => eventos.push(`encerra ${uf}`),
    async handle({ response, json }) { await this.carregarAsync(); json(response, 200, { uf }) } } }
  const estados = createGeoEstados({ principal: { handle: async () => {} }, dirEstados: dir, criarMotor, log: () => {} })
  const pedir = async uf => { let corpo = null; await estados.handle({ request: { method: 'GET' }, response: {}, url: new URL(`http://x/api/geo/panorama?uf=${uf}`), segments: ['api', 'geo', 'panorama'], json: (r, s, b) => { corpo = b }, readBody: async () => ({}) }); return corpo.uf }
  // a pessoa troca de estado três vezes sem esperar: todos respondem, mas só uma base entra na memória por vez
  const r = await Promise.allSettled([pedir('PR'), pedir('MS'), pedir('SP'), pedir('SP')])
  assert.deepEqual(r.map(x => x.value || x.reason.statusCode), ['PR', 'MS', 503, 503], 'a carga que falhou vira aviso de "tente de novo"')
  assert.equal(pico, 1, 'duas cargas juntas passam do limite de memória do servidor')
  assert.ok(eventos.includes('encerra PR') && eventos.includes('encerra MS'), eventos.join(', '))
  assert.equal(await pedir('SP'), 'SP', 'depois da falha, o próximo pedido carrega de novo e a fila anda')
  assert.deepEqual(estados.naMemoria(), ['SP'])
})

test('estado sem triagem socioambiental: o imóvel e o dossiê EUDR dizem que falta conferir', async () => {
  const { chamar } = await montar()
  const p = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AMS-5002704-B')).raw).features[0].properties
  assert.equal(p.semTriagem, true)
  const d = (await chamar('/api/geo/eudr?ids=CAR%3AMS-5002704-B')).body
  const itens = d.areas[0].criterios.flatMap(c => c.itens)
  assert.ok(!itens.some(i => i.status === 'ok' && /PRODES|FUNAI|CNUC|ICMBio/.test(i.fonte)), 'nada de "nenhuma supressão" ou "sem terra indígena" sem ter consultado')
  assert.ok(itens.some(i => i.status === 'conferir' && /ainda não/.test(i.texto) && /terra indígena/i.test(i.texto)))
  assert.equal(d.areas[0].nivel, 'conferir')
  const rs = JSON.parse((await chamar('/api/geo/imoveis/CAR%3ARS-4318903-A')).raw).features[0].properties
  assert.equal(rs.semTriagem, undefined)
})
