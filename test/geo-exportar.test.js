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
import { paraUTM, fusoUTM, azimuteTexto, perimetro, memorial, memorialTecnico, memorialSimples, memorialHtml, divisas, fraseUso, usoDoSolo, zip, shapefileZip, kml } from '../server/geo-exportar.js'

const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
// hexágono achatado de ~111 ha em Santo Ângelo, com o vértice mais ao norte no meio do lado de cima
const IMOVEL = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.27, -28.30], [-54.265, -28.2995], [-54.26, -28.30], [-54.26, -28.31], [-54.265, -28.31], [-54.27, -28.31]]] }

test('UTM SIRGAS 2000, azimute e perímetro horário com saída escolhida', () => {
  assert.equal(fusoUTM(-54.27), 21); assert.equal(fusoUTM(-53.9), 22)
  const [e, n] = paraUTM(-54.27, -28.31)
  assert.ok(Math.abs(e - 767704.5) < 1 && Math.abs(n - 6865430.5) < 1, `${e} ${n}`)
  assert.equal(azimuteTexto(90.5), '90°30\'00"'); assert.equal(azimuteTexto(359.99999), '360°00\'00"')
  // CAR: o vértice no meio do lado de baixo, alinhado, sai; SIGEF (tolerância 0): todos ficam
  assert.equal(perimetro(IMOVEL).vertices, 5)
  const per = perimetro(IMOVEL, { tolerancia: 0 })
  assert.equal(per.vertices, 6); assert.ok(Math.abs(per.areaHa - 111.53) < 0.05); assert.ok(Math.abs(per.perimetroM - 4186.4) < 1)
  const v = per.glebas[0].vertices
  assert.deepEqual([v[0].lat, v[0].lng], [-28.2995, -54.265], 'sai do vértice mais ao norte')
  assert.ok(per.glebas[0].lados[0].az > 90 && per.glebas[0].lados[0].az < 100, 'sentido horário: do norte segue para leste')
  const ponto = perimetro(IMOVEL, { inicio: [-54.2601, -28.3099], tolerancia: 0 })
  assert.deepEqual([ponto.glebas[0].vertices[0].lat, ponto.glebas[0].vertices[0].lng], [-28.31, -54.26], 'sai do vértice mais perto do ponto')
  // vértices quase alinhados (menos de 0,5 m) saem
  const comRuido = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.27, -28.305], [-54.27000001, -28.30], [-54.26, -28.30], [-54.26, -28.31], [-54.27, -28.31]]] }
  assert.equal(perimetro(comRuido).vertices, 4)
})

