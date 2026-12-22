import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { domainError } from '../server/rules.js'
import { CLASSES_MB } from '../server/geo-mapbiomas.js'
import { areaHaGeom, recortar, unir, tirar, SISTEMA_ORDEM } from '../server/geo-divisao.js'
import { createTrabalhador } from '../server/geo-divisao-tarefas.js'
import { SISTEMA_MATRICULA } from '../server/geo-matricula.js'
import { SISTEMA_PERIMETRO, paraSirgas } from '../server/geo-perimetro.js'
import { paraUTM } from '../server/geo-exportar.js'

// Base falsa em Santo Ângelo: CAR A quadrado (~108,9 ha) com a parcela SIGEF P1 na metade oeste (ligada a ele), o CAR B
// vizinho a leste, o CAR F (filtro das parcelas que cruzam), o CAR L com laço e uma parcela SIGEF solta, sem CAR.
const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const ret = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] })
const CAR_A = q(-54.27, -28.31, 0.01)
const OESTE = ret(-54.27, -28.31, -54.265, -28.30)
const PARCELA_X1 = ret(-54.054, -28.31, -54.045, -28.30)
const LACO = { type: 'Polygon', coordinates: [[[-54.11, -28.31], [-54.10, -28.30], [-54.10, -28.31], [-54.11, -28.30], [-54.11, -28.31]]] }
const caixa = g => { const pts = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flatMap(p => p[0]), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
const registro = (o, geom) => { const b = caixa(geom); return `${JSON.stringify({ mun: '4317509', a: Math.round(areaHaGeom(geom) * 100) / 100, c: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], b, ...o })}\t${JSON.stringify(geom)}` }
function escreverBase(dir, { carA = CAR_A } = {}) {
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-15', regiao: 'Teste', fontes: ['t'], municipios: { 4317509: 'Santo Ângelo' }, mercado: {}, contagem: { car: 5, sigef: 6 } }),
    registro({ id: 'CAR:A', f: 'CAR', car: 'RS-4317509-A', nome: 'Fazenda Três Marias', st: 'Ativo', dc: '2016-05-26' }, carA),
    registro({ id: 'SIGEF:P1', f: 'SIGEF', parcela: 'P1', mat: '1001', cns: '09.961-4', nome: 'Granja Oeste', lk: 'CAR:A', incra: '8710600105708', st: 'CERTIFICADA' }, OESTE),
    registro({ id: 'CAR:B', f: 'CAR', car: 'RS-4317509-B', nome: 'Vizinho Leste' }, q(-54.26, -28.31, 0.01)),
    registro({ id: 'CAR:F', f: 'CAR', car: 'RS-4317509-F', nome: 'Fazenda Filtro' }, q(-54.20, -28.31, 0.01)),
    // F1: 21 ha dentro do CAR F (≥ 1 ha); F2: 109 ha que só encostam 0,5 ha (< 1 ha e < 5%); F3: 0,3 ha inteiros dentro (≥ 5%)
    registro({ id: 'SIGEF:F1', f: 'SIGEF', parcela: 'F1', mat: '5001', cns: '1', nome: 'Parcela F1' }, ret(-54.20, -28.31, -54.198, -28.30)),
    registro({ id: 'SIGEF:F2', f: 'SIGEF', parcela: 'F2', mat: '5002', cns: '1', nome: 'Parcela F2' }, ret(-54.20, -28.30005, -54.19, -28.29)),
    registro({ id: 'SIGEF:F3', f: 'SIGEF', parcela: 'F3', mat: '5003', cns: '1', nome: 'Parcela F3' }, ret(-54.195, -28.305, -54.1945, -28.3045)),
    registro({ id: 'CAR:L', f: 'CAR', car: 'RS-4317509-L', nome: 'Fazenda Laço' }, LACO),
    // CAR S: a parcela S1 (metade oeste) traz duas matrículas no mesmo desenho, para Separar
    registro({ id: 'CAR:S', f: 'CAR', car: 'RS-4317509-S', nome: 'Fazenda Separar' }, q(-54.15, -28.31, 0.01)),
    // CNS em lista, como a base guarda o de parcela com várias matrículas
    registro({ id: 'SIGEF:S1', f: 'SIGEF', parcela: 'S1', mat: '6001, 6002', cns: '09.961-4;09.961-4', nome: 'Duas matrículas', lk: 'CAR:S' }, ret(-54.15, -28.31, -54.145, -28.30)),
    registro({ id: 'SIGEF:SOLTA', f: 'SIGEF', parcela: 'SOLTA', mat: '9001', cns: '1', nome: 'Sem CAR' }, q(-54.0, -28.0, 0.005)),
    // CAR X: a parcela X1 (duas matrículas) passa ~44% para fora dele, a oeste
    registro({ id: 'CAR:X', f: 'CAR', car: 'RS-4317509-X', nome: 'Fazenda Borda' }, q(-54.05, -28.31, 0.01)),
    registro({ id: 'SIGEF:X1', f: 'SIGEF', parcela: 'X1', mat: '7001, 7002', cns: '09.961-4', nome: 'Passa do CAR', lk: 'CAR:X' }, PARCELA_X1)
  ].join('\n')))
}
// MapBiomas de teste (blocos de 30 m): oeste de -54.265 = mata; leste = soja, e arroz ao sul de -28.307
const X0 = -54.28, Y0 = -28.29, D = 0.00026949458523585647
function escreverRaster(dir) {
  const T = 512, t = Buffer.alloc(T * T), id = k => CLASSES_MB.findIndex(c => c.id === k) + 1
  for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) {
    const lng = X0 + (c + 0.5) * D, lat = Y0 - (r + 0.5) * D
    t[r * T + c] = lng < -54.265 ? id('mata') : lat < -28.307 ? id('arroz') : id('soja')
  }
  const z = zlib.deflateRawSync(t)
  fs.writeFileSync(path.join(dir, 'mapbiomas-rs-1.bin'), z)
  fs.writeFileSync(path.join(dir, 'mapbiomas-rs.json'), JSON.stringify({ fonte: 'MapBiomas teste', ano: 2025, colecao: '11', largura: T, altura: T, x0: X0, y0: Y0, dx: D, dy: D, bloco: T, colunas: 1, linhas: 1, classes: CLASSES_MB.map(c => c.id), arquivos: ['mapbiomas-rs-1.bin'], blocos: [[0, 0, z.length]] }))
}

// certidão lida (fictícia): a matrícula 2.001 tem o perímetro no canto sudeste do CAR A, em lat/long SIRGAS 2000
const CERTIDAO = ret(-54.265, -28.31, -54.26, -28.306)
const AREA_CERTIDAO = Math.round(areaHaGeom(CERTIDAO) * 10) / 10
const LAUDO = { ehMatricula: true, legibilidade: 'boa', imovel: { matricula: '2.001', cartorio: 'Registro de Imóveis de Santo Ângelo', cns: '09.961-4', municipio: 'Santo Ângelo', uf: 'RS', areaHa: AREA_CERTIDAO, rural: true, dataCertidao: '2026-12-01' },
  atos: [], proprietarios: [{ nome: 'Ana Teste Lima', tipo: 'pessoa', fracao: '1/1', percentual: 100 }], onus: [], alertas: [] }
const PERIMETRO = { temPerimetro: true, sistema: 'SIRGAS 2000', projecao: 'geográficas', fuso: 0, meridianoCentral: 0,
  vertices: [['P1', -28.306, -54.265], ['P2', -28.306, -54.26], ['P3', -28.31, -54.26], ['P4', -28.31, -54.265]].map(([nome, lat, lng]) => ({ nome, norte: 0, leste: 0, latitude: String(lat), longitude: String(lng) })),
  lados: [], confrontacoes: [{ direcao: 'norte', confrontante: 'Matrícula 2.002', matricula: '2002', extensaoM: 490 }], areaHa: 0, pontoInicial: 'P1' }
// a mesma certidão escrita em UTM SAD 69 (fuso 21): o ponto no datum antigo (inverso de paraSirgas por ponto fixo),
// projetado no elipsoide UGGI-67
const noSad69 = pt => { let x = pt; for (let i = 0; i < 4; i++) { const y = paraSirgas(x, 'sad69'); x = [x[0] + pt[0] - y[0], x[1] + pt[1] - y[1]] } return x }
const PERIMETRO_SAD69 = { ...PERIMETRO, sistema: 'SAD-69', projecao: 'UTM', fuso: 21, meridianoCentral: -57,
  vertices: PERIMETRO.vertices.map(v => { const [e, n] = paraUTM(...noSad69([Number(v.longitude), Number(v.latitude)]), 21, { a: 6378160, f: 1 / 298.25 }); return { nome: v.nome, norte: n, leste: e, latitude: '', longitude: '' } }) }

