import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { createStore } from '../server/store.js'

test('findBy (arquivo JSON): só os documentos com o campo igual ao valor, na ordem em que entraram, como cópia', async () => {
  const st = createStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'store-')) }); await st.migrate()
  for (const [carId, n] of [['CAR:A', 1], ['CAR:B', 2], ['CAR:A', 3]]) await st.insert('divisoes', { carId, n })
  const a = await st.findBy('divisoes', 'carId', 'CAR:A')
  assert.deepEqual(a.map(x => x.n), [1, 3]); assert.ok(a.every(x => x.id && x.createdAt))
  assert.deepEqual(await st.findBy('divisoes', 'carId', 'CAR:NADA'), [])
  a[0].n = 99
  assert.deepEqual((await st.findBy('divisoes', 'carId', 'CAR:A')).map(x => x.n), [1, 3], 'mexer no resultado não muda o guardado')
})

test('findBy (PostgreSQL): uma consulta só, com o campo e o valor como parâmetros (usa o índice data->>campo)', async () => {
  const chamadas = [], original = pg.Pool.prototype.query
  pg.Pool.prototype.query = async function (sql, params) { chamadas.push({ sql, params }); return { rows: [{ id: 'u1', data: { carId: 'CAR:A', n: 1 }, created_at: 't0', updated_at: 't1' }] } }
  try {
    const st = createStore({ databaseUrl: 'postgres://teste@localhost/teste' })
    const r = await st.findBy('divisoes', 'carId', 'CAR:A')
    assert.equal(chamadas.length, 1)
    assert.match(chamadas[0].sql, /^SELECT id,data,created_at,updated_at FROM mapa_divisoes WHERE data->>\$1=\$2 ORDER BY created_at$/)
    assert.deepEqual(chamadas[0].params, ['carId', 'CAR:A'])
    assert.deepEqual(r, [{ id: 'u1', carId: 'CAR:A', n: 1, createdAt: 't0', updatedAt: 't1' }])
    await st.close()
  } finally { pg.Pool.prototype.query = original }
})

// leituras de matrícula: a lida a partir do imóvel (imovelId) e as que o acharam na base (imoveis[])
const LEITURAS = [
  { n: 1, imovelId: 'CAR:A', status: 'pronto', laudo: { imovel: { matricula: '1' }, atos: ['longo'] }, perimetro: { areaHa: 10, vertices: [{ nome: 'P1' }, { nome: 'P2' }] } },
  { n: 2, imovelId: 'CAR:Z', imoveis: [{ id: 'CAR:Y' }, { id: 'SIGEF:P1', nome: 'x' }], status: 'pronto', laudo: { imovel: { matricula: '2' } }, perimetro: { areaHa: 5, vertices: [] } },
  { n: 3, imovelId: 'CAR:Z', imoveis: [{ id: 'CAR:Y' }], status: 'lendo' },
  { n: 4, imovelId: 'CAR:A', status: 'erro', perimetroErro: 'falhou' }
]
const CAMPOS = ['status', 'laudo.imovel', 'perimetro.areaHa', 'perimetro.vertices.0', 'perimetroErro']

test('findLinked (arquivo JSON): pelo campo ou pela lista, os mais novos primeiro, até o limite, só os campos pedidos', async () => {
  const st = createStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'store-')) }); await st.migrate()
  for (const l of LEITURAS) { await st.insert('matriculas', l); await new Promise(r => setTimeout(r, 3)) }
  const ids = ['CAR:A', 'SIGEF:P1']
  assert.deepEqual((await st.findLinked('matriculas', ids, { field: 'imovelId', list: 'imoveis' })).map(x => x.n), [4, 2, 1])
  assert.deepEqual((await st.findLinked('matriculas', ids, { field: 'imovelId', list: 'imoveis', limit: 2 })).map(x => x.n), [4, 2])
  assert.deepEqual((await st.findLinked('matriculas', ['CAR:Y'], { list: 'imoveis' })).map(x => x.n), [3, 2])
  assert.deepEqual(await st.findLinked('matriculas', [], { field: 'imovelId' }), [])
  const [quatro, dois, um] = await st.findLinked('matriculas', ids, { field: 'imovelId', list: 'imoveis', fields: CAMPOS })
  const sem = ({ id, createdAt, updatedAt, ...x }) => (assert.ok(id && createdAt && updatedAt), x)
  assert.deepEqual(sem(um), { status: 'pronto', laudo: { imovel: { matricula: '1' } }, perimetro: { areaHa: 10, vertices: [{ nome: 'P1' }] } })
  assert.deepEqual(sem(dois), { status: 'pronto', laudo: { imovel: { matricula: '2' } }, perimetro: { areaHa: 5 } })
  assert.deepEqual(sem(quatro), { status: 'erro', perimetroErro: 'falhou' })
})

test('findLinked (PostgreSQL): uma consulta só, filtrada, ordenada e limitada no banco, com os campos pedidos', async () => {
  const chamadas = [], original = pg.Pool.prototype.query
  pg.Pool.prototype.query = async function (sql, params) {
    chamadas.push({ sql, params })
    return { rows: [{ id: 'u1', c0: 'pronto', c1: { matricula: '1' }, c2: 10, c3: { nome: 'P1' }, c4: null, created_at: 't0', updated_at: 't1' }] }
  }
  try {
    const st = createStore({ databaseUrl: 'postgres://teste@localhost/teste' })
    const r = await st.findLinked('matriculas', ['CAR:A', 'SIGEF:P1', 'CAR:A'], { field: 'imovelId', list: 'imoveis', limit: 60, fields: CAMPOS })
    assert.equal(chamadas.length, 1)
    const { sql, params } = chamadas[0]
    assert.equal(sql, 'SELECT id,data#>$6::text[] AS c0,data#>$7::text[] AS c1,data#>$8::text[] AS c2,data#>$9::text[] AS c3,data#>$10::text[] AS c4,created_at,updated_at FROM mapa_matriculas ' +
      'WHERE (data->>$1::text)=ANY($2::text[]) OR (data->$3::text)@>$4::jsonb OR (data->$3::text)@>$5::jsonb ORDER BY created_at DESC LIMIT $11')
    assert.deepEqual(params, ['imovelId', ['CAR:A', 'SIGEF:P1'], 'imoveis', '[{"id":"CAR:A"}]', '[{"id":"SIGEF:P1"}]',
      ['status'], ['laudo', 'imovel'], ['perimetro', 'areaHa'], ['perimetro', 'vertices', '0'], ['perimetroErro'], 60])
    assert.deepEqual(r, [{ id: 'u1', status: 'pronto', laudo: { imovel: { matricula: '1' } }, perimetro: { areaHa: 10, vertices: [{ nome: 'P1' }] }, createdAt: 't0', updatedAt: 't1' }])
    assert.deepEqual(await st.findLinked('matriculas', [], { field: 'imovelId' }), []); assert.equal(chamadas.length, 1, 'sem ids, nem vai ao banco')
    await st.close()
  } finally { pg.Pool.prototype.query = original }
})
