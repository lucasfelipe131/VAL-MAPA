import test from 'node:test'
import assert from 'node:assert/strict'
import { TAREFAS, createTrabalhador } from '../server/geo-divisao-tarefas.js'
import { areaHaGeom } from '../server/geo-divisao.js'

// CAR redondo de 20 mil vértices (~2 km de raio) e quatro parcelas SIGEF: duas dentro, uma que passa da borda e uma
// longe (fica de fora)
const N = 20000, CX = -54.2, CY = -28.3, R = 0.02
const anel = Array.from({ length: N }, (_, i) => { const a = (2 * Math.PI * i) / N; return [CX + R * Math.cos(a), CY + R * Math.sin(a)] })
const CAR = { type: 'Polygon', coordinates: [[...anel, anel[0]]] }
const ret = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] })
const PARCELAS = [
  { id: 'P1', mats: ['1001'], cns: '1', nome: 'Oeste', geom: ret(CX - 0.012, CY - 0.008, CX - 0.002, CY + 0.008) },
  { id: 'P2', mats: ['1002'], cns: '1', nome: 'Leste', geom: ret(CX + 0.002, CY - 0.008, CX + 0.012, CY + 0.008) },
  { id: 'P3', mats: ['1003'], cns: '1', nome: 'Borda', geom: ret(CX + 0.015, CY - 0.004, CX + 0.03, CY + 0.004) },
  { id: 'P4', mats: ['1004'], cns: '1', nome: 'Longe', geom: ret(CX + 0.1, CY, CX + 0.11, CY + 0.01) }
]
const CONTEXTO = { carTxt: JSON.stringify(CAR), parcelas: PARCELAS.map(p => ({ id: p.id, txt: JSON.stringify(p.geom) })) }
const RASCUNHO = { car: { id: 'CAR:R', car: 'RS-4317509-R', nome: 'Fazenda Redonda', municipio: 'Santo Ângelo' }, carTxt: JSON.stringify(CAR), sigef: PARCELAS.slice(0, 3).map(({ geom, ...p }) => ({ ...p, txt: JSON.stringify(geom) })) }
const logFalso = () => { const linhas = []; return { linhas, error: (...a) => linhas.push(a.join(' ')) } }
// quantas vezes um intervalo de 5 ms rodou enquanto a promessa não voltava (0 = a linha principal ficou presa)
async function voltasDuranteA(fazer) {
  let voltas = 0
  const iv = setInterval(() => { voltas++ }, 5)
  try { const r = await fazer(); return { r, voltas } } finally { clearInterval(iv) }
}

test('contexto e rascunho na worker dão o mesmo que aqui, e a linha principal segue livre enquanto a worker conta', async () => {
  const t = createTrabalhador({ log: logFalso() })
  try {
    const ctx = await voltasDuranteA(() => t.executar('contexto', CONTEXTO))
    assert.deepEqual(ctx.r, TAREFAS.contexto(CONTEXTO))
    assert.deepEqual(ctx.r.aceitas.map(a => PARCELAS[a.i].id), ['P1', 'P2', 'P3'], 'P4 não cruza o CAR')
    assert.deepEqual(ctx.r.falhas, [])
    const ras = await voltasDuranteA(() => t.executar('rascunho', RASCUNHO))
    const aqui = TAREFAS.rascunho(RASCUNHO)
    assert.deepEqual(ras.r, aqui)
    assert.deepEqual(ras.r.pecas.map(p => p.id).sort(), ['sigef:P1', 'sigef:P2', 'sigef:P3'])
    assert.ok(ras.r.pecas.every(p => p.origem === 'sigef') && ras.r.livre.areaHa > 0)
    assert.ok(ctx.voltas + ras.voltas >= 3, `a linha principal rodou ${ctx.voltas} + ${ras.voltas} vezes`)
    // sem a worker a mesma tarefa trava a linha principal até acabar
    const presa = await voltasDuranteA(() => createTrabalhador({ usarWorker: false }).executar('rascunho', RASCUNHO))
    assert.equal(presa.voltas, 0); assert.deepEqual(presa.r, aqui)
    // duas tarefas juntas: cada resposta volta para o seu pedido
    const [a, b] = await Promise.all([t.executar('contexto', CONTEXTO), t.executar('contexto', { ...CONTEXTO, parcelas: CONTEXTO.parcelas.slice(3) })])
    assert.equal(a.aceitas.length, 3); assert.equal(b.aceitas.length, 0)
  } finally { await t.fechar() }
})