// cliente falso da API (como em geo-matricula.test.js): responde pela instrução do pedido; `modo` muda o que dá errado
const clienteFalso = (resposta, pedidos = []) => ({ beta: { messages: { stream: params => { pedidos.push(params); return { finalMessage: async () => (typeof resposta === 'function' ? resposta(params) : resposta) } } } } })
const ok = x => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 50 }, content: [{ type: 'text', text: JSON.stringify(x) }] })
function iaFalsa() {
  const modo = { ordem: 'ok', perimetro: 'ok', laudo: null }, pedidos = []
  const cliente = clienteFalso(params => {
    if (params.system === SISTEMA_MATRICULA) return ok(modo.laudo || LAUDO)
    if (params.system === SISTEMA_PERIMETRO) { if (modo.perimetro === 'erro') throw new Error('caiu a conexão (perímetro)'); return ok(modo.perimetro === 'semDatum' ? { ...PERIMETRO, sistema: '' } : modo.perimetro === 'sad69' ? PERIMETRO_SAD69 : PERIMETRO) }
    if (params.system === SISTEMA_ORDEM) {
      if (modo.ordem === 'erro') throw new Error('caiu a conexão (ordem)')
      // a "IA" inverte a ordem da lista que recebeu; inválida = cita uma matrícula que não existe
      const ids = [...params.messages[0].content.at(-1).text.matchAll(/id "([^"]+)"/g)].map(m => m[1]).reverse()
      return ok({ fragmentos: [{ fragmento: 0, eixo: 'norte-sul', ordem: modo.ordem === 'invalida' ? ['nao-existe'] : ids }], justificativa: 'Pelas confrontações da certidão.' })
    }
    throw new Error('pedido inesperado')
  }, pedidos)
  return { cliente, modo, pedidos }
}

function preparar({ carA, prazoOrdemIAms, trabalhoDivisao } = {}, store = null, ia = iaFalsa()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-div-'))
  escreverBase(dir, { carA }); escreverRaster(dir)
  return (async () => {
    const st = store || createStore({ dataDir: path.join(dir, 'dados') }); if (!store) await st.migrate()
    const geo = createGeoIntel({ dataDir: dir, store: st, domainError, clienteIA: ia.cliente, ...(prazoOrdemIAms ? { prazoOrdemIAms } : {}), ...(trabalhoDivisao ? { trabalhoDivisao } : {}) })
    const chamar = async (metodo, caminho, corpo) => {
      const url = new URL(caminho, 'http://localhost'), request = Readable.from(corpo ? [Buffer.from(JSON.stringify(corpo))] : []); request.method = metodo
      const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
      await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => corpo || {} })
      return res
    }
    return { geo, chamar, store: st, ia }
  })()
}

const proximo = (a, b, tol) => Math.abs(a - b) <= tol
const peca = (d, id) => d.pecas.find(p => p.id === id)
const centroLat = g => { const pts = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flatMap(p => p[0]); return pts.reduce((s, p) => s + p[1], 0) / pts.length }
const deslocar = (g, dx, dy) => ({ type: g.type, coordinates: JSON.parse(JSON.stringify(g.coordinates), (k, v) => (Array.isArray(v) && typeof v[0] === 'number' ? [v[0] + dx, v[1] + dy] : v)) })
const erro422 = padrao => e => e.statusCode === 422 && padrao.test(e.message)
// o erro técnico vai para o log do servidor (console.error), não para a tela
async function comLog(fn) {
  const linhas = [], original = console.error
  console.error = (...a) => { linhas.push(a.join(' ')) }
  try { await fn() } finally { console.error = original }
  return linhas.join('\n')
}
// as partes dentro do CAR + a área livre fecham com o CAR (± 0,5%) e nada se sobrepõe (0,01 ha)
function conferirInvariantes(d) {
  const soma = d.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + d.livre.areaHa
  assert.ok(proximo(soma / d.car.areaHa, 1, 0.005), `${soma} vs ${d.car.areaHa}`)
  for (let i = 0; i < d.pecas.length; i++) for (let j = i + 1; j < d.pecas.length; j++) assert.equal(recortar(d.pecas[i].geomNoCar, d.pecas[j].geomNoCar), null, `${d.pecas[i].id} × ${d.pecas[j].id}`)
}
const DUAS = { pendentes: [{ id: 'a', matricula: '2001', areaHa: 20 }, { id: 'b', matricula: '2002', cartorio: 'Registro de Imóveis de Santo Ângelo', areaHa: 15 }] }

test('GET de CAR: rascunho com a peça SIGEF e livre ≈ metade; pela parcela abre o mesmo CAR; sem CAR → 422', async () => {
  const { chamar } = await preparar()
  const r = await chamar('GET', '/api/geo/divisao/CAR%3AA')
  assert.equal(r.status, 200)
  const { divisao: d, salva, salvaEm, baseMudou, leituras, iaDisponivel } = r.body
  assert.equal(salva, false); assert.equal(salvaEm, null); assert.equal(baseMudou, false); assert.deepEqual(leituras, []); assert.equal(iaDisponivel, true)
  assert.equal(d.car.id, 'CAR:A'); assert.equal(d.car.car, 'RS-4317509-A'); assert.equal(d.car.municipio, 'Santo Ângelo')
  assert.equal(d.pecas.length, 1)
  const p = d.pecas[0]
  assert.equal(p.origem, 'sigef'); assert.equal(p.conferir, false); assert.equal(p.parcelaId, 'P1'); assert.deepEqual(p.matriculas, ['1001']); assert.equal(p.nome, 'Granja Oeste')
  assert.ok(proximo(d.livre.areaHa / d.car.areaHa, 0.5, 0.005), String(d.livre.areaHa))
  assert.equal('erros' in d, false, 'mensagem técnica não vai para a tela')
  // para o mapa: uso (MapBiomas) e as manchas de agricultável e lavoura da parte no CAR
  assert.ok(p.uso.mataHa > 50 && p.uso.lavouraHa === 0, JSON.stringify(p.uso)); assert.equal(p.lavouraGeom, null)
  conferirInvariantes(d)
  const pelaParcela = await chamar('GET', '/api/geo/divisao/SIGEF%3AP1')
  assert.equal(pelaParcela.body.divisao.car.id, 'CAR:A'); assert.deepEqual(pelaParcela.body.divisao.pecas.map(x => x.id), d.pecas.map(x => x.id))
  await assert.rejects(chamar('GET', '/api/geo/divisao/SIGEF%3ASOLTA'), erro422(/^Abra a partir de um imóvel do CAR\.$/))
  await assert.rejects(chamar('GET', '/api/geo/divisao/CAR%3ANADA'), e => e.statusCode === 404)
})

test('o contexto, o rascunho e o MapBiomas saem da worker (uma conta para dois pedidos juntos); sem a worker, a mesma divisão', async () => {
  const contar = t => { const n = {}; return { n, executar: (tarefa, dados) => { n[tarefa] = (n[tarefa] || 0) + 1; return t.executar(tarefa, dados) } } }
  const worker = createTrabalhador(), pela = contar(worker), aqui = contar(createTrabalhador({ usarWorker: false }))
  try {
    const w = await preparar({ trabalhoDivisao: pela }), a = await preparar({ trabalhoDivisao: aqui })
    // pelo CAR e pela parcela, ao mesmo tempo: o mesmo CAR, contado uma vez
    const [g1, g2] = await Promise.all([w.chamar('GET', '/api/geo/divisao/CAR%3AA'), w.chamar('GET', '/api/geo/divisao/SIGEF%3AP1')])
    assert.deepEqual(g1.body, g2.body)
    assert.equal(pela.n.contexto, 1); assert.equal(pela.n.rascunho, 1); assert.ok(pela.n.mapas >= 1)
    assert.ok(g1.body.divisao.pecas[0].uso.mataHa > 50, 'o MapBiomas da worker chega à peça')
    for (const id of ['CAR%3AA', 'CAR%3AF', 'CAR%3AL', 'CAR%3AS', 'CAR%3AX']) assert.deepEqual((await w.chamar('GET', `/api/geo/divisao/${id}`)).body, (await a.chamar('GET', `/api/geo/divisao/${id}`)).body, id)
    // a proposta com matrículas (monta na linha principal, com os vizinhos da base) e salvar: o mesmo
    const p = [await w.chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS), await a.chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)]
    assert.deepEqual(p[0].body, p[1].body)
    const s = await Promise.all([w, a].map(x => x.chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: p[0].body.divisao })))
    const semData = b => ({ ...b, salvaEm: null })
    assert.equal(s[0].status, 200); assert.deepEqual(semData(s[0].body), semData(s[1].body))
    assert.ok(aqui.n.contexto >= 5 && aqui.n.rascunho >= 5 && aqui.n.mapas >= 1)
  } finally { await worker.fechar() }
})

