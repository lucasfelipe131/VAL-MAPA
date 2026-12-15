import test from 'node:test'
import assert from 'node:assert/strict'
import { grausDeTexto, normalizarPerimetro, paraSirgas, poligonoDoPerimetro, ESQUEMA_PERIMETRO } from '../server/geo-perimetro.js'
import { createLeitorMatricula } from '../server/geo-matricula.js'
import { paraUTM } from '../server/geo-exportar.js'

const clienteFalso = (resposta, pedidos = []) => ({ beta: { messages: { stream: params => { pedidos.push(params); return { finalMessage: async () => (typeof resposta === 'function' ? resposta(params) : resposta) } } } } })
const ok = x => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 9000, output_tokens: 3000 }, content: [{ type: 'text', text: JSON.stringify(x) }] })
const metros = ([a, b], [c, d]) => Math.hypot((a - c) * 111320 * Math.cos(b * Math.PI / 180), (b - d) * 110574)

test('grausDeTexto lê graus, minutos e segundos com hemisfério', () => {
  assert.ok(Math.abs(grausDeTexto('28°12\'33,456" S') - -28.2092933) < 1e-6)
  assert.equal(grausDeTexto('54 15 00 W'), -54.25)
  assert.equal(grausDeTexto('-28,5'), -28.5)
  assert.equal(grausDeTexto('O 54°'), -54)
  assert.equal(grausDeTexto('sem coordenada'), null)
  assert.equal(grausDeTexto(''), null)
  assert.equal(grausDeTexto('28 75 00 S'), null)
})

test('normalizarPerimetro confere sistema, direção, matrícula e zeros', () => {
  const p = normalizarPerimetro({
    temPerimetro: true, sistema: 'SAD-69', projecao: 'UTM', fuso: 22, meridianoCentral: 0,
    vertices: [{ nome: 'P1', norte: 6870000.5, leste: 0, latitude: '28°12\'33" S', longitude: '', }],
    lados: [{ de: 'P1', ate: 'P2', azimute: '45°10\'', distanciaM: 0, confrontante: 'Fulano' }],
    confrontacoes: [{ direcao: 'S', confrontante: 'Sítio X', matricula: 'Mat. 1.235', extensaoM: 0 }, { direcao: 'Nordeste', confrontante: '', matricula: '', extensaoM: 12 }],
    areaHa: 0, pontoInicial: 'marco 1'
  })
  assert.equal(p.sistema, 'sad69'); assert.equal(normalizarPerimetro({ sistema: 'Sirgas2000' }).sistema, 'sirgas2000')
  assert.equal(normalizarPerimetro({ sistema: 'WGS-84' }).sistema, 'wgs84'); assert.equal(normalizarPerimetro({ sistema: 'Córrego Alegre' }).sistema, 'corrego')
  assert.equal(p.projecao, 'utm'); assert.equal(p.fuso, 22)
  assert.equal(p.vertices[0].n, 6870000.5); assert.equal(p.vertices[0].e, null); assert.equal(p.vertices[0].lng, null)
  assert.ok(Math.abs(p.vertices[0].lat - -28.2091667) < 1e-6)
  assert.equal(p.lados[0].distanciaM, null)
  assert.equal(p.confrontacoes[0].direcao, 'sul'); assert.equal(p.confrontacoes[0].matricula, '1235'); assert.equal(p.confrontacoes[0].extensaoM, null)
  assert.equal(p.confrontacoes[1].direcao, 'nordeste')
  assert.equal(p.areaHa, null); assert.equal(p.pontoInicial, 'marco 1')
  const vazio = normalizarPerimetro({})
  assert.equal(vazio.temPerimetro, false); assert.equal(vazio.sistema, ''); assert.deepEqual(vazio.vertices, [])
})

