import test from 'node:test'
import assert from 'node:assert/strict'
import { amostras, contem, sobreposicaoHa, caixa, indexarCamadas, cruzarImovel, classificar, piorNivel, porte, modulosPorMunicipio } from '../server/geo-socioambiental.js'

const quadrado = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const haQuadrado = (y, d) => d * 111.32 * Math.cos((y + d / 2) * Math.PI / 180) * d * 110.57 * 100
const perto = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b} (±${tol})`)

test('sobreposição em hectares por amostragem: metade de um quadrado de ~108 ha', () => {
  const A = quadrado(-55, -28.5, 0.01), B = quadrado(-54.995, -28.5, 0.01)   // B cobre a metade leste de A
  const total = haQuadrado(-28.5, 0.01)
  const a = amostras(A, caixa(A))
  perto(a.pts.length * a.ha, total, total * 0.02)
  perto(sobreposicaoHa(A, caixa(A), B, caixa(B)), total / 2, total * 0.05)
  assert.equal(sobreposicaoHa(A, caixa(A), quadrado(-54, -28.5, 0.01), caixa(quadrado(-54, -28.5, 0.01))), 0)
})

test('cruzamento do imóvel com desmatamento, terra indígena, UC e embargo (polígono e ponto)', () => {
  const imovel = quadrado(-55, -28.5, 0.02)                                     // ~434 ha
  const camadas = {
    desm: [{ a: 2022, bi: 'Pampa', g: quadrado(-54.99, -28.49, 0.002) },        // ~4 ha dentro
      { a: 2015, bi: 'Mata Atlântica', g: quadrado(-54.995, -28.495, 0.002) },
      { a: 2023, bi: 'Pampa', g: quadrado(-54.5, -28.5, 0.002) }],                // longe: fora
    ti: [{ n: 'Guarita', f: 'Regularizada', g: quadrado(-54.99, -28.5, 0.03) }],  // metade leste do imóvel
    uc: [{ n: 'Parque Estadual do Turvo', gr: 'PI', es: 'estadual', g: quadrado(-55.5, -28.5, 0.01) }],   // fora
    em: [{ o: 'IBAMA', n: '123-E', d: '2019-05-02', ha: 12, p: [-54.985, -28.485] }]   // ponto dentro
  }
  const sa = cruzarImovel(imovel, indexarCamadas(camadas))
  assert.deepEqual(sa.d.map(x => [x[0], x[2]]), [[2022, 'P'], [2015, 'M']])
  perto(sa.d[0][1], haQuadrado(-28.49, 0.002), 1)
  assert.equal(sa.ti[0][0], 'Guarita'); perto(sa.ti[0][1], haQuadrado(-28.5, 0.02) / 2, 15)
  assert.equal(sa.uc, undefined)
  assert.deepEqual(sa.em[0].slice(0, 4), ['IBAMA', '123-E', '2019-05-02', 12])
  assert.equal(cruzarImovel(quadrado(-56, -29, 0.01), indexarCamadas(camadas)), null)   // nada perto: sem campo
})

test('classificação: crítico, atenção e sem alerta, com o motivo', () => {
  assert.deepEqual(classificar(null), { nivel: 'ok', motivos: [] })
  const eudr = classificar({ d: [[2022, 4.2, 'P']] })
  assert.equal(eudr.nivel, 'critico'); assert.match(eudr.motivos[0].texto, /2022.*Pampa.*EUDR/)
  assert.equal(classificar({ d: [[2015, 3, 'M']] }).nivel, 'atencao')                 // depois de 2008, antes de 2021
  assert.equal(classificar({ d: [[2022, 0.4, 'P']] }).nivel, 'ok')                     // menos de 1 ha: borda
  assert.equal(classificar({ ti: [['Guarita', 120, 'Regularizada']] }).nivel, 'critico')
  assert.equal(classificar({ ti: [['Guarita', 0.3, '']] }).nivel, 'atencao')
  assert.equal(classificar({ uc: [['Parque do Turvo', 5, 'PI', 'estadual', 'Parque']] }).nivel, 'critico')
  assert.equal(classificar({ uc: [['APA X', 50, 'US', 'federal', 'APA']] }).nivel, 'atencao')
  assert.equal(classificar({ em: [['IBAMA', '1-E', '2019-05-02', 12, 'Lavrado', '']] }).nivel, 'critico')
  assert.equal(classificar({ em: [['IBAMA', '1-E', '2019-05-02', 12, 'Lavrado', 'S']] }).nivel, 'atencao')   // desembargado
  assert.equal(classificar(null, 'Suspenso por decisão').nivel, 'atencao')
  const varios = classificar({ d: [[2015, 3, 'M']], em: [['IBAMA', '9', '', 2, '', '']] })
  assert.deepEqual(varios.motivos.map(m => m.nivel), ['critico', 'atencao'])          // pior primeiro
  assert.equal(piorNivel(['ok', 'atencao', 'ok']), 'atencao')
})

test('porte pelos módulos fiscais (Lei 8.629/93) e tamanho do módulo por município', () => {
  assert.equal(porte(0), null)
  assert.equal(porte(0.6).classe, 'minifundio')
  assert.equal(porte(4).classe, 'pequeno'); assert.match(porte(4).credito, /Pronaf/)
  assert.equal(porte(10).classe, 'medio'); assert.match(porte(10).credito, /Pronamp/)
  assert.equal(porte(15.1).classe, 'grande')
  const mods = modulosPorMunicipio([{ f: 'CAR', mun: '1', a: 40, mf: 2 }, { f: 'CAR', mun: '1', a: 100, mf: 5 }, { f: 'CAR', mun: '1', a: 60, mf: 3 }, { f: 'SIGEF', mun: '1', a: 999, mf: 1 }])
  assert.equal(mods['1'], 20)
})

test('ponto no polígono: contorno com muitos vértices dá o mesmo resultado da conta simples, sem percorrer tudo a cada ponto', () => {
  const simples = (pt, anel) => { let d = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d } return d }
  let s = 7; const sorte = () => (s = (s * 16807) % 2147483647) / 2147483647
  const contorno = (x, y, r, n) => { const a = Array.from({ length: n }, (_, i) => { const t = 2 * Math.PI * i / n, q = r * (0.6 + 0.4 * sorte()); return [+(x + q * Math.cos(t)).toFixed(4), +(y + q * Math.sin(t)).toFixed(4)] }); a.push(a[0]); return a }
  for (const n of [5, 65, 300, 4000]) {
    const fora = contorno(-52, -6, 0.5, n), furo = contorno(-52, -6, 0.2, n), g = { type: 'Polygon', coordinates: [fora, furo] }
    let dentro = 0
    for (let k = 0; k < 3000; k++) {
      // metade dos pontos na altura exata de um vértice: é onde uma conta por faixas erraria
      const pt = [-52.6 + 1.2 * sorte(), k % 2 ? -6.6 + 1.2 * sorte() : fora[Math.floor(sorte() * fora.length)][1]]
      const esperado = simples(pt, fora) && !simples(pt, furo); dentro += esperado
      assert.equal(contem(g, pt), esperado, `${n} vértices, ponto ${pt}`)
    }
    assert.ok(dentro > 100)
  }
  // 200 embargos pequenos numa fazenda de 4.000 vértices: antes, cada um dos 1.600 pontos percorria os 4.000
  const fazenda = { type: 'Polygon', coordinates: [contorno(-52, -6, 0.5, 4000)] }, d = 0.004
  const em = Array.from({ length: 200 }, (_, i) => { const x = -52.1 + 0.01 * (i % 20), y = -6.05 + 0.01 * Math.floor(i / 20); return { o: 'IBAMA', n: String(i), g: { type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } } })
  const idx = indexarCamadas({ em }), t = Date.now()
  assert.equal(cruzarImovel(fazenda, idx).em.length, 200)
  assert.ok(Date.now() - t < 1000, `levou ${Date.now() - t} ms`)
})

test('embargo com muitas áreas espalhadas: mesmo resultado da conta com todas, olhando só as que encostam no imóvel', () => {
  const anel = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]
  const partes = Array.from({ length: 900 }, (_, i) => [anel(-54 + 0.1 * (i % 30), -8 + 0.1 * Math.floor(i / 30), 0.01 + 0.0001 * (i % 7))])
  let lidas = 0   // quantas vezes a conta percorre alguma das áreas
  const espiadas = partes.map(p => new Proxy(p, { get: (o, k, eu) => { if (k === '0') lidas++; return Reflect.get(o, k, eu) } }))
  const inteiro = { type: 'MultiPolygon', coordinates: partes }, idx = indexarCamadas({ em: [{ o: 'IBAMA', n: '1', g: { type: 'MultiPolygon', coordinates: espiadas } }] })
  for (const [x, y, d] of [[-53.005, -7.005, 0.02], [-52.5, -6.5, 0.15], [-51.96, -5.96, 0.02]]) {
    const imovel = { type: 'Polygon', coordinates: [anel(x, y, d)] }, b = caixa(imovel)
    lidas = 0
    const em = cruzarImovel(imovel, idx)?.em, certo = Math.round(sobreposicaoHa(imovel, b, inteiro, caixa(inteiro)) * 10) / 10
    assert.equal(em?.[0]?.[3] ?? 0, certo)
    assert.ok(lidas < 30000, `${lidas} leituras: tem de olhar só as áreas perto do imóvel`)
  }
})
