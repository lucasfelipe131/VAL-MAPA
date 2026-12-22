import test from 'node:test'
import assert from 'node:assert/strict'
import { paraUTM, deUTM, perimetro, divisas } from '../server/geo-exportar.js'
import { poligonoDoPerimetro, paraSirgas, normalizarPerimetro } from '../server/geo-perimetro.js'
import polygonClipping from 'polygon-clipping'
import { areaHaGeom, recortar, tirar, unir, cortarNaCaixa, recortarNoContorno, tirarDoContorno, fragmentos, cortarPorArea, aplicarCortes, ajustarCorte, montarDivisao, pedidoOrdem, vizinhosPorLado, ordemPorRegras, validarOrdem, createOrdenadorIA, confrontantesDaPeca, impressaoDivisao, ESQUEMA_ORDEM } from '../server/geo-divisao.js'

const q = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const retangulo = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] })
const QUADRADO = q(-54.27, -28.31, 0.01)
const centroLat = g => { const pts = (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat())[0]; return pts.reduce((s, p) => s + p[1], 0) / pts.length }
const proximo = (a, b, tol) => Math.abs(a - b) <= tol
const anguloM = c => { const [x1, y1] = paraUTM(...c.a, 21), [x2, y2] = paraUTM(...c.b, 21); return Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI }

