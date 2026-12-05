import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { geometriaEudr, parecerEudr, geojsonTraces, anelInvalido } from '../server/geo-eudr.js'
import { domainError } from '../server/rules.js'

const quadrado = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]

test('EUDR: geometria no formato do TRACES (6 casas, sem buracos, anti-horária) e bordas que se cruzam', () => {
  // horário, com casas demais, vértice repetido e um buraco
  const g = geometriaEudr({ type: 'Polygon', coordinates: [
    [[-54.9, -28.4], [-54.8, -28.4], [-54.8, -28.4], [-54.8000001234, -28.5], [-54.9, -28.5], [-54.9, -28.4]].reverse(),
    quadrado(-54.86, -28.46, 0.01)
  ] })
  assert.equal(g.geometria.type, 'Polygon'); assert.equal(g.geometria.coordinates.length, 1, 'buraco fechado')
  const anel = g.geometria.coordinates[0]
  assert.deepEqual(anel[0], anel[anel.length - 1]); assert.equal(anel.length, 5, 'repetido sai')
  assert.ok(anel.every(([x, y]) => Math.round(x * 1e6) / 1e6 === x && Math.round(y * 1e6) / 1e6 === y))
  let s = 0; for (let i = 0; i < anel.length - 1; i++) s += (anel[i + 1][0] - anel[i][0]) * (anel[i + 1][1] + anel[i][1])
  assert.ok(s < 0, 'anti-horário (RFC 7946)')
  assert.equal(g.buracos, 1); assert.match(g.avisos[0], /1 área interna excluída \(\d+,?\d* ha\) fechada no arquivo/)
  assert.ok(g.areaHa > 10000 && g.areaHa < 11500, `~10.800 ha: ${g.areaHa}`)
  assert.equal(g.invalida, '')
  // gravata-borboleta: bordas que se cruzam. Sai corrigida em duas partes, com o aviso para conferir
  const gb = geometriaEudr({ type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] })
  assert.equal(gb.invalida, ''); assert.equal(gb.geometria.type, 'MultiPolygon'); assert.equal(gb.geometria.coordinates.length, 2)
  assert.match(gb.corrigida, /bordas que se cruzam/); assert.match(gb.avisos[0], /polígono corrigido automaticamente em 2 partes/)
  assert.equal(anelInvalido([[0, 0], [2, 0], [1, 0]]), 'lados dobrados sobre si mesmos')
  // multipolígono fica multipolígono; parte degenerada some
  const m = geometriaEudr({ type: 'MultiPolygon', coordinates: [[quadrado(-54, -28, 0.01)], [quadrado(-53, -28, 0.01)], [[[-52, -28], [-52, -28], [-52, -28], [-52, -28]]]] })
  assert.equal(m.geometria.type, 'MultiPolygon'); assert.equal(m.geometria.coordinates.length, 2)
  assert.equal(geometriaEudr({ type: 'Point', coordinates: [0, 0] }).geometria, null)
})

