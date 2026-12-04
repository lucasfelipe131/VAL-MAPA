import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel, somNome, casarPalavra, tokensNome, compararNome, ehFazenda } from '../server/geo-inteligencia.js'
import { createRastros, ATIVIDADES_RASTRO } from '../server/geo-rastros.js'
import { domainError } from '../server/rules.js'

test('nomes: mesmo som (sobrenomes alemães e italianos), abreviações e o que continua diferente', () => {
  for (const [a, b] of [['schmidt', 'smidt'], ['schmitt', 'schmidt'], ['schneider', 'snaider'], ['wagner', 'vagner'], ['souza', 'sousa'], ['hoffmann', 'hofman'],
    ['mueller', 'muller'], ['becker', 'beker'], ['ceolin', 'ceolim'], ['manoel', 'manuel'], ['thomaz', 'tomas'], ['rohde', 'rode'], ['kessler', 'kesler']]) {
    assert.equal(somNome(a), somNome(b), `${a} ≈ ${b}`); assert.equal(casarPalavra(a, b), 0.9, `${a} ≈ ${b}`)
  }
  for (const [a, b] of [['silva', 'silveira'], ['costa', 'gosta'], ['rosa', 'rocha']]) assert.equal(casarPalavra(a, b), 0, `${a} ≠ ${b}`)
  assert.deepEqual(tokensNome('Faz. Sta. Maria - N. Sra. Aparecida'), ['santa', 'maria', 'senhora', 'aparecida'])
  assert.deepEqual(compararNome('Vagner Smidt', 'Wagner Schmidt'), { s: 0.9, casou: [0.9, 0.9], aproximado: true })
  assert.equal(ehFazenda('Fazenda do Coqueiro'), true); assert.equal(ehFazenda('Sítio Paraíso'), true); assert.equal(ehFazenda('João Fazendeiro'), false)
  assert.ok(ATIVIDADES_RASTRO.has('cultivo') && ATIVIDADES_RASTRO.has('aviario') && !ATIVIDADES_RASTRO.has('schmidt'))
})

const CAB = JSON.stringify({ fontes: { censo: 'IBGE teste', osm: 'OSM teste' }, contagem: {} })
const RASTROS = [CAB,
  'c\tPROPRIEDADE DE EOSMAR SCHOENWALD\t4318903\t-28.45\t-54.85\tLINHA LARANJEIRA · ESTRADA LARANJEIRA\tCAR:B',
  'c\tCULTIVO DE MILHO\t4318903\t-28.45\t-54.86\tLINHA LARANJEIRA\tCAR:B',
  'o\tFazenda Santa Clara\t4318903\t-28.46\t-54.95\tfarm\tCAR:A',
  'c\tIVO SCHWINGEL\t4318903\t-28.30\t-54.70\tVILA STORCK · ESTRADA DOS SCHWINGEL\t',
  'v\tESTRADA DOS SCHWINGEL\t4318903\t-28.31\t-54.71\t3|1.2\tCAR:A,CAR:B',
  'l\tLINHA LARANJEIRA\t4318903\t-28.45\t-54.85\t12|3.4\tCAR:B'].join('\n')

test('rastros: carga sem descrição de atividade, busca por som e estradas só com o nome inteiro', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-rastros-'))
  fs.writeFileSync(path.join(dir, 'rastros-nomes.tsv.gz'), zlib.gzipSync(RASTROS))
  const r = createRastros({ dataDir: dir, tokensNome, compararNome, casarPalavra, somNome })
  assert.equal(r.info().total, 5, '"cultivo de milho" não identifica ninguém e sai')
  const a = r.buscar('Schonwald')   // grafia sem o "e"
  assert.deepEqual(a.itens.map(x => [x.tipo, x.nome, x.relacao, x.imoveis]), [['c', 'PROPRIEDADE DE EOSMAR SCHOENWALD', 'parecido', ['CAR:B']]])
  assert.deepEqual(r.buscar('Schwingel').itens.map(x => [x.tipo, x.relacao]).sort(), [['c', 'nome'], ['v', 'nome']])
  assert.equal(r.buscar('Schwingel').itens.find(x => x.tipo === 'v').detalhe, '3 estabelecimentos rurais em 1,2 km')
  assert.deepEqual(r.buscar('Laranjeira Schwingel').itens.map(x => [x.tipo, x.relacao]), [['c', 'sobrenome']], 'estrada e localidade só com todas as palavras; a pessoa entra pelo sobrenome raro')
  assert.deepEqual(r.buscar('Sta Clara').itens.map(x => [x.fonte, x.nome]), [['OpenStreetMap', 'Fazenda Santa Clara']])
  assert.equal(r.buscar('cultivo de milho').total, 0)
})

