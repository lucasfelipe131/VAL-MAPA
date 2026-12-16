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
import { CLASSES_MB, LUT_MB, resumoCobertura, createRasterMB, usoMapBiomas, LAVOURA_MB, AGRICULTAVEL_MB, mascaraPerimetro, resumoAgricola, talhoesAgricultaveis } from '../server/geo-mapbiomas.js'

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

// grade de 30 m (pixel de ~0,08 ha) cobrindo o perímetro todo; celulas(c, r) devolve o id da classe de cada pixel
const D30 = 0.00026949458523585647
function gradeFalsa(celulas, { x0 = -54.27, y0 = -28.30, cols = 10, rows = 10 } = {}) {
  const px = new Uint8Array(cols * rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) px[r * cols + c] = id(celulas(c, r))
  const raster = { janela: () => ({ px, cols, rows, x0, y0, dx: D30, dy: D30 }) }
  const geom = { type: 'Polygon', coordinates: [[[x0, y0], [x0, y0 - rows * D30], [x0 + cols * D30, y0 - rows * D30], [x0 + cols * D30, y0], [x0, y0]]] }
  return { raster, geom, x0, y0 }
}
const dentroDoBloco = (centro, { x0, y0 }, c0, c1, r0, r1) => centro[0] > x0 + c0 * D30 && centro[0] < x0 + (c1 + 1) * D30 && centro[1] < y0 - r0 * D30 && centro[1] > y0 - (r1 + 1) * D30

test('MapBiomas: agricultável e lavoura seguem as classes combinadas', () => {
  assert.deepEqual([...AGRICULTAVEL_MB].sort(), ['arroz', 'mosaico', 'pastagem', 'perene', 'soja', 'temporaria'])
  assert.deepEqual([...LAVOURA_MB].sort(), ['arroz', 'perene', 'soja', 'temporaria'])
})

test('MapBiomas: resumo agrícola soma pastagem e mosaico no agricultável e não na lavoura', () => {
  const r = resumoAgricola([
    { id: 'soja', areaHa: 10 }, { id: 'arroz', areaHa: 5 }, { id: 'pastagem', areaHa: 4 }, { id: 'mosaico', areaHa: 2 },
    { id: 'mata', areaHa: 7 }, { id: 'campo', areaHa: 3 }, { id: 'agua', areaHa: 1 }, { id: 'silvicultura', areaHa: 6 }, { id: 'urbano', areaHa: 0.5 }, { id: 'outras', areaHa: 0.25 }
  ])
  assert.deepEqual(r, { lavouraHa: 15, agricultavelHa: 21, mataHa: 7, campoHa: 3, aguaHa: 1, silviculturaHa: 6, outrosHa: 0.75 })
  assert.deepEqual(resumoAgricola([]), { lavouraHa: 0, agricultavelHa: 0, mataHa: 0, campoHa: 0, aguaHa: 0, silviculturaHa: 0, outrosHa: 0 })
})

test('MapBiomas: máscara do perímetro marca só os pixels dentro, com furo', () => {
  const g = gradeFalsa(() => 'soja')
  const j = g.raster.janela()
  const m = mascaraPerimetro(g.geom, j)
  assert.equal(m.length, 100); assert.equal(m.reduce((s, v) => s + v, 0), 100)
  const furo = { type: 'Polygon', coordinates: [g.geom.coordinates[0], [[g.x0 + 3 * D30, g.y0 - 3 * D30], [g.x0 + 6 * D30, g.y0 - 3 * D30], [g.x0 + 6 * D30, g.y0 - 6 * D30], [g.x0 + 3 * D30, g.y0 - 6 * D30], [g.x0 + 3 * D30, g.y0 - 3 * D30]]] }
  assert.equal(mascaraPerimetro(furo, j).reduce((s, v) => s + v, 0), 91)
})