test('deUTM desfaz paraUTM (inverso exato: ida e volta abaixo de 1 µm)', () => {
  // inclui pontos a quase 3° do meridiano central, onde a série sozinha errava ~1 cm
  for (const [lng, lat] of [[-54.26, -28.30], [-51.2, -30.0], [-54.01, -27.1], [-59.99, -33.7]]) {
    const fuso = Math.floor((lng + 180) / 6) + 1, [e, n] = paraUTM(lng, lat), [lng2, lat2] = deUTM(e, n, fuso)
    assert.ok(Math.abs(lng2 - lng) < 1e-11 && Math.abs(lat2 - lat) < 1e-11, `${lng2 - lng} ${lat2 - lat}`)
    const [e2, n2] = paraUTM(lng2, lat2, fuso)
    assert.ok(Math.abs(e2 - e) < 1e-6 && Math.abs(n2 - n) < 1e-6, `${e2 - e} ${n2 - n}`)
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

// ---------------------------------------------------------------------------------------------
// Montagem da divisão (Task 3)
// ---------------------------------------------------------------------------------------------
const CAR = { id: 'car1', car: 'RS-4300000-ABCD', nome: 'Fazenda Teste', municipio: 'Ijuí', geom: QUADRADO }
const OESTE = retangulo(-54.27, -28.31, -54.265, -28.30)
const SIGEF_OESTE = { id: 'p1', mats: ['1001'], cns: '012345', nome: 'Gleba Oeste', geom: OESTE }
// vizinhos fora do CAR: um CAR a oeste e uma parcela SIGEF ao norte
const acharFalso = (lng, lat) => (lng < -54.27 ? { f: 'CAR', id: 'C2', nome: 'Vizinho Oeste', car: 'RS-0002', mat: '', mats: [] }
  : lat > -28.30 ? { f: 'SIGEF', id: 'S9', nome: 'Fazenda Norte', car: '', mat: '999', mats: ['999'] } : null)
const pend = (id, mat, areaHa, extra = {}) => ({ id, matriculas: [mat], cns: '099', cartorio: 'RI de Ijuí', areaCertidaoHa: areaHa, areaAlvoHa: areaHa, confrontacoes: [], ...extra })
const perimetroDe = (g, sistema = 'SIRGAS 2000') => ({ temPerimetro: true, sistema, projecao: 'geo', fuso: null, lados: [], confrontacoes: [], areaHa: null, pontoInicial: '',
  vertices: g.coordinates[0].slice(0, -1).map(([lng, lat], i) => ({ nome: `P${i + 1}`, n: null, e: null, lat, lng })) })
const montar = (o = {}) => montarDivisao({ car: CAR, sigef: [SIGEF_OESTE], pendentes: [], ordem: null, achar: acharFalso, ...o })
const peca = (d, id) => d.pecas.find(p => p.id === id)
// as partes dentro do CAR + a área livre fecham com a área do CAR (± 0,5%) e nada se sobrepõe (0,01 ha)
function conferirInvariantes(d) {
  const soma = d.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + d.livre.areaHa
  assert.ok(proximo(soma / d.car.areaHa, 1, 0.005), `${soma} vs ${d.car.areaHa}`)
  for (let i = 0; i < d.pecas.length; i++) for (let j = i + 1; j < d.pecas.length; j++) assert.equal(recortar(d.pecas[i].geomNoCar, d.pecas[j].geomNoCar), null, `${d.pecas[i].id} × ${d.pecas[j].id}`)
}

test('SIGEF metade oeste: peça certa e livre ≈ metade; parcela que sai do CAR guarda o desenho inteiro', () => {
  const d = montar()
  assert.equal(d.pecas.length, 1)
  const p = d.pecas[0]
  assert.equal(p.id, 'sigef:p1'); assert.equal(p.origem, 'sigef'); assert.equal(p.conferir, false); assert.equal(p.parcelaId, 'p1')
  assert.deepEqual(p.matriculas, ['1001']); assert.equal(p.cns, '012345'); assert.equal(p.foraDoCarHa, 0)
  assert.deepEqual(d.car, { id: 'car1', car: 'RS-4300000-ABCD', nome: 'Fazenda Teste', municipio: 'Ijuí', areaHa: d.car.areaHa })
  assert.ok(proximo(d.livre.areaHa / d.car.areaHa, 0.5, 0.005), String(d.livre.areaHa))
  assert.equal(d.fragmentos.length, 1); assert.deepEqual(d.fragmentos[0].pecas, []); assert.equal(d.ordem.fonte, 'regras')
  conferirInvariantes(d)
  // parcela que passa 20% para fora do CAR: o desenho da matrícula fica inteiro, a parte no CAR é recortada
  const sai = retangulo(-54.27125, -28.31, -54.265, -28.30)
  const d2 = montar({ sigef: [{ ...SIGEF_OESTE, geom: sai }] }), q = d2.pecas[0]
  assert.deepEqual(q.geomMatricula, sai)
  assert.ok(q.foraDoCarHa > 0 && proximo(q.foraDoCarHa / q.areaMatriculaHa, 0.2, 0.01), String(q.foraDoCarHa))
  assert.ok(proximo(q.areaNoCarHa, areaHaGeom(OESTE), 0.05)); assert.equal(q.conferir, false)
  conferirInvariantes(d2)
})

test('[foco] duas parcelas SIGEF sobrepostas: a menor perde a sobreposição e nada se sobrepõe', () => {
  const A = retangulo(-54.27, -28.31, -54.264, -28.30), B = retangulo(-54.266, -28.31, -54.262, -28.30)
  // a menor vem primeiro na lista: a ordem é pela área
  const d = montar({ sigef: [{ id: 'pB', mats: ['2'], cns: '1', nome: 'Menor', geom: B }, { id: 'pA', mats: ['1'], cns: '1', nome: 'Maior', geom: A }] })
  const a = peca(d, 'sigef:pA'), b = peca(d, 'sigef:pB')
  assert.ok(proximo(a.areaNoCarHa, areaHaGeom(A), 0.05)); assert.ok(proximo(b.areaNoCarHa, areaHaGeom(B) / 2, 0.05), String(b.areaNoCarHa))
  assert.deepEqual(b.geomMatricula, B, 'o desenho SIGEF não muda'); assert.equal(b.conferir, false)
  assert.ok(d.avisos.some(x => /sobrepõe/.test(x)), d.avisos.join(' | '))
  conferirInvariantes(d)
})

test('certidão com coordenadas: aceita, recusada pela área (vira proposta) e sem sistema (a conferir)', () => {
  const NE = retangulo(-54.265, -28.305, -54.26, -28.30), aNE = areaHaGeom(NE)
  const d = montar({ pendentes: [pend('c1', '3003', aNE, { perimetro: perimetroDe(NE), leituraId: 'L1' })] }), p = peca(d, 'mat:c1')
  assert.equal(p.origem, 'certidao'); assert.equal(p.conferir, false); assert.deepEqual(p.motivos, []); assert.equal(p.leituraId, 'L1')
  assert.deepEqual(p.geomMatricula, poligonoDoPerimetro(perimetroDe(NE)).geom)
  assert.ok(proximo(p.areaNoCarHa, aNE, 0.05)); assert.ok(proximo(d.livre.areaHa, d.car.areaHa / 2 - aNE, 0.1))
  conferirInvariantes(d)
  // área da certidão 30% maior que o desenho: não passa no teste de 10% e vai para a proposta, com o motivo
  const d2 = montar({ pendentes: [pend('c2', '3003', aNE * 1.3, { perimetro: perimetroDe(NE) })] }), p2 = peca(d2, 'mat:c2')
  assert.equal(p2.origem, 'proposta'); assert.equal(p2.conferir, true)
  assert.ok(p2.motivos.some(m => /10%/.test(m)), p2.motivos.join(' | ')); assert.ok(proximo(p2.areaNoCarHa, aNE * 1.3, 0.1))
  conferirInvariantes(d2)
  // coordenadas sem sistema geodésico: usadas como SIRGAS 2000, mas a conferir
  const d3 = montar({ pendentes: [pend('c3', '3003', aNE, { perimetro: perimetroDe(NE, '') })] }), p3 = peca(d3, 'mat:c3')
  assert.equal(p3.origem, 'certidao'); assert.equal(p3.conferir, true); assert.ok(p3.motivos.some(m => /sistema/.test(m)))
})

test('[foco] certidão em UTM SAD 69: o desenho cai no lugar (< 0,5 m), sai certo e a peça guarda o datum convertido', () => {
  const NE = retangulo(-54.265, -28.305, -54.26, -28.30), aNE = areaHaGeom(NE)
  // ponto no datum antigo que vira `pt` em SIRGAS (inverso de paraSirgas por ponto fixo) e o UTM no elipsoide dele
  const noDatum = (pt, s) => { let x = pt; for (let i = 0; i < 4; i++) { const y = paraSirgas(x, s); x = [x[0] + pt[0] - y[0], x[1] + pt[1] - y[1]] } return x }
  for (const [sistema, elipsoide] of [['SAD 69', { a: 6378160, f: 1 / 298.25 }], ['Córrego Alegre', { a: 6378388, f: 1 / 297 }]]) {
    const s = normalizarPerimetro({ sistema }).sistema
    const vertices = NE.coordinates[0].slice(0, -1).map(([lng, lat], i) => { const [e, n] = paraUTM(...noDatum([lng, lat], s), 21, elipsoide); return { nome: `P${i + 1}`, n, e, lat: null, lng: null } })
    const d = montar({ pendentes: [pend('c1', '3003', aNE, { leituraId: 'L1', perimetro: { temPerimetro: true, sistema: s, projecao: 'utm', fuso: 21, lados: [], confrontacoes: [], areaHa: null, pontoInicial: '', vertices } })] }), p = peca(d, 'mat:c1')
    assert.equal(p.origem, 'certidao', d.avisos.join(' | ')); assert.equal(p.conferir, false, p.motivos.join(' | ')); assert.deepEqual(p.motivos, [])
    assert.equal(p.datumCertidao, s)
    p.geomMatricula.coordinates[0].slice(0, -1).forEach((c, i) => { const [x, y] = paraUTM(...c, 21), [x0, y0] = paraUTM(...NE.coordinates[0][i], 21); assert.ok(Math.hypot(x - x0, y - y0) < 0.5, `${sistema} vértice ${i}: ${Math.hypot(x - x0, y - y0).toFixed(2)} m`) })
    conferirInvariantes(d)
  }
  // SIRGAS: nada convertido, sem o campo
  const d = montar({ pendentes: [pend('c2', '3003', aNE, { perimetro: perimetroDe(NE), leituraId: 'L2' })] })
  assert.equal(peca(d, 'mat:c2').origem, 'certidao'); assert.equal('datumCertidao' in peca(d, 'mat:c2'), false)
})

test('proposta: regras ordenam pelas confrontações; a ordem da IA, quando vale, manda', () => {
  const a = pend('a', '2001', 30, { confrontacoes: [{ direcao: 'sul', confrontante: 'Matrícula 2002', matricula: '2002', extensaoM: null }] })
  const b = pend('b', '2002', 20)
  const livre = montar().livre.areaHa
  const d = montar({ pendentes: [b, a] })   // b vem antes na lista, mas a diz que b fica ao sul dela
  const pa = peca(d, 'mat:a'), pb = peca(d, 'mat:b')
  assert.equal(d.ordem.fonte, 'regras'); assert.deepEqual(d.ordem.fragmentos, [{ fragmento: 0, eixo: 'norte-sul', ordem: ['a', 'b'] }])
  assert.ok(centroLat(pa.geomNoCar) > centroLat(pb.geomNoCar), 'a fica ao norte de b')
  for (const p of [pa, pb]) { assert.equal(p.origem, 'proposta'); assert.equal(p.conferir, true); assert.ok(p.motivos.length); assert.deepEqual(p.geomMatricula, p.geomNoCar) }
  assert.ok(proximo(pa.areaNoCarHa, 30, 0.1) && proximo(pb.areaNoCarHa, 20, 0.1), `${pa.areaNoCarHa} ${pb.areaNoCarHa}`)
  assert.ok(proximo(d.livre.areaHa, livre - 50, 0.1), 'o que sobra fica sem matrícula')
  assert.deepEqual(d.fragmentos[0].pecas, ['mat:a', 'mat:b']); assert.equal(d.fragmentos[0].cortes.length, 2)
  conferirInvariantes(d)
  // a IA inverte: vale a dela
  const ia = { fragmentos: [{ fragmento: 0, eixo: 'norte-sul', ordem: ['b', 'a'] }], justificativa: 'A 2002 encosta na estrada do norte.', fonte: 'ia' }
  const d2 = montar({ pendentes: [b, a], ordem: ia })
  assert.equal(d2.ordem.fonte, 'ia'); assert.equal(d2.ordem.justificativa, ia.justificativa)
  assert.ok(centroLat(peca(d2, 'mat:b').geomNoCar) > centroLat(peca(d2, 'mat:a').geomNoCar), 'b fica ao norte de a')
  conferirInvariantes(d2)
  // ordem da IA que não fecha: volta às regras, com aviso
  const d3 = montar({ pendentes: [b, a], ordem: { ...ia, fragmentos: [{ fragmento: 0, eixo: 'norte-sul', ordem: ['b'] }] } })
  assert.equal(d3.ordem.fonte, 'regras'); assert.ok(d3.avisos.some(x => /regras/.test(x)))
})

test('validarOrdem recusa id repetido, faltando ou desconhecido, pedaço inexistente e eixo inválido', () => {
  const frs = [{ geom: QUADRADO, areaHa: 108 }], ps = [pend('a', '1', 10), pend('b', '2', 10)]
  const com = (ordem, eixo = 'norte-sul', fragmento = 0) => ({ fragmentos: [{ fragmento, eixo, ordem }], justificativa: 'ok' })
  assert.deepEqual(validarOrdem(com(['a', 'b']), frs, ps), { fragmentos: [{ fragmento: 0, eixo: 'norte-sul', ordem: ['a', 'b'] }], justificativa: 'ok', fonte: 'ia' })
  assert.equal(validarOrdem(com(['a', 'a', 'b']), frs, ps), null, 'repetido')
  assert.equal(validarOrdem(com(['a']), frs, ps), null, 'faltando')
  assert.equal(validarOrdem(com(['a', 'b', 'z']), frs, ps), null, 'desconhecido')
  assert.equal(validarOrdem(com(['a', 'b'], 'norte-sul', 3), frs, ps), null, 'pedaço')
  assert.equal(validarOrdem(com(['a', 'b'], 'diagonal'), frs, ps), null, 'eixo')
  assert.equal(validarOrdem(null, frs, ps), null)
})

test('alvos que somam mais que o livre: reduzidos na proporção, aviso com quanto falta', () => {
  const d = montar({ pendentes: [pend('a', '1', 50), pend('b', '2', 30)] })   // 80 ha num livre de ~54 ha
  const pa = peca(d, 'mat:a'), pb = peca(d, 'mat:b'), livre = d.fragmentos[0].areaHa
  assert.ok(d.avisos.some(x => /faltam/.test(x)), d.avisos.join(' | '))
  assert.ok(proximo(pa.areaNoCarHa / pb.areaNoCarHa, 50 / 30, 0.03), `${pa.areaNoCarHa} ${pb.areaNoCarHa}`)
  assert.ok(proximo(pa.areaNoCarHa + pb.areaNoCarHa, livre, 0.1)); assert.ok(d.livre.areaHa < 0.05)
  assert.equal(d.fragmentos[0].cortes.length, 1, 'a última fica com o resto')
  conferirInvariantes(d)
})

test('[foco] matrícula de mesmo número e outro cartório (CNS) não se liga à parcela SIGEF: entra na proposta, com aviso', () => {
  const d = montar({ pendentes: [pend('o', '1001', 20, { cns: '11.111-1', leituraId: 'L8', proprietarios: ['Dono de Outro Cartório'] })] })
  assert.equal(peca(d, 'mat:o').origem, 'proposta')
  const s = peca(d, 'sigef:p1')
  assert.equal(s.leituraId, undefined); assert.equal(s.proprietarios, undefined); assert.equal(s.cartorio, '')
  assert.ok(d.avisos.some(x => /outro cartório/.test(x) && /11\.111-1/.test(x) && /012345/.test(x)), d.avisos.join(' | '))
  conferirInvariantes(d)
  // sem CNS de um dos lados, vale o número
  const d2 = montar({ pendentes: [pend('o', '1001', 20, { cns: '', leituraId: 'L8' })] })
  assert.equal(peca(d2, 'mat:o'), undefined); assert.equal(peca(d2, 'sigef:p1').leituraId, 'L8')
  // a base guarda o CNS de parcela com várias matrículas em lista ("10.037-0;10.037-0"): basta um em comum
  const lista = { ...SIGEF_OESTE, cns: '01.234-5;01.234-5' }
  const d3 = montar({ sigef: [lista], pendentes: [pend('o', '1001', 20, { cns: '01.234-5', leituraId: 'L7' })] })
  assert.equal(peca(d3, 'mat:o'), undefined); assert.equal(peca(d3, 'sigef:p1').leituraId, 'L7'); assert.ok(!d3.avisos.some(x => /outro cartório/.test(x)), d3.avisos.join(' | '))
  const d4 = montar({ sigef: [lista], pendentes: [pend('o', '1001', 20, { cns: '11.111-1' })] })
  assert.ok(peca(d4, 'mat:o')); assert.ok(d4.avisos.some(x => /^A matrícula 1001 é de outro cartório \(CNS 11\.111-1\) que a parcela SIGEF p1 \(CNS 01\.234-5\)/.test(x)), d4.avisos.join(' | '))
  // duas matrículas na mesma pendente: concordância no plural
  const d5 = montar({ sigef: [{ ...SIGEF_OESTE, mats: ['1001', '1002'] }], pendentes: [pend('o', '1001', 20, { matriculas: ['1001', '1002'], cns: '11.111-1' })] })
  assert.ok(d5.avisos.some(x => /^As matrículas 1001 e 1002 são de outro cartório/.test(x)), d5.avisos.join(' | '))
})

test('Separar em que nenhuma matrícula ficou com área: a parcela SIGEF fica inteira (certa), sem resto, com aviso', () => {
  const s = { ...SIGEF_OESTE, mats: ['1001', '1002'] }
  const d = montar({ sigef: [s], pendentes: [pend('x', '7001', 0.004, { dentroDe: 'sigef:p1' }), pend('y', '7002', 0.004, { dentroDe: 'sigef:p1' })] })
  const p1 = peca(d, 'sigef:p1')
  assert.ok(p1, d.pecas.map(p => p.id).join(' ')); assert.equal(p1.conferir, false); assert.equal(peca(d, 'sigef:p1:resto'), undefined)
  assert.ok(d.avisos.some(x => /nenhuma matrícula/i.test(x) && /inteira/.test(x)), d.avisos.join(' | '))
  assert.ok(d.fragmentos.filter(f => f.separadaDe === 'sigef:p1').every(f => !f.cortes.length), 'sem corte para arrastar num pedaço que não foi separado')
  conferirInvariantes(d)
})

test('pendente sem área divide o que sobra em partes iguais; matrícula já no SIGEF não vira outra peça', () => {
  const d = montar({ pendentes: [pend('a', '1', 20), pend('b', '2', null), pend('c', '3', null), pend('s', '1001', 54, { leituraId: 'L9', cns: '012345' })] })
  const sobra = d.fragmentos[0].areaHa - 20
  assert.ok(proximo(peca(d, 'mat:b').areaNoCarHa, sobra / 2, 0.1) && proximo(peca(d, 'mat:c').areaNoCarHa, sobra / 2, 0.1))
  assert.ok(d.avisos.some(x => /sem área/i.test(x)), d.avisos.join(' | '))
  assert.equal(peca(d, 'mat:s'), undefined); assert.equal(peca(d, 'sigef:p1').leituraId, 'L9'); assert.equal(peca(d, 'sigef:p1').areaCertidaoHa, 54)
  assert.ok(d.avisos.some(x => /1001/.test(x) && /SIGEF/.test(x)))
  conferirInvariantes(d)
})

test('Separar: pendentes dentro de uma parcela SIGEF com várias matrículas substituem a peça', () => {
  const s = { ...SIGEF_OESTE, mats: ['1001', '1002'] }, aS = areaHaGeom(OESTE)
  const d = montar({ sigef: [s], pendentes: [pend('x', '1001', 30, { dentroDe: 'sigef:p1' }), pend('y', '1002', 20, { dentroDe: 'sigef:p1' }), pend('z', '5005', 10)] })
  assert.equal(peca(d, 'sigef:p1'), undefined, 'a peça SIGEF foi substituída')
  const x = peca(d, 'mat:x'), y = peca(d, 'mat:y'), z = peca(d, 'mat:z')
  for (const p of [x, y]) { assert.equal(p.separadaDe, 'sigef:p1'); assert.equal(p.conferir, true) }
  assert.ok(proximo(x.areaNoCarHa, 30, 0.1)); assert.ok(proximo(x.areaNoCarHa + y.areaNoCarHa, aS, 0.1), 'a última fecha a parcela')
  assert.ok(z.separadaDe === undefined && proximo(z.areaNoCarHa, 10, 0.1), 'z vai para a área livre')
  assert.deepEqual(d.fragmentos.map(f => f.separadaDe || null).sort(), [null, 'sigef:p1'])
  conferirInvariantes(d)
})

test('[foco] CAR com laço (bordas que se cruzam): não lança e avisa; sem conserto, divisão vazia', () => {
  const laco = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.26, -28.30], [-54.26, -28.31], [-54.27, -28.30], [-54.27, -28.31]]] }
  let d
  assert.doesNotThrow(() => { d = montar({ car: { ...CAR, geom: laco }, pendentes: [pend('a', '1', 10)] }) })
  assert.ok(d.avisos.some(x => /cruzam/.test(x)), d.avisos.join(' | '))
  assert.ok(d.pecas.length >= 1); conferirInvariantes(d)
  for (const geom of [null, { type: 'Polygon', coordinates: [] }, { type: 'Polygon', coordinates: [[[0, 0], [0, 0], [0, 0], [0, 0]]] }]) {
    const v = montar({ car: { ...CAR, geom } })
    assert.deepEqual(v.pecas, []); assert.ok(v.avisos.length); assert.equal(v.livre.areaHa, 0)
  }
})

