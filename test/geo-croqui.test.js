import test from 'node:test'
import assert from 'node:assert/strict'
import { croquiSatelite, zoomPara, pixelMercator } from '../server/geo-croqui.js'
import { perimetro, memorialSimples, memorialHtml } from '../server/geo-exportar.js'

// quadrado de `ha` hectares perto de Santo Ângelo/RS
const quadrado = (ha, lng = -54.26, lat = -28.3) => {
  const lado = Math.sqrt(ha * 10000), dLat = lado / 111320 / 2, dLng = lado / (111320 * Math.cos(lat * Math.PI / 180)) / 2
  return { type: 'Polygon', coordinates: [[[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]]] }
}
const bboxDe = g => { const p = g.coordinates[0]; const x = p.map(q => q[0]), y = p.map(q => q[1]); return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)] }

test('pixelMercator: origem do mundo e tamanho do mundo em cada zoom', () => {
  assert.deepEqual(pixelMercator(-180, 0, 0).map(Math.round), [0, 128])
  assert.deepEqual(pixelMercator(0, 0, 1).map(Math.round), [256, 256])
  const [x, y] = pixelMercator(-54.26, -28.3, 17)
  assert.ok(x > 0 && x < 256 * 2 ** 17 && y > 0 && y < 256 * 2 ** 17)
})

