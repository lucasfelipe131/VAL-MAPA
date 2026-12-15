import test from 'node:test'
import assert from 'node:assert/strict'
import { paraUTM, deUTM } from '../server/geo-exportar.js'
import { areaHaGeom, recortar, tirar, unir, fragmentos, cortarPorArea, aplicarCortes, ajustarCorte } from '../server/geo-divisao.js'

const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const retangulo = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] })
const QUADRADO = q(-54.27, -28.31, 0.01)
const centroLat = g => { const pts = (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat())[0]; return pts.reduce((s, p) => s + p[1], 0) / pts.length }
const proximo = (a, b, tol) => Math.abs(a - b) <= tol
const anguloM = c => { const [x1, y1] = paraUTM(...c.a, 21), [x2, y2] = paraUTM(...c.b, 21); return Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI }

test('deUTM desfaz paraUTM', () => {
  for (const [lng, lat] of [[-54.26, -28.30], [-51.2, -30.0]]) {
    const [e, n] = paraUTM(lng, lat), [lng2, lat2] = deUTM(e, n, Math.floor((lng + 180) / 6) + 1)
    assert.ok(Math.abs(lng2 - lng) < 1e-7 && Math.abs(lat2 - lat) < 1e-7, `${lng2} ${lat2}`)
  }
})

test('areaHaGeom, tirar e recortar', () => {
  const a = areaHaGeom(QUADRADO); assert.ok(a > 108 && a < 110, String(a))
  const oeste = retangulo(-54.28, -28.32, -54.265, -28.29)
  const resto = tirar(QUADRADO, oeste)
  assert.ok(proximo(areaHaGeom(resto) / a, 0.5, 0.005))
  assert.equal(recortar(QUADRADO, q(-50, -20, 0.01)), null)
  assert.ok(proximo(areaHaGeom(unir(resto, recortar(QUADRADO, oeste))), a, 0.05))
})

test('[foco] fragmentos: dois pedaços; lasca de 5 m² some', () => {
  const dois = fragmentos({ type: 'MultiPolygon', coordinates: [QUADRADO.coordinates, q(-54.25, -28.31, 0.005).coordinates] })
  assert.equal(dois.length, 2); assert.ok(areaHaGeom(dois[0]) > areaHaGeom(dois[1]), 'do maior para o menor')
  // quadrado menos uma faixa central vertical -> 2 polígonos
  assert.equal(fragmentos(tirar(QUADRADO, retangulo(-54.2655, -28.32, -54.2645, -28.29))).length, 2)
  // lasca de ~4 m² junto de um pedaço grande: some do resultado
  const pequena = q(-54.25, -28.31, 0.00002)
  assert.ok(areaHaGeom(pequena) < 0.01)
  const comLasca = fragmentos({ type: 'MultiPolygon', coordinates: [QUADRADO.coordinates, pequena.coordinates] })
  assert.equal(comLasca.length, 1)
  assert.equal(tirar(QUADRADO, retangulo(-54.28, -28.32, -54.26, -28.29)), null, 'resto de 0 ha é null')
})

test('cortarPorArea norte-sul, aplicarCortes e ajustarCorte', () => {
  const { pecas, cortes } = cortarPorArea(QUADRADO, [30, 50], 'norte-sul')
  assert.equal(pecas.length, 3); assert.equal(cortes.length, 2)
  const total = areaHaGeom(QUADRADO), areas = pecas.map(areaHaGeom)
  assert.ok(proximo(areas[0], 30, 0.05) && proximo(areas[1], 50, 0.05) && proximo(areas[2], total - 80, 0.05), areas.join(' '))
  assert.ok(centroLat(pecas[0]) > centroLat(pecas[1]) && centroLat(pecas[1]) > centroLat(pecas[2]), 'norte para sul')
  for (const c of cortes) assert.ok(Math.abs(anguloM(c)) < 0.1, 'quase horizontal')
  const refeitas = aplicarCortes(QUADRADO, cortes).map(areaHaGeom)
  refeitas.forEach((v, i) => assert.ok(proximo(v, areas[i], 0.01)))
  // gira o corte 0 em 10° em torno de um ponto fora do quadrado (girar pelo centro não mudaria a área)
  const [x1, y1] = paraUTM(...cortes[0].a, 21), [x2, y2] = paraUTM(...cortes[0].b, 21), mx = x1 + (x2 - x1) / 4, my = y1 + (y2 - y1) / 4
  const g = 10 * Math.PI / 180, rot = (x, y) => deUTM(mx + (x - mx) * Math.cos(g) - (y - my) * Math.sin(g), my + (x - mx) * Math.sin(g) + (y - my) * Math.cos(g), 21)
  const girados = [{ a: rot(x1, y1), b: rot(x2, y2) }, cortes[1]]
  const nova = aplicarCortes(QUADRADO, girados), novasAreas = nova.map(areaHaGeom)
  assert.ok(Math.abs(novasAreas[0] - areas[0]) > 0.5, 'girar muda a área')
  assert.ok(proximo(novasAreas.reduce((s, v) => s + v, 0), total, 0.05))
  const ajustado = ajustarCorte(QUADRADO, girados, 0, 30)
  assert.ok(proximo(areaHaGeom(aplicarCortes(QUADRADO, [ajustado, cortes[1]])[0]), 30, 0.05))
  assert.ok(Math.abs(anguloM(ajustado) - anguloM(girados[0])) < 0.1)
})

test('cortarPorArea leste-oeste: a primeira peça é a mais a oeste', () => {
  const { pecas, cortes } = cortarPorArea(QUADRADO, [40], 'leste-oeste')
  assert.equal(pecas.length, 2); assert.equal(cortes.length, 1)
  const lng = g => g.coordinates[0].reduce((s, p) => s + p[0], 0) / g.coordinates[0].length
  assert.ok(lng(pecas[0]) < lng(pecas[1])); assert.ok(proximo(areaHaGeom(pecas[0]), 40, 0.05))
})

test('geometria vazia ou corte inexistente não lança', () => {
  for (const vazio of [null, undefined, { type: 'Polygon', coordinates: [] }]) {
    assert.deepEqual(cortarPorArea(vazio, [30], 'norte-sul'), { pecas: [], cortes: [] })
    assert.deepEqual(aplicarCortes(vazio, []), [])
    assert.equal(ajustarCorte(vazio, [], 0, 30), null)
  }
  const { cortes } = cortarPorArea(QUADRADO, [30], 'norte-sul')
  assert.equal(ajustarCorte(QUADRADO, cortes, 5, 30), null)
  assert.equal(ajustarCorte(QUADRADO, cortes, -1, 30), null)
  assert.equal(ajustarCorte(QUADRADO, [], 0, 30), null)
})