test('MapBiomas: talhões = blocos de agricultável com 4 vizinhos, o maior primeiro, centro dentro do bloco', () => {
  // soja nas colunas 0-2 (30 px, ~2,4 ha) e 6-9 (40 px, ~3,1 ha), mata no meio
  const g = gradeFalsa((c) => (c <= 2 || c >= 6 ? 'soja' : 'mata'))
  const t = talhoesAgricultaveis(g.geom, g.raster)
  assert.equal(t.length, 2)
  assert.deepEqual(t.map(x => x.n), [1, 2])
  assert.ok(t[0].areaHa > t[1].areaHa)
  assert.ok(Math.abs(t[0].areaHa - 40 * 0.0809) < 0.05 * 40 * 0.0809, `área ${t[0].areaHa}`)
  assert.ok(dentroDoBloco(t[0].centro, g, 6, 9, 0, 9)); assert.ok(dentroDoBloco(t[1].centro, g, 0, 2, 0, 9))
  assert.equal(t[0].geom.type, 'MultiPolygon'); assert.equal(t[0].geom.coordinates.length, 1)
  assert.equal(t[0].geom.coordinates[0].length, 1) // um anel só: sem arestas internas nem furos
  assert.equal(t[0].geom.coordinates[0][0].length, 5) // retângulo emendado
  assert.equal(t[0].lavouraHa, t[0].areaHa)
})

test('MapBiomas: talhão abaixo de minHa some; pastagem conta no talhão mas não na lavoura', () => {
  // soja 1 pixel isolado (0,08 ha) no canto; pastagem 3 × 3 (0,73 ha) + soja 2 pixels vizinhos = bloco de 11 px
  const g = gradeFalsa((c, r) => (c === 0 && r === 0 ? 'soja' : c >= 4 && c <= 6 && r >= 4 && r <= 6 ? 'pastagem' : c === 7 && r === 4 ? 'soja' : c === 7 && r === 5 ? 'soja' : 'mata'))
  assert.equal(talhoesAgricultaveis(g.geom, g.raster).length, 0) // o pixel de soja (0,08 ha) e o bloco de 11 px (0,87 ha) estão abaixo de 1 ha
  const t2 = talhoesAgricultaveis(g.geom, g.raster, { minHa: 0.5 })
  assert.equal(t2.length, 1)
  assert.ok(Math.abs(t2[0].lavouraHa - 2 * t2[0].areaHa / 11) < 0.01) // só os 2 pixels de soja são lavoura
  assert.ok(t2[0].lavouraHa < t2[0].areaHa)
  // diagonal não une: dois pixels que só se tocam no canto são talhões separados
  const d = gradeFalsa((c, r) => ((c === 0 && r === 0) || (c === 1 && r === 1) ? 'soja' : 'mata'))
  assert.equal(talhoesAgricultaveis(d.geom, d.raster, { minHa: 0 }).length, 2)
})

test('MapBiomas: talhão em L tem centro dentro do bloco, e a área acompanha o ajuste de usoMapBiomas', () => {
  const g = gradeFalsa((c, r) => (c === 0 || r === 9 ? 'soja' : 'mata')) // L: coluna 0 + linha 9 (19 px)
  const t = talhoesAgricultaveis(g.geom, g.raster, { minHa: 0, areaHa: 50 })
  assert.equal(t.length, 1)
  const [lng, lat] = t[0].centro
  const noL = lng > g.x0 && lng < g.x0 + D30 && lat < g.y0 && lat > g.y0 - 10 * D30 || lng > g.x0 && lng < g.x0 + 10 * D30 && lat < g.y0 - 9 * D30 && lat > g.y0 - 10 * D30
  assert.ok(noL, `centro ${t[0].centro} fora do L`)
  // mesmo fator de usoMapBiomas: com areaHa 50, a soma de todas as classes é 50 e o L tem 19/100 do perímetro
  const uso = usoMapBiomas(g.geom, g.raster, { areaHa: 50 })
  const soja = uso.classes.find(c => c.id === 'soja').areaHa
  assert.ok(Math.abs(t[0].areaHa - soja) < 0.02, `${t[0].areaHa} x ${soja}`)
})

test('MapBiomas: classes escolhe o que vira talhão (lavoura sem pastagem, sem mínimo)', () => {
  const g = gradeFalsa((c, r) => (c < 5 ? 'pastagem' : c < 7 && r < 2 ? 'soja' : 'mata'))
  const todos = talhoesAgricultaveis(g.geom, g.raster)
  assert.equal(todos.length, 1); assert.ok(dentroDoBloco(todos[0].centro, g, 0, 6, 0, 9))
  const lav = talhoesAgricultaveis(g.geom, g.raster, { classes: LAVOURA_MB, minHa: 0 })
  assert.equal(lav.length, 1)
  assert.ok(dentroDoBloco(lav[0].centro, g, 5, 6, 0, 1))
  assert.ok(lav[0].areaHa < 0.5)
})
