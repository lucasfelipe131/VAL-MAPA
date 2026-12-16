import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

// `enviar` da janela de leitura (public/geo-matricula.js, módulo do navegador sem exportar a função): o texto da função
// roda num contexto com a janela, a API e o acompanhamento falsos
function enviarFalso({ api }) {
  const src = fs.readFileSync(new URL('../public/geo-matricula.js', import.meta.url), 'utf8')
  const codigo = src.slice(src.indexOf('async function enviar('), src.indexOf('\nfunction acompanhar('))
  const btn = { disabled: false, textContent: 'Ler matrícula' }, avisos = [], seguidos = [], logs = []
  const ctx = vm.createContext({ V: { api, toast: (m, erro) => avisos.push([m, Boolean(erro)]) }, corpo: () => ({ querySelector: () => btn }), base64: async () => 'eA==', MAX_MB: 20,
    acompanhar: id => seguidos.push(id), console: { error: (...a) => logs.push(a.join(' ')) } })
  return { enviar: vm.runInContext(`${codigo}; enviar`, ctx), btn, avisos, seguidos, logs }
}

test('janela de leitura: erro de quem abriu a janela (a gaveta) depois do envio não parece falha do envio', async () => {
  const x = enviarFalso({ api: async () => ({ id: 'L1' }) })
  await x.enviar({ documentoId: 'doc1', imovel: { id: 'CAR:A' }, divisao: true, aoEnviar: () => { throw new Error('a gaveta quebrou') } }, [], true)
  assert.deepEqual(x.seguidos, ['L1'], 'a leitura é acompanhada'); assert.deepEqual(x.avisos, [], 'sem aviso de falha')
  assert.equal(x.btn.textContent, 'Enviando…'); assert.match(x.logs.join(' '), /a gaveta quebrou/)
  // a gaveta fica sabendo do envio
  const ids = [], y = enviarFalso({ api: async () => ({ id: 'L2' }) })
  await y.enviar({ documentoId: 'doc1', aoEnviar: id => ids.push(id) }, [], true)
  assert.deepEqual(ids, ['L2']); assert.deepEqual(y.seguidos, ['L2'])
  // o envio que falha de verdade avisa e libera o botão, sem chamar a gaveta
  const z = enviarFalso({ api: async () => { throw new Error('Sem conexão.') } }), chamadas = []
  await z.enviar({ documentoId: 'doc1', aoEnviar: id => chamadas.push(id) }, [], true)
  assert.deepEqual(z.avisos, [['Sem conexão.', true]]); assert.equal(z.btn.disabled, false); assert.equal(z.btn.textContent, 'Ler matrícula'); assert.deepEqual(chamadas, [])
})