test('busca por nome em tudo que deixa rastro: registro, Censo, OpenStreetMap, matrícula lida e pontos fora dos imóveis', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-tudo-'))
  const q = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-04', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 2, sigef: 1 } }),
    `${JSON.stringify({ id: 'CAR:A', f: 'CAR', car: 'RS-4318903-A', a: 100, mun: '4318903', c: [-54.95, -28.45], b: [-55, -28.5, -54.9, -28.4] })}\t${q(-55, -28.5, 0.1)}`,
    `${JSON.stringify({ id: 'CAR:B', f: 'CAR', car: 'RS-4318903-B', a: 50, mun: '4318903', c: [-54.85, -28.45], b: [-54.9, -28.5, -54.8, -28.4] })}\t${q(-54.9, -28.5, 0.1)}`,
    `${JSON.stringify({ id: 'SIGEF:1', f: 'SIGEF', parcela: 'p1', a: 40, nome: 'Fazenda Boa Vista - João Schmidt', lk: 'CAR:A', mun: '4318903', c: [-54.97, -28.47], b: [-55, -28.5, -54.95, -28.45] })}\t${q(-55, -28.5, 0.05)}`
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'rastros-nomes.tsv.gz'), zlib.gzipSync(RASTROS))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  await store.insert('matriculas', { status: 'pronto', imovelId: 'CAR:B', imoveis: [{ id: 'CAR:B' }], laudo: { proprietarios: [{ nome: 'Eosmar Schoenwald' }], imovel: { matricula: '1.234' } } })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  // sobrenome só no Censo: acha o CAR em que o estabelecimento cai
  let r = await geo.buscarTudo('Schoenwald', '')
  assert.deepEqual(r.itens.map(x => [x.r.id, x.relacao, x.motivos.map(m => m.fonte)]), [['CAR:B', 'nome', ['Censo 2022 (IBGE)', 'Matrícula lida']]])
  // nome completo: Censo e matrícula lida no mesmo imóvel
  r = await geo.buscarTudo('Eosmar Schoenwald', '')
  assert.equal(r.itens[0].r.id, 'CAR:B'); assert.match(r.itens[0].motivos.find(m => m.fonte === 'Matrícula lida').texto, /proprietário Eosmar Schoenwald · matrícula 1\.234/)
  // grafia pelo som no registro da parcela; a fazenda do OpenStreetMap no CAR que contém a parcela
  r = await geo.buscarTudo('Joao Smidt', '')
  assert.deepEqual(r.itens.map(x => [x.r.id, x.relacao]), [['SIGEF:1', 'parecido']])
  r = await geo.buscarTudo('Faz. Sta. Clara', '')
  assert.deepEqual(r.itens.map(x => [x.r.id, x.relacao, x.motivos[0].texto]), [['CAR:A', 'nome', '“Fazenda Santa Clara” · fazenda no mapa']])
  // sem imóvel embaixo: vira ponto (estabelecimento e estrada)
  r = await geo.buscarTudo('Schwingel', '')
  assert.equal(r.itens.length, 0); assert.deepEqual(r.pontos.map(p => [p.tipo, p.nome, p.municipio]).sort(), [['c', 'IVO SCHWINGEL', 'São Luiz Gonzaga'], ['v', 'ESTRADA DOS SCHWINGEL', 'São Luiz Gonzaga']])
  // rota da busca: motivos em cada imóvel e os pontos
  const url = new URL('http://localhost/api/geo/nome?q=Schwingel'), request = Readable.from([]); request.method = 'GET'
  const res = { status: 0, headers: {}, body: null, writeHead() {}, end() {} }
  await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (x, s, b) => { x.status = s; x.body = b }, readBody: async () => ({}) })
  assert.equal(res.status, 200); assert.equal(res.body.pontos.length, 2); assert.equal(res.body.total, 0)
  const url2 = new URL('http://localhost/api/geo/nome?q=Schoenwald'), req2 = Readable.from([]); req2.method = 'GET'
  const res2 = { status: 0, headers: {}, body: null, writeHead() {}, end() {} }
  await geo.handle({ request: req2, response: res2, url: url2, segments: url2.pathname.split('/').filter(Boolean), json: (x, s, b) => { x.status = s; x.body = b }, readBody: async () => ({}) })
  assert.deepEqual(res2.body.itens.map(i => [i.id, i.motivos.length]), [['CAR:B', 2]])
})