test('croqui: ladrilhos no formato /tile/{z}/{y}/{x} da Esri, crédito e zoom até 17', () => {
  const h = croquiSatelite([{ tipo: 'poligono', geom: quadrado(100), cor: '#fff' }])
  assert.match(h, /https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile\/\d+\/\d+\/\d+"/)
  assert.match(h, /Imagem: Esri, Maxar, Earthstar Geographics/)
  assert.doesNotMatch(h, /<script/)
})

test('[foco-desempenho] de 1 ha a 20 mil ha: no máximo 24 ladrilhos e zoom até 17', () => {
  for (const ha of [0.01, 1, 10, 100, 1000, 5000, 20000]) {
    const g = quadrado(ha), h = croquiSatelite([{ tipo: 'poligono', geom: g, cor: '#0b6247' }])
    const imgs = (h.match(/<img /g) || []).length, zs = [...h.matchAll(/tile\/(\d+)\//g)].map(m => +m[1])
    assert.ok(imgs >= 1 && imgs <= 24, `${ha} ha: ${imgs} ladrilhos`)
    assert.ok(zs.every(z => z <= 17), `${ha} ha: zoom ${zs[0]}`)
    assert.ok(zoomPara(bboxDe(g), 720, 520, 17) <= 17)
  }
  assert.equal(zoomPara([-54.26, -28.3, -54.26, -28.3], 720, 520, 17), 17)   // um ponto só: zoom máximo
  assert.ok(zoomPara([-54.26, -28.3, -54.26, -28.3], 720, 520, 15) === 15)
})

test('polígono (com furo), linha, ponto e rótulo caem dentro do quadro, com 10% de margem', () => {
  const g = quadrado(400), furo = [[-54.2595, -28.2995], [-54.2595, -28.3005], [-54.2605, -28.3005], [-54.2605, -28.2995], [-54.2595, -28.2995]]
  const h = croquiSatelite([
    { tipo: 'poligono', geom: { type: 'MultiPolygon', coordinates: [[g.coordinates[0], furo]] }, cor: '#0b6247', preenchimento: '#0b6247', opacidade: 0.2 },
    { tipo: 'linha', coords: g.coordinates[0].slice(0, 3), cor: '#c2620a', tracejado: true },
    { tipo: 'ponto', coords: g.coordinates[0][0], cor: '#111' },
    { tipo: 'rotulo', coords: [-54.26, -28.3], texto: 'T1', cor: '#111' }
  ], { largura: 720, altura: 520 })
  const d = h.match(/<path d="([^"]+)"/)[1]
  assert.match(h, /fill-rule="evenodd"/); assert.equal((d.match(/M/g) || []).length, 2)
  const nums = [...d.matchAll(/(-?\d+\.\d),(-?\d+\.\d)/g)].map(m => [+m[1], +m[2]])
  assert.ok(nums.length >= 10)
  for (const [x, y] of nums) { assert.ok(x >= 72 - 1 && x <= 648 + 1, `x ${x}`); assert.ok(y >= 0 && y <= 520, `y ${y}`) }
  assert.match(h, /<polyline /); assert.match(h, /stroke-dasharray/); assert.match(h, /<circle cx="/)
  assert.match(h, /paint-order="stroke"[^>]*>T1<\/text>/)
})

test('barra de escala redonda, norte desenhado e fundo neutro quando o ladrilho não carrega', () => {
  const h = croquiSatelite([{ tipo: 'poligono', geom: quadrado(100), cor: '#fff' }])
  assert.match(h, />(1|2|5|10|20|50|100|200|500) m<\/text>|>[125] km<\/text>/)
  assert.match(h, />N<\/text>/)
  assert.match(h, /background:#d5ddd9/)
})

test('texto e título são escapados; sem camadas não desenha nada', () => {
  const h = croquiSatelite([{ tipo: 'rotulo', coords: [-54.26, -28.3], texto: '<img src=x onerror=1>&' }], { titulo: 'A <b>"B"</b>' })
  assert.doesNotMatch(h, /<img src=x/); assert.match(h, /&lt;img src=x onerror=1&gt;&amp;/); assert.match(h, /A &lt;b&gt;&quot;B&quot;&lt;\/b&gt;/)
  assert.equal(croquiSatelite([]), '')
})

test('enquadrar: false desenha a camada mas não entra no enquadramento', () => {
  const peq = quadrado(20), grande = quadrado(5000, -54.2, -28.3)
  const zoom = h => +h.match(/tile\/(\d+)\//)[1]
  const so = croquiSatelite([{ tipo: 'poligono', geom: peq, cor: '#fff' }])
  const sem = croquiSatelite([{ tipo: 'poligono', geom: peq, cor: '#fff' }, { tipo: 'poligono', geom: grande, cor: '#f00', enquadrar: false }])
  const com = croquiSatelite([{ tipo: 'poligono', geom: peq, cor: '#fff' }, { tipo: 'poligono', geom: grande, cor: '#f00' }])
  assert.equal(zoom(sem), zoom(so)); assert.ok(zoom(com) < zoom(so))
  assert.equal((sem.match(/fill-rule="evenodd"/g) || []).length, 2)
})

test('hachura vira padrão SVG com id único por camada', () => {
  const g = quadrado(50), h = croquiSatelite([{ tipo: 'poligono', geom: g, cor: '#a00', preenchimento: 'hachura' }, { tipo: 'poligono', geom: g, cor: '#00a', preenchimento: 'hachura' }])
  const ids = [...h.matchAll(/<pattern id="([^"]+)"/g)].map(m => m[1])
  assert.equal(ids.length, 2); assert.notEqual(ids[0], ids[1]); assert.match(h, new RegExp(`fill="url\\(#${ids[0]}\\)"`))
})

test('memorialHtml: croqui de satélite com os trechos numerados do memorial', () => {
  const per = perimetro(quadrado(100))
  const viz = { f: 'SIGEF', id: 'x', nome: 'Vizinho' }
  const conf = [per.glebas[0].lados.map((_, i) => (i % 2 ? viz : null))]
  const im = { titulo: 'Fazenda Teste', nome: 'Fazenda Teste', fonte: 'CAR', municipio: 'Santo Ângelo', car: 'RS-1' }
  const s = memorialSimples(im, per, { confrontantes: conf })
  const h = memorialHtml(im, per, s)
  assert.match(h, /arcgisonline/)
  assert.equal((h.match(/<polyline /g) || []).length, s.trechos[0].length)
  for (let i = 1; i <= s.trechos[0].length; i++) assert.match(h, new RegExp(`paint-order="stroke"[^>]*>${i}</text>`))
  assert.match(h, /V-001<\/text>/)
})