test('paraSirgas: SAD 69 desloca dezenas de metros, WGS 84 não', () => {
  const pt = [-54.26, -28.30]
  const d = metros(pt, paraSirgas(pt, 'sad69')); assert.ok(d > 30 && d < 80, `deslocou ${d} m`)
  const c = metros(pt, paraSirgas(pt, 'corrego')); assert.ok(c > 30 && c < 120, `deslocou ${c} m`)
  // direção e valor (controle independente, Molodensky): norte/leste em metros, ±1 m
  const desl = c => { const o = paraSirgas(pt, c); return { n: (o[1] - pt[1]) * 110574, e: (o[0] - pt[0]) * 111320 * Math.cos(pt[1] * Math.PI / 180) } }
  const sad = desl('sad69'), cor = desl('corrego')
  assert.ok(Math.abs(sad.n + 53.30) < 1 && Math.abs(sad.e + 52.40) < 1, `SAD 69: ${sad.n}, ${sad.e}`)
  assert.ok(Math.abs(cor.n + 49.04) < 1 && Math.abs(cor.e + 68.95) < 1, `Córrego Alegre: ${cor.n}, ${cor.e}`)
  assert.deepEqual(paraSirgas(pt, 'wgs84'), pt); assert.deepEqual(paraSirgas(pt, 'sirgas2000'), pt); assert.deepEqual(paraSirgas(pt, ''), pt)
})

const QUADRADO = [[-54.26, -28.30], [-54.25, -28.30], [-54.25, -28.29], [-54.26, -28.29]]
const verticesUTM = (fuso, pts = QUADRADO) => pts.map((q, i) => { const [e, n] = paraUTM(q[0], q[1], fuso); return { nome: `P${i + 1}`, n, e, lat: null, lng: null } })

test('[foco] poligonoDoPerimetro usa o fuso lido, não o do CAR', () => {
  const p = { ...normalizarPerimetro({}), temPerimetro: true, sistema: 'sirgas2000', projecao: 'utm', fuso: 22, vertices: verticesUTM(22) }
  const r = poligonoDoPerimetro(p, { fusoPadrao: 21 })
  assert.ok(r.geom, r.motivo); assert.equal(r.geom.type, 'Polygon'); assert.equal(r.sistemaInformado, true)
  const anel = r.geom.coordinates[0]
  assert.deepEqual(anel[0], anel.at(-1), 'anel fechado'); assert.equal(anel.length, 5)
  QUADRADO.forEach((q, i) => assert.ok(metros(q, anel[i]) < 0.5, `vértice ${i} a ${metros(q, anel[i])} m`))
})

test('poligonoDoPerimetro: sem fuso usa o padrão, sem sistema fica "a conferir", lat/long tem preferência', () => {
  const base = { ...normalizarPerimetro({}), temPerimetro: true, projecao: 'utm' }
  const r = poligonoDoPerimetro({ ...base, sistema: '', fuso: null, vertices: verticesUTM(22) }, { fusoPadrao: 22 })
  assert.ok(r.geom); assert.equal(r.sistemaInformado, false)
  assert.ok(metros(QUADRADO[0], r.geom.coordinates[0][0]) < 0.5)
  const g = poligonoDoPerimetro({ ...base, sistema: 'wgs84', projecao: 'geo', vertices: QUADRADO.map(([lng, lat], i) => ({ nome: `P${i}`, n: null, e: null, lat, lng })) }, { fusoPadrao: 22 })
  assert.deepEqual(g.geom.coordinates[0][2], QUADRADO[2])
})

test('poligonoDoPerimetro recusa com motivo', () => {
  const base = { ...normalizarPerimetro({}), temPerimetro: true, sistema: 'sirgas2000', projecao: 'utm', fuso: 22 }
  const poucos = poligonoDoPerimetro({ ...base, vertices: verticesUTM(22).slice(0, 2) }, { fusoPadrao: 22 })
  assert.equal(poucos.geom, null); assert.match(poucos.motivo, /menos de 3 vértices/)
  // fuso errado leva as coordenadas para fora do Brasil
  const longe = poligonoDoPerimetro({ ...base, vertices: verticesUTM(22), fuso: 40 }, { fusoPadrao: 22 })
  assert.equal(longe.geom, null); assert.match(longe.motivo, /Brasil/)
  assert.equal(poligonoDoPerimetro(normalizarPerimetro({}), { fusoPadrao: 22 }).geom, null)
})

