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
import { CLASSES_MB, LUT_MB, resumoCobertura, createRasterMB, usoMapBiomas } from '../server/geo-mapbiomas.js'

const id = k => CLASSES_MB.findIndex(c => c.id === k) + 1
// imóvel de ~111 ha em Santo Ângelo
const IMOVEL = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.27, -28.30], [-54.26, -28.30], [-54.26, -28.31], [-54.27, -28.31]]] }
// raster de teste em um bloco de 512 × 512 (30 m): oeste de -54.265 = mata; leste = soja, e arroz ao sul de -28.307
const X0 = -54.28, Y0 = -28.29, D = 0.00026949458523585647
function rasterTeste(dir) {
  const T = 512, t = Buffer.alloc(T * T)
  for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) {
    const lng = X0 + (c + 0.5) * D, lat = Y0 - (r + 0.5) * D
    t[r * T + c] = lng < -54.265 ? id('mata') : lat < -28.307 ? id('arroz') : id('soja')
  }
  const z = zlib.deflateRawSync(t)
  fs.writeFileSync(path.join(dir, 'mapbiomas-rs-1.bin'), z)
  fs.writeFileSync(path.join(dir, 'mapbiomas-rs.json'), JSON.stringify({ fonte: 'MapBiomas, Coleção 11, cobertura e uso da terra 2025 (30 m)', ano: 2025, colecao: '11', largura: T, altura: T, x0: X0, y0: Y0, dx: D, dy: D, bloco: T, colunas: 1, linhas: 1, classes: CLASSES_MB.map(c => c.id), arquivos: ['mapbiomas-rs-1.bin'], blocos: [[0, 0, z.length]] }))
}

test('MapBiomas: códigos da legenda viram as classes do Geomap; resumo por grupo', () => {
  assert.equal(LUT_MB[3], id('mata')); assert.equal(LUT_MB[49], id('mata'))
  assert.equal(LUT_MB[12], id('campo')); assert.equal(LUT_MB[39], id('soja')); assert.equal(LUT_MB[40], id('arroz'))
  assert.equal(LUT_MB[41], id('temporaria')); assert.equal(LUT_MB[15], id('pastagem')); assert.equal(LUT_MB[9], id('silvicultura'))
  assert.equal(LUT_MB[21], id('mosaico')); assert.equal(LUT_MB[33], id('agua')); assert.equal(LUT_MB[0], 0)
  const ha = new Array(12).fill(0); ha[0] = 30; ha[2] = 50; ha[3] = 20
  const r = resumoCobertura(ha)
  assert.equal(r.totalHa, 100); assert.equal(r.grupos.mata, 30); assert.equal(r.grupos.lavoura, 70)
  assert.deepEqual(r.classes.map(c => c.id), ['soja', 'mata', 'arroz']); assert.equal(r.classes[0].pct, 50)
  assert.equal(resumoCobertura(new Array(12).fill(0)), null)
})

test('MapBiomas: recorte do imóvel no raster separa mata, soja e arroz', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-mb-'))
  rasterTeste(dir)
  const raster = createRasterMB(dir)
  assert.equal(raster.disponivel(), true); assert.equal(raster.info().ano, 2025)
  const u = usoMapBiomas(IMOVEL, raster, { areaHa: 108 })
  const ha = Object.fromEntries(u.classes.map(c => [c.id, c.areaHa]))
  assert.deepEqual(Object.keys(ha).sort(), ['arroz', 'mata', 'soja'])
  const tot = ha.mata + ha.soja + ha.arroz
  assert.ok(Math.abs(tot - 108) < 0.1, `soma = área do imóvel (${tot})`)
  assert.ok(Math.abs(ha.mata / tot - 0.5) < 0.04, `metade oeste é mata (${ha.mata})`)
  assert.ok(Math.abs(ha.arroz / ha.soja - 0.3 / 0.7) < 0.06, `leste: 30% arroz (sul de -28.307), 70% soja (${ha.arroz} / ${ha.soja})`)
  // os polígonos ficam dentro do imóvel
  for (const c of u.classes) for (const p of c.geom.coordinates) for (const [lng, lat] of p[0]) assert.ok(lng >= -54.2705 && lng <= -54.2595 && lat >= -28.3105 && lat <= -28.2995)
  assert.equal(createRasterMB(path.join(dir, 'nada')).disponivel(), false)
})

