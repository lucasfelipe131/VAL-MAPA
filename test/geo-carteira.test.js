import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { pendenciasProdutor, resumirCarteira, nivelEudrProdutor } from '../server/geo-carteira.js'
import { domainError } from '../server/rules.js'

const quadrado = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]

test('carteira: pendências do produtor, do mais grave ao informativo', () => {
  const base = { areas: 2, areaHa: 100, areaDeclaradaHa: 100, eudr: { bloqueio: 0, conferir: 0 }, socioambiental: { nivel: 'ok' }, carProblema: 0 }
  assert.deepEqual(pendenciasProdutor(base), [], 'tudo certo: nada pendente')
  assert.deepEqual(pendenciasProdutor({ ...base, areas: 0, areaHa: 0 }).map(p => [p.nivel, p.tipo]), [['atencao', 'vincular']])
  const varios = pendenciasProdutor({ ...base, areaHa: 40, areaDeclaradaHa: 200, carProblema: 1, eudr: { bloqueio: 1, conferir: 2, motivo: 'Embargo ativo do IBAMA' }, socioambiental: { nivel: 'critico', motivo: 'Embargo' } })
  assert.deepEqual(varios.map(p => [p.nivel, p.tipo]), [['critico', 'eudr'], ['atencao', 'eudr'], ['atencao', 'car'], ['atencao', 'faltam']])
  assert.match(varios[0].texto, /^1 área com bloqueio na EUDR: embargo ativo do IBAMA$/)
  assert.match(varios[3].texto, /40 ha vinculados de 200 ha declarados \(20%\)/)
  // socioambiental crítico sem bloqueio na EUDR (ex.: supressão no Pampa, que a EUDR só manda conferir) aparece sozinho
  assert.deepEqual(pendenciasProdutor({ ...base, socioambiental: { nivel: 'critico', motivo: 'Supressão em 2023' } }).map(p => p.tipo), ['socioambiental'])
  // vínculo a mais e cadastro sem área: só informação
  assert.deepEqual(pendenciasProdutor({ ...base, areaHa: 320 }).map(p => [p.nivel, p.tipo]), [['info', 'sobra']])
  assert.deepEqual(pendenciasProdutor({ ...base, areaDeclaradaHa: null }).map(p => [p.nivel, p.tipo]), [['info', 'cadastro']])
  assert.equal(nivelEudrProdutor({ areas: 0 }), 'sem-areas'); assert.equal(nivelEudrProdutor({ areas: 3, bloqueio: 0, conferir: 1 }), 'conferir')
  const t = resumirCarteira([
    { municipio: 'A', areas: 1, areaHa: 10, lavouraHa: 8, potencial: { anoBom: 30, media: 25 }, eudr: { nivel: 'ok', ok: 1, conferir: 0, bloqueio: 0, areaLivreHa: 10 }, socioambiental: { nivel: 'ok' }, historico: { areasComAlerta: 0 }, credito: null, pendencias: [] },
    { municipio: 'A', areas: 0, areaHa: 0, lavouraHa: 0, potencial: { anoBom: 0, media: 0 }, eudr: { nivel: 'sem-areas', ok: 0, conferir: 0, bloqueio: 0, areaLivreHa: 0 }, socioambiental: { nivel: 'ok' }, historico: { areasComAlerta: 0 }, credito: null, pendencias: [{ nivel: 'atencao' }] },
    { municipio: 'B', areas: 2, areaHa: 50, lavouraHa: 40, potencial: { anoBom: 120, media: 100 }, eudr: { nivel: 'bloqueio', ok: 1, conferir: 0, bloqueio: 1, areaLivreHa: 20 }, socioambiental: { nivel: 'critico' }, historico: { areasComAlerta: 1 }, credito: { operacoes: 2, valor: 1000 }, pendencias: [{ nivel: 'critico' }, { nivel: 'atencao' }] }
  ])
  assert.deepEqual([t.produtores, t.comAreas, t.semAreas, t.areas, t.areaHa, t.potencialAnoBomT], [3, 2, 1, 3, 60, 150])
  assert.deepEqual(t.eudr.produtores, { ok: 1, conferir: 0, bloqueio: 1, semAreas: 1 }); assert.equal(t.eudr.areaLivreHa, 30)
  assert.deepEqual(t.pendencias, { critico: 1, atencao: 1 }); assert.deepEqual(t.credito, { produtores: 1, operacoes: 2, valor: 1000 })
  assert.deepEqual(t.porMunicipio.map(m => [m.municipio, m.produtores, m.comAreas, m.bloqueio, m.pendenciasCriticas]), [['B', 1, 1, 1, 1], ['A', 2, 1, 0, 0]])
})