// quem roda as tarefas, contando cada uma e guardando os dados que recebeu
const espiao = t => { const pedidos = []; return { pedidos, quantas: nome => pedidos.filter(p => p.tarefa === nome).length, executar: (tarefa, dados) => { pedidos.push({ tarefa, dados }); return t.executar(tarefa, dados) } } }
const semData = b => ({ ...b, salvaEm: null })

test('salvar: a divisão é conferida na worker (uma tarefa por PUT); sem a worker, ou com ela quebrada, o mesmo vai para o banco e as recusas são as mesmas', async () => {
  const worker = createTrabalhador(), pela = espiao(worker), quebrada = createTrabalhador({ arquivo: new URL('data:text/javascript,throw new Error("worker quebrada")'), log: { error() {} } })
  try {
    const [w, ...outros] = await Promise.all([pela, createTrabalhador({ usarWorker: false }), quebrada].map(t => preparar({ trabalhoDivisao: t })))
    const d = (await w.chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
    const troca = (id, mudar) => ({ ...d, pecas: d.pecas.map(p => (p.id === id ? { ...p, ...mudar(p) } : p)) })
    const salvar = async (x, divisao) => { try { return semData((await x.chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao })).body) } catch (e) { return { statusCode: e.statusCode, mensagem: e.message } } }
    const recusadas = [troca('mat:a', p => ({ geomNoCar: deslocar(p.geomNoCar, 0.004, 0) })), troca('mat:b', () => ({ geomNoCar: peca(d, 'mat:a').geomNoCar })), { ...d, pecas: d.pecas.filter(p => p.id !== 'sigef:P1') }, troca('mat:a', () => ({ origem: 'certidao' }))]
    for (const [i, x] of recusadas.entries()) {
      const r = await salvar(w, x)
      assert.equal(r.statusCode, 422, JSON.stringify(r)); assert.match(r.mensagem, [/fora do contorno do CAR/, /se sobrepõem/, /^As parcelas do SIGEF/, /a leitura dela não veio junto/][i])
      for (const o of outros) assert.deepEqual(await salvar(o, x), r)
    }
    assert.equal(pela.quantas('conferir'), recusadas.length); assert.equal((await w.store.all('divisoes')).length, 0, 'nada salvo')
    const r = await salvar(w, d), guardada = (await w.store.all('divisoes'))[0].divisao
    assert.equal(r.salva, true); assert.equal(pela.quantas('conferir'), recusadas.length + 1); conferirInvariantes(guardada)
    // os pedaços não entram na conferência: ficam na linha principal (num CAR grande, copiar o desenho deles custa caro)
    assert.deepEqual(Object.keys(pela.pedidos.findLast(p => p.tarefa === 'conferir').dados.divisao).sort(), ['avisos', 'pecas']); assert.deepEqual(guardada.fragmentos, d.fragmentos.map(({ vizinhos, ...f }) => f))
    for (const o of outros) {
      assert.deepEqual(await salvar(o, d), r); assert.deepEqual((await o.store.all('divisoes'))[0].divisao, guardada)
      // a conta na linha principal não mexe no rascunho guardado
      await o.chamar('DELETE', '/api/geo/divisao/CAR%3AA'); await w.chamar('DELETE', '/api/geo/divisao/CAR%3AA').catch(() => {})
      assert.deepEqual((await o.chamar('GET', '/api/geo/divisao/CAR%3AA')).body, (await w.chamar('GET', '/api/geo/divisao/CAR%3AA')).body)
    }
  } finally { await worker.fechar() }
})

test('salvar: conta que passa do prazo pede para tentar de novo; erro técnico vira texto simples, com o técnico no log; nada é salvo', async () => {
  const real = createTrabalhador({ usarWorker: false }), falha = { erro: null }
  const { chamar, store } = await preparar({ trabalhoDivisao: { executar: (tarefa, dados) => (tarefa === 'conferir' && falha.erro ? Promise.reject(falha.erro) : real.executar(tarefa, dados)) } })
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  for (const [erro, padrao] of [[Object.assign(new Error('A tarefa conferir passou de 120000 ms.'), { prazo: true }), /^A conta desta divisão demorou demais\. Tente de novo\.$/], [new Error('Unable to complete output ring'), /^A divisão enviada tem um desenho que não dá para recortar\. Refaça a proposta\.$/]]) {
    falha.erro = erro
    const log = await comLog(() => assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: d }), erro422(padrao)))
    assert.ok(log.includes('CAR:A (salvar): ' + erro.message), log)
  }
  assert.equal((await store.all('divisoes')).length, 0)
  falha.erro = null
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: d })).body.salva, true)
})

test('salvar: a parte de fora da parcela SIGEF, medida uma vez, não é medida de novo no próximo PUT', async () => {
  const pela = espiao(createTrabalhador({ usarWorker: false })), { chamar } = await preparar({ trabalhoDivisao: pela })
  const d = (await chamar('GET', '/api/geo/divisao/CAR%3AX')).body.divisao, fora = peca(d, 'sigef:X1').foraDoCarHa
  assert.ok(fora > 1)
  for (let i = 0; i < 2; i++) assert.equal(peca((await chamar('PUT', '/api/geo/divisao/CAR%3AX', { divisao: d })).body.divisao, 'sigef:X1').foraDoCarHa, fora)
  const x1 = pela.pedidos.filter(p => p.tarefa === 'conferir').map(p => p.dados.parcelas.find(s => s.id === 'X1').foraHa)
  assert.deepEqual(x1, [undefined, fora])
})

test('SIGEF entra se cruzar o CAR com ≥ 1 ha ou ≥ 5% da parcela, ligada ou não ao CAR', async () => {
  const { chamar } = await preparar()
  const d = (await chamar('GET', '/api/geo/divisao/CAR%3AF')).body.divisao
  assert.deepEqual(d.pecas.map(p => p.parcelaId).sort(), ['F1', 'F3'], 'F2 só encosta 0,5 ha (0,5% dela): fica de fora')
  conferirInvariantes(d)
})

test('propor 2 matrículas manuais (20 e 15 ha): 2 peças proposta a conferir, livre ≈ 19 ha, ordem da VAL, nada salvo', async () => {
  const { chamar, ia } = await preparar()
  const r = await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)
  assert.equal(r.status, 200); assert.equal(r.body.salva, false)
  const d = r.body.divisao, a = peca(d, 'mat:a'), b = peca(d, 'mat:b')
  for (const x of [a, b]) { assert.equal(x.origem, 'proposta'); assert.equal(x.conferir, true); assert.ok(x.motivos.length) }
  assert.ok(proximo(a.areaNoCarHa, 20, 0.1), String(a.areaNoCarHa)); assert.ok(proximo(b.areaNoCarHa, 15, 0.1), String(b.areaNoCarHa))
  assert.deepEqual(a.matriculas, ['2001']); assert.equal(b.cartorio, 'Registro de Imóveis de Santo Ângelo')
  assert.ok(proximo(d.livre.areaHa, 19.4, 0.5), String(d.livre.areaHa))
  assert.equal(d.ordem.fonte, 'ia'); assert.ok(centroLat(b.geomNoCar) > centroLat(a.geomNoCar), 'a VAL pôs a 2002 ao norte da 2001')
  assert.ok(a.uso.lavouraHa > 15 && a.agricultavelGeom && a.lavouraGeom, 'lavoura e agricultável de cada peça para o mapa')
  conferirInvariantes(d)
  // o pedido da ordem cita o vizinho da base (CAR B), não o próprio CAR nem a parcela dele
  const pedido = ia.pedidos.find(p => p.system === SISTEMA_ORDEM).messages[0].content.at(-1).text
  assert.match(pedido, /Vizinho Leste/); assert.doesNotMatch(pedido, /Fazenda Três Marias \(CAR/)
  assert.equal((await chamar('GET', '/api/geo/matriculas/status')).body.usadasHoje, 0, 'a ordem não conta no limite de leituras')
  assert.equal((await chamar('GET', '/api/geo/divisao/CAR%3AA')).body.salva, false, 'propor não salva')
  await assert.rejects(chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: 'x' }), e => e.statusCode === 422)
})

