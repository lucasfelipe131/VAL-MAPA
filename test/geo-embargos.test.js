import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { baixarEmbargos, juntarEmbargos, chaveTad, CAMPOS_EMBARGO } from '../server/geo-embargos.js'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { domainError } from '../server/rules.js'

// anel no sentido do ArcGIS (horário = externo)
const anelHorario = (x, y, d) => [[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]
const feicao = (num, x, y, d, extra = {}) => ({ attributes: { num_tad: num, serie_tad: '', dat_embargo: Date.UTC(2026, 10, 17), qtd_area_embargada: 50, des_tipo_bioma: 'Pampa', tipo_area: 'Desmatamento', dat_ult_alteracao: Date.UTC(2026, 10, 20), cod_municipio: 4318903, ...extra }, geometry: { rings: [anelHorario(x, y, d)] } })
const respostaJson = j => ({ ok: true, json: async () => j })

test('embargos ao vivo: consulta sem dados pessoais, polígono ou ponto, páginas e regras de junção', async () => {
  assert.ok(!CAMPOS_EMBARGO.some(c => /cpf|cnpj|nome/.test(c)), 'nunca pede nome nem CPF/CNPJ')
  const pedidos = []
  const fetchFalso = async (url, op) => {
    const corpo = new URLSearchParams(op.body); pedidos.push(corpo)
    if (corpo.get('resultOffset') === '0') return respostaJson({ exceededTransferLimit: true, features: [feicao('AAA111', -54.3, -28.4, 0.02), { attributes: { num_tad: 'PONTO1', num_latitude_tad: -28.39, num_longitude_tad: -54.29, qtd_area_embargada: 3 }, geometry: null }, { attributes: { num_tad: 'SEMLOCAL' }, geometry: null }] })
    return respostaJson({ features: [feicao('BBB222', -54.25, -28.4, 0.01)] })
  }
  const l = await baixarEmbargos(fetchFalso)
  assert.deepEqual(l.map(e => e.numero), ['AAA111', 'PONTO1', 'BBB222']); assert.equal(l.semLocal, 1)
  assert.equal(l[0].g.type, 'Polygon'); assert.deepEqual(l[1].p, [-54.29, -28.39]); assert.equal(l[0].data, '2026-11-17')
  assert.equal(pedidos.length, 2); assert.equal(pedidos[0].get('where'), "uf='RS'"); assert.doesNotMatch(pedidos[0].get('outFields'), /cpf|nome/)
  // junção: ativo hoje substitui; ativo na base e fora da lista vira "fora da lista"; desembargado e ICMBio ficam
  const base = [['IBAMA', 'AAA111-E', '2025-01-01', 2, 'Lavrado', ''], ['IBAMA', '999', '2019-01-01', 1, 'Lavrado', ''], ['IBAMA', '777', '2018-01-01', 1, 'Lavrado', 'Sim'], ['ICMBio', '55', '', 3, '', '']]
  const hoje = [['IBAMA', 'AAA111', '2026-11-17', 2.4, 'ativo', ''], ['IBAMA', 'NOVO9', '2026-11-30', 1.1, 'ativo', '']]
  const j = juntarEmbargos(base, hoje, { ativos: new Set(['AAA111', 'NOVO9']), data: '2026-12-07' })
  assert.deepEqual(j.map(e => [e[1], e[4], e[5]]), [
    ['999', 'fora da lista ativa do IBAMA em 07/12/2026', 'Sim'], ['777', 'Lavrado', 'Sim'], ['55', '', ''],
    ['AAA111', 'ativo na lista do IBAMA de 07/12/2026', ''], ['NOVO9', 'ativo na lista do IBAMA de 07/12/2026', '']])
  assert.equal(chaveTad('731634-E'), '731634')
})

test('embargos ao vivo no motor: triagem, panorama e EUDR mudam depois da consulta do dia', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-emb-'))
  const q = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] })
  const im = (o, x, y, d) => `${JSON.stringify({ mun: '4318903', f: 'CAR', a: 400, st: 'Ativo', dc: '2020-01-01', c: [x + d / 2, y + d / 2], b: [x, y, x + d, y + d], ...o })}\t${q(x, y, d)}`
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-11-17', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 3, sigef: 0 } }),
    im({ id: 'CAR:A', car: 'RS-A', sa: { em: [['IBAMA', '111-E', '2020-01-01', 5, 'Lavrado', '']] } }, -54.3, -28.4, 0.02),    // continua embargado
    im({ id: 'CAR:B', car: 'RS-B' }, -54.25, -28.4, 0.02),                                                                       // embargo novo
    im({ id: 'CAR:C', car: 'RS-C', sa: { em: [['IBAMA', '222', '2019-01-01', 3, 'Lavrado', '']] } }, -54.2, -28.4, 0.02)          // saiu da lista
  ].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  let chamadas = 0
  const fetchImpl = async (url, op) => {
    chamadas++
    assert.match(url, /pamgia\.ibama\.gov\.br/); assert.doesNotMatch(new URLSearchParams(op.body).get('outFields'), /cpf|nome/)
    return respostaJson({ features: [feicao('111', -54.295, -28.395, 0.01), feicao('333', -54.245, -28.395, 0.005)] })
  }
  const geo = createGeoIntel({ dataDir: dir, store, domainError, fetchImpl })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  const nivel = async id => JSON.parse((await chamar(`/api/geo/imoveis/${encodeURIComponent(id)}`)).raw).features[0].properties.socioambiental?.nivel || 'ok'
  assert.deepEqual([await nivel('CAR:A'), await nivel('CAR:B'), await nivel('CAR:C')], ['critico', 'ok', 'critico'], 'antes: o que veio na base')
  assert.equal((await chamar('/api/geo/panorama')).body.itens[0].criticos, 2)
  const st = await geo.atualizarEmbargos()
  assert.equal(chamadas, 1); assert.equal(st.estado, 'ok'); assert.equal(st.imoveisAtingidos, 2); assert.equal(st.novosNaBase, 1); assert.equal(st.sairamDaLista, 1); assert.equal(st.imoveisQueMudaramDeNivel, 2)
  assert.deepEqual([await nivel('CAR:A'), await nivel('CAR:B'), await nivel('CAR:C')], ['critico', 'critico', 'atencao'], 'depois: novo entra, o que saiu da lista vira atenção')
  const b = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AB')).raw).features[0].properties
  assert.match(b.socioambiental.motivos[0].texto, /^Embargo IBAMA nº 333 de 17\/11\/2026 \(ativo na lista do IBAMA de \d{2}\/\d{2}\/\d{4}\) sobre [\d,]+ ha do imóvel$/)
  const c = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AC')).raw).features[0].properties
  assert.match(c.socioambiental.motivos[0].texto, /fora da lista ativa do IBAMA em .*provável desembargo/)
  assert.equal((await chamar('/api/geo/panorama')).body.itens[0].criticos, 2, 'panorama refeito: A e B')
  assert.equal((await chamar('/api/geo/status')).body.embargosAoVivo.estado, 'ok')
  // EUDR: o embargo que saiu da lista pede conferência (termo de desembargo), não bloqueia
  const eu = (await chamar('/api/geo/eudr?ids=CAR:C')).body
  assert.match(eu.areas[0].criterios[1].itens.map(i => `${i.status}:${i.texto}`).join(' | '), /conferir:Embargo IBAMA nº 222 .*fora da lista ativa/)
  assert.ok(eu.fontes.embargos?.consultadoEm)
  // segunda consulta com a camada vazia: o novo sai, o da base também (fora da lista)
  const geo2Fetch = async () => respostaJson({ features: [] })
  const geo2 = createGeoIntel({ dataDir: dir, store, domainError, fetchImpl: geo2Fetch })
  const s2 = await geo2.atualizarEmbargos(); assert.equal(s2.imoveisAtingidos, 0); assert.equal(s2.sairamDaLista, 2)
  // falha na consulta: fica o que havia, com o erro no estado
  const geo3 = createGeoIntel({ dataDir: dir, store, domainError, fetchImpl: async () => ({ ok: false, status: 503 }) })
  const s3 = await geo3.atualizarEmbargos(); assert.equal(s3.estado, 'erro'); assert.match(s3.erro, /503/)
})
