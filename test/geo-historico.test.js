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
import { filtrarVizinhanca } from '../scripts/geo-grade.mjs'

const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const CAMPOS = ['agro2008', 'lavoura2008', 'nativa2008', 'mataConv2008', 'nativaConv2008', 'mataConv2020', 'nativaConv2020', 'nativaPastagem2008', 'total']

test('histórico: filtro de vizinhança tira faixa de 1 pixel, pixel solto e cantos; mantém a área aberta', () => {
  const W = 12, H = 10, R = new Uint8Array(W * H)
  for (let c = 1; c < 11; c++) R[W + c] = 1                                  // faixa de 1 pixel (ruído de borda)
  for (let r = 4; r < 8; r++) for (let c = 2; c < 6; c++) R[r * W + c] = 1   // área aberta de 4 × 4
  R[5 * W + 9] = 1                                                            // pixel solto
  const marcado = new Uint8Array(256); marcado[1] = 1
  assert.equal(filtrarVizinhanca(R, { W, H }, marcado, 4, 0), 15)             // 10 da faixa + 1 solto + 4 cantos
  assert.equal(R.reduce((s, v) => s + v, 0), 12)
  assert.equal(R[5 * W + 3], 1); assert.equal(R[4 * W + 2], 0)
})

async function montar(linhas, anos) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-hist-'))
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-03', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 2, sigef: 0 } }),
    `${JSON.stringify({ id: 'CAR:VELHA', f: 'CAR', car: 'RS-4318903-V', a: 100, mun: '4318903', c: [-54.95, -28.45], b: [-55, -28.5, -54.9, -28.4] })}\t${JSON.stringify(q(-55, -28.5, 0.1))}`,
    `${JSON.stringify({ id: 'CAR:NOVA', f: 'CAR', car: 'RS-4318903-N', a: 50, mun: '4318903', c: [-54.85, -28.45], b: [-54.9, -28.5, -54.8, -28.4] })}\t${JSON.stringify(q(-54.9, -28.5, 0.1))}`
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'mapbiomas-historico.tsv.gz'), zlib.gzipSync([
    JSON.stringify({ fonte: 'MapBiomas teste', anos, campos: CAMPOS, municipios: { 4318903: [90, 78, 50, 4, 12.5, anos.corte ? 3 : null, anos.corte ? 6 : null, 3, 140] } }), ...linhas
  ].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  return { geo, chamar }
}

test('histórico do MapBiomas: cartão, detalhe, filtros e ranking da IA e ficha do município (só 2008)', async () => {
  // VELHA: 80% já era agro em 2008, 0,5 ha aberto; NOVA: 40 ha de pixels para 50 ha declarados (fator 1,25), mata e abertura acima do limite
  const { geo, chamar } = await montar(['CAR:VELHA\t80,70,20,0,0.5,,,1,100', 'CAR:NOVA\t10,8,30,4,12,,,2,40'], { base: 2008, corte: null, atual: 2025 })
  const card = async id => JSON.parse((await chamar(`/api/geo/imoveis/${encodeURIComponent(id)}`)).raw).features[0].properties.historico
  assert.deepEqual(await card('CAR:VELHA'), { agro2008Pct: 80, abertura2008Ha: 0.5, mataConvertida2008Ha: 0, alerta: false })
  assert.deepEqual(await card('CAR:NOVA'), { agro2008Pct: 25, abertura2008Ha: 15, mataConvertida2008Ha: 5, alerta: true })
  const d = (await chamar('/api/geo/imoveis/CAR%3ANOVA/detalhe')).body
  assert.equal(d.historico.nativaParaPastagem2008Ha, 2.5); assert.equal(d.historico.anos.corte, null); assert.equal('mataConvertida2020Ha' in d.historico, false)
  assert.deepEqual(d.historico.alerta, { mata2008: true, abertura2008: true }); assert.equal(d.fontes.historico, 'MapBiomas teste')
  const c = geo.consultas, ids = async f => (await c.filtrarImoveis(f)).itens.map(i => i.id)
  assert.deepEqual(await ids({ consolidado_2008_min_pct: 50 }), ['CAR:VELHA'])
  assert.deepEqual(await ids({ com_alerta_historico: true }), ['CAR:NOVA'])
  assert.deepEqual(await ids({ com_alerta_historico: false }), ['CAR:VELHA'])
  assert.deepEqual(await ids({ abertura_pos2008_max_ha: 1 }), ['CAR:VELHA'])
  assert.deepEqual(await ids({ abertura_pos2008_min_ha: 10 }), ['CAR:NOVA'])
  assert.deepEqual(await ids({ ordenar: 'abertura' }), ['CAR:NOVA', 'CAR:VELHA'])
  const item = (await c.filtrarImoveis({})).itens.find(i => i.id === 'CAR:NOVA')
  assert.equal(item.historicoMapBiomas.mataConvertidaDepoisDe2008Ha, 5); assert.match(item.historicoMapBiomas.alerta, /autorização de supressão/)
  assert.equal('nativaAbertaDepoisDe2020Ha' in item.historicoMapBiomas, false)
  assert.equal((await c.rankingMunicipios({ metrica: 'uso_agropecuario_2008_pct' })).itens[0].valor, 64.3)
  assert.equal((await c.rankingMunicipios({ metrica: 'abertura_nativa_pos2008_ha' })).itens[0].valor, 12.5)
  const f = await c.fichaCompleta({ municipio: 'Sao Luiz Gonzaga' })
  assert.equal(f.historicoMapBiomas.mataConvertidaDepoisDe2008Ha, 4); assert.match(f.historicoMapBiomas.depoisDe2020, /PRODES/)
  assert.equal((await c.imovel({ id: 'CAR:NOVA' })).historicoMapBiomas.nativaAbertaParaLavouraOuSilviculturaDepoisDe2008Ha, 15)
})

test('histórico do MapBiomas com o mapa de 2020: conversão depois da data de corte do EUDR', async () => {
  const { geo, chamar } = await montar(['CAR:VELHA\t80,70,20,0,0.5,0,0,1,100', 'CAR:NOVA\t10,8,30,4,12,3,6,2,40'], { base: 2008, corte: 2020, atual: 2025 })
  const h = (await chamar('/api/geo/imoveis/CAR%3ANOVA/detalhe')).body.historico
  assert.equal(h.anos.corte, 2020); assert.equal(h.mataConvertida2020Ha, 3.8); assert.equal(h.abertura2020Ha, 7.5)
  assert.deepEqual(h.alerta, { mata2008: true, abertura2008: true, mata2020: true, abertura2020: true })
  assert.equal((await geo.consultas.rankingMunicipios({ metrica: 'abertura_nativa_pos2020_ha' })).itens[0].valor, 6)
  const p = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AVELHA')).raw).features[0].properties.historico
  assert.deepEqual(p, { agro2008Pct: 80, abertura2008Ha: 0.5, mataConvertida2008Ha: 0, abertura2020Ha: 0, mataConvertida2020Ha: 0, alerta: false })
})
