// Estado parado sai da memória sozinho (server/geo-estados.js): sem isso a base do último estado consultado fica
// aberta o dia todo, e o servidor paga por ela mesmo sem ninguém usando.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { createGeoEstados } from '../server/geo-estados.js'

function montar({ ociosoMs = 10 * 60000, criar } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-ocioso-'))
  for (const uf of ['MS', 'PR']) { fs.mkdirSync(path.join(dir, uf)); fs.writeFileSync(path.join(dir, uf, 'imoveis-1.ndjson.gz'), '') }
  let relogio = 1_000_000, coletas = 0
  const criados = [], encerrados = []
  const criarMotor = criar || (uf => { criados.push(uf); return { encerrar: () => encerrados.push(uf), handle: async ({ response, json }) => json(response, 200, { uf }) } })
  const estados = createGeoEstados({ principal: { handle: async ({ response, json }) => json(response, 200, { uf: 'RS' }) }, dirEstados: dir, criarMotor, log: () => {}, agora: () => relogio, maxNaMemoria: 2, ociosoMs, coletar: () => { coletas++ } })
  const pedir = async uf => { let corpo; await estados.handle({ request: { method: 'GET' }, response: {}, url: new URL(`http://x/api/geo/panorama?uf=${uf}`), segments: ['api', 'geo', 'panorama'], json: (r, s, b) => { corpo = b }, readBody: async () => ({}) }); return corpo.uf }
  return { estados, pedir, criados, encerrados, passar: ms => { relogio += ms }, coletas: () => coletas }
}

test('estado sem uso pelo prazo sai da memória, é encerrado e volta na próxima consulta', async () => {
  const m = montar()
  assert.equal(await m.pedir('PR'), 'PR')
  m.passar(9 * 60000); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), ['PR'], 'antes do prazo fica')
  m.passar(60000); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), [])
  assert.deepEqual(m.encerrados, ['PR'])
  await new Promise(r => setImmediate(r))
  assert.equal(m.coletas(), 1, 'parado, o Node não recolhe a memória por conta própria')
  assert.equal(await m.pedir('PR'), 'PR'); assert.deepEqual(m.criados, ['PR', 'PR'])
})

test('cada consulta renova o prazo, e só o estado parado sai', async () => {
  const m = montar()
  await m.pedir('PR'); await m.pedir('MS')
  m.passar(6 * 60000); await m.pedir('MS')
  m.passar(6 * 60000); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), ['MS'])
  await m.estados.soltarOciosos(); await new Promise(r => setImmediate(r))
  assert.equal(m.coletas(), 1, 'sem nada para soltar, não recolhe')
})

test('estado ainda carregando ou respondendo não sai', async () => {
  let liberar; const espera = new Promise(ok => { liberar = ok })
  const m = montar({ criar: () => ({ handle: async ({ response, json }) => { await espera; json(response, 200, { uf: 'PR' }) } }) })
  const pedido = m.pedir('PR')
  await new Promise(r => setImmediate(r))
  m.passar(60 * 60000); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), ['PR'])
  liberar(); assert.equal(await pedido, 'PR')
  await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), ['PR'], 'o prazo conta do fim da resposta')
  m.passar(10 * 60000); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), [])
})

test('prazo zero desliga a liberação', async () => {
  const m = montar({ ociosoMs: 0 })
  await m.pedir('PR'); m.passar(24 * 36e5); await m.estados.soltarOciosos()
  assert.deepEqual(m.estados.naMemoria(), ['PR'])
})

test('a coleta pedida libera mesmo o motor: nada do módulo continua apontando para ele', async () => {
  v8.setFlagsFromString('--expose-gc'); const gc = vm.runInNewContext('gc')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-coleta-')); fs.mkdirSync(path.join(dir, 'PR')); fs.writeFileSync(path.join(dir, 'PR', 'imoveis-1.ndjson.gz'), '')
  let relogio = 0, ref, vivoNaColeta = null
  const estados = createGeoEstados({ principal: {}, dirEstados: dir, log: () => {}, agora: () => relogio, ociosoMs: 1000,
    criarMotor: () => { const g = { peso: new Array(1e5).fill(0), handle: async ({ response, json }) => json(response, 200, {}) }; ref = new WeakRef(g); return g },
    coletar: () => { gc(); vivoNaColeta = ref.deref() !== undefined } })
  await estados.handle({ request: { method: 'GET' }, response: {}, url: new URL('http://x/api/geo/panorama?uf=PR'), segments: ['api', 'geo', 'panorama'], json: () => {}, readBody: async () => ({}) })
  await new Promise(r => setTimeout(r, 20))
  relogio = 5000; await estados.soltarOciosos(); await new Promise(r => setTimeout(r, 20))
  assert.equal(vivoNaColeta, false)
})