test('erro dentro da tarefa volta como erro, na worker e aqui; a worker segue de pé', async () => {
  const t = createTrabalhador({ log: logFalso() }), quebrado = { ...RASCUNHO, carTxt: '{"type":' }
  try {
    await assert.rejects(t.executar('rascunho', quebrado), e => e instanceof Error && /JSON/.test(e.message))
    await assert.rejects(createTrabalhador({ usarWorker: false }).executar('rascunho', quebrado), /JSON/)
    await assert.rejects(t.executar('nada', {}), /Tarefa desconhecida/)
    assert.equal((await t.executar('contexto', CONTEXTO)).aceitas.length, 3)
  } finally { await t.fechar() }
})

test('worker que não abre ou cai: a tarefa roda aqui, com a falha no log; depois de três quedas, tudo roda aqui', async () => {
  const log = logFalso(), t = createTrabalhador({ arquivo: new URL('data:text/javascript,throw new Error("worker quebrada")'), log })
  const esperado = TAREFAS.contexto(CONTEXTO)
  for (let i = 0; i < 3; i++) assert.deepEqual(await t.executar('contexto', CONTEXTO), esperado)
  assert.equal(log.linhas.filter(l => /saiu \(código/.test(l)).length, 3, log.linhas.join('\n'))
  assert.ok(log.linhas.some(l => /parou: worker quebrada/.test(l)))
  assert.ok(log.linhas.at(-1).endsWith('as contas seguem no servidor'))
  const antes = log.linhas.length
  assert.deepEqual(await t.executar('contexto', CONTEXTO), esperado)
  assert.equal(log.linhas.length, antes, 'depois de três quedas não tenta abrir de novo')
  assert.ok(log.linhas.every(l => l.startsWith('Divisão do CAR (worker): ')))
})

test('tarefa que passa do prazo: falha com prazo, a worker é encerrada e a próxima tarefa abre outra', async () => {
  // a worker de teste não responde (e fica de pé) enquanto TESTE_WORKER_MUDA=1 (a worker lê o ambiente quando abre)
  const codigo = "import { parentPort } from 'node:worker_threads'; if (process.env.TESTE_WORKER_MUDA === '1') setInterval(() => {}, 1000); else parentPort.on('message', ({ id }) => parentPort.postMessage({ id, ok: 'respondeu' }))"
  const log = logFalso(), t = createTrabalhador({ arquivo: new URL(`data:text/javascript,${encodeURIComponent(codigo)}`), prazoMs: 300, log })
  process.env.TESTE_WORKER_MUDA = '1'
  try {
    await assert.rejects(t.executar('contexto', CONTEXTO), e => e.prazo === true && /passou de 300 ms/.test(e.message))
    assert.ok(log.linhas.some(l => /a tarefa contexto passou de 300 ms; a worker foi encerrada/.test(l)), log.linhas.join('\n'))
    process.env.TESTE_WORKER_MUDA = '0'
    assert.equal(await t.executar('contexto', CONTEXTO), 'respondeu')
  } finally { delete process.env.TESTE_WORKER_MUDA; await t.fechar() }
})

// o que o motor manda para conferir uma divisão antes de salvar: a que veio da tela (o rascunho e uma peça desenhada na
// parte livre), o contorno consertado, as parcelas (o desenho em texto), as peças inteiras do rascunho e as leituras
const LIVRE_SUL = ret(CX - 0.004, CY - 0.015, CX + 0.004, CY - 0.009)
function pedidoConferir(mudar = pecas => pecas) {
  const r = TAREFAS.rascunho(RASCUNHO), { geom } = TAREFAS.contexto(CONTEXTO)
  const desenhada = { id: 'mat:d', matriculas: ['2001'], cns: '', cartorio: '', nome: '', origem: 'desenhada', conferir: false, motivos: [], areaCertidaoHa: null, areaAlvoHa: null, geomMatricula: LIVRE_SUL, geomNoCar: LIVRE_SUL, areaMatriculaHa: 999, areaNoCarHa: 999, foraDoCarHa: 0 }
  return { divisao: { car: null, pecas: mudar([...structuredClone(r.pecas), desenhada]), fragmentos: [], livre: null, avisos: [], ordem: null }, car: RASCUNHO.car, geom,
    parcelas: PARCELAS.slice(0, 3).map(p => ({ id: p.id, mats: p.mats, txt: JSON.stringify(p.geom) })), inteiras: r.pecas, leituras: new Map() }
}

test('conferir na worker dá o mesmo que aqui (áreas, livre e parte fora refeitas), e a linha principal segue livre', async () => {
  const t = createTrabalhador({ log: logFalso() })
  try {
    const w = await voltasDuranteA(() => t.executar('conferir', pedidoConferir())), aqui = TAREFAS.conferir(pedidoConferir())
    assert.deepEqual(w.r, aqui)
    assert.ok(w.voltas >= 2, `a linha principal rodou ${w.voltas} vezes`)
    const { divisao: d, foraHa, falhas } = w.r, de = id => d.pecas.find(p => p.id === id)
    assert.deepEqual(falhas, [])
    assert.ok(Math.abs(de('mat:d').areaNoCarHa - areaHaGeom(LIVRE_SUL)) < 0.001 && de('mat:d').conferir, 'a área e o "a conferir" da tela não valem')
    assert.equal(de('sigef:P1').foraDoCarHa, 0); assert.ok(de('sigef:P3').foraDoCarHa > 1, 'P3 passa da borda')
    assert.equal(foraHa.P3, de('sigef:P3').foraDoCarHa); assert.equal(foraHa.P1, 0)
    assert.equal(d.car.nome, 'Fazenda Redonda')
    assert.ok(Math.abs(d.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + d.livre.areaHa - d.car.areaHa) < 0.01, 'as peças e a área livre fecham com o CAR')
  } finally { await t.fechar() }
})

test('conferir: divisão recusada volta com o texto para a tela e o código, igual na worker e aqui; a parte de fora já medida não é medida de novo', async () => {
  const t = createTrabalhador({ log: logFalso() })
  try {
    const fora = pecas => pecas.map(p => (p.id === 'mat:d' ? { ...p, geomNoCar: ret(CX + 0.03, CY - 0.02, CX + 0.04, CY - 0.01) } : p))
    const junto = pecas => [...pecas, { ...pecas.find(p => p.id === 'mat:d'), id: 'mat:e', matriculas: ['2002'] }]
    const semP1 = pecas => pecas.filter(p => p.id !== 'sigef:P1')
    for (const [mudar, texto] of [[fora, /^A matrícula 2001 passa .* ha para fora do contorno do CAR\. Refaça a divisão\.$/], [junto, /^A matrícula 2001 e a matrícula 2002 se sobrepõem em .* ha\. Refaça a divisão\.$/], [semP1, /^As parcelas do SIGEF deste CAR não podem sair da divisão\.$/]]) {
      const w = await t.executar('conferir', pedidoConferir(mudar))
      assert.match(w.recusa.mensagem, texto); assert.equal(w.recusa.statusCode, 422); assert.equal(w.divisao, undefined)
      assert.deepEqual(w, TAREFAS.conferir(pedidoConferir(mudar)))
    }
    const medida = pedidoConferir()
    medida.parcelas.find(p => p.id === 'P3').foraHa = 1.5
    assert.equal((await t.executar('conferir', medida)).divisao.pecas.find(p => p.id === 'sigef:P3').foraDoCarHa, 1.5)
  } finally { await t.fechar() }
})