test('EUDR: parecer por área (desmatamento depois de 2020, legislação, geolocalização)', () => {
  const geo = geometriaEudr({ type: 'Polygon', coordinates: [quadrado(-54.9, -28.5, 0.05)] })
  const limpo = parecerEudr({ fonte: 'CAR', situacaoCar: 'Ativo', sa: null, historico: { anos: { base: 2008, corte: 2020, atual: 2025 }, mataConvertida2020Ha: 0, alerta: {} }, geometria: geo })
  assert.equal(limpo.nivel, 'ok'); assert.deepEqual(limpo.criterios.map(c => [c.id, c.status]), [['desmatamento', 'ok'], ['legalidade', 'ok'], ['geolocalizacao', 'ok']])
  assert.match(limpo.criterios[1].itens.map(i => i.texto).join(' | '), /Sem embargo ambiental, terra indígena/)
  // Mata Atlântica depois de 2020 bloqueia; Pampa pede conferência (o PRODES inclui campo nativo)
  const ma = parecerEudr({ fonte: 'CAR', situacaoCar: 'Ativo', sa: { d: [[2022, 3.5, 'M'], [2022, 0.5, 'M']] }, geometria: geo })
  assert.equal(ma.nivel, 'bloqueio'); assert.match(ma.criterios[0].itens[0].texto, /^4 ha de supressão de vegetação nativa em 2022 na Mata Atlântica/)
  const pampa = parecerEudr({ fonte: 'CAR', situacaoCar: 'Ativo', sa: { d: [[2023, 12, 'P']] }, geometria: geo })
  assert.equal(pampa.criterios[0].status, 'conferir'); assert.match(pampa.criterios[0].itens[0].texto, /não é floresta pela definição do EUDR/)
  assert.match(pampa.criterios[1].itens.find(i => /ASV/.test(i.texto)).texto, /12 ha de supressão mapeada pelo PRODES desde 2009/)
  // MapBiomas acima do limite: conferir; embargo ativo e TI: bloqueio; desembargado: conferir; CAR cancelado: bloqueio
  const mb = parecerEudr({ fonte: 'CAR', situacaoCar: 'Ativo', historico: { anos: { corte: 2020, atual: 2025 }, mataConvertida2020Ha: 4, alerta: { mata2020: true } }, geometria: geo })
  assert.equal(mb.criterios[0].status, 'conferir'); assert.match(mb.criterios[0].itens[1].texto, /4 ha de mata em 2020 que em 2025 aparecem como lavoura/)
  const leg = parecerEudr({ fonte: 'CAR', situacaoCar: 'Cancelado', sa: { em: [['IBAMA', '123', '2023-05-01', 40, 'Ativo', 'N'], ['ICMBio', '9', '', 2, '', 'Sim']], ti: [['Guarita', 5, 'Regularizada']] }, geometria: geo })
  assert.deepEqual(leg.criterios[1].itens.map(i => i.status), ['bloqueio', 'conferir', 'bloqueio', 'bloqueio'])
  assert.match(leg.criterios[1].itens.at(-1).texto, /CAR cancelado/)
  // parcela SIGEF sem CAR ligado; polígono corrigido pede conferência; inválido sem conserto bloqueia
  const sig = parecerEudr({ fonte: 'SIGEF', temCar: false, geometria: geometriaEudr({ type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] }) })
  assert.match(sig.criterios[1].itens.at(-1).texto, /Parcela SIGEF sem CAR ligado/)
  assert.equal(sig.criterios[2].status, 'conferir'); assert.match(sig.criterios[2].itens.map(i => i.texto).join(' '), /corrigido automaticamente/)
  const ruim = parecerEudr({ fonte: 'SIGEF', temCar: false, geometria: { geometria: { type: 'Polygon', coordinates: [quadrado(0, 0, 1)] }, invalida: 'bordas que se cruzam ou se encostam', avisos: [] } })
  assert.equal(ruim.criterios[2].status, 'bloqueio'); assert.match(ruim.criterios[2].itens[0].texto, /o TRACES rejeita/)
  // arquivo: só as propriedades reconhecidas pelo TRACES
  const fc = JSON.parse(geojsonTraces([{ lugar: 'CAR RS-1 · São Luiz Gonzaga/RS', areaArquivoHa: 12.345678, geometria: geo.geometria }, { lugar: 'sem polígono', geometria: null }], { produtor: 'João da Silva' }))
  assert.equal(fc.type, 'FeatureCollection'); assert.equal(fc.features.length, 1)
  assert.deepEqual(fc.features[0].properties, { ProducerName: 'João da Silva', ProducerCountry: 'BR', ProductionPlace: 'CAR RS-1 · São Luiz Gonzaga/RS', Area: 12.3457 })
})