test('vizinhosPorLado e pedidoOrdem: lados com nomes e matrículas, sem documento de ninguém', () => {
  const a = pend('a', '2001', 30, { confrontacoes: [{ direcao: 'sul', confrontante: 'Matrícula 2002', matricula: '2002' }], proprietarios: [{ nome: 'Fulano de Tal', documento: '123.456.789-09' }] })
  const b = pend('b', '2002', 20)
  const d = montar({ pendentes: [b, a] }), v = vizinhosPorLado(d.fragmentos[0].geom, acharFalso, d.pecas.filter(p => p.origem === 'sigef'))
  assert.ok(v.oeste.some(n => /1001/.test(n)), JSON.stringify(v)); assert.ok(v.norte.some(n => /Fazenda Norte/.test(n)))
  assert.deepEqual(v.leste, []); assert.ok(Object.values(v).every(l => l.length <= 4))
  const txt = pedidoOrdem(d, [b, a], [v])
  for (const s of [/"a"/, /"b"/, /2001/, /2002/, /Fazenda Norte/, /1001/, /ao sul/]) assert.match(txt, s)
  assert.doesNotMatch(txt, /Fulano|123\.456/)
})

test('confrontantesDaPeca: o lado leste da peça oeste aponta a peça leste do mesmo CAR', () => {
  const d = montar({ pendentes: [pend('l', '4004', 60)] })   // a única pendente fica com todo o livre
  const oeste = peca(d, 'sigef:p1'), per = perimetro(oeste.geomMatricula, { tolerancia: 0 })
  const conf = confrontantesDaPeca(per, oeste, d.pecas, acharFalso)
  assert.equal(conf.length, per.glebas.length); assert.equal(conf[0].length, per.glebas[0].lados.length)
  const lado = az => per.glebas[0].lados.findIndex(l => Math.abs(((l.az - az + 540) % 360) - 180) < 5)   // UTM: ~1,3° de convergência
  assert.deepEqual(conf[0][lado(180)], { f: 'MAT', id: 'MAT:mat:l', mats: ['4004'], cns: '099', mesmoCar: true })
  assert.equal(conf[0][lado(0)].id, 'C2', 'lado oeste: vizinho de fora do CAR')
  assert.ok(divisas(per, conf)[0].some(t => t.vizinho?.f === 'MAT'), 'serve para divisas()')
})