test('a VAL falha ou devolve ordem que não fecha: a ordem sai pelas regras, com aviso simples', async () => {
  const { chamar, ia } = await preparar()
  ia.modo.ordem = 'erro'
  let d
  const log = await comLog(async () => { d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao })
  assert.match(log, /caiu a conexão \(ordem\)/)
  assert.equal(d.ordem.fonte, 'regras'); assert.ok(d.avisos.includes('A VAL não respondeu; a ordem saiu pelas regras.'), d.avisos.join(' | '))
  assert.doesNotMatch(JSON.stringify(d), /caiu a conex|Anthropic|Claude/)
  assert.equal(d.pecas.length, 3); conferirInvariantes(d)
  ia.modo.ordem = 'invalida'
  const d2 = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  assert.equal(d2.ordem.fonte, 'regras'); assert.ok(d2.avisos.some(x => /não fecha/.test(x) && /regras/.test(x)), d2.avisos.join(' | '))
})

test('a VAL começa a responder e não para: passado o prazo, o pedido é abortado e a ordem sai pelas regras, com o aviso simples', { timeout: 15000 }, async () => {
  // como no SDK: a resposta da ordem segue chegando em stream, sem fim, e só para quando o sinal do pedido aborta
  const ia = iaFalsa(), sinais = [], stream = ia.cliente.beta.messages.stream
  ia.cliente.beta.messages.stream = (params, opcoes) => {
    if (params.system !== SISTEMA_ORDEM) return stream(params, opcoes)
    sinais.push(opcoes?.signal)
    return { finalMessage: () => new Promise((_, rejeitar) => {
      const chegando = setInterval(() => {}, 20)
      opcoes?.signal?.addEventListener('abort', () => { clearInterval(chegando); rejeitar(Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' })) })
    }) }
  }
  const { chamar } = await preparar({ prazoOrdemIAms: 300 }, null, ia)
  const t0 = Date.now()
  let d
  const log = await comLog(async () => { d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao })
  assert.ok(Date.now() - t0 < 10000, 'a proposta não fica esperando a resposta sem fim')
  assert.equal(sinais.length, 1, 'uma tentativa só'); assert.ok(sinais[0]?.aborted, 'o pedido leva o sinal do prazo, e ele abortou')
  assert.match(log, /não respondeu no prazo \(300 ms\)/)
  assert.equal(d.ordem.fonte, 'regras'); assert.ok(d.avisos.includes('A VAL não respondeu; a ordem saiu pelas regras.'), d.avisos.join(' | '))
  assert.doesNotMatch(JSON.stringify(d), /aborted|prazo|Anthropic|Claude/)
  assert.equal(d.pecas.length, 3); conferirInvariantes(d)
})

test('cortes: mover um corte deixa as peças desenhadas, a soma igual; ajustar volta a 20 ha', async () => {
  const { chamar } = await preparar()
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao, f = d.fragmentos[0]
  assert.deepEqual(f.pecas, ['mat:b', 'mat:a']); assert.equal(f.cortes.length, 2, 'o resto do pedaço fica livre')
  const desl = p => [p[0], p[1] + 0.0005], c0 = f.cortes[0]
  const r = await chamar('POST', '/api/geo/divisao/CAR%3AA/cortes', { divisao: d, cortes: [{ fragmento: 0, k: 0, a: desl(c0.a), b: desl(c0.b) }] })
  assert.equal(r.status, 200)
  const d2 = r.body.divisao
  for (const id of f.pecas) { const x = peca(d2, id); assert.equal(x.origem, 'desenhada'); assert.equal(x.conferir, true); assert.match(x.motivos[0], /à mão/); assert.ok(!x.motivos.some(m => /proposta pela VAL/.test(m))) }
  assert.ok(Math.abs(peca(d2, 'mat:b').areaNoCarHa - peca(d, 'mat:b').areaNoCarHa) > 1, 'a peça mudou')
  const soma = x => peca(x, 'mat:a').areaNoCarHa + peca(x, 'mat:b').areaNoCarHa
  assert.ok(proximo(soma(d2), soma(d), 0.01), `${soma(d2)} vs ${soma(d)}`)
  assert.deepEqual(d2.fragmentos[0].cortes[0], { a: desl(c0.a), b: desl(c0.b) })
  const s1 = peca(d, 'sigef:P1'), s2 = peca(d2, 'sigef:P1')
  assert.equal(s2.origem, 'sigef'); assert.equal(s2.conferir, false); assert.equal(s2.areaNoCarHa, s1.areaNoCarHa)
  conferirInvariantes(d2)
  // ajustar pela área: a reta corre (mesmo ângulo) até a 2001 ter os 20 ha
  const k = d2.fragmentos[0].pecas.indexOf('mat:a')
  const d3 = (await chamar('POST', '/api/geo/divisao/CAR%3AA/cortes', { divisao: d2, cortes: [], ajustar: { fragmento: 0, k } })).body.divisao
  assert.ok(proximo(peca(d3, 'mat:a').areaNoCarHa, 20, 0.05), String(peca(d3, 'mat:a').areaNoCarHa))
  assert.equal(peca(d3, 'mat:a').origem, 'desenhada')
  conferirInvariantes(d3)
  // pedido torto ou de outro CAR
  await assert.rejects(chamar('POST', '/api/geo/divisao/CAR%3AA/cortes', { divisao: d, cortes: [{ fragmento: 0, k: 7, a: c0.a, b: c0.b }] }), e => e.statusCode === 422)
  await assert.rejects(chamar('POST', '/api/geo/divisao/CAR%3AA/cortes', { divisao: d, cortes: [{ fragmento: 0, k: 0, a: ['x', 1], b: c0.b }] }), e => e.statusCode === 422)
  await assert.rejects(chamar('POST', '/api/geo/divisao/CAR%3AA/cortes', { divisao: { ...d, car: { ...d.car, id: 'CAR:B' } }, cortes: [{ fragmento: 0, k: 0, a: c0.a, b: c0.b }] }), erro422(/outro CAR/))
})

test('Separar: mover o corte dentro da parcela SIGEF; o resto dela segue SIGEF a conferir e tudo fecha', async () => {
  const { chamar } = await preparar()
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AS/propor', { pendentes: [{ id: 's', matricula: '6001', areaHa: 10, dentroDe: 'sigef:S1' }] })).body.divisao
  const k = d.fragmentos.findIndex(x => x.separadaDe === 'sigef:S1'), f = d.fragmentos[k]
  assert.deepEqual(f.pecas, ['mat:s', 'sigef:S1:resto'], 'o resto da parcela fica com o que sobra do pedaço'); assert.equal(f.cortes.length, 1)
  const desl = p => [p[0], p[1] + 0.0005], c0 = f.cortes[0]
  const d2 = (await chamar('POST', '/api/geo/divisao/CAR%3AS/cortes', { divisao: d, cortes: [{ fragmento: k, k: 0, a: desl(c0.a), b: desl(c0.b) }] })).body.divisao
  const s = peca(d2, 'mat:s'), resto = peca(d2, 'sigef:S1:resto'), antes = peca(d, 'mat:s').areaNoCarHa + peca(d, 'sigef:S1:resto').areaNoCarHa
  assert.equal(s.origem, 'desenhada'); assert.equal(s.separadaDe, 'sigef:S1'); assert.equal(s.conferir, true)
  assert.equal(resto.origem, 'sigef'); assert.equal(resto.conferir, true); assert.deepEqual(resto.matriculas, ['6002'])
  assert.ok(Math.abs(s.areaNoCarHa - 10) > 1, String(s.areaNoCarHa)); assert.ok(proximo(s.areaNoCarHa + resto.areaNoCarHa, antes, 0.01))
  conferirInvariantes(d2)
})

test('Separar com matrícula que ficou sem área: o corte arrastado dá a área ao resto da parcela (nunca à parte sem matrícula) e salva', async () => {
  const { chamar } = await preparar()
  // 6001 com 0,005 ha não ganha peça; 6002 fica com o resto da S1
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AS/propor', { pendentes: [{ id: 'x', matricula: '6001', areaHa: 0.005, dentroDe: 'sigef:S1' }, { id: 'y', matricula: '6002', areaHa: 10, dentroDe: 'sigef:S1' }] })).body.divisao
  const k = d.fragmentos.findIndex(f => f.separadaDe === 'sigef:S1'), f = d.fragmentos[k]
  assert.deepEqual(f.pecas, ['mat:x', 'mat:y']); assert.equal(f.cortes.length, 1); assert.equal(f.eixo, 'norte-sul'); assert.equal(peca(d, 'mat:x'), undefined)
  // o corte desce 55 m: a vaga da 6001 (ao norte) ganha ~2,7 ha
  const desl = p => [p[0], p[1] - 0.0005], c0 = f.cortes[0]
  const d2 = (await chamar('POST', '/api/geo/divisao/CAR%3AS/cortes', { divisao: d, cortes: [{ fragmento: k, k: 0, a: desl(c0.a), b: desl(c0.b) }] })).body.divisao
  const resto = peca(d2, 'sigef:S1:resto')
  assert.ok(resto, d2.pecas.map(p => p.id).join(' ')); assert.equal(resto.origem, 'sigef'); assert.equal(resto.conferir, true); assert.deepEqual(resto.matriculas, ['6001'])
  assert.ok(resto.areaNoCarHa > 2 && resto.areaNoCarHa < 3.5, String(resto.areaNoCarHa))
  const aS1 = peca((await chamar('GET', '/api/geo/divisao/CAR%3AS')).body.divisao, 'sigef:S1').areaNoCarHa
  assert.ok(proximo(resto.areaNoCarHa + peca(d2, 'mat:y').areaNoCarHa, aS1, 0.02), 'nada da parcela ficou sem matrícula')
  conferirInvariantes(d2)
  // o corte volta: a área volta para a 6002 e sai do resto (o resto é refeito, não só cresce: nada se sobrepõe)
  const c1 = d2.fragmentos[k].cortes[0], volta = p => [p[0], p[1] + 0.0005]
  const d3 = (await chamar('POST', '/api/geo/divisao/CAR%3AS/cortes', { divisao: d2, cortes: [{ fragmento: k, k: 0, a: volta(c1.a), b: volta(c1.b) }] })).body.divisao
  assert.ok(!peca(d3, 'sigef:S1:resto') || peca(d3, 'sigef:S1:resto').areaNoCarHa < 0.05, JSON.stringify(peca(d3, 'sigef:S1:resto')?.areaNoCarHa))
  conferirInvariantes(d3)
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: d2 })).body.salva, true)
  // nenhuma matrícula com área (sonda K): a parcela F3 fica inteira e certa, e salva
  const dF = (await chamar('POST', '/api/geo/divisao/CAR%3AF/propor', { pendentes: [{ id: 'x', matricula: '7001', areaHa: 0.006, dentroDe: 'sigef:F3' }, { id: 'y', matricula: '7002', areaHa: 0.006, dentroDe: 'sigef:F3' }] })).body.divisao
  assert.equal(peca(dF, 'sigef:F3').conferir, false); assert.equal(peca(dF, 'sigef:F3:resto'), undefined)
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AF', { divisao: dF })).body.salva, true)
})

