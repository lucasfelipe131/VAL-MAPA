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

test('escala: rótulo e largura da barra batem com metros por pixel calculados à parte', () => {
  const lat = -28.3, h = croquiSatelite([{ tipo: 'poligono', geom: quadrado(100, -54.26, lat), cor: '#fff' }], { largura: 720, altura: 520 })
  const z = +h.match(/tile\/(\d+)\//)[1], mpp = 156543.034 * Math.cos(lat * Math.PI / 180) / 2 ** z
  assert.equal(z, 15)
  // 1/5 da largura = 144 px = ~604 m: o comprimento redondo mais perto é 500 m (com mpp 2x errado seria 1 km)
  const alvo = mpp * 720 / 5, k = Math.floor(Math.log10(alvo))
  const passo = [k - 1, k, k + 1].flatMap(e => [1, 2, 5].map(m => m * 10 ** e)).sort((a, b) => Math.abs(Math.log(a / alvo)) - Math.abs(Math.log(b / alvo)))[0]
  assert.equal(passo, 500)
  assert.match(h, />500 m<\/text>/)
  const meia = +h.match(/<rect width="([\d.]+)" height="6" fill="#111"\/>/)[1]
  assert.ok(Math.abs(2 * meia - passo / mpp) < 0.3, `barra ${2 * meia}px, esperado ${passo / mpp}`)
})

test('ladrilhos alinhados ao desenho: índice do ladrilho e posição do ponto dentro dele', () => {
  const lng = -52.41, lat = -28.26, W = 720, H = 520
  const h = croquiSatelite([{ tipo: 'ponto', coords: [lng, lat], cor: '#111' }], { largura: W, altura: H })
  // fórmulas padrão de slippy map, sem usar pixelMercator
  const z = 17, n = 2 ** z, r = lat * Math.PI / 180
  const gx = (lng + 180) / 360 * n, gy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n
  const tx = Math.floor(gx), ty = Math.floor(gy)
  assert.match(h, new RegExp(`tile/${z}/${ty}/${tx}"`))
  const [, cx, cy] = h.match(/<circle cx="([\d.]+)" cy="([\d.]+)" r="4"/).map(Number)
  const t = h.match(new RegExp(`tile/${z}/${ty}/${tx}"[^>]*left:([\\d.-]+)%;top:([\\d.-]+)%`))
  const left = +t[1] * W / 100, top = +t[2] * H / 100
  assert.ok(cx >= left && cx < left + 256 && cy >= top && cy < top + 256, 'o ponto cai dentro do ladrilho certo')
  assert.ok(Math.abs(cx - left - (gx - tx) * 256) < 0.2, `x no ladrilho ${cx - left}`)
  assert.ok(Math.abs(cy - top - (gy - ty) * 256) < 0.2, `y no ladrilho ${cy - top}`)
  // e os ladrilhos vizinhos continuam em grade: 256 px de passo
  const pos = [...h.matchAll(/tile\/17\/(\d+)\/(\d+)"[^>]*left:([\d.-]+)%;top:([\d.-]+)%/g)].map(m => ({ y: +m[1], x: +m[2], l: +m[3] * W / 100, t: +m[4] * H / 100 }))
  for (const p of pos) { assert.ok(Math.abs(p.l - left - (p.x - tx) * 256) < 0.1); assert.ok(Math.abs(p.t - top - (p.y - ty) * 256) < 0.1) }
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

test('desenho com 200 mil vértices: croqui, uso do MapBiomas e diagonal sem estourar a pilha (laço, não Math.min(...))', async () => {
  const { diagonalUTM } = await import('../server/geo-exportar.js')
  const { usoMapBiomas } = await import('../server/geo-mapbiomas.js')
  const n = 200000, anel = Array.from({ length: n }, (_, i) => [-54.26 + 0.01 * Math.cos(2 * Math.PI * i / n), -28.3 + 0.01 * Math.sin(2 * Math.PI * i / n)])
  const circulo = { type: 'Polygon', coordinates: [[...anel, anel[0]]] }
  assert.match(croquiSatelite([{ tipo: 'poligono', geom: circulo, cor: '#fff' }]), /<figure class="croqui"/)
  let janela = null
  usoMapBiomas(circulo, { disponivel: () => true, janela: c => { janela = c; return null } })
  assert.ok(janela && Math.abs(janela[0] - -54.27) < 1e-6 && Math.abs(janela[3] - -28.29) < 1e-6, String(janela))
  assert.ok(Math.abs(diagonalUTM(anel.map(([x, y]) => ({ u: [x * 1e5, y * 1e5] }))) - Math.hypot(2000, 2000)) < 1e-3)
})