test('memorial técnico: cabeçalho, sequência de vértices, confrontantes e fechamento', () => {
  const per = perimetro(IMOVEL, { inicio: [-54.26, -28.31], tolerancia: 0 })
  const conf = [per.glebas[0].lados.map((_, i) => (i === 0 ? { f: 'CAR', id: 'CAR:X', car: 'RS-X' } : null))]
  const t = memorialTecnico({ titulo: 'Fazenda Teste', nome: 'Fazenda Teste', fonte: 'CAR', municipio: 'Santo Ângelo', car: 'RS-1', matricula: '1234' }, per, { inicio: [-54.26, -28.31], confrontantes: conf })
  assert.match(t, /^MEMORIAL DESCRITIVO/); assert.match(t, /Matrícula: 1234/); assert.match(t, /fuso 21 Sul, meridiano central 57° W/)
  assert.match(t, /Inicia-se a descrição deste perímetro no vértice V-001, de coordenadas N 6\.865\.408,\d\d m e E 768\.685,\d\d m, o vértice mais próximo do ponto escolhido/)
  assert.match(t, /segue confrontando com o imóvel CAR RS-X, com azimute de 271°17'\d\d" e distância de 490,6\d m, até o vértice V-002/)
  assert.match(t, /até o vértice V-001, ponto inicial da descrição deste perímetro\./)
  assert.match(t, /não substitui o levantamento georreferenciado/)
})

test('memorial simples: o imóvel, divisas por vizinho e lado, uso da terra numa frase e os pontos', () => {
  const per = perimetro(IMOVEL, { saida: 'norte', tolerancia: 0 })
  // vizinho no lado leste (o último lado, do V-006 de volta ao V-001), o resto sem vizinho
  const n = per.glebas[0].lados.length, viz = { f: 'SIGEF', id: 'SIGEF:9', nome: 'Fazenda Santa Rita', mat: '4567' }
  const conf = [per.glebas[0].lados.map((l, i) => (l.az > 150 && l.az < 210 ? viz : null))]
  const d = divisas(per, conf)[0]
  // começa no pico do lado norte: o lado norte fica dividido entre o primeiro e o último trecho
  assert.deepEqual(d.map(t => t.direcao), ['norte', 'leste', 'sul', 'oeste', 'norte'], 'cada lado vira um trecho, mesmo sem vizinho')
  assert.equal(d[4].ateInicio, true)
  assert.equal(d[1].vizinho, viz); assert.ok(Math.abs(d[0].metros + d[4].metros - 987.6) < 2, `${d[0].metros}`)
  const uso = { titulo: 'MapBiomas 2025', fonte: 'teste', classes: [{ id: 'soja', rotulo: 'Soja', areaHa: 50, pct: 45 }, { id: 'temporaria', rotulo: 'Outras', areaHa: 3, pct: 3 }, { id: 'mata', rotulo: 'Mata nativa (floresta)', areaHa: 58.5, pct: 52 }],
    grupos: [{ id: 'mata', rotulo: 'Mata nativa', areaHa: 58.5, pct: 52 }, { id: 'lavoura', rotulo: 'Lavoura', areaHa: 53, pct: 48 }] }
  assert.equal(fraseUso(uso), 'mata nativa 58,5 ha (52%); lavoura 53,0 ha (48%), quase toda soja')
  const im = { titulo: 'Fazenda Teste', nome: 'Fazenda Teste', fonte: 'CAR', municipio: 'Santo Ângelo', car: 'RS-1', matricula: '1234', situacaoCar: 'Ativo', dataCadastro: '2016-05-26', usoSolo: uso,
    local: { regiao: 'nordeste', localidade: { nome: 'Rincão dos Pintos', km: 2.4, azimute: 130 }, estrada: { nome: 'Estrada dos Schwingel', km: 0.3 } }, notas: ['Nota de teste.'] }
  const t = memorial(im, per, { confrontantes: conf })
  assert.match(t, /^MEMORIAL DESCRITIVO\nFazenda Teste · Santo Ângelo\/RS/)
  assert.match(t, /Área de 111,5 ha, com perímetro de 4,1\d km, descrita por 6 pontos \(vértices\)\. Fica na região nordeste de Santo Ângelo\/RS, a 2,4 km da localidade Rincão dos Pintos \(que fica a sudeste\) e perto da Estrada dos Schwingel\./)
  assert.match(t, /CAR: RS-1 \(ativo, cadastrado em 26\/05\/2016\)/)
  assert.match(t, /2\. A leste, do V-00\d ao V-00\d, 1,11 km: Fazenda Santa Rita \(parcela SIGEF, matrícula 4567\)\./)
  assert.match(t, /1\. Ao norte, do V-001 ao V-00\d, \d+ m: sem vizinho cadastrado\./)
  assert.match(t, /USO DA TERRA \(MapBiomas 2025\)\nMata nativa 58,5 ha \(52%\); lavoura 53,0 ha \(48%\), quase toda soja\./)
  assert.match(t, /V-001 · -28\.299500, -54\.265000 · N 6\.866\.583,33 \/ E 768\.221,40 · [\d.,]+ m para o leste/)
  assert.match(t, /- Nota de teste\./); assert.match(t, /profissional habilitado, com ART ou TRT/)
  // página: croqui com os trechos numerados e a tabela dos pontos
  const h = memorialHtml(im, per, memorialSimples(im, per, { confrontantes: conf }))
  assert.match(h, /arcgisonline\.com/); assert.doesNotMatch(h, /viewBox="0 0 380 300"/); assert.equal((h.match(/<polyline /g) || []).length, 5)   // croqui de satélite, 5 trechos
  assert.match(h, /<ol class="divisas">/); assert.match(h, /<th>Latitude, longitude<\/th>/)
  assert.doesNotMatch(h, /<script/)
})

test('uso do solo: aberta, nativa e água somam a área do perímetro', () => {
  const u = usoDoSolo(IMOVEL, { antropizada: [q(-54.27, -28.31, 0.006), q(-54.272, -28.312, 0.003)], agua: [q(-54.262, -28.302, 0.001)] }, { areaHa: 111.53 })
  const c = Object.fromEntries(u.classes.map(x => [x.id, x]))
  assert.ok(c.aberta && c.nativa && c.agua)
  assert.ok(Math.abs(u.classes.reduce((s, x) => s + x.areaHa, 0) - 111.53) < 0.1)
  assert.ok(c.aberta.pct > 30 && c.aberta.pct < 40, `aberta ${c.aberta.pct}`)
  assert.equal(c.agua.geom.type, 'MultiPolygon')
  assert.equal(usoDoSolo({ type: 'Polygon', coordinates: [] }, {}), null)
})

test('arquivos: KMZ e Shapefile são ZIP válidos; KML com estilos e pastas', () => {
  const per = perimetro(IMOVEL)
  const uso = { ...usoDoSolo(IMOVEL, { antropizada: [q(-54.27, -28.31, 0.006)] }, { areaHa: per.areaHa }), fonte: 'teste' }
  const im = { titulo: 'Fazenda <Teste> & Cia', fonte: 'CAR', municipio: 'Santo Ângelo', car: 'RS-1' }
  const k = kml(im, per, IMOVEL, { uso, memorialTxt: 'MEMORIAL' })
  assert.match(k, /<kml xmlns="http:\/\/www.opengis.net\/kml\/2.2">/); assert.match(k, /Fazenda &lt;Teste&gt; &amp; Cia/); assert.match(k, /<Folder><name>Uso do solo/); assert.match(k, /Saída do memorial: V-001/)
  // lê o ZIP de volta: assinatura, nome e conteúdo descompactado
  const z = zip([{ nome: 'doc.kml', dados: k }])
  assert.equal(z.readUInt32LE(0), 0x04034b50)
  const nomeLen = z.readUInt16LE(26), comp = z.readUInt32LE(18)
  assert.equal(z.toString('utf8', 30, 30 + nomeLen), 'doc.kml')
  assert.equal(zlib.inflateRawSync(z.subarray(30 + nomeLen, 30 + nomeLen + comp)).toString('utf8'), k)
  assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50)
  const s = shapefileZip(im, per, IMOVEL, { uso })
  const nomes = []; let o = 0
  while (s.readUInt32LE(o) === 0x04034b50) { const n = s.readUInt16LE(o + 26); nomes.push(s.toString('utf8', o + 30, o + 30 + n)); o += 30 + n + s.readUInt32LE(o + 18) }
  assert.deepEqual(nomes.filter(n => n.endsWith('.shp')), ['imovel_perimetro.shp', 'imovel_uso_do_solo.shp', 'imovel_vertices.shp'])
  assert.ok(nomes.includes('imovel_perimetro.prj') && nomes.includes('imovel_perimetro.dbf'))
})