// cliente falso da API (mesmo de test/geo-matricula.test.js)
const clienteFalso = (resposta, pedidos = []) => ({ beta: { messages: { stream: params => { pedidos.push(params); return { finalMessage: async () => (typeof resposta === 'function' ? resposta(params) : resposta) } } } } })
const ok = x => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 900, output_tokens: 300 }, content: [{ type: 'text', text: JSON.stringify(x) }] })

test('createOrdenadorIA: pede com esquema e devolve a ordem; sem cliente fica indisponível', async () => {
  const resposta = { fragmentos: [{ fragmento: 0, eixo: 'norte-sul', ordem: ['b', 'a'] }], justificativa: 'A 2002 encosta na estrada.' }, pedidos = []
  const ord = createOrdenadorIA({ cliente: clienteFalso(ok(resposta), pedidos) })
  assert.equal(ord.disponivel, true)
  assert.deepEqual(await ord.ordenar('Pedaço 0: 54 ha'), { ...resposta, fonte: 'ia' })
  const p = pedidos[0]
  assert.equal(p.model, 'claude-opus-5-5'); assert.deepEqual(p.output_config.format, { type: 'json_schema', schema: ESQUEMA_ORDEM })
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']); assert.equal(p.fallbacks, 'default')
  assert.match(p.messages[0].content.at(-1).text, /Pedaço 0: 54 ha/)
  const fechado = s => (s.type === 'object' ? s.additionalProperties === false && Object.keys(s.properties).every(k => s.required.includes(k)) && Object.values(s.properties).every(fechado) : s.type === 'array' ? fechado(s.items) : true)
  assert.ok(fechado(ESQUEMA_ORDEM))
  // a API recusa o esquema: segunda tentativa com o JSON no texto
  let n = 0
  const erro = Object.assign(new Error('400 The compiled grammar is too large'), { status: 400 })
  const r = await createOrdenadorIA({ cliente: clienteFalso(() => { if (++n === 1) throw erro; return { stop_reason: 'end_turn', content: [{ type: 'text', text: `Segue: ${JSON.stringify(resposta)}` }] } }) }).ordenar('x')
  assert.equal(n, 2); assert.deepEqual(r.fragmentos, resposta.fragmentos)
  await assert.rejects(createOrdenadorIA({ cliente: clienteFalso({ stop_reason: 'refusal', content: [] }) }).ordenar('x'), /recusa/)
  const sem = createOrdenadorIA({})
  assert.equal(sem.disponivel, false); await assert.rejects(sem.ordenar('x'))
})

test('impressaoDivisao: curta, estável e muda com o contorno do CAR ou as parcelas', () => {
  const i = impressaoDivisao(QUADRADO, ['p1', 'p2'])
  assert.match(i, /^[0-9a-f]{12}$/)
  assert.equal(impressaoDivisao(QUADRADO, ['p2', 'p1']), i)
  assert.notEqual(impressaoDivisao(q(-54.27, -28.31, 0.011), ['p1', 'p2']), i)
  assert.notEqual(impressaoDivisao(QUADRADO, ['p1']), i)
})

test('ordemPorRegras: pedaço de área mais parecida, eixo pelo lado mais comprido, vizinho citado puxa para o seu lado', () => {
  const alto = retangulo(-54.265, -28.31, -54.26, -28.30), largo = retangulo(-54.25, -28.31, -54.24, -28.308)
  const frs = [{ geom: alto, areaHa: areaHaGeom(alto) }, { geom: largo, areaHa: areaHaGeom(largo) }]
  const ps = [pend('p', '1', 4), pend('g', '2', 30), pend('m', '3', 18)]
  const o = ordemPorRegras(frs, ps)
  assert.equal(o.fonte, 'regras'); assert.ok(o.justificativa)
  assert.deepEqual(o.fragmentos, [{ fragmento: 0, eixo: 'norte-sul', ordem: ['p', 'g'] }, { fragmento: 1, eixo: 'leste-oeste', ordem: ['m'] }])
  // g diz que ao norte está a matrícula 999, que é o vizinho do norte do pedaço: g vai para o norte
  frs[0].vizinhos = { norte: ['Fazenda Norte (parcela SIGEF, matrícula 999)'], sul: [], leste: [], oeste: [] }
  ps[1].confrontacoes = [{ direcao: 'norte', confrontante: 'Fazenda Norte', matricula: '999' }]
  assert.deepEqual(ordemPorRegras(frs, ps).fragmentos[0].ordem, ['g', 'p'])
})

test('[foco] recorte não deixa "cabelo" (ponta de largura zero) onde as bordas quase coincidem', () => {
  // a parte da parcela no CAR volta de UTM com ~0,1 mm de diferença nas bordas que coincidem com as do CAR
  const livre = tirar(QUADRADO, recortar(OESTE, QUADRADO))
  assert.equal(livre.type, 'Polygon'); assert.equal(livre.coordinates.length, 1)
  assert.equal(livre.coordinates[0].length, 5, JSON.stringify(livre.coordinates))
  assert.equal(perimetro(livre, { tolerancia: 0 }).vertices, 4)
  const [frag] = fragmentos({ type: 'MultiPolygon', coordinates: [livre.coordinates] })
  assert.equal(frag.coordinates[0].length, 5)
})

test('pendente sem pedaço possível não derruba a ordem da IA; avisa que não coube', () => {
  // o SIGEF cobre todo o CAR: a pendente não tem onde ficar; a ordem (vazia) da IA continua valendo
  const d = montar({ sigef: [{ ...SIGEF_OESTE, geom: QUADRADO }], pendentes: [pend('a', '1', 10)], ordem: { fragmentos: [], justificativa: 'Nada a dividir.', fonte: 'ia' } })
  assert.equal(d.ordem.fonte, 'ia'); assert.equal(d.fragmentos.length, 0)
  assert.ok(d.avisos.some(x => /não coube/.test(x))); assert.ok(!d.avisos.some(x => /regras/.test(x)), d.avisos.join(' | '))
  conferirInvariantes(d)
})

// ---------------------------------------------------------------------------------------------
// Fix round 1: limpeza limitada, desenho SIGEF original, pendente sem área, falha por item
// ---------------------------------------------------------------------------------------------
// desenhos em metros (UTM fuso 21) levados a lat/long pelo inverso exato
const E0 = 400000, N0 = 6870000
const doMetro = pts => ({ type: 'Polygon', coordinates: [[...pts, pts[0]].map(([e, n]) => deUTM(e, n, 21))] })
// quadrado de 2 km com o lado norte num arco de raio R (bojo para o norte), um vértice a cada `passo` metros
function quadradoComArco(R = 10000, L = 2000, passo = 1) {
  const th = Math.asin(L / 2 / R), n = Math.round(2 * R * th / passo), cy = N0 + L - R * Math.cos(th), arco = []
  for (let i = 1; i < n; i++) { const t = -th + 2 * th * i / n; arco.push([E0 + L / 2 + R * Math.sin(t), cy + R * Math.cos(t)]) }
  return doMetro([[E0, N0], [E0, N0 + L], ...arco, [E0 + L, N0 + L], [E0 + L, N0]])
}
const GRANDE = retangulo(-59, -29.5, -57, -27)
const nVertices = g => partesDe(g).reduce((s, p) => s + p[0].length, 0)
const partesDe = g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)

test('[foco] limpeza não come curva densa: arco de R = 10 km com vértice a cada 1 m fica inteiro', () => {
  const g = quadradoComArco(), r = recortar(g, GRANDE)
  assert.ok(proximo(areaHaGeom(r) / areaHaGeom(g), 1, 1e-4), `${areaHaGeom(r)} vs ${areaHaGeom(g)}`)
  assert.ok(nVertices(r) >= nVertices(g) - 2, `${nVertices(r)} de ${nVertices(g)} vértices`)
  // círculo de R = 2 km com um vértice a cada ~0,3 m (≈ 42 mil vértices)
  const circ = doMetro(Array.from({ length: 42000 }, (_, i) => [E0 + 2000 * Math.cos(2 * Math.PI * i / 42000), N0 + 2000 * Math.sin(2 * Math.PI * i / 42000)]))
  const rc = recortar(circ, GRANDE)
  assert.ok(proximo(areaHaGeom(rc) / areaHaGeom(circ), 1, 1e-4)); assert.ok(nVertices(rc) >= nVertices(circ) - 2, String(nVertices(rc)))
})

