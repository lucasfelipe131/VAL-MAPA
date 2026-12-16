import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { contarMatriculas } from '../server/geo-memorial-car.js'

// A gaveta (public/geo-divisao.js) roda num contexto com o mínimo do navegador. Ela não exporta nada: as funções e o
// estado (D) ficam no escopo global do contexto, e o teste chama por ele.
function gaveta() {
  const ctx = vm.createContext({ window: {}, document: { addEventListener() {}, getElementById: () => null }, addEventListener() {}, setTimeout, clearTimeout, console })
  vm.runInContext(`'use strict';${fs.readFileSync(new URL('../public/geo-divisao.js', import.meta.url), 'utf8')}`, ctx, { filename: 'geo-divisao.js' })
  return codigo => vm.runInContext(codigo, ctx)
}
const linha = (id, extra = {}) => ({ id, matriculas: [], cns: '', cartorio: '', areaHa: null, areaAlvoHa: null, leituraId: null, dentroDe: null, status: 'manual', ...extra })
const preparar = (g, pend) => g(`D.dados = { divisao: { pecas: [] }, leituras: [] }; D.conhecidas = new Set(); D.pendMudou = false; D.pend = ${JSON.stringify(pend)}`)
const pend = g => JSON.parse(g('JSON.stringify(D.pend)'))
const lida = (id, extra = {}) => ({ id, status: 'pronto', matricula: '6.919', cns: '09.961-4', cartorio: 'RI de Ijuí', areaHa: 30.5, temPerimetro: true, perimetroErro: '', lidaEm: '2026-12-15', ...extra })

test('[foco] atualizarLeituras: a certidão que fica pronta com a matrícula de outra linha junta as duas, como encaixarLeitura', () => {
  const g = gaveta()
  // a 6919 digitada à mão (com a área neste CAR e a parcela a separar) e a certidão dela ainda em leitura
  preparar(g, [linha('n1', { matriculas: ['6919'], areaHa: 30, areaAlvoHa: 25, dentroDe: 'sigef:p1' }), linha('l-abc', { leituraId: 'abc', status: 'lendo' })])
  g(`atualizarLeituras(${JSON.stringify([lida('abc')])})`)
  const ps = pend(g)
  assert.equal(ps.length, 1, JSON.stringify(ps))
  const { id, leituraId, status, matriculas, cns, cartorio, areaHa, areaAlvoHa, dentroDe } = ps[0]
  assert.deepEqual({ id, leituraId, status, matriculas, cns, cartorio, areaHa, areaAlvoHa, dentroDe }, { id: 'n1', leituraId: 'abc', status: 'pronto', matriculas: ['6.919'], cns: '09.961-4', cartorio: 'RI de Ijuí', areaHa: 30.5, areaAlvoHa: 25, dentroDe: 'sigef:p1' })
  assert.equal(g('D.pendMudou'), true)
  // o mesmo resultado que encaixarLeitura daria com a leitura completa
  const h = gaveta()
  preparar(h, [linha('n1', { matriculas: ['6919'], areaHa: 30, areaAlvoHa: 25, dentroDe: 'sigef:p1' }), linha('l-abc', { leituraId: 'abc', status: 'lendo' })])
  h(`encaixarLeitura({ id: 'abc', status: 'pronto', createdAt: '2026-12-15', laudo: { imovel: { matricula: '6.919', cns: '09.961-4', cartorio: 'RI de Ijuí', areaHa: 30.5 } } })`)
  assert.deepEqual(pend(h), ps)
})

test('atualizarLeituras: sem outra linha igual, a linha da leitura fica pronta no lugar; outro cartório e falha não juntam', () => {
  const g = gaveta()
  preparar(g, [linha('n1', { matriculas: ['6919'], cns: '11.111-1' }), linha('l-abc', { leituraId: 'abc', status: 'lendo', areaAlvoHa: 12 }), linha('l-def', { leituraId: 'def', status: 'lendo' })])
  g(`atualizarLeituras(${JSON.stringify([lida('abc'), lida('def', { status: 'erro', matricula: '' })])})`)
  const ps = pend(g)
  assert.deepEqual(ps.map(p => [p.id, p.status, p.leituraId]), [['n1', 'manual', null], ['l-abc', 'pronto', 'abc'], ['l-def', 'erro', 'def']], 'CNS de outro cartório: outra matrícula')
  assert.equal(ps[1].areaAlvoHa, 12); assert.deepEqual(ps[1].matriculas, ['6.919'])
  // ainda lendo: nada muda
  const h = gaveta()
  preparar(h, [linha('l-abc', { leituraId: 'abc', status: 'lendo' })])
  h(`atualizarLeituras(${JSON.stringify([lida('abc', { status: 'lendo' })])})`)
  assert.equal(pend(h)[0].status, 'lendo'); assert.equal(h('D.pendMudou'), false)
})

test('contarMatriculas: a gaveta e a capa dos memoriais contam igual', () => {
  const g = gaveta()
  for (const pecas of [[], [{ matriculas: ['1235'] }, { matriculas: [] }, { matriculas: ['1.234', '1236'] }], [{ matriculas: ['01.235'] }, { matriculas: ['1235'] }, {}, { matriculas: ['', 'x'] }]]) {
    assert.equal(g(`contarMatriculas(${JSON.stringify({ pecas })})`), contarMatriculas(pecas), JSON.stringify(pecas))
  }
})