test('rota de exportação: resumo, formatos e uso do solo pelo INPE (fetch falso)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-exp-'))
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-03', regiao: 'Teste', fontes: ['t'], municipios: { 4317509: 'Santo Ângelo' }, mercado: {}, contagem: { car: 2, sigef: 0 } }),
    `${JSON.stringify({ id: 'CAR:A', f: 'CAR', car: 'RS-4317509-A', a: 111.5, ac: 80, nome: 'Fazenda Teste', mat: '1234', mun: '4317509', c: [-54.265, -28.305], b: [-54.27, -28.31, -54.26, -28.2995] })}\t${JSON.stringify(IMOVEL)}`,
    `${JSON.stringify({ id: 'CAR:B', f: 'CAR', car: 'RS-4317509-B', a: 50, mun: '4317509', nome: 'Vizinho', c: [-54.255, -28.305], b: [-54.26, -28.31, -54.25, -28.30] })}\t${JSON.stringify(q(-54.26, -28.31, 0.01))}`
  ].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  let pedidos = 0
  const fetchImpl = async url => {
    pedidos++
    const antro = /accumulated_deforestation_2000/.test(url) && /mata-atlantica/.test(url)
    return { ok: true, json: async () => ({ features: antro ? [{ properties: { year: 2000 }, geometry: q(-54.27, -28.31, 0.006) }] : [] }) }
  }
  const geo = createGeoIntel({ dataDir: dir, store, domainError, fetchImpl })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  const r = await chamar('/api/geo/exportar/CAR%3AA?formato=resumo&saida=sul')
  assert.equal(r.body.vertices, 5, 'CAR: sem o vértice alinhado'); assert.equal(r.body.saida.lat, -28.31); assert.equal(r.body.fuso, '21S')
  assert.deepEqual(r.body.uso.classes.map(c => c.id), ['aberta', 'nativa'])
  assert.ok(r.body.confrontantes)
  const n = pedidos
  const k = await chamar('/api/geo/exportar/CAR%3AA?formato=kmz')
  assert.equal(k.headers['Content-Type'], 'application/vnd.google-earth.kmz'); assert.match(k.headers['Content-Disposition'], /attachment; filename="fazenda-teste\.kmz"/)
  assert.equal(k.raw.readUInt32LE(0), 0x04034b50); assert.equal(pedidos, n, 'uso do solo guardado: não consulta o INPE de novo')
  const t = await chamar('/api/geo/exportar/CAR%3AA?formato=txt&inicio=-28.31,-54.26')
  assert.match(t.raw, /A leste, do V-00\d ao V-001 \(volta ao início\), 1,11 km: Vizinho \(CAR RS-4317509-B\)/, 'o lado leste confronta com o vizinho')
  assert.match(t.raw, /Matrícula: 1234/)
  const tec = await chamar('/api/geo/exportar/CAR%3AA?formato=txt&estilo=tecnico&inicio=-28.31,-54.26')
  assert.match(tec.raw, /confrontando com o imóvel CAR RS-4317509-B \(“Vizinho”\)/)
  assert.match((await chamar('/api/geo/exportar/CAR%3AA?formato=html&estilo=tecnico')).raw, /Inicia-se a descrição deste perímetro/)
  for (const f of ['kml', 'geojson', 'shp', 'gpx', 'csv', 'html']) assert.equal((await chamar(`/api/geo/exportar/CAR%3AA?formato=${f}&uso=0`)).status, 200, f)
  assert.match(JSON.parse((await chamar('/api/geo/exportar/CAR%3AA?formato=geojson')).raw).features[0].properties.camada, /perimetro/)
  await assert.rejects(chamar('/api/geo/exportar/CAR%3AZ'), /não encontrado/)
})