test('[foco] marco SIGEF a 12 cm da reta de 2 km continua na parte dentro do CAR; CAR com arco fecha a conta', () => {
  const car = quadradoComArco()
  // parcela de 2 km × 1 km no sul do CAR, com um marco de três pontos 12 cm ao norte do meio do lado sul
  const marcoM = [E0 + 1000, N0 + 10.12], sig = doMetro([[E0, N0 + 10], [E0 + 1000, N0 + 10.12], [E0 + 2000, N0 + 10], [E0 + 2000, N0 + 1010], [E0, N0 + 1010]])
  const marco = deUTM(...marcoM, 21)
  const d = montarDivisao({ car: { ...CAR, geom: car }, sigef: [{ id: 'pm', mats: ['77'], cns: '1', nome: 'Marcos', geom: sig }], pendentes: [pend('a', '1', 100)], ordem: null, achar: acharFalso })
  const p = peca(d, 'sigef:pm')
  assert.ok(partesDe(p.geomNoCar).some(q => q[0].some(([x, y]) => Math.abs(x - marco[0]) < 1e-9 && Math.abs(y - marco[1]) < 1e-9)), 'o marco ficou')
  assert.ok(Math.abs(p.areaNoCarHa - areaHaGeom(sig)) < 0.001, `${p.areaNoCarHa} vs ${areaHaGeom(sig)}`)
  assert.ok(proximo(d.car.areaHa, areaHaGeom(car), 1e-3), "a área do CAR com arco fica inteira")
  conferirInvariantes(d)
  assert.ok(proximo(d.livre.areaHa + p.areaNoCarHa + peca(d, 'mat:a').areaNoCarHa, d.car.areaHa, d.car.areaHa * 1e-4), 'o arco não perdeu área')
})

test('desenho SIGEF consertado: o original fica como desenho da matrícula; o consertado só serve ao recorte', () => {
  // ponta dobrada: o anel desce 50 m para dentro da parcela e volta pelo mesmo caminho
  const dobrada = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.27, -28.30], [-54.2675, -28.30], [-54.2675, -28.3005], [-54.2675, -28.30], [-54.265, -28.30], [-54.265, -28.31], [-54.27, -28.31]]] }
  const original = JSON.parse(JSON.stringify(dobrada))
  const d = montar({ sigef: [{ ...SIGEF_OESTE, geom: dobrada }] }), p = peca(d, 'sigef:p1')
  assert.ok(d.avisos.some(x => /ponta dobrada/.test(x)), d.avisos.join(' | '))
  assert.deepEqual(p.geomMatricula, original, 'coordenadas certificadas intactas'); assert.equal(p.conferir, false)
  assert.ok(proximo(p.areaMatriculaHa, areaHaGeom(OESTE), 0.05) && proximo(p.areaNoCarHa, areaHaGeom(OESTE), 0.05)); assert.ok(p.foraDoCarHa < 0.01)
  conferirInvariantes(d)
})

test('regras: pendente sem área vai para o pedaço com mais sobra, depois das que têm área', () => {
  // faixa SIGEF que atravessa o CAR de sul a norte: sobram o quarto oeste (≈ 27,2 ha) e a metade leste (≈ 54,4 ha)
  const faixa = retangulo(-54.2675, -28.311, -54.265, -28.299)
  const d = montar({ sigef: [{ ...SIGEF_OESTE, geom: faixa }], pendentes: [pend('x', '1', 54), pend('y', '2', null)] })
  assert.equal(d.fragmentos.length, 2)
  const [grande, pequeno] = d.fragmentos
  assert.deepEqual(grande.pecas, ['mat:x']); assert.deepEqual(pequeno.pecas, ['mat:y'])
  assert.ok(proximo(peca(d, 'mat:y').areaNoCarHa, pequeno.areaHa, 0.05), String(peca(d, 'mat:y').areaNoCarHa))
  conferirInvariantes(d)
})

test('entrada torta é normalizada; falha num item só tira aquele item, com aviso e erro técnico à parte', () => {
  // matrículas como texto, área como texto
  const d = montar({ pendentes: [{ id: 7, matriculas: '123', areaAlvoHa: '20', extra: 'ignorado' }] }), p = peca(d, 'mat:7')
  assert.ok(p, 'a pendente virou peça'); assert.deepEqual(p.matriculas, ['123']); assert.ok(proximo(p.areaNoCarHa, 20, 0.1))
  assert.deepEqual(d.erros, [])
  // parcela com coordenadas absurdas: não cruza o CAR, sai com aviso; o resto da divisão é montado
  const absurda = { id: 'px', mats: ['9'], cns: '', nome: 'Torta', geom: retangulo(1e300, 1e300, 2e300, 2e300) }
  // parcela cujo desenho falha ao ser lido (como um desenho da base que não decodifica) e certidão com vértice nulo:
  // cada uma sai sozinha, com aviso na tela e a mensagem técnica em `erros`
  const quebrada = { id: 'pq', mats: ['8'], cns: '', nome: 'Quebrada', geom: { type: 'Polygon', get coordinates() { throw new Error('desenho ilegível na base') } } }
  const certidaoRuim = pend('c', '7', 10, { perimetro: { sistema: 'SIRGAS 2000', vertices: [null, { nome: 'P2', lat: -28.305, lng: -54.262 }] } })
  const d2 = montar({ sigef: [absurda, quebrada, SIGEF_OESTE], pendentes: [pend('a', '1', 20), certidaoRuim] })
  assert.ok(peca(d2, 'sigef:p1') && peca(d2, 'mat:a'), 'o resto foi montado')
  assert.equal(peca(d2, 'sigef:px'), undefined); assert.equal(peca(d2, 'sigef:pq'), undefined)
  assert.ok(d2.avisos.some(x => /Torta/.test(x) && /de fora/.test(x)), d2.avisos.join(' | '))
  assert.ok(d2.avisos.some(x => /Quebrada/.test(x) && /de fora/.test(x)), d2.avisos.join(' | '))
  assert.equal(peca(d2, 'mat:c').origem, 'proposta', 'a certidão ruim entra na proposta')
  assert.ok(d2.avisos.some(x => /coordenadas da certidão da matrícula 7/.test(x)), d2.avisos.join(' | '))
  assert.ok(d2.erros.some(x => /pq/.test(x) && /ilegível/.test(x)) && d2.erros.some(x => /certidão c/.test(x)), JSON.stringify(d2.erros))
  assert.ok(!d2.avisos.some(x => /ilegível|TypeError|null/.test(x)), 'mensagem técnica não vai para a tela')
  conferirInvariantes(d2)
})

test('Separar parcela SIGEF consertada (laço): a certidão entra como parte separada, sem erro', () => {
  const laco = { type: 'Polygon', coordinates: [[[-54.27, -28.31], [-54.265, -28.30], [-54.265, -28.31], [-54.27, -28.30], [-54.27, -28.31]]] }
  const rect = retangulo(-54.2695, -28.306, -54.2685, -28.304)
  const d = montar({ sigef: [{ ...SIGEF_OESTE, mats: ['1001', '1002'], geom: laco }], pendentes: [pend('c', '1001', areaHaGeom(rect), { perimetro: perimetroDe(rect), dentroDe: 'sigef:p1' })] })
  const c = peca(d, 'mat:c')
  assert.equal(c.origem, 'certidao', JSON.stringify(d.avisos)); assert.equal(c.separadaDe, 'sigef:p1'); assert.equal(c.conferir, true)
  assert.ok(proximo(c.areaMatriculaHa, areaHaGeom(rect), 0.05)); assert.deepEqual(d.erros, [])
  conferirInvariantes(d)
})