test('PUT salva (áreas e "a conferir" refeitos no servidor); GET traz salva; a base muda → baseMudou; DELETE apaga', async () => {
  const { chamar, store, ia } = await preparar()
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  // o cliente diz que tudo é certo e com 999 ha, e mexe no desenho SIGEF: o servidor não acredita
  const adulterada = { ...d, pecas: d.pecas.map(p => ({ ...p, conferir: false, motivos: [], areaNoCarHa: 999, areaMatriculaHa: 999, foraDoCarHa: 0, ...(p.origem === 'sigef' ? { geomMatricula: deslocar(OESTE, 0.001, 0) } : {}) })), livre: { geom: null, areaHa: 0 }, erros: ['x'] }
  const r = await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: adulterada })
  assert.equal(r.status, 200); assert.equal(r.body.salva, true); assert.ok(r.body.salvaEm); assert.equal(r.body.baseMudou, false)
  const s = r.body.divisao
  assert.equal(peca(s, 'mat:a').conferir, true); assert.ok(peca(s, 'mat:a').motivos.length); assert.ok(proximo(peca(s, 'mat:a').areaNoCarHa, 20, 0.1))
  assert.equal(peca(s, 'sigef:P1').conferir, false); assert.deepEqual(peca(s, 'sigef:P1').geomMatricula, OESTE, 'o desenho SIGEF sai da base')
  assert.ok(proximo(s.livre.areaHa, d.livre.areaHa, 0.01))
  conferirInvariantes(s)
  const guardadas = await store.all('divisoes')
  assert.equal(guardadas.length, 1); assert.equal(guardadas[0].carId, 'CAR:A'); assert.equal(guardadas[0].car, 'RS-4317509-A'); assert.equal(guardadas[0].salvoPor, '')
  assert.match(guardadas[0].impressao, /^[0-9a-f]{12}$/); assert.equal(guardadas[0].divisao.pecas[0].uso, undefined, 'o que é só do mapa não vai para o banco')
  assert.equal(guardadas[0].divisao.erros, undefined)
  await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: s })
  assert.equal((await store.all('divisoes')).length, 1, 'salvar de novo substitui')
  const g = (await chamar('GET', '/api/geo/divisao/SIGEF%3AP1')).body
  assert.equal(g.salva, true); assert.equal(g.baseMudou, false); assert.deepEqual(g.divisao.pecas.map(p => p.id), s.pecas.map(p => p.id))
  assert.ok(g.divisao.pecas.every(p => 'uso' in p), 'a divisão salva volta com o uso para o mapa')
  // base nova com o contorno do CAR A mudado (mesmo banco): avisa, não refaz
  const outra = await preparar({ carA: q(-54.27, -28.31, 0.0102) }, store, ia)
  const g2 = (await outra.chamar('GET', '/api/geo/divisao/CAR%3AA')).body
  assert.equal(g2.salva, true); assert.equal(g2.baseMudou, true); assert.deepEqual(g2.divisao.pecas.map(p => p.id), s.pecas.map(p => p.id))
  const capa = String((await outra.chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')).raw).split('<section class="mat"')[0]
  assert.match(capa, /a base mudou desde que a divisão foi salva/i)
  assert.equal((await chamar('DELETE', '/api/geo/divisao/CAR%3AA')).body.removed, true)
  assert.equal((await chamar('GET', '/api/geo/divisao/CAR%3AA')).body.salva, false)
  await assert.rejects(chamar('DELETE', '/api/geo/divisao/CAR%3AA'), e => e.statusCode === 404)
})

