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
import { contarNaGrade, pintar, haPorLinha } from '../scripts/geo-grade.mjs'

const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })

test('grade: pinta um polígono e conta as classes pelo centro do pixel', () => {
  const G = { W: 100, H: 100, x0: -55, y0: -28, dx: 0.001, dy: 0.001 }
  const R = new Uint8Array(G.W * G.H)
  pintar(R, G, [[[-55, -28.05], [-54.9, -28.05], [-54.9, -28], [-55, -28], [-55, -28.05]]], 3)   // metade de cima vira classe 3
  const soma = contarNaGrade(R, G, q(-55, -28.1, 0.1), 4, () => 1)   // conta pixels (peso 1)
  assert.equal(soma[3], 5000); assert.equal(soma[0], 5000)
  const ha = haPorLinha(G); assert.ok(Math.abs(ha[0] - 0.098 * 0.1106 * 100) < 0.2, `${ha[0]}`)   // ~98 m × 111 m
})

test('relevo e solos por imóvel: cartão, detalhe, filtros e ranking da IA, ficha e aba Relevo do município', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-terreno-'))
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-03', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 2, sigef: 0 } }),
    `${JSON.stringify({ id: 'CAR:PLANO', f: 'CAR', car: 'RS-4318903-P', a: 100, mun: '4318903', c: [-54.95, -28.45], b: [-55, -28.5, -54.9, -28.4] })}\t${JSON.stringify(q(-55, -28.5, 0.1))}`,
    `${JSON.stringify({ id: 'CAR:SERRA', f: 'CAR', car: 'RS-4318903-S', a: 50, mun: '4318903', c: [-54.85, -28.45], b: [-54.9, -28.5, -54.8, -28.4] })}\t${JSON.stringify(q(-54.9, -28.5, 0.1))}`
  ].join('\n')))
  // relevo: ha por faixa (0–3, 3–8, 8–12, 12–20, 20–45, 45+), altitude média, mínima, máxima e declividade média
  fs.writeFileSync(path.join(dir, 'relevo-imoveis.tsv.gz'), zlib.gzipSync([
    JSON.stringify({ fonte: 'Copernicus DEM GLO-30 (ESA)', municipios: { 4318903: [500, 300, 100, 60, 30, 10, 210, 99, 322, 6.6] } }),
    'CAR:PLANO\t40,50,8,2,0,0,200,180,230,4.1', 'CAR:SERRA\t2,8,5,10,20,5,420,300,610,21.5'
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'solos-imoveis.tsv.gz'), zlib.gzipSync([
    JSON.stringify({ fonte: 'IBGE, mapa de solos 1:250.000', legendas: [
      { cod: 'LVdf', nome: 'Latossolo Vermelho Distroférrico', ordem: 'LATOSSOLO', subordem: 'VERMELHO', textura: 'muito argilosa', relevo: 'suave ondulado', pedregosa: false, rochosa: false },
      { cod: 'RLe', nome: 'Neossolo Litólico Eutrófico', ordem: 'NEOSSOLO', subordem: 'LITÓLICO', textura: 'média', relevo: 'forte ondulado', pedregosa: true, rochosa: true }],
    municipios: { 4318903: [[1, 90000], [2, 10000]] } }),
    'CAR:PLANO\t1:95,2:5', 'CAR:SERRA\t2:40,1:8'
  ].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  // cartão (propriedades do imóvel no mapa)
  const p = JSON.parse((await chamar('/api/geo/imoveis/CAR%3APLANO')).raw).features[0].properties
  assert.deepEqual(p.relevo, { mecanizavelPct: 98, declividadeMedia: 4.1, altitudeMin: 180, altitudeMax: 230 })
  assert.equal(p.solo.nome, 'Latossolo Vermelho Distroférrico'); assert.equal(p.solo.pct, 95); assert.deepEqual(p.solo.outros, ['Neossolo Litólico Eutrófico 5%'])
  // detalhe: hectares ajustados à área do imóvel (50 ha de pixels → 50 ha; 100 → 100)
  const d = (await chamar('/api/geo/imoveis/CAR%3ASERRA/detalhe')).body
  assert.equal(d.relevo.mecanizavelHa, 15); assert.equal(d.relevo.classes[4].ha, 20); assert.equal(d.solos[0].ordem, 'Neossolo'); assert.equal(d.solos[0].ha, 41.7)
  // filtros e ranking da IA
  const c = geo.consultas
  assert.deepEqual((await c.filtrarImoveis({ mecanizavel_min_pct: 80 })).itens.map(i => i.id), ['CAR:PLANO'])
  assert.deepEqual((await c.filtrarImoveis({ declividade_media_max: 10 })).itens.map(i => i.id), ['CAR:PLANO'])
  assert.deepEqual((await c.filtrarImoveis({ solo: 'neossolo' })).itens.map(i => i.id), ['CAR:SERRA'])
  assert.deepEqual((await c.filtrarImoveis({ solo: 'LVdf' })).itens.map(i => i.id), ['CAR:PLANO'])
  assert.deepEqual((await c.filtrarImoveis({ ordenar: 'mecanizavel' })).itens.map(i => i.id), ['CAR:PLANO', 'CAR:SERRA'])
  const item = (await c.filtrarImoveis({})).itens.find(i => i.id === 'CAR:SERRA')
  assert.equal(item.relevo.mecanizavelAte12Pct, 30); assert.match(item.soloPrincipal, /^RLe Neossolo Litólico Eutrófico \(83%\)$/)
  assert.equal((await c.rankingMunicipios({ metrica: 'mecanizavel_pct' })).itens[0].valor, 90)
  assert.equal((await c.rankingMunicipios({ metrica: 'latossolo_pct' })).itens[0].valor, 90)
  const f = await c.fichaCompleta({ municipio: 'Sao Luiz Gonzaga' })
  assert.equal(f.relevo.mecanizavelAte12Pct, 90); assert.equal(f.solos[0].solo, 'LVdf Latossolo Vermelho Distroférrico')
  // aba Relevo da ficha: cálculo completo, sem consulta externa, nas classes da Embrapa
  const rv = (await chamar('/api/geo/municipio/4318903/relevo')).body
  assert.equal(rv.completo, true); assert.deepEqual(rv.altitude, { min: 99, media: 210, max: 322 })
  assert.deepEqual(rv.declividade.classes.map(x => [x.classe, x.pct]), [['plano', 50], ['suave', 30], ['ondulado', 16], ['forte', 3], ['montanhoso', 1]])
  assert.equal(rv.declividade.mecanizavelPct, 90)
})
