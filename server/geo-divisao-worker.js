// VAL Geomap — worker thread das contas pesadas da divisão do CAR (geo-divisao-tarefas.js): recebe { id, tarefa, dados }
// e devolve { id, ok } ou { id, erro }. Erro numa tarefa não derruba a worker.
import { parentPort } from 'node:worker_threads'
import { TAREFAS } from './geo-divisao-tarefas.js'

parentPort.on('message', ({ id, tarefa, dados }) => {
  try { parentPort.postMessage({ id, ok: TAREFAS[tarefa](dados) }) } catch (e) { parentPort.postMessage({ id, erro: { message: e?.message || String(e), stack: e?.stack || '' } }) }
})