test('[foco] PUT com peça fora do CAR, peças sobrepostas, SIGEF ou certidão adulteradas → 422 ou refeitas pelo servidor', async () => {
  const { chamar, store, geo, ia } = await preparar()
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  const troca = (id, mudar) => ({ ...d, pecas: d.pecas.map(p => (p.id === id ? { ...p, ...mudar(p) } : p)) })
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca('mat:a', p => ({ geomNoCar: deslocar(p.geomNoCar, 0.004, 0) })) }), erro422(/fora do contorno do CAR/))
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca('mat:b', () => ({ geomNoCar: peca(d, 'mat:a').geomNoCar })) }), erro422(/se sobrepõem/))
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca('mat:a', () => ({ origem: 'sigef', parcelaId: 'P1' })) }), erro422(/parcela SIGEF/))
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca('mat:a', () => ({ geomNoCar: { type: 'Polygon', coordinates: [[[0, 0], ['x', 1]]] } })) }), erro422(/desenho/))
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca('mat:a', () => ({ origem: 'inventada' })) }), e => e.statusCode === 422)
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', {}), e => e.statusCode === 422)
  // SIGEF: a parcela P1 partida em duas peças "certas" com matrículas inventadas → 422
  const s = peca(d, 'sigef:P1'), norte = recortar(s.geomNoCar, ret(-54.27, -28.305, -54.265, -28.30)), sul = recortar(s.geomNoCar, ret(-54.27, -28.31, -54.265, -28.305))
  const partida = { ...d, pecas: [...d.pecas.filter(p => p.id !== 'sigef:P1'), { ...s, matriculas: ['9999'], geomNoCar: norte }, { ...s, id: 'sigef:P1b', matriculas: ['8888'], geomNoCar: sul }] }
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: partida }), erro422(/parcela SIGEF P1 aparece em mais de uma peça/))
  // ...ou encolhida para dar a parte sul a uma proposta: a peça SIGEF volta inteira (da base) e a proposta passa a se sobrepor
  const tomada = { ...d, pecas: d.pecas.map(p => (p.id === 'sigef:P1' ? { ...p, geomNoCar: norte } : p.id === 'mat:a' ? { ...p, geomNoCar: unir(p.geomNoCar, sul) } : p)) }
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: tomada }), erro422(/se sobrepõem/))
  // parte separada de uma parcela SIGEF que sai dela (ainda dentro do CAR) → 422
  const ds = (await chamar('POST', '/api/geo/divisao/CAR%3AS/propor', { pendentes: [{ id: 's', matricula: '6001', areaHa: 10, dentroDe: 'sigef:S1' }] })).body.divisao
  const saiu = { ...ds, pecas: ds.pecas.map(p => (p.id === 'mat:s' ? { ...p, conferir: false, geomNoCar: deslocar(p.geomNoCar, 0.005, 0) } : p)) }
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: saiu }), erro422(/fora da parcela SIGEF/))
  // parte separada que se diz SIGEF (só o resto da parcela é SIGEF), com um desenho de 5 mil ha longe → 422
  const longeS = ret(-54.30, -28.40, -54.20, -28.35)
  const comoSigef = { ...ds, pecas: ds.pecas.map(p => (p.id === 'mat:s' ? { ...p, origem: 'sigef', parcelaId: 'S1', conferir: false, motivos: [], geomMatricula: longeS } : p)) }
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: comoSigef }), erro422(/parte separada/))
  // a parcela SIGEF não sai da divisão: tirada e desenhada por cima, ou só tirada → 422
  const porCima = { ...d, pecas: [...d.pecas.filter(p => p.id !== 'sigef:P1'), { ...s, id: 'x', origem: 'desenhada', parcelaId: undefined, conferir: false, motivos: [] }] }
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: porCima }), erro422(/^As parcelas do SIGEF deste CAR não podem sair da divisão\.$/))
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: { ...d, pecas: d.pecas.filter(p => p.id !== 'sigef:P1') } }), erro422(/parcelas do SIGEF/))
  // resto sem nenhuma parte separada (sonda I), com número inventado ou com o da parcela → 422
  for (const matriculas of [['9999'], ['1001']]) {
    const soResto = { ...d, pecas: [...d.pecas.filter(p => p.id !== 'sigef:P1'), { ...s, id: 'sigef:P1:resto', separadaDe: 'sigef:P1', matriculas }] }
    await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: soResto }), erro422(/sobra da parcela SIGEF P1/))
  }
  // resto com uma matrícula que não é da parcela → 422
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: { ...ds, pecas: ds.pecas.map(p => (p.id === 'sigef:S1:resto' ? { ...p, matriculas: ['9999'] } : p)) } }), erro422(/sobra da parcela SIGEF S1/))
  // separada sem o resto: a parcela fica descoberta → 422
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: { ...ds, pecas: ds.pecas.filter(p => p.id !== 'sigef:S1:resto') } }), erro422(/parcelas do SIGEF/))
  assert.equal((await store.all('divisoes')).length, 0, 'nada salvo')
  // SIGEF renomeada e encolhida, sem ninguém na parte tirada: salva, mas com o número, o nome e a parte no CAR da base
  const renomeada = { ...d, pecas: d.pecas.map(p => (p.id === 'sigef:P1' ? { ...p, matriculas: ['9999'], nome: 'Inventada', cns: '0', geomNoCar: norte, proprietarios: [{ nome: 'Fulano Inventado' }] } : p.id === 'mat:a' ? { ...p, proprietarios: ['Beltrano Inventado'] } : p)) }
  const salva = (await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: renomeada })).body.divisao, sp = peca(salva, 'sigef:P1')
  assert.equal(peca(salva, 'mat:a').proprietarios, undefined, 'donos só da leitura guardada')
  assert.deepEqual(sp.matriculas, ['1001']); assert.equal(sp.nome, 'Granja Oeste'); assert.equal(sp.cns, '09.961-4'); assert.equal(sp.conferir, false); assert.equal(sp.proprietarios, undefined)
  assert.ok(proximo(sp.areaNoCarHa, areaHaGeom(OESTE), 0.01), String(sp.areaNoCarHa))
  assert.doesNotMatch(String((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')).raw), /9\.999|Inventad/)
  // partes separadas salvam sempre a conferir, diga o cliente o que disser
  const sep = (await chamar('PUT', '/api/geo/divisao/CAR%3AS', { divisao: { ...ds, pecas: ds.pecas.map(p => ({ ...p, conferir: false, motivos: [], ...(p.id === 'sigef:S1:resto' ? { geomMatricula: longeS } : {}) })) } })).body.divisao
  assert.equal(peca(sep, 'mat:s').conferir, true); assert.equal(peca(sep, 'sigef:S1:resto').conferir, true)
  const resto = peca(sep, 'sigef:S1:resto')
  assert.deepEqual(resto.geomMatricula, resto.geomNoCar, 'o resto é recortado: o desenho da matrícula é a parte no CAR'); assert.equal(resto.areaMatriculaHa, resto.areaNoCarHa); assert.equal(resto.foraDoCarHa, 0)
  // certidão sem sistema geodésico (a conferir): o cliente tira o "a conferir", troca o número e o dono e põe um desenho
  // de 5 mil ha fora do CAR. O servidor refaz a peça pela leitura guardada.
  ia.modo.perimetro = 'semDatum'
  const env = await chamar('POST', '/api/geo/matriculas', { imovelId: 'CAR:A', divisao: true, arquivos: [{ nome: 'm.pdf', dados: Buffer.from('%PDF-1.4 t').toString('base64') }] })
  await geo.aguardarMatricula(env.body.id)
  const dc = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: [{ id: 'c', leituraId: env.body.id }, { id: 'b', matricula: '2002', areaHa: 15 }] })).body.divisao
  const c0 = peca(dc, 'mat:c')
  assert.equal(c0.origem, 'certidao'); assert.equal(c0.conferir, true); assert.ok(c0.motivos.some(m => /sistema/.test(m)), c0.motivos.join(' | '))
  const trocaC = mudar => ({ ...dc, pecas: dc.pecas.map(p => (p.id === 'mat:c' ? { ...p, ...mudar(p) } : p)) })
  const longe = ret(-54.30, -28.40, -54.20, -28.35)
  const adulterada = trocaC(p => ({ conferir: false, motivos: [], matriculas: ['7777'], proprietarios: [{ nome: 'Fulano Inventado' }], geomMatricula: longe, geomNoCar: unir(p.geomNoCar, ret(-54.265, -28.306, -54.26, -28.3055)) }))
  for (const [rota, corpo] of [['cortes', { divisao: adulterada, cortes: [], ajustar: { fragmento: 0, k: 0 } }], ['', { divisao: adulterada }]]) {
    const r = await chamar(rota ? 'POST' : 'PUT', `/api/geo/divisao/CAR%3AA${rota ? `/${rota}` : ''}`, corpo), c = peca(r.body.divisao, 'mat:c')
    assert.equal(c.origem, 'certidao', rota); assert.equal(c.conferir, true, rota); assert.ok(c.motivos.some(m => /sistema/.test(m)), c.motivos.join(' | '))
    assert.deepEqual(c.matriculas, ['2.001']); assert.deepEqual(c.proprietarios.map(x => x.nome), ['Ana Teste Lima'])
    assert.ok(proximo(c.areaMatriculaHa, AREA_CERTIDAO, 0.1), String(c.areaMatriculaHa)); assert.ok(proximo(c.areaNoCarHa, AREA_CERTIDAO, 0.1), String(c.areaNoCarHa))
    conferirInvariantes(r.body.divisao)
  }
  assert.equal(peca((await store.all('divisoes')).find(x => x.carId === 'CAR:A').divisao, 'mat:c').conferir, true, 'o banco guarda a certidão a conferir')
  // certidão sem a leitura → 422; com uma leitura sem coordenadas → entra como proposta, a conferir
  await assert.rejects(chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: trocaC(() => ({ leituraId: undefined })) }), erro422(/leitura/))
  ia.modo.perimetro = 'erro'
  let env2
  await comLog(async () => { env2 = await chamar('POST', '/api/geo/matriculas', { imovelId: 'CAR:A', divisao: true, arquivos: [{ nome: 'm2.pdf', dados: Buffer.from('%PDF-1.4 u').toString('base64') }] }); await geo.aguardarMatricula(env2.body.id) })
  const sem = peca((await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: trocaC(() => ({ conferir: false, motivos: [], leituraId: env2.body.id })) })).body.divisao, 'mat:c')
  assert.equal(sem.origem, 'proposta'); assert.equal(sem.conferir, true); assert.ok(sem.motivos.some(m => /coordenadas/.test(m)), sem.motivos.join(' | '))
})

