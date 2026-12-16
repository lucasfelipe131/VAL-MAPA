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
