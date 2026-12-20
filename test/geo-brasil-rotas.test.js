import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { domainError } from '../server/rules.js'

const quadrado = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] })
const anos = [2021, 2022, 2023, 2024, 2025]
const linhas = (area, t) => anos.map(() => [area, t])

// base de imóveis só do RS (um município) + PAM fictícia de 4 municípios de 3 UFs + malha de MT com Sorriso
async function montar({ fetchImpl } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-br-')), geoDir = path.join(dir, 'geo'), malhas = path.join(dir, 'malhas')
  fs.mkdirSync(path.join(geoDir, 'brasil'), { recursive: true }); fs.mkdirSync(malhas)
  const g = JSON.stringify(quadrado(-54.3, -28.4, 0.02))
  fs.writeFileSync(path.join(geoDir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-11-17', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 1, sigef: 0 } }),
    `${JSON.stringify({ id: 'CAR:A', car: 'RS-A', mun: '4318903', f: 'CAR', a: 400, st: 'Ativo', dc: '2020-01-01', c: [-54.29, -28.39], b: [-54.3, -28.4, -54.28, -28.38] })}\t${g}`
  ].join('\n')))
  fs.writeFileSync(path.join(geoDir, 'brasil', 'pam-municipios.json.gz'), zlib.gzipSync(JSON.stringify({
    fonte: 'IBGE PAM (teste)', data: '2026-12-20', referencia: '2021–2025', anos, municipios: {
      4318903: { n: 'São Luiz Gonzaga', c: { soja: linhas(90000, 180000), milho1: linhas(14000, 100000) } },
      5107925: { n: 'Sorriso', c: { soja: linhas(600000, 2100000), milho2: linhas(500000, 3600000) } },
      2201903: { n: 'Bom Jesus', c: { soja: linhas(100000, 330000) } },
      4302303: { n: 'Bom Jesus', c: { trigo: linhas(1000, 3000) } }
    } })))
  fs.writeFileSync(path.join(malhas, 'MT.json'), JSON.stringify({ type: 'FeatureCollection', uf: 'MT', features: [{ type: 'Feature', geometry: quadrado(-55.9, -12.9, 0.5), properties: { code: '5107925', name: 'Sorriso', slug: 'sorriso' } }] }))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const geo = createGeoIntel({ dataDir: geoDir, store, domainError, malhasDir: malhas, fetchImpl: fetchImpl || (async () => { throw new Error('sem rede no teste') }) })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  return { chamar }
}

test('Brasil: 27 UFs com o potencial do IBGE e quais têm base de imóveis', async () => {
  const { chamar } = await montar()
  const r = await chamar('/api/geo/brasil')
  assert.equal(r.status, 200)
  assert.equal(r.body.ufs.length, 27)
  assert.deepEqual(r.body.ufsComBase, ['RS'])
  const mt = r.body.ufs.find(u => u.uf === 'MT'), rs = r.body.ufs.find(u => u.uf === 'RS')
  assert.equal(mt.baseImoveis, false); assert.equal(rs.baseImoveis, true)
  assert.equal(mt.veraoHa, 600000)          // a safrinha não entra na terra de verão
  assert.equal(mt.segundaSafraHa, 500000)
  assert.equal(mt.mediaT, 2100000 + 3600000)
  assert.equal(r.body.ufs.find(u => u.uf === 'SP').mediaT, 0)
})

test('Brasil: municípios de uma UF e ranking; UF inválida', async () => {
  const { chamar } = await montar()
  const mt = await chamar('/api/geo/brasil/mt')
  assert.equal(mt.body.uf, 'MT'); assert.equal(mt.body.baseImoveis, false)
  assert.deepEqual(mt.body.itens.map(x => x.municipio), ['Sorriso'])
  const rk = await chamar('/api/geo/brasil/ranking?limite=2')
  assert.deepEqual(rk.body.itens.map(x => x.municipio), ['Sorriso', 'Bom Jesus'])
  const rkRS = await chamar('/api/geo/brasil/ranking?uf=RS')
  assert.ok(rkRS.body.itens.every(x => x.uf === 'RS'))
  await assert.rejects(chamar('/api/geo/brasil/XX'), e => e.statusCode === 404)
  await assert.rejects(chamar('/api/geo/brasil/ranking?uf=ZZ'), e => e.statusCode === 400)
})

test('ficha de município fora da base de imóveis: parte nacional em vez de "fora da base"', async () => {
  const { chamar } = await montar()
  const f = (await chamar('/api/geo/municipio/5107925')).body
  assert.equal(f.foraDaBase, true)
  assert.equal(f.uf, 'MT'); assert.equal(f.municipio, 'Sorriso')
  assert.match(f.aviso, /Mato Grosso/)
  assert.equal(f.producaoMediaT, 2100000 + 3600000)
  assert.equal(f.potencial.segundaSafraHa, 500000)
  assert.ok(f.territorio.areaMunicipioHa > 250000, 'área do município pela malha de MT')
  assert.equal(f.produtoresBase, null)
  // pelo nome com a UF; nome repetido sem UF pede a UF
  assert.equal((await chamar('/api/geo/municipio/Sorriso')).body.codigoIbge, '5107925')
  await assert.rejects(chamar('/api/geo/municipio/Bom%20Jesus'), e => e.statusCode === 422 && /Informe a UF/.test(e.message))
  assert.equal((await chamar('/api/geo/municipio/Bom%20Jesus%20-%20PI')).body.uf, 'PI')
  await assert.rejects(chamar('/api/geo/municipio/Lugar%20Nenhum'), e => e.statusCode === 404)
  // crédito ainda só do RS: responde vazio com aviso, sem erro
  const cr = (await chamar('/api/geo/municipio/5107925/credito')).body
  assert.deepEqual(cr.safras, []); assert.match(cr.aviso, /RS/)
})

test('município do RS continua com a ficha da base de imóveis', async () => {
  const { chamar } = await montar()
  const f = (await chamar('/api/geo/municipio/4318903')).body
  assert.equal(f.foraDaBase, undefined)
  assert.equal(f.territorio.imoveisCar, 1)
})

test('embargos e chuva funcionam para município de outro estado (fonte nacional)', async () => {
  const chamadas = []
  const fetchImpl = async url => {
    chamadas.push(String(url))
    if (/pamgia/.test(url)) return { ok: true, json: async () => ({ features: [], count: 0 }) }
    throw new Error('sem rede')
  }
  const { chamar } = await montar({ fetchImpl })
  const e = await chamar('/api/geo/municipio/5107925/embargos')
  assert.equal(e.status, 200)
  assert.ok(chamadas.some(u => /pamgia/.test(u) && /5107925/.test(decodeURIComponent(u))), 'consulta o IBAMA pelo código do município')
  // chuva precisa do limite: o de MT está na malha; a NASA está fora do ar no teste → erro da fonte, não "fora da base"
  await assert.rejects(chamar('/api/geo/municipio/5107925/chuva'), e => !/fora da base/i.test(e.message))
})