test('lerPerimetro: pede o esquema do perímetro, normaliza e não conta na cota', async () => {
  const pedidos = []
  const bruto = { temPerimetro: true, sistema: 'SIRGAS 2000', projecao: 'UTM', fuso: 22, meridianoCentral: -51, vertices: [{ nome: 'P1', norte: 6870000, leste: 600000, latitude: '', longitude: '' }], lados: [], confrontacoes: [{ direcao: 'N', confrontante: 'CPF 123.456.789-09 Fulano', matricula: '', extensaoM: 0 }], areaHa: 10, pontoInicial: '' }
  const leitor = createLeitorMatricula({ cliente: clienteFalso(ok(bruto), pedidos), limiteDia: 1 })
  const antes = leitor.status().usadasHoje
  const r = await leitor.lerPerimetro([{ ext: 'pdf', dados: Buffer.from('%PDF') }])
  assert.deepEqual(pedidos[0].output_config.format, { type: 'json_schema', schema: ESQUEMA_PERIMETRO }); assert.equal(pedidos[0].output_config.effort, 'high')
  assert.match(pedidos[0].system, /perímetro/i)
  assert.equal(r.perimetro.sistema, 'sirgas2000'); assert.equal(r.perimetro.confrontacoes[0].direcao, 'norte'); assert.equal(r.perimetro.areaHa, 10)
  assert.doesNotMatch(r.perimetro.confrontacoes[0].confrontante, /123\.456/)
  assert.equal(r.modelo, 'claude-opus-5-5')
  assert.equal(leitor.status().usadasHoje, antes)
  await leitor.lerPerimetro([{ ext: 'png', dados: Buffer.from('x') }]); await leitor.lerPerimetro([{ ext: 'png', dados: Buffer.from('x') }])
  assert.equal(leitor.status().usadasHoje, 0)
  // sem chave: 503
  await assert.rejects(createLeitorMatricula({ apiKey: '' }).lerPerimetro([]), /ANTHROPIC_API_KEY/)
})

test('normalizarPerimetro: sem fuso, o meridiano central define o fuso', () => {
  assert.equal(normalizarPerimetro({ fuso: 0, meridianoCentral: -51 }).fuso, 22)
  assert.equal(normalizarPerimetro({ fuso: 0, meridianoCentral: -57 }).fuso, 21)
  assert.equal(normalizarPerimetro({ fuso: 0, meridianoCentral: 51 }).fuso, 22)
  assert.equal(normalizarPerimetro({ fuso: 21, meridianoCentral: -51 }).fuso, 21)
  assert.equal(normalizarPerimetro({ fuso: 0, meridianoCentral: 0 }).fuso, null)
})

test('poligonoDoPerimetro: vértice sem coordenada recusa; lat/long e UTM misturados valem', () => {
  const base = { ...normalizarPerimetro({}), temPerimetro: true, sistema: 'sirgas2000', projecao: 'utm', fuso: 22 }
  const vs = verticesUTM(22)
  const falta = poligonoDoPerimetro({ ...base, vertices: [...vs.slice(0, 3), { nome: 'P4', n: 6870000, e: null, lat: null, lng: null }] }, { fusoPadrao: 22 })
  assert.equal(falta.geom, null); assert.match(falta.motivo, /lista 4 vértices, mas só 3 têm coordenadas legíveis/)
  const misto = [vs[0], { nome: 'P2', n: null, e: null, lat: QUADRADO[1][1], lng: QUADRADO[1][0] }, vs[2], { nome: 'P4', n: null, e: null, lat: QUADRADO[3][1], lng: QUADRADO[3][0] }]
  const r = poligonoDoPerimetro({ ...base, vertices: misto }, { fusoPadrao: 22 })
  assert.ok(r.geom, r.motivo); assert.equal(r.geom.coordinates[0].length, 5)
  QUADRADO.forEach((q, i) => assert.ok(metros(q, r.geom.coordinates[0][i]) < 0.5, `vértice ${i}`))
})