test('EUDR: dossiê do produtor pela rota, sem contar duas vezes a parcela dentro do CAR, e o arquivo do TRACES', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-eudr-'))
  const g = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [quadrado(x, y, d)] })
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-04', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 2, sigef: 1 } }),
    `${JSON.stringify({ id: 'CAR:A', f: 'CAR', car: 'RS-4318903-A', a: 100, st: 'Ativo', mun: '4318903', c: [-54.95, -28.45], b: [-55, -28.5, -54.9, -28.4] })}\t${g(-55, -28.5, 0.1)}`,
    `${JSON.stringify({ id: 'CAR:B', f: 'CAR', car: 'RS-4318903-B', a: 50, st: 'Ativo', mun: '4318903', c: [-54.85, -28.45], b: [-54.9, -28.5, -54.8, -28.4], sa: { d: [[2023, 6, 'M']] } })}\t${g(-54.9, -28.5, 0.1)}`,
    `${JSON.stringify({ id: 'SIGEF:1', f: 'SIGEF', parcela: 'p1', a: 40, nome: 'Fazenda Boa Vista', lk: 'CAR:A', mun: '4318903', c: [-54.97, -28.47], b: [-55, -28.5, -54.95, -28.45] })}\t${g(-55, -28.5, 0.05)}`
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'mapbiomas-historico.tsv.gz'), zlib.gzipSync([JSON.stringify({ fonte: 'MapBiomas teste', anos: { base: 2008, corte: 2020, atual: 2025 }, municipios: {} }),
    'CAR:A\t90,80,10,0,0,0,0,0,100', 'CAR:B\t40,40,10,0,0,0,0,0,50', 'SIGEF:1\t35,30,5,0,0,0,0,0,40'].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const prod = await store.insert('producers', { name: 'João Teste', municipality: 'São Luiz Gonzaga' })
  for (const imovelId of ['CAR:A', 'SIGEF:1', 'CAR:B']) await store.insert('geo_links', { producerId: prod.id, imovelId })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const chamar = async q => {
    const url = new URL(`http://localhost/api/geo/eudr?${q}`), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  const d = (await chamar(`producerId=${prod.id}`)).body
  assert.deepEqual(d.areas.map(a => [a.id, a.nivel]), [['CAR:B', 'bloqueio'], ['CAR:A', 'ok']], 'a parcela SIGEF dentro do CAR vinculado não entra de novo')
  assert.deepEqual(d.totais, { areas: 2, ok: 1, conferir: 0, bloqueio: 1, areaHa: 150, areaLivreHa: 100 })
  assert.equal(d.arquivo.areas, 1); assert.equal(d.arquivo.incluir, 'sem-bloqueio'); assert.equal(d.referencia.corte, '2020-12-31')
  assert.equal(d.areas[1].lugar, 'CAR RS-4318903-A · São Luiz Gonzaga/RS')
  // arquivo para baixar: sem as bloqueadas por padrão; com incluir=todas e sem o nome do produtor
  let r = await chamar(`producerId=${prod.id}&formato=geojson`)
  assert.equal(r.status, 200); assert.match(r.headers['Content-Disposition'], /attachment; filename="eudr-joao-teste-\d{4}-\d{2}-\d{2}\.geojson"/)
  let fc = JSON.parse(r.raw); assert.equal(fc.features.length, 1); assert.equal(fc.features[0].properties.ProducerName, 'João Teste')
  r = await chamar(`producerId=${prod.id}&formato=geojson&incluir=todas&nome=0`)
  fc = JSON.parse(r.raw); assert.equal(fc.features.length, 2); assert.equal('ProducerName' in fc.features[0].properties, false)
  // áreas avulsas: a parcela sozinha usa a situação do CAR que a contém
  const s = (await chamar('ids=SIGEF:1')).body
  assert.equal(s.produtor, null); assert.equal(s.areas[0].car, 'RS-4318903-A'); assert.equal(s.areas[0].lugar, 'Fazenda Boa Vista · CAR RS-4318903-A · São Luiz Gonzaga/RS')
  await assert.rejects(chamar('ids=CAR:NAO'), /Área não encontrada/)
  const vazio = await store.insert('producers', { name: 'Sem Áreas' })
  await assert.rejects(chamar(`producerId=${vazio.id}`), /ainda não tem áreas vinculadas/)
})