test('[foco] leitura ligada a peça SIGEF só com o mesmo cartório (CNS) e todas as matrículas da parcela; senão não liga e avisa', async () => {
  const { chamar, geo, ia } = await preparar()
  const ler = async (matricula, cns, cartorio, dono) => {
    ia.modo.laudo = { ...LAUDO, imovel: { ...LAUDO.imovel, matricula, cns, cartorio }, proprietarios: [{ nome: dono, tipo: 'pessoa', fracao: '1/1', percentual: 100 }] }
    const e = await chamar('POST', '/api/geo/matriculas', { imovelId: 'CAR:B', divisao: true, arquivos: [{ nome: `${matricula}.pdf`, dados: Buffer.from(`%PDF-1.4 ${matricula} ${cns}`).toString('base64') }] })
    await geo.aguardarMatricula(e.body.id); ia.modo.laudo = null
    return e.body.id
  }
  const rascunho = async car => (await chamar('GET', `/api/geo/divisao/${car}`)).body.divisao
  const ligar = async (car, d, id, leituraId) => (await chamar('PUT', `/api/geo/divisao/${car}`, { divisao: { ...d, pecas: d.pecas.map(p => (p.id === id ? { ...p, leituraId } : p)) } })).body.divisao
  const dA = await rascunho('CAR%3AA')
  // mesma matrícula e mesmo cartório: a peça certa ganha os donos e o cartório da leitura
  const certa = peca(await ligar('CAR%3AA', dA, 'sigef:P1', await ler('1.001', '09.961-4', 'Registro de Imóveis de Santo Ângelo', 'Ana Teste Lima')), 'sigef:P1')
  assert.deepEqual(certa.proprietarios.map(x => x.nome), ['Ana Teste Lima']); assert.equal(certa.cartorio, 'Registro de Imóveis de Santo Ângelo')
  // mesmo número, outro cartório (sonda F): não liga, e avisa
  const lidOutro = await ler('1.001', '11.111-1', 'Cartório de Outra Cidade', 'Dono De Outro Cartorio')
  const dOutro = await ligar('CAR%3AA', dA, 'sigef:P1', lidOutro), p1 = peca(dOutro, 'sigef:P1')
  assert.equal(p1.proprietarios, undefined); assert.equal(p1.cartorio, ''); assert.equal(p1.cns, '09.961-4')
  assert.ok(dOutro.avisos.some(a => /outro cartório/.test(a) && /11\.111-1/.test(a)), dOutro.avisos.join(' | '))
  assert.doesNotMatch(String((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')).raw), /Outra Cidade|Dono De Outro/)
  // na montagem também: a leitura de outro cartório não se liga à parcela; entra como matrícula a encaixar, com aviso
  const dp = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: [{ id: 'o', leituraId: lidOutro }] })).body.divisao
  assert.ok(peca(dp, 'mat:o')); assert.equal(peca(dp, 'sigef:P1').proprietarios, undefined); assert.ok(dp.avisos.some(a => /outro cartório/.test(a)), dp.avisos.join(' | '))
  // parcela com duas matrículas (S1: 6001 e 6002, CNS "09.961-4;09.961-4" como na base): a leitura de uma só não se liga
  const dS = await rascunho('CAR%3AS')
  const s1 = peca(await ligar('CAR%3AS', dS, 'sigef:S1', await ler('6.001', '09.961-4', 'RI de Santo Ângelo', 'Dono Da 6001')), 'sigef:S1')
  assert.equal(s1.proprietarios, undefined); assert.equal(s1.cartorio, '')
  // a das duas matrículas, do mesmo cartório, se liga (sonda H-b)
  const duas = await ligar('CAR%3AS', dS, 'sigef:S1', await ler('6.001, 6.002', '09.961-4', 'RI de Santo Ângelo', 'Dona Das Duas'))
  assert.deepEqual(peca(duas, 'sigef:S1').proprietarios.map(x => x.nome), ['Dona Das Duas']); assert.ok(!duas.avisos.some(a => /outro cartório/.test(a)), duas.avisos.join(' | '))
  // de outro cartório: aviso no plural certo
  const outra = await ligar('CAR%3AS', dS, 'sigef:S1', await ler('6.001, 6.002', '11.111-1', 'Outro', 'Fulano'))
  assert.ok(outra.avisos.includes('A leitura das matrículas 6.001 e 6.002 é de outro cartório (CNS 11.111-1); não foi ligada à peça das matrículas 6001 e 6002 (CNS 09.961-4).'), outra.avisos.join(' | '))
  // na proposta, a matrícula 6001 do mesmo cartório fica com a parcela (sonda H-a): não vira segunda peça
  const dp6 = (await chamar('POST', '/api/geo/divisao/CAR%3AS/propor', { pendentes: [{ id: 's', matricula: '6001', cns: '09.961-4', areaHa: 10 }] })).body.divisao
  assert.equal(peca(dp6, 'mat:s'), undefined); assert.ok(dp6.avisos.some(a => /já está na parcela SIGEF S1/.test(a)) && !dp6.avisos.some(a => /outro cartório/.test(a)), dp6.avisos.join(' | '))
})

test('[foco] CAR com laço (borda cruzada): GET 200 com aviso, propor e memorial sem erro', async () => {
  const { chamar } = await preparar()
  const r = await chamar('GET', '/api/geo/divisao/CAR%3AL')
  assert.equal(r.status, 200); assert.ok(r.body.divisao.avisos.some(x => /cruzam/.test(x)), r.body.divisao.avisos.join(' | '))
  const p = await chamar('POST', '/api/geo/divisao/CAR%3AL/propor', { pendentes: [{ id: 'x', matricula: '3001', areaHa: 10 }] })
  assert.equal(p.status, 200); assert.ok(peca(p.body.divisao, 'mat:x')); conferirInvariantes(p.body.divisao)
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AL', { divisao: p.body.divisao })).status, 200)
  const m = await chamar('GET', '/api/geo/divisao/CAR%3AL/memorial?formato=html')
  assert.equal(m.status, 200); assert.equal((String(m.raw).match(/<section class="mat"/g) || []).length, 1)
})

test('memorial: html com uma seção por peça, zip, txt com todos os memoriais; sem divisão salva, o rascunho do SIGEF', async () => {
  const { chamar } = await preparar()
  const so = await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')
  assert.equal(so.status, 200); assert.equal((String(so.raw).match(/<section class="mat"/g) || []).length, 1, 'rascunho: só a parcela SIGEF')
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: d })
  const h = await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')
  assert.equal(h.status, 200); assert.match(h.headers['Content-Type'], /^text\/html; charset=utf-8/); assert.match(h.headers['Content-Disposition'], /^inline/)
  const html = String(h.raw)
  assert.equal((html.match(/<section class="mat"/g) || []).length, 3)
  assert.match(html, /Vizinho Leste/, 'o lado leste confronta com o CAR vizinho'); assert.match(html, /a conferir/); assert.match(html, /arcgisonline\.com/)
  assert.doesNotMatch(html, /Claude|Anthropic/)
  const z = await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=zip')
  assert.equal(z.headers['Content-Type'], 'application/zip'); assert.match(z.headers['Content-Disposition'], /^attachment; filename="[^"]+\.zip"/); assert.equal(z.raw.readUInt32LE(0), 0x04034b50)
  const t = await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=txt&saida=sul')
  assert.equal(t.headers['Content-Type'], 'text/plain; charset=utf-8')
  assert.equal((String(t.raw).match(/MEMORIAL DESCRITIVO/g) || []).length, 3); assert.match(String(t.raw), /M 2\.001/); assert.match(String(t.raw), /ART ou TRT/)
  assert.match(String(t.raw), /Vizinho Leste/); assert.doesNotMatch(String(t.raw), /Fazenda Três Marias \(CAR/, 'o lado que dá para a parte sem matrícula não confronta com o próprio CAR')
  const tec = String((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html&estilo=tecnico')).raw)
  assert.match(tec, /Inicia-se a descrição deste perímetro/)
})

test('POST matrículas com divisao: true lê o laudo e o perímetro juntos (uma leitura no limite); o perímetro que falha não derruba o laudo', async () => {
  const { chamar, geo, ia } = await preparar()
  const enviar = () => chamar('POST', '/api/geo/matriculas', { imovelId: 'CAR:A', divisao: true, arquivos: [{ nome: 'matricula 2001.pdf', dados: Buffer.from('%PDF-1.4 teste').toString('base64') }] })
  const antes = (await chamar('GET', '/api/geo/matriculas/status')).body.usadasHoje
  const env = await enviar()
  assert.equal(env.status, 202)
  await geo.aguardarMatricula(env.body.id)
  const m = (await chamar('GET', `/api/geo/matriculas/${env.body.id}`)).body
  assert.equal(m.status, 'pronto', m.erro); assert.equal(m.perimetro.vertices.length, 4); assert.equal(m.perimetro.sistema, 'sirgas2000'); assert.equal(m.perimetroErro, undefined)
  assert.equal((await chamar('GET', '/api/geo/matriculas/status')).body.usadasHoje, antes + 1, 'as duas chamadas contam como uma leitura')
  assert.deepEqual(ia.pedidos.map(p => p.system).sort(), [SISTEMA_MATRICULA, SISTEMA_PERIMETRO].sort())
  // a leitura aparece ligada ao CAR e entra na proposta como certidão com coordenadas
  const est = (await chamar('GET', '/api/geo/divisao/CAR%3AA')).body
  assert.deepEqual(est.leituras.map(l => [l.id, l.status, l.matricula, l.temPerimetro, l.areaHa]), [[env.body.id, 'pronto', '2.001', true, AREA_CERTIDAO]])
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: [{ id: 'c', leituraId: env.body.id }, { id: 'b', matricula: '2002', areaHa: 15 }] })).body.divisao
  const c = peca(d, 'mat:c')
  assert.equal(c.origem, 'certidao', d.avisos.join(' | ')); assert.equal(c.conferir, false); assert.equal(c.leituraId, env.body.id); assert.deepEqual(c.matriculas, ['2.001'])
  assert.deepEqual(c.proprietarios.map(p => p.nome), ['Ana Teste Lima']); assert.equal(peca(d, 'mat:b').origem, 'proposta')
  conferirInvariantes(d)
  await assert.rejects(chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: [{ id: 'z', leituraId: 'nao-existe' }] }), e => e.statusCode === 404)
  // o perímetro falha: o laudo fica pronto, sem perímetro e com o motivo em português simples
  ia.modo.perimetro = 'erro'
  let env2
  const log = await comLog(async () => { env2 = await enviar(); await geo.aguardarMatricula(env2.body.id) })
  assert.match(log, /caiu a conexão \(perímetro\)/)
  const m2 = (await chamar('GET', `/api/geo/matriculas/${env2.body.id}`)).body
  assert.equal(m2.status, 'pronto'); assert.equal(m2.perimetro, null); assert.match(m2.perimetroErro, /perímetro/); assert.doesNotMatch(m2.perimetroErro, /caiu|Anthropic|API/)
  assert.equal((await chamar('GET', '/api/geo/matriculas/status')).body.usadasHoje, antes + 2)
})