test('[foco] Separar parcela SIGEF que passa para fora do CAR: resto e parte separada dizem quanto e que a borda do CAR não é certificada', () => {
  // parcela de ~98 ha com as matrículas 1001 e 1002, ~44% dela a oeste, fora do CAR (sonda resto.mjs)
  const parcela = retangulo(-54.274, -28.31, -54.265, -28.30), fora = Math.round(areaHaGeom(tirar(parcela, QUADRADO)) * 1e4) / 1e4
  const d = montar({ sigef: [{ id: 'p1', mats: ['1001', '1002'], cns: '', nome: 'Faz', geom: parcela }], pendentes: [pend('x', '1001', 20, { dentroDe: 'sigef:p1' })] })
  const resto = peca(d, 'sigef:p1:resto'), x = peca(d, 'mat:x')
  const motivo = `A parcela SIGEF passa ${fora.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha para fora deste CAR; este memorial descreve só a parte dentro dele, e a borda do CAR não é certificada.`
  assert.ok(fora > 40, String(fora))
  for (const p of [resto, x]) {
    assert.ok(p, d.pecas.map(q => q.id).join(' ')); assert.equal(p.conferir, true)
    assert.ok(p.motivos.includes(motivo), `${p.id}: ${p.motivos.join(' | ')}`); assert.equal(p.parcelaForaDoCarHa, fora)
  }
  // o resto continua recortado ao CAR (a matrícula dele é a parte no CAR)
  assert.equal(resto.foraDoCarHa, 0); assert.deepEqual(resto.geomMatricula, resto.geomNoCar)
  conferirInvariantes(d)
  // parcela toda dentro do CAR: nada muda
  const d2 = montar({ sigef: [{ ...SIGEF_OESTE, mats: ['1001', '1002'] }], pendentes: [pend('x', '1001', 20, { dentroDe: 'sigef:p1' })] })
  for (const p of [peca(d2, 'sigef:p1:resto'), peca(d2, 'mat:x')]) { assert.ok(!p.motivos.some(m => /para fora deste CAR/.test(m)), p.motivos.join(' | ')); assert.equal('parcelaForaDoCarHa' in p, false) }
})

test('[foco] a mesma matrícula duas vezes na lista (ids diferentes): fica uma só peça, a com leitura, com aviso', () => {
  // sonda dup.mjs: a 6919 digitada (com área-alvo) e a mesma 6919 lida da certidão
  const d = montar({ sigef: [], pendentes: [pend('n1', '6919', 30, { cns: '', areaAlvoHa: 25 }), pend('l-abc', '6.919', 30, { cns: '09.961-4', leituraId: 'abc', areaAlvoHa: null })] })
  assert.deepEqual(d.pecas.map(p => p.id), ['mat:l-abc'], d.avisos.join(' | '))
  const p = peca(d, 'mat:l-abc')
  assert.equal(p.leituraId, 'abc'); assert.ok(proximo(p.areaNoCarHa, 25, 0.1), `herda a área-alvo da outra linha: ${p.areaNoCarHa}`)
  assert.ok(d.avisos.includes('A matrícula 6.919 apareceu duas vezes; ficou uma só.'), d.avisos.join(' | '))
  conferirInvariantes(d)
  // a com perímetro ganha da digitada, na posição da primeira; três vezes dão um aviso só
  const NE = retangulo(-54.265, -28.305, -54.26, -28.30)
  const d2 = montar({ sigef: [], pendentes: [pend('a', '6919', 20), pend('b', '7000', 10), pend('c', '06919', areaHaGeom(NE), { perimetro: perimetroDe(NE) }), pend('e', '6919', 5)] })
  assert.deepEqual(d2.pecas.map(p => p.id).sort(), ['mat:b', 'mat:c']); assert.equal(peca(d2, 'mat:c').origem, 'certidao')
  assert.equal(d2.avisos.filter(a => /apareceu duas vezes/.test(a)).length, 1, d2.avisos.join(' | '))
  // outro cartório é outra matrícula: as duas ficam
  const d3 = montar({ sigef: [], pendentes: [pend('x', '6919', 20, { cns: '11.111-1' }), pend('y', '6919', 20, { cns: '09.961-4' })] })
  assert.deepEqual(d3.pecas.map(p => p.id).sort(), ['mat:x', 'mat:y']); assert.ok(!d3.avisos.some(a => /duas vezes/.test(a)))
  // várias matrículas na mesma linha: o mesmo conjunto, no plural
  const d4 = montar({ sigef: [], pendentes: [pend('m', '1', 20, { matriculas: ['6001', '6002'] }), pend('n', '1', 20, { matriculas: ['6.002', '6.001'], leituraId: 'L' })] })
  assert.deepEqual(d4.pecas.map(p => p.id), ['mat:n']); assert.ok(d4.avisos.includes('As matrículas 6.001 e 6.002 apareceram duas vezes; ficou uma só.'), d4.avisos.join(' | '))
})

test('cortarNaCaixa: o recorte de uma peça pequena contra o desenho na caixa (com folga) é o mesmo que contra o desenho inteiro', () => {
  // CAR em U (côncavo: a caixa corta os dois braços), com um furo e uma segunda gleba longe
  const U = { type: 'MultiPolygon', coordinates: [
    [[[-54.30, -28.31], [-54.30, -28.27], [-54.29, -28.27], [-54.29, -28.30], [-54.28, -28.30], [-54.28, -28.27], [-54.27, -28.27], [-54.27, -28.31], [-54.30, -28.31]],
      [[-54.297, -28.305], [-54.293, -28.305], [-54.293, -28.302], [-54.297, -28.302], [-54.297, -28.305]]],
    [[[-54.10, -28.10], [-54.10, -28.09], [-54.09, -28.09], [-54.10, -28.10]]]] }
  for (const parcela of [retangulo(-54.2985, -28.307, -54.2715, -28.285), retangulo(-54.296, -28.304, -54.294, -28.296), retangulo(-54.31, -28.32, -54.285, -28.29)]) {
    const [x0, y0, x1, y1] = [Math.min(...parcela.coordinates[0].map(c => c[0])), Math.min(...parcela.coordinates[0].map(c => c[1])), Math.max(...parcela.coordinates[0].map(c => c[0])), Math.max(...parcela.coordinates[0].map(c => c[1]))]
    const j = cortarNaCaixa(U, [x0 - 1e-4, y0 - 1e-4, x1 + 1e-4, y1 + 1e-4])
    assert.ok(Math.abs(areaHaGeom(recortar(parcela, j)) - areaHaGeom(recortar(parcela, U))) < 1e-6, `${areaHaGeom(recortar(parcela, j))} vs ${areaHaGeom(recortar(parcela, U))}`)
    assert.ok(j.coordinates.flat(3).length < U.coordinates.flat(3).length, 'a gleba longe ficou de fora')
  }
  // inteiro dentro: os mesmos anéis; fora: null
  assert.deepEqual(cortarNaCaixa(QUADRADO, [-55, -29, -54, -28]), QUADRADO)
  assert.equal(cortarNaCaixa(QUADRADO, [-50, -29, -49, -28]), null)
})

// CAR em pente: dentes ao norte (a caixa de uma parcela corta vários, o anel sai e volta), borda sul serrilhada (2 mil
// vértices) e um furo
function pente({ dentes = 40, serra = 2000 } = {}) {
  const x0 = -54.30, x1 = -54.20, y0 = -28.40, yVao = -28.35, y1 = -28.30, w = (x1 - x0) / (2 * dentes), anel = []
  for (let i = 0; i <= serra; i++) anel.push([x0 + (x1 - x0) * i / serra, y0 + (i % 2 ? 0.0005 : 0)])
  for (let k = 2 * dentes - 1; k >= 0; k--) { const y = k % 2 ? yVao : y1; anel.push([x0 + (k + 1) * w, y], [x0 + k * w, y]) }
  anel.push(anel[0])
  return { type: 'Polygon', coordinates: [anel, retangulo(-54.25, -28.39, -54.248, -28.388).coordinates[0]] }
}
test('recortarNoContorno e tirarDoContorno: o mesmo que recortar e tirar com o CAR inteiro, também nas peças da montagem', () => {
  const car = pente(), fora = retangulo(-54.10, -28.40, -54.09, -28.39)
  const parcelas = {
    A: retangulo(-54.29, -28.37, -54.26, -28.31),        // atravessa dentes e vãos do pente: parte fora do CAR
    B: retangulo(-54.215, -28.39, -54.19, -28.36),       // passa da borda leste
    C: retangulo(-54.255, -28.3995, -54.24, -28.385),    // na borda serrilhada, com o furo
    D: fora                                              // longe do CAR
  }
  assert.ok(car.coordinates[0].length > 2000)
  for (const g of [...Object.values(parcelas), retangulo(-54.31, -28.41, -54.19, -28.29)]) {
    assert.ok(Math.abs(areaHaGeom(recortarNoContorno(g, car)) - areaHaGeom(recortar(g, car))) < 1e-6, `${areaHaGeom(recortarNoContorno(g, car))} vs ${areaHaGeom(recortar(g, car))}`)
    assert.ok(Math.abs(areaHaGeom(tirarDoContorno(g, car)) - areaHaGeom(tirar(g, car))) < 1e-6, `${areaHaGeom(tirarDoContorno(g, car))} vs ${areaHaGeom(tirar(g, car))}`)
  }
  assert.equal(recortarNoContorno(fora, car), null); assert.ok(proximo(areaHaGeom(tirarDoContorno(fora, car)), areaHaGeom(fora), 1e-6))
  // a montagem: cada peça SIGEF com a parte no CAR e a parte fora como no recorte contra o CAR inteiro
  const d = montarDivisao({ car: { id: 'CAR:P', car: 'RS-P', geom: car }, sigef: Object.entries(parcelas).map(([id, geom]) => ({ id, mats: [id], cns: '1', nome: `Parcela ${id}`, geom })) })
  assert.deepEqual(d.pecas.map(p => p.parcelaId).sort(), ['A', 'B', 'C']); assert.ok(d.avisos.some(a => /Parcela D.*não cruza/.test(a)), d.avisos.join(' | '))
  for (const p of d.pecas) {
    const s = parcelas[p.parcelaId]
    assert.ok(proximo(p.areaNoCarHa, areaHaGeom(recortar(s, car)), 0.001), `${p.parcelaId}: ${p.areaNoCarHa}`)
    assert.ok(proximo(p.foraDoCarHa, areaHaGeom(tirar(s, car)), 0.001), `${p.parcelaId}: ${p.foraDoCarHa}`)
    assert.ok(p.foraDoCarHa > 1, `${p.parcelaId} passa do CAR`)
  }
  const soma = d.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + d.livre.areaHa
  assert.ok(proximo(soma / d.car.areaHa, 1, 0.005), `${soma} vs ${d.car.areaHa}`)
})

