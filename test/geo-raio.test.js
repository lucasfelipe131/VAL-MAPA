import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { ferramentas } from '../server/geo-ia.js'
import { domainError } from '../server/rules.js'

const quadrado = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] })
// centro em (-54.0, -28.0); 0,01° de longitude ≈ 0,98 km nessa latitude
const C = [-54.0, -28.0]
const im = (o, x, y, d = 0.01) => `${JSON.stringify({ mun: '4318903', c: [x + d / 2, y + d / 2], b: [x, y, x + d, y + d], ...o })}\t${quadrado(x, y, d)}`

test('raio de captação: grão, fatia do VAL, armazéns, faixas e maiores áreas sem cliente', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-raio-'))
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-05', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, contagem: { car: 5, sigef: 1 },
      // mercado do município: 1.000 ha de verão, rendimento bom 4 t/ha e médio 3 t/ha (soja e milho), trigo 0
      mercado: { 'São Luiz Gonzaga': { soja: [800, 4, 3, 2, 0, 0, 0, 0, 0, 0], milho: [200, 4, 3, 2, 0, 0, 0, 0, 0, 0], trigo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } } }),
    im({ id: 'CAR:PERTO', f: 'CAR', car: 'RS-4318903-PERTO', a: 100, ac: 100, st: 'Ativo', dc: '2020-01-01', nome: 'Fazenda Perto' }, -54.005, -28.005),   // ~0 km
    im({ id: 'CAR:MEIO', f: 'CAR', car: 'RS-4318903-MEIO', a: 300, ac: 300, st: 'Ativo', dc: '2020-01-01' }, -53.9, -28.0),                                // ~10 km
    im({ id: 'CAR:MEIO2', f: 'CAR', car: 'RS-4318903-MEIO2', a: 300, ac: 300, st: 'Ativo', dc: '2016-01-01' }, -53.9, -28.0),                              // repetido do MEIO
    im({ id: 'SIGEF:DENTRO', f: 'SIGEF', parcela: 'p', a: 50, lk: 'CAR:PERTO', nome: 'Parcela' }, -54.005, -28.005, 0.005),                              // dentro do CAR
    im({ id: 'CAR:LONGE', f: 'CAR', car: 'RS-4318903-LONGE', a: 600, ac: 600, st: 'Ativo', dc: '2020-01-01', nome: 'Estância Longe' }, -53.8, -28.0),   // ~20 km
    im({ id: 'CAR:FORA', f: 'CAR', car: 'RS-4318903-FORA', a: 1000, ac: 1000, st: 'Ativo', dc: '2020-01-01' }, -53.3, -28.0)                            // ~69 km
  ].join('\n')))
  // armazéns: [lat, lng, t, espécie, dono, armazenador, município]
  fs.writeFileSync(path.join(dir, 'armazens-rs.json'), JSON.stringify({ fonte: 'CONAB teste', campos: [], pontos: [
    [-28.0, -53.99, 1000, 'g', 'coop', 'COOPERATIVA TESTE LTDA', '4318903'], [-28.0, -53.85, 500, 'g', 'coop', 'COOPERATIVA TESTE LTDA', '4318903'],
    [-28.0, -53.81, 800, 'c', 'priv', 'CEREALISTA SUL', '4318903'], [-28.0, -53.0, 99999, 'g', 'priv', 'LONGE DEMAIS', '4318903']] }))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const prod = await store.insert('producers', { name: 'João Cliente', municipality: 'São Luiz Gonzaga', lat: -28.001, lng: -54.001 })
  await store.insert('geo_links', { producerId: prod.id, imovelId: 'CAR:PERTO' })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const chamar = async q => {
    const url = new URL(`http://localhost/api/geo/raio?${q}`), request = Readable.from([]); request.method = 'GET'
    let corpo = null
    await geo.handle({ request, response: {}, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { corpo = b }, readBody: async () => ({}) })
    return corpo
  }
  const d = await chamar(`lat=${C[1]}&lng=${C[0]}&km=30`)
  // dentro: PERTO, MEIO (o repetido MEIO2 e a parcela dentro do CAR não contam), LONGE; FORA fica de fora
  assert.equal(d.imoveis.car, 3); assert.equal(d.imoveis.sigefSemCar, 0); assert.equal(d.imoveis.areaHa, 1000)
  assert.equal(d.passoKm, 10); assert.deepEqual(d.faixas.map(f => [f.deKm, f.ateKm, f.imoveis]), [[0, 10, 1], [10, 20, 1], [20, 30, 1]])
  // a lavoura do município (1.000 ha) se divide pela área-base: PERTO 100, MEIO 300 (o repetido MEIO2 não soma), LONGE 600,
  // FORA 1000 → fator 1000/2000
  const fator = 1000 / 2000, potPerto = 100 * fator * 3   // potencial na safra média
  assert.ok(Math.abs(d.imoveis.lavouraHa - Math.round(1000 * fator)) <= 1, `${d.imoveis.lavouraHa}`)
  assert.equal(d.val.potencialT, Math.round(potPerto)); assert.equal(d.val.produtoresComArea, 1); assert.equal(d.val.produtoresComPino, 1)
  assert.equal(d.val.fatiaPct, Math.round(100 / 1000 * 1000) / 10, 'PERTO tem 10% da área-base do raio')
  assert.deepEqual(d.val.produtores.map(p => p.nome), ['João Cliente'])
  // armazéns: 3 no raio, 2 da mesma cooperativa somados; cobertura = capacidade ÷ potencial
  assert.equal(d.armazens.unidades, 3); assert.equal(d.armazens.capacidadeT, 2300); assert.equal(d.armazens.granelT, 1500)
  assert.deepEqual(d.armazens.empresas.map(e => [e.nome, e.unidades, e.capacidadeT, e.dono]), [['Cooperativa Teste Ltda', 2, 1500, 'Cooperativa'], ['Cerealista Sul', 1, 800, 'Empresa']])
  assert.equal(d.armazens.coberturaPct, Math.round(2300 / d.potencialT.media * 100), 'quanto da safra média cabe')
  // maiores sem cliente: LONGE (600) antes de MEIO (300); o vinculado não entra
  assert.deepEqual(d.oportunidades.itens.map(x => x.id), ['CAR:LONGE', 'CAR:MEIO']); assert.equal(d.oportunidades.total, 2)
  assert.equal(d.oportunidades.itens[0].nome, 'Estância Longe'); assert.ok(d.oportunidades.itens[0].km > 18 && d.oportunidades.itens[0].km < 21)
  assert.deepEqual(d.municipios.map(m => m.municipio), ['São Luiz Gonzaga'])
  // raio pequeno: faixas de 5 km, só o PERTO
  const p = await chamar(`lat=${C[1]}&lng=${C[0]}&km=5`)
  assert.equal(p.imoveis.car, 1); assert.equal(p.passoKm, 5); assert.equal(p.val.fatiaPct, 100); assert.equal(p.oportunidades.total, 0)
  // validação
  await assert.rejects(chamar('lat=-15&lng=-47&km=30'), /dentro do Rio Grande do Sul/)
  await assert.rejects(chamar(`lat=${C[1]}&lng=${C[0]}&km=500`), /de 2 a 100 km/)
  // a IA tem a ferramenta, com centro por município ou ponto
  const f = ferramentas({ metricas: [], grupos: {} }).find(x => x.name === 'raio_captacao')
  assert.ok(f && f.input_schema.properties.municipio && f.input_schema.properties.km)
})