test('MapBiomas na base: cartão, detalhe, filtros da IA, ranking e arquivos do Google Earth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-mb-'))
  rasterTeste(dir)
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-03', regiao: 'Teste', fontes: ['t'], municipios: { 4317509: 'Santo Ângelo' }, mercado: {}, contagem: { car: 2, sigef: 0 } }),
    `${JSON.stringify({ id: 'CAR:A', f: 'CAR', car: 'RS-4317509-A', a: 108, nome: 'Fazenda Teste', mun: '4317509', c: [-54.265, -28.305], b: [-54.27, -28.31, -54.26, -28.30] })}\t${JSON.stringify(IMOVEL)}`,
    `${JSON.stringify({ id: 'CAR:B', f: 'CAR', car: 'RS-4317509-B', a: 50, mun: '4317509', nome: 'Vizinho', c: [-54.255, -28.305], b: [-54.26, -28.31, -54.25, -28.30] })}\t${JSON.stringify({ type: 'Polygon', coordinates: [[[-54.26, -28.31], [-54.26, -28.30], [-54.25, -28.30], [-54.25, -28.31], [-54.26, -28.31]]] })}`
  ].join('\n')))
  const v = (o = {}) => CLASSES_MB.map(c => o[c.id] || 0)
  // CAR:B com 49 ha de pixels para 50 ha de área: os hectares saem ajustados à área oficial
  fs.writeFileSync(path.join(dir, 'mapbiomas-imoveis.tsv.gz'), zlib.gzipSync([
    JSON.stringify({ fonte: 'MapBiomas, Coleção 11, cobertura e uso da terra 2025 (30 m)', ano: 2025, colecao: '11', classes: CLASSES_MB.map(c => c.id), municipios: { 4317509: v({ mata: 20000, soja: 60000, campo: 5000 }) } }),
    `CAR:A\t${v({ mata: 54, soja: 16, arroz: 38 }).join(',')}`, `CAR:B\t${v({ soja: 44.1, pastagem: 4.9 }).join(',')}`, `CAR:NAO-EXISTE\t${v({ mata: 1 }).join(',')}`
  ].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  let pedidos = 0
  const geo = createGeoIntel({ dataDir: dir, store, domainError, fetchImpl: async () => { pedidos++; return { ok: true, json: async () => ({ features: [] }) } } })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  // detalhe do imóvel: cobertura com grupos e classes
  const d = await chamar('/api/geo/imoveis/CAR%3AA/detalhe')
  assert.equal(d.body.cobertura.grupos.mata, 54); assert.equal(d.body.cobertura.grupos.lavoura, 54); assert.equal(d.body.cobertura.ano, 2025)
  assert.match(d.body.fontes.cobertura, /MapBiomas/)
  // filtros da IA
  const c = geo.consultas
  assert.deepEqual((await c.filtrarImoveis({ mata_min_ha: 10 })).itens.map(i => i.id), ['CAR:A'])
  assert.deepEqual((await c.filtrarImoveis({ mata_max_pct: 5 })).itens.map(i => i.id), ['CAR:B'])
  assert.deepEqual((await c.filtrarImoveis({ cultura_mapeada: 'arroz', cultura_min_ha: 10 })).itens.map(i => i.id), ['CAR:A'])
  assert.deepEqual((await c.filtrarImoveis({ ordenar: 'lavoura_mapeada' })).itens.map(i => i.id), ['CAR:A', 'CAR:B'])
  const todos = await c.filtrarImoveis({})
  assert.equal(todos.soma.mataNativaMapBiomasHa, 54); assert.equal(todos.soma.lavouraMapBiomasHa, 99)
  assert.equal(todos.itens.find(i => i.id === 'CAR:A').coberturaMapBiomas.arrozHa, 38)
  assert.equal(todos.itens.find(i => i.id === 'CAR:B').coberturaMapBiomas.sojaHa, 45, 'ajustado à área do imóvel (44,1 × 50 / 49)')
  const fc = await chamar('/api/geo/imoveis/CAR%3AB')
  assert.deepEqual(JSON.parse(fc.raw ?? JSON.stringify(fc.body)).features[0].properties.cobertura, { ano: 2025, lavoura: 45, pastagem: 5, soja: 45 })
  const f = await c.fichaCompleta({ municipio: 'Santo Angelo' })
  assert.equal(f.coberturaMapBiomas.grupos.lavoura, 60000)
  const rk = await c.rankingMunicipios({ metrica: 'mata_nativa_pct' })
  assert.equal(rk.itens[0].valor, 23.5)
  // exportação: MapBiomas por padrão (sem consultar o INPE), com pastas por grupo no KML e resumo no memorial
  const r = await chamar('/api/geo/exportar/CAR%3AA?formato=resumo')
  assert.equal(r.body.uso.titulo, 'MapBiomas 2025'); assert.deepEqual(r.body.uso.grupos.map(g => g.id).sort(), ['lavoura', 'mata'])
  assert.equal(pedidos, 0)
  const k = (await chamar('/api/geo/exportar/CAR%3AA?formato=kml')).raw
  assert.match(k, /<Folder><name>Uso do solo \(MapBiomas 2025\)<\/name>/); assert.match(k, /<Folder><name>Lavoura · /); assert.match(k, /<name>Arroz · /); assert.match(k, /<name>Mata nativa \(floresta\) · /)
  assert.match((await chamar('/api/geo/exportar/CAR%3AA?formato=txt')).raw, /USO DA TERRA \(MapBiomas 2025\)\r\n(Mata nativa|Lavoura) [\d.,]+ ha/)
  assert.match((await chamar('/api/geo/exportar/CAR%3AA?formato=txt&estilo=tecnico')).raw, /Resumo: (Mata nativa|Lavoura) [\d.,]+ ha/)
  const shp = (await chamar('/api/geo/exportar/CAR%3AA?formato=shp')).raw
  assert.equal(shp.readUInt32LE(0), 0x04034b50)
  // pedido explícito do PRODES do INPE
  const inpe = await chamar('/api/geo/exportar/CAR%3AA?formato=resumo&uso=inpe')
  assert.ok(pedidos > 0); assert.notEqual(inpe.body.uso?.titulo, 'MapBiomas 2025')
})