// ---------------------------------------------------------------------------------------------
// Fix round 2: limite acumulado da limpeza; desenho da certidão como lido; entrada torta
// ---------------------------------------------------------------------------------------------
const ruido = (semente = 12345) => () => ((semente = (semente * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5
// quadrado [1000, 2000] × [0, 1000] m com uma espora a oeste: ponta em (0, 0), braço sul com vértice a cada 1 m
// (± 1 mm de ruído) e braço norte de um lado só, abrindo `graus`
function espora(graus, rnd = ruido()) {
  const t = Math.tan(graus * Math.PI / 180), sul = []
  for (let x = 1; x < 1000; x++) sul.push([E0 + x, N0 + 0.002 * rnd()])
  return doMetro([[E0, N0], ...sul, [E0 + 1000, N0], [E0 + 2000, N0], [E0 + 2000, N0 + 1000], [E0 + 1000, N0 + 1000], [E0 + 1000, N0 + 1000 * t]])
}

test('[foco] limpeza não roe espora fina de verdade: 0,3° com braço denso e ruidoso perde < 0,01 ha', () => {
  const g = espora(0.3), a0 = areaHaGeom(g)
  for (const [caminho, r] of [['fragmentos', fragmentos(g)[0]], ['recortar', recortar(g, GRANDE)]]) {
    assert.ok(a0 - areaHaGeom(r) < 0.01, `${caminho}: perdeu ${(a0 - areaHaGeom(r)).toFixed(4)} ha`)
    const oeste = Math.min(...partesDe(r).flatMap(p => p[0]).map(([x, y]) => paraUTM(x, y, 21)[0] - E0))
    assert.ok(oeste < 25, `${caminho}: a ponta recuou ${oeste.toFixed(1)} m`)
  }
  assert.ok(proximo(areaHaGeom(g) - 100, 0.5 * 1000 * 1000 * Math.tan(0.3 * Math.PI / 180) / 1e4, 0.01), 'espora ≈ 0,262 ha')
})

test('[foco] ponta a ponta: CAR de borda densa e ruidosa, SIGEF que se afasta 0,3° dela: o livre não some', () => {
  const rnd = ruido(777), leste = []
  for (let y = 1; y < 2000; y++) leste.push([E0 + 2000 + 0.002 * rnd(), N0 + y])
  const car = doMetro([[E0, N0], [E0 + 2000, N0], ...leste, [E0 + 2000, N0 + 2000], [E0, N0 + 2000]])
  const t = Math.tan(0.3 * Math.PI / 180), xEm = y => E0 + 2000 - (y - 500) * t
  const sig = doMetro([[E0 - 10, N0 - 10], [xEm(-10), N0 - 10], [xEm(2010), N0 + 2010], [E0 - 10, N0 + 2010]])
  const d = montarDivisao({ car: { ...CAR, geom: car }, sigef: [{ id: 's', mats: ['5'], cns: '1', nome: 'S', geom: sig }], pendentes: [], ordem: null, achar: acharFalso })
  const verdade = 0.5 * 1500 * 1500 * t / 1e4   // ≈ 0,589 ha entre a borda do CAR e a da parcela
  assert.ok(Math.abs(d.livre.areaHa - verdade) < 0.01, `livre ${d.livre.areaHa} ha, esperado ≈ ${verdade.toFixed(4)} ha`)
  conferirInvariantes(d)
})

test('certidão com desenho consertado: o desenho da matrícula é o lido; o consertado só serve ao recorte', () => {
  // NE com uma ponta dobrada no lado norte: desce 55 m e volta pelo mesmo caminho
  const NE = retangulo(-54.265, -28.305, -54.26, -28.30), [p0, p1, ...resto] = NE.coordinates[0]
  const dobrada = { type: 'Polygon', coordinates: [[p0, p1, [-54.264, -28.30], [-54.264, -28.3005], [-54.264, -28.30], ...resto]] }
  const lido = poligonoDoPerimetro(perimetroDe(dobrada)).geom
  const d = montar({ pendentes: [pend('c', '3003', areaHaGeom(NE), { perimetro: perimetroDe(dobrada) })] }), p = peca(d, 'mat:c')
  assert.equal(p.origem, 'certidao'); assert.equal(p.conferir, true); assert.ok(p.motivos.some(m => /corrigido/.test(m)), p.motivos.join(' | '))
  assert.deepEqual(p.geomMatricula, lido, 'coordenadas como lidas da certidão')
  assert.ok(proximo(p.areaMatriculaHa, areaHaGeom(NE), 0.05) && proximo(p.areaNoCarHa, areaHaGeom(NE), 0.05)); assert.ok(p.foraDoCarHa < 0.01)
  conferirInvariantes(d)
})

test('entrada torta não escapa: confrontações em texto e área "1.234,5"', () => {
  let d
  assert.doesNotThrow(() => { d = montar({ pendentes: [pend('a', '1', 20, { perimetro: { confrontacoes: 'ao norte com X' } }), pend('b', '2', 20, { confrontacoes: 'ao sul com Y' })] }) })
  assert.ok(peca(d, 'mat:a') && peca(d, 'mat:b')); assert.deepEqual(d.erros, [])
  const d2 = montar({ sigef: [], pendentes: [{ id: 'c', matriculas: ['3'], areaAlvoHa: '1.234,5' }] })
  assert.ok(d2.avisos.some(x => /1\.234,5 ha/.test(x) && /faltam/.test(x)), d2.avisos.join(' | '))
})

test('[foco] sem cabelo em borda comum longa: CAR − SIGEF que divide os cantos oeste (1,95 a 4,9 km)', () => {
  for (const [lado, frac] of [[0.02, 0.5], [0.02, 0.9], [0.025, 0.5], [0.03, 0.5], [0.035, 0.5], [0.05, 0.5]]) {
    const y0 = -28.31, y1 = y0 + lado, xs = -54.27 + lado * frac, xc = -54.27 + lado, rot = `${(lado * 97.7).toFixed(2)} km, SIGEF até ${frac}`
    const car = retangulo(-54.27, y0, xc, y1), sig = retangulo(-54.27, y0, xs, y1)
    const livre = tirar(car, sig)
    assert.equal(livre.type, 'Polygon', rot); assert.equal(livre.coordinates[0].length, 5, `${rot}: ${JSON.stringify(livre.coordinates)}`)
    for (const [x, y] of livre.coordinates[0]) assert.ok((x === xs || x === xc) && (y === y0 || y === y1), `${rot}: vértice fora das linhas comuns ${x} ${y}`)
    const d = montarDivisao({ car: { ...CAR, geom: car }, sigef: [{ id: 's', mats: ['1'], cns: '', nome: 'S', geom: sig }], pendentes: [pend('x', '2', 5), pend('y', '3', 5)], ordem: null, achar: null })
    const v = d.fragmentos[0].vizinhos
    assert.deepEqual([v.norte, v.sul, v.oeste], [[], [], ['matrícula 1 (neste CAR)']], `${rot}: ${JSON.stringify(v)}`)
    for (const p of d.pecas.filter(q => q.origem === 'proposta')) assert.ok(perimetro(p.geomMatricula).vertices <= 5, `${rot}: ${p.id} com lado falso`)
    conferirInvariantes(d)
  }
})

// ---------------------------------------------------------------------------------------------
// Fix round 4: a busca do corte alcança as duas pontas de fragmento grande
// ---------------------------------------------------------------------------------------------
// quadrado de `km` de lado centrado em (lng, lat), desenhado em metros (fuso 21) e levado a lat/long
function quadradoKm(km, lng, lat) {
  const [e, n] = paraUTM(lng, lat, 21), h = km * 500
  return doMetro([[e - h, n - h], [e - h, n + h], [e + h, n + h], [e + h, n - h]])
}

test('[foco] corte alcança 1 ha nas duas pontas de fragmento de 10 e 20 km (os dois eixos)', () => {
  // a reta de corte é reta em lat/long e encurva em metros: perto das pontas sobrava uma faixa que a busca não alcançava.
  // [A − 1]: o último alvo (1 ha) é o resto, na ponta final; [1]: o primeiro, na ponta inicial (a leste do meridiano central)
  for (const [lng, lat] of [[-57, -28.3], [-55.2, -28.3], [-59.5, -13]]) for (const km of [10, 20]) for (const eixo of ['norte-sul', 'leste-oeste']) {
    const g = quadradoKm(km, lng, lat), A = areaHaGeom(g)
    for (const alvos of [[A - 1], [1]]) {
      const areas = cortarPorArea(g, alvos, eixo).pecas.map(p => (p ? areaHaGeom(p) : 0)), esperado = [...alvos, A - alvos.reduce((s, v) => s + v, 0)]
      esperado.forEach((v, i) => assert.ok(proximo(areas[i], v, 0.05), `${km} km em ${lng} ${lat}, ${eixo}, alvos ${alvos.map(Math.round)}: peça ${i} com ${areas[i].toFixed(3)} ha, esperado ${v.toFixed(3)}`))
    }
  }
})

test('[foco] ponta a ponta: CAR de 10 km com alvos 9998 + 2 ha e 9000 + 997 ha: as peças batem com os alvos', () => {
  // o quadrado tem os dois lados iguais: o eixo vem na ordem, para não depender de qual lado sai maior por arredondamento
  const car = quadradoKm(10, -57, -28.3)
  for (const eixo of ['norte-sul', 'leste-oeste']) for (const alvos of [[9998, 2], [9000, 997]]) {
    const ordem = { fragmentos: [{ fragmento: 0, eixo, ordem: ['p0', 'p1'] }], justificativa: 'teste', fonte: 'ia' }
    const d = montarDivisao({ car: { ...CAR, geom: car }, sigef: [], pendentes: alvos.map((a, i) => pend(`p${i}`, String(i + 1), a)), ordem, achar: null }), rot = `${eixo}, alvos ${alvos}`
    assert.equal(d.ordem.fonte, 'ia', rot)
    alvos.forEach((a, i) => assert.ok(proximo(peca(d, `mat:p${i}`).areaNoCarHa, a, 0.05), `${rot}: p${i} com ${peca(d, `mat:p${i}`).areaNoCarHa} ha`))
    assert.ok(proximo(d.livre.areaHa, d.car.areaHa - alvos[0] - alvos[1], 0.05), `${rot}: livre ${d.livre.areaHa} ha`)
    conferirInvariantes(d)
  }
})

// ---------------------------------------------------------------------------------------------
// Fix round 5: área medida com os lados longos subdivididos em lat/long (as partes fecham com o todo)
// ---------------------------------------------------------------------------------------------
// faixa de `km` × `wKm`: lado norte de um segmento só, sobre o paralelo `lat`; lado sul denso (um vértice a cada 50 m)
function faixa(lng0, lat, km, wKm) {
  const dL = km / (111.32 * Math.cos(lat * Math.PI / 180)), dW = wKm / 110.6, n = Math.ceil(km * 20)
  const sul = Array.from({ length: n + 1 }, (_, i) => [lng0 + dL * (n - i) / n, lat - dW])
  return { type: 'Polygon', coordinates: [[[lng0, lat], [lng0 + dL, lat], ...sul, [lng0, lat]]] }
}
const somaPartes = d => d.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + d.livre.areaHa

test('[foco] partes + livre = CAR (0,05%) com lado longo de um segmento só: 4 propostas e cantos SIGEF sobre ele', () => {
  // a corda em UTM de um lado de 30 km sobre o paralelo passa metros longe dele: vértice novo nesse lado (fim de corte,
  // canto de parcela) mudava a área medida das partes, que deixavam de fechar com o CAR
  const lat = -28.3, km = 30, lng0 = -57.2, car = faixa(lng0, lat, km, 1), A = areaHaGeom(car)
  const dL = km / (111.32 * Math.cos(lat * Math.PI / 180)), sig = { id: 's', mats: ['9'], cns: '', nome: 'S', geom: retangulo(lng0 + dL / 3, lat - 0.5 / 110.6, lng0 + 2 * dL / 3, lat) }
  const casos = [['4 propostas', montarDivisao({ car: { ...CAR, geom: car }, sigef: [], pendentes: [1, 2, 3, 4].map(i => pend(`p${i}`, String(i), A / 4)), ordem: null, achar: null })],
    ['cantos SIGEF no lado longo', montarDivisao({ car: { ...CAR, geom: car }, sigef: [sig], pendentes: [], ordem: null, achar: null })]]
  const fora = casos.filter(([, d]) => !proximo(somaPartes(d) / d.car.areaHa, 1, 0.0005))
    .map(([rot, d]) => `${rot}: partes + livre − CAR = ${(somaPartes(d) - d.car.areaHa).toFixed(3)} ha (${((somaPartes(d) / d.car.areaHa - 1) * 100).toFixed(3)}%)`)
  assert.deepEqual(fora, [])
  assert.equal(casos[0][1].pecas.length, 4); assert.ok(peca(casos[1][1], 'sigef:s'))
  for (const [, d] of casos) conferirInvariantes(d)
})

test('área de quadrado comum fica a mesma (1e-6) com os lados subdivididos', () => {
  const pelasCordas = g => { const m = g.coordinates[0].map(([x, y]) => paraUTM(x, y, 21)); let s = 0; for (let i = 0, j = m.length - 1; i < m.length; j = i++) s += (m[j][0] + m[i][0]) * (m[j][1] - m[i][1]); return Math.abs(s) / 2 / 1e4 }
  for (const g of [QUADRADO, quadradoKm(10, -57, -28.3), quadradoKm(20, -55.2, -13)]) {
    assert.ok(proximo(areaHaGeom(g) / pelasCordas(g), 1, 1e-6), `${areaHaGeom(g)} vs ${pelasCordas(g)}`)
  }
})

test('[foco] bordas quase coincidentes: polygon-clipping lança e o recorte refaz na grade de 1e-9°, sem quebrar as contas', () => {
  // reduzido do PUT de um CAR real de Carazinho: a peça (recorte do CAR, coordenadas na 15ª casa) tirada do próprio CAR
  const peca = { type: 'MultiPolygon', coordinates: [[[[-52.84037033099298, -28.307188505516553], [-52.8402, -28.30759], [-52.840156932515335, -28.307692085889578], [-52.84014, -28.30763], [-52.84006, -28.30758], [-52.84037033099298, -28.307188505516553]]]] }
  const car = { type: 'MultiPolygon', coordinates: [[[[-52.84048, -28.30693], [-52.8402, -28.30759], [-52.83003, -28.31407], [-52.84048, -28.30693]]]] }
  for (const op of ['difference', 'intersection', 'union']) assert.throws(() => polygonClipping[op](peca.coordinates, car.coordinates), /Infinite loop when passing sweep line/, `${op}: a entrada ainda faz a biblioteca lançar`)
  let dentro, fora, junto
  assert.doesNotThrow(() => { dentro = recortar(peca, car); fora = tirar(peca, car); junto = unir(peca, car) })
  const aP = areaHaGeom(peca), aC = areaHaGeom(car), aD = areaHaGeom(dentro)
  assert.ok(aD > 0.03 && aD <= aP, String(aD))
  assert.equal(fora, null, 'o que sobra fora (0,0024 ha) é lasca')
  assert.ok(proximo(areaHaGeom(junto), aC + aP - aD, 1e-4), `${areaHaGeom(junto)} vs ${aC + aP - aD}`)
})