test('carteira: painel pela rota, com EUDR por área, crédito uma vez por CAR e pendências', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-carteira-'))
  const g = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [quadrado(x, y, d)] })
  const im = (o, geo) => `${JSON.stringify({ mun: '4318903', ...o })}\t${geo}`
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-05', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 3, sigef: 2 } }),
    im({ id: 'CAR:A', f: 'CAR', car: 'RS-4318903-A', a: 100, st: 'Ativo', c: [-54.95, -28.45], b: [-55, -28.5, -54.9, -28.4] }, g(-55, -28.5, 0.1)),
    im({ id: 'CAR:B', f: 'CAR', car: 'RS-4318903-B', a: 50, st: 'Ativo', c: [-54.85, -28.45], b: [-54.9, -28.5, -54.8, -28.4], sa: { d: [[2023, 6, 'M']] } }, g(-54.9, -28.5, 0.1)),
    im({ id: 'CAR:C', f: 'CAR', car: 'RS-4318903-C', a: 50, st: 'Suspenso', c: [-54.75, -28.45], b: [-54.8, -28.5, -54.7, -28.4] }, g(-54.8, -28.5, 0.1)),
    im({ id: 'SIGEF:1', f: 'SIGEF', parcela: 'p1', a: 40, nome: 'Fazenda Boa Vista', lk: 'CAR:A', c: [-54.97, -28.47], b: [-55, -28.5, -54.95, -28.45] }, g(-55, -28.5, 0.05)),
    im({ id: 'SIGEF:2', f: 'SIGEF', parcela: 'p2', a: 20, lk: 'CAR:A', c: [-54.93, -28.43], b: [-54.95, -28.45, -54.9, -28.4] }, g(-54.95, -28.45, 0.05))
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'mapbiomas-historico.tsv.gz'), zlib.gzipSync([JSON.stringify({ fonte: 'MapBiomas teste', anos: { base: 2008, corte: 2020, atual: 2025 }, municipios: {} }),
    'CAR:A\t90,80,10,0,0,0,0,0,100', 'CAR:B\t40,40,10,0,0,0,0,0,50', 'CAR:C\t45,45,5,0,0,0,0,0,50', 'SIGEF:1\t35,30,5,0,0,0,0,0,40', 'SIGEF:2\t18,15,2,0,0,0,0,0,20'].join('\n')))
  const futuro = `${new Date().getFullYear() + 1}-06-30`
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({
    fonte: 'BCB teste', anos: [2025, 2026], bancos: { '00000000': ['BCO DO BRASIL S.A.', 'BANCO PÚBLICO'] }, empreendimentos: { E1: ['Custeio', 'Agrícola', 'LAVOURA', 'SOJA'] }, programas: { '0001': 'PRONAF' },
    porCar: { RS4318903A: [['2026-09-01', futuro, '00000000', 'E1', '0001', 350000, 120, '1|1'], ['2025-09-01', '2026-05-30', '00000000', 'E1', '0001', 300000, 110, '2|1']] }
  })))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const novo = async (dados, areas = []) => { const p = await store.insert('producers', dados); for (const imovelId of areas) await store.insert('geo_links', { producerId: p.id, imovelId }); return p }
  const joao = await novo({ name: 'João Teste', municipality: 'São Luiz Gonzaga', areaHa: 150, consultant: 'Carla' }, ['CAR:A', 'SIGEF:1', 'CAR:B'])
  await novo({ name: 'Maria Sem Área', municipality: 'Caibaté', areaHa: 80 })
  await novo({ name: 'Ana Suspensa', municipality: 'São Luiz Gonzaga', areaHa: 200 }, ['CAR:C'])
  await novo({ name: 'Pedro Parcelas', municipality: 'São Luiz Gonzaga' }, ['SIGEF:1', 'SIGEF:2'])
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const url = new URL('http://localhost/api/geo/carteira'), request = Readable.from([]); request.method = 'GET'
  let corpo = null
  await geo.handle({ request, response: {}, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { assert.equal(s, 200); corpo = b }, readBody: async () => ({}) })

  const por = Object.fromEntries(corpo.itens.map(x => [x.nome, x]))
  assert.deepEqual(corpo.itens.map(x => x.nome), ['João Teste', 'Ana Suspensa', 'Maria Sem Área', 'Pedro Parcelas'], 'pendência mais grave primeiro')
  // João: a parcela dentro do CAR vinculado não conta de novo; CAR B com supressão na Mata Atlântica depois de 2020 bloqueia
  const j = por['João Teste']
  assert.equal(j.id, joao.id); assert.equal(j.areas, 2); assert.equal(j.areaHa, 150); assert.equal(j.consultor, 'Carla')
  assert.deepEqual([j.eudr.nivel, j.eudr.ok, j.eudr.bloqueio, j.eudr.areaLivreHa], ['bloqueio', 1, 1, 100])
  assert.equal(j.socioambiental.nivel, 'critico')
  assert.deepEqual(j.pendencias.map(p => [p.nivel, p.tipo]), [['critico', 'eudr']], 'socioambiental já está no bloqueio; área bate com a declarada')
  assert.deepEqual(j.credito, { operacoes: 1, valor: 350000, bancos: ['BCO DO BRASIL S.A.'], venceAte: futuro }, 'só a operação em aberto')
  assert.equal(j.pontos.length, 2); assert.ok(j.pontos.every(p => p.ponto.length === 2 && p.nivel))
  // Ana: CAR suspenso pede conferência na EUDR, é pendência do CAR e só 25% da área declarada está vinculada
  const a = por['Ana Suspensa']
  assert.equal(a.eudr.nivel, 'conferir'); assert.equal(a.carProblema, 1)
  assert.deepEqual(a.pendencias.map(p => p.tipo), ['eudr', 'car', 'faltam'])
  // Maria: sem áreas
  assert.equal(por['Maria Sem Área'].eudr.nivel, 'sem-areas'); assert.equal(por['Maria Sem Área'].pendencias[0].tipo, 'vincular')
  // Pedro: duas parcelas do mesmo CAR; o crédito do CAR conta uma vez só
  const p = por['Pedro Parcelas']
  assert.equal(p.areas, 2); assert.equal(p.eudr.nivel, 'ok'); assert.equal(p.credito.operacoes, 1); assert.equal(p.credito.valor, 350000)
  assert.deepEqual(p.pendencias.map(x => [x.nivel, x.tipo]), [['info', 'cadastro']])
  // totais
  const t = corpo.totais
  assert.deepEqual([t.produtores, t.comAreas, t.semAreas, t.areas], [4, 3, 1, 5])
  assert.deepEqual(t.eudr.produtores, { ok: 1, conferir: 1, bloqueio: 1, semAreas: 1 })
  assert.deepEqual(t.eudr.areas, { ok: 3, conferir: 1, bloqueio: 1 })
  assert.deepEqual(t.pendencias, { critico: 1, atencao: 2 })
  assert.deepEqual(t.credito, { produtores: 2, operacoes: 2, valor: 700000 })
  assert.deepEqual(t.porMunicipio.map(m => [m.municipio, m.produtores]), [['São Luiz Gonzaga', 3], ['Caibaté', 1]])
  assert.equal(corpo.referencia.eudr.corte, '2020-12-31'); assert.equal(corpo.base.credito, 'BCB teste')
})