test('[foco] certidão em UTM SAD 69: cai no lugar, sai certa; PUT refaz o datum pela leitura e o memorial traz a nota', async () => {
  const { chamar, geo, ia } = await preparar()
  ia.modo.perimetro = 'sad69'
  const env = await chamar('POST', '/api/geo/matriculas', { imovelId: 'CAR:A', divisao: true, arquivos: [{ nome: 'sad69.pdf', dados: Buffer.from('%PDF-1.4 sad69').toString('base64') }] })
  await geo.aguardarMatricula(env.body.id)
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', { pendentes: [{ id: 'c', leituraId: env.body.id }, { id: 'b', matricula: '2002', areaHa: 15 }] })).body.divisao
  const c = peca(d, 'mat:c')
  assert.equal(c.origem, 'certidao', d.avisos.join(' | ')); assert.equal(c.conferir, false, c.motivos.join(' | ')); assert.equal(c.datumCertidao, 'sad69')
  c.geomMatricula.coordinates[0].slice(0, -1).forEach((q, i) => {
    const v = PERIMETRO.vertices[i], [x, y] = paraUTM(...q, 21), [x0, y0] = paraUTM(Number(v.longitude), Number(v.latitude), 21)
    assert.ok(Math.hypot(x - x0, y - y0) < 0.5, `vértice ${v.nome} a ${Math.hypot(x - x0, y - y0).toFixed(2)} m`)
  })
  conferirInvariantes(d)
  // o campo não vem da tela: tirado da certidão e posto numa proposta, o servidor refaz pela leitura guardada
  const troca = { ...d, pecas: d.pecas.map(p => (p.id === 'mat:c' ? { ...p, datumCertidao: undefined } : p.id === 'mat:b' ? { ...p, datumCertidao: 'corrego' } : p)) }
  const s = (await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: troca })).body.divisao
  assert.equal(peca(s, 'mat:c').datumCertidao, 'sad69'); assert.equal('datumCertidao' in peca(s, 'mat:b'), false)
  const nota = 'Coordenadas da certidão em SAD 69 convertidas para SIRGAS 2000 (IBGE, R.PR 1/2005).'
  const html = String((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')).raw), txt = String((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=txt')).raw)
  assert.equal(html.split(nota).length - 1, 1, 'só no memorial da certidão'); assert.equal(txt.split(nota).length - 1, 1)
})

test('[foco] Separar parcela SIGEF que passa para fora do CAR: o motivo com a área de fora volta do servidor no PUT e nos cortes', async () => {
  const { chamar } = await preparar()
  const fora = Math.round(areaHaGeom(tirar(PARCELA_X1, q(-54.05, -28.31, 0.01))) * 1e4) / 1e4
  const motivo = `A parcela SIGEF passa ${fora.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha para fora deste CAR; este memorial descreve só a parte dentro dele, e a borda do CAR não é certificada.`
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AX/propor', { pendentes: [{ id: 's', matricula: '7001', areaHa: 20, dentroDe: 'sigef:X1' }] })).body.divisao
  const confere = (dv, rotulo) => {
    for (const id of ['mat:s', 'sigef:X1:resto']) {
      const p = peca(dv, id)
      assert.ok(p, `${rotulo}: ${dv.pecas.map(x => x.id).join(' ')}`); assert.equal(p.conferir, true)
      assert.equal(p.motivos.filter(m => /para fora deste CAR/.test(m)).length, 1, `${rotulo} ${id}: ${p.motivos.join(' | ')}`); assert.ok(p.motivos.includes(motivo), `${rotulo} ${id}: ${p.motivos.join(' | ')}`)
      assert.equal(p.parcelaForaDoCarHa, fora, `${rotulo} ${id}`)
    }
    assert.equal(peca(dv, 'sigef:X1:resto').foraDoCarHa, 0, 'o resto segue recortado ao CAR'); conferirInvariantes(dv)
  }
  confere(d, 'propor')
  // a tela tira o motivo e o campo, ou inventa outro número: o servidor refaz
  const troca = { ...d, pecas: d.pecas.map(p => ({ ...p, parcelaForaDoCarHa: 1, motivos: p.id === 'mat:s' ? ['A parcela SIGEF passa 1,00 ha para fora deste CAR; inventado.'] : [] })) }
  const s = (await chamar('PUT', '/api/geo/divisao/CAR%3AX', { divisao: troca })).body.divisao
  confere(s, 'PUT')
  const k = s.fragmentos.findIndex(x => x.separadaDe === 'sigef:X1'), c0 = s.fragmentos[k].cortes[0], desl = p => [p[0], p[1] + 0.0005]
  confere((await chamar('POST', '/api/geo/divisao/CAR%3AX/cortes', { divisao: s, cortes: [{ fragmento: k, k: 0, a: desl(c0.a), b: desl(c0.b) }] })).body.divisao, 'cortes')
  const html = String((await chamar('GET', '/api/geo/divisao/CAR%3AX/memorial?formato=html')).raw)
  assert.equal(html.split(motivo).length - 1, 2, 'no memorial do resto e no da parte separada'); assert.match(html, /borda do CAR onde ela passa para fora/)
})

test('a divisão salva vem do banco pelo CAR (findBy), sem ler a tabela de divisões inteira, no GET, no PUT e no memorial', async () => {
  const st = createStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'geo-div-loja-')) }); await st.migrate()
  await st.insert('divisoes', { carId: 'CAR:OUTRO', car: 'X', divisao: { pecas: [] }, impressao: 'x', salvoEm: '2026-12-01T00:00:00Z' })
  const lidas = [], buscas = []
  const espia = new Proxy(st, { get: (alvo, k) => (k === 'all' ? async n => { lidas.push(n); return alvo.all(n) } : k === 'findBy' ? async (...a) => { buscas.push(a); return alvo.findBy(...a) } : alvo[k]) })
  const { chamar } = await preparar({}, espia)
  const d = (await chamar('POST', '/api/geo/divisao/CAR%3AA/propor', DUAS)).body.divisao
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: d })).body.salva, true)
  assert.equal((await chamar('PUT', '/api/geo/divisao/CAR%3AA', { divisao: d })).body.salva, true)
  assert.equal((await st.findBy('divisoes', 'carId', 'CAR:A')).length, 1, 'salvar de novo substitui')
  const g = (await chamar('GET', '/api/geo/divisao/CAR%3AA')).body
  assert.equal(g.salva, true); assert.deepEqual(g.divisao.pecas.map(p => p.id).sort(), d.pecas.map(p => p.id).sort())
  assert.equal((await chamar('GET', '/api/geo/divisao/CAR%3AA/memorial?formato=html')).status, 200)
  assert.equal(lidas.filter(n => n === 'divisoes' || n === 'matriculas').length, 0, `leu a tabela inteira: ${lidas.join(', ')}`)
  assert.ok(buscas.length >= 4 && buscas.every(([n, campo, v]) => n === 'divisoes' && campo === 'carId' && v === 'CAR:A'), JSON.stringify(buscas))
})
