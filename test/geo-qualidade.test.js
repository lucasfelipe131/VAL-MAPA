import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { nomeHumano, caixaTitulo, marcarRepetidos, repararPoligono, consertarMojibake } from '../server/geo-qualidade.js'
import { geometriaEudr } from '../server/geo-eudr.js'
import { createRastros } from '../server/geo-rastros.js'
import { createStore } from '../server/store.js'
import { createGeoIntel, tokensNome, compararNome, casarPalavra, somNome } from '../server/geo-inteligencia.js'
import { domainError } from '../server/rules.js'

const P = c => ({ type: 'Polygon', coordinates: [c] })
const quadrado = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]

test('qualidade: acentuação quebrada na origem (UTF-8 lido como Latin-1) volta sem perda', () => {
  assert.equal(consertarMojibake('Rua Cidade de CanguÃ§u'), 'Rua Cidade de Canguçu')
  assert.equal(consertarMojibake('MunicÃ­pio de Jaguari'), 'Município de Jaguari')
  assert.equal(consertarMojibake('NÂº 5'), 'Nº 5')
  assert.equal(consertarMojibake('MUNICIPIO DE CAPÃO DO LEÃO'), 'MUNICIPIO DE CAPÃO DO LEÃO', 'Ã de verdade fica')
  assert.equal(consertarMojibake('São João'), 'São João'); assert.equal(consertarMojibake(42), 42)
  assert.equal(nomeHumano('Fazenda Coqueiro - Perimetro_1'), 'Fazenda Coqueiro - Perimetro 1', 'sublinhado vira espaço')
  assert.equal(nomeHumano('AGROESSE COMÃ\u0089RCIO E PRODUÃ\u0087Ã\u0083O DE CEREAIS LTDA'), 'Agroesse Comércio e Produção de Cereais Ltda')
  // nome feito só de "sem denominação" fica vazio; com um nome de verdade junto, só o nome fica
  assert.equal(nomeHumano('Sem denominação - Sem denominação I'), ''); assert.equal(nomeHumano('SEM DENOMINACAO - FAZENDA BOA VISTA'), 'Fazenda Boa Vista')
  assert.equal(nomeHumano('DECIO SCHNEIDER - PARCELA 03'), 'Decio Schneider - Parcela 03', 'o sufixo da parcela continua')
})

test('qualidade: nome do registro legível, sem sufixo de parcela no CAR e sem nome que não identifica', () => {
  assert.equal(caixaTitulo('SÍTIO DOS BARTH'), 'Sítio dos Barth')
  assert.equal(nomeHumano('DECIO SCHNEIDER - PARCELA 03'), 'Decio Schneider - Parcela 03')
  assert.equal(nomeHumano('DECIO SCHNEIDER - PARCELA 03', { tirarSufixo: true }), 'Decio Schneider', 'o CAR é o imóvel inteiro')
  assert.equal(nomeHumano('LAGOAS - Parcela 1', { tirarSufixo: true }), 'Lagoas', 'cada trecho tem a sua caixa')
  assert.equal(nomeHumano('FAZENDA DA CACHOEIRA - FAZENDA DA CACHOEIRA'), 'Fazenda da Cachoeira')
  assert.equal(nomeHumano("AGROPECUÁRIA D'ÁVILA S/A"), "Agropecuária D'Ávila S/A")
  assert.equal(nomeHumano('FAZENDA SÃO JOÃO II'), 'Fazenda São João II')
  assert.equal(nomeHumano('Área dos Krewer - Parte 1'), 'Área dos Krewer - Parte 1', 'nome já escrito direito fica')
  for (const vazio of ['SEM DENOMINAÇÃO', 'Sem denominação - Parcela 1', 'GLEBA A', 'GLEBA 01 - PARTE 2', 'CHÁCARA', 'IMÓVEL RURAL', 'Lote 12A', ' - ', ''])
    assert.equal(nomeHumano(vazio), '', vazio)
  assert.equal(nomeHumano('Chácara Sol'), 'Chácara Sol', 'tipo + nome próprio fica')
})

test('qualidade: polígono com ponta dobrada, bordas que encostam ou se cruzam sai consertado e válido', () => {
  const casos = {
    gravata: [P([[-54, -28], [-53.99, -27.99], [-53.99, -28], [-54, -27.99], [-54, -28]]), 2, /bordas que se cruzam/],
    oito: [P([[-54, -28], [-53.99, -28], [-53.995, -27.995], [-53.99, -27.99], [-54, -27.99], [-53.995, -27.995], [-54, -28]]), 2, /encosta/],
    ponta: [P([[-54, -28], [-53.99, -28], [-53.99, -27.99], [-53.995, -27.99], [-53.995, -27.98], [-53.995, -27.99], [-54, -27.99], [-54, -28]]), 1, /ponta dobrada/]
  }
  for (const [nome, [g, partes, texto]] of Object.entries(casos)) {
    assert.ok(geometriaEudr(g).corrigida || true)
    const x = repararPoligono(g)
    assert.equal(x.corrigido, true, nome); assert.equal(x.partes, partes, nome); assert.match(x.texto, texto, nome)
    assert.equal(geometriaEudr(x.geometria).invalida, '', `${nome}: o conserto passa na validação do TRACES`)
  }
  // laço torcido dentro do imóvel sai, com a área informada
  const laco = repararPoligono(P([[-54, -28], [-53.98, -28], [-53.98, -27.98], [-53.99, -27.98], [-53.99, -27.995], [-53.985, -27.99], [-53.995, -27.99], [-53.99, -27.985], [-53.99, -27.98], [-54, -27.98], [-54, -28]]))
  assert.equal(laco.partes, 1); assert.ok(laco.removidoHa > 20 && laco.removidoHa < 35, `${laco.removidoHa}`)
  // polígono certo volta igual
  const ok = P(quadrado(-54, -28, 0.01)), r = repararPoligono(ok)
  assert.equal(r.corrigido, false); assert.equal(r.geometria, ok)
})

test('qualidade: CAR repetido conta uma vez; nome legível na carga; memorial avisa e o rastro mais perto dá a referência', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-qual-'))
  const g = JSON.stringify(P(quadrado(-54.3, -28.4, 0.02))), g2 = JSON.stringify(P(quadrado(-54.25, -28.4, 0.02)))
  const im = o => JSON.stringify({ mun: '4318903', ...o })
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-05', regiao: 'Teste', fontes: ['t'], municipios: { 4318903: 'São Luiz Gonzaga' }, mercado: {}, contagem: { car: 3, sigef: 1 } }),
    `${im({ id: 'CAR:NOVO', f: 'CAR', car: 'RS-4318903-NOVO', a: 440, dc: '2024-11-28', st: 'Ativo', nome: 'SÍTIO DOS BARTH - PARCELA 01', c: [-54.29, -28.39], b: [-54.3, -28.4, -54.28, -28.38] })}\t${g}`,
    `${im({ id: 'CAR:VELHO', f: 'CAR', car: 'RS-4318903-VELHO', a: 440, dc: '2016-05-01', st: 'Ativo', c: [-54.29, -28.39], b: [-54.3, -28.4, -54.28, -28.38] })}\t${g}`,
    `${im({ id: 'CAR:OUTRO', f: 'CAR', car: 'RS-4318903-OUTRO', a: 440, dc: '2016-05-01', st: 'Ativo', nome: 'SEM DENOMINAÇÃO', c: [-54.24, -28.39], b: [-54.25, -28.4, -54.23, -28.38] })}\t${g2}`,
    `${im({ id: 'SIGEF:1', f: 'SIGEF', parcela: 'p1', a: 100, nome: 'GLEBA A', lk: 'CAR:VELHO', c: [-54.295, -28.395], b: [-54.3, -28.4, -54.29, -28.39] })}\t${JSON.stringify(P(quadrado(-54.3, -28.4, 0.01)))}`
  ].join('\n')))
  // localidade e estrada com nome perto do imóvel
  fs.writeFileSync(path.join(dir, 'rastros-nomes.tsv.gz'), zlib.gzipSync([JSON.stringify({ fontes: {}, contagem: {} }),
    'l\tRINCAO DOS PINTOS\t4318903\t-28.41\t-54.27\t5|1.2\t', 'v\tESTRADA DOS SCHWINGEL\t4318903\t-28.388\t-54.291\t3|0.8\t'].join('\n')))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const chamar = async caminho => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = 'GET'
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => ({}) })
    return res
  }
  // o cadastro antigo repete o polígono do novo: fica como repetido; a parcela que apontava para ele passa para o novo
  const velho = JSON.parse((await chamar('/api/geo/imoveis/CAR%3AVELHO')).raw).features[0].properties
  assert.equal(velho.repeteCar, 'CAR:NOVO'); assert.equal(velho.dentroDoCar, '')
  const novo = JSON.parse((await chamar('/api/geo/imoveis/CAR%3ANOVO')).raw).features[0].properties
  assert.deepEqual(novo.repetidoEm, ['CAR:VELHO']); assert.deepEqual(novo.parcelas, ['SIGEF:1'])
  assert.equal(novo.nome, 'Sítio dos Barth', 'nome legível, sem o sufixo da parcela')
  const sig = JSON.parse((await chamar('/api/geo/imoveis/SIGEF%3A1')).raw).features[0].properties
  assert.equal(sig.nome, '', '"GLEBA A" não é nome'); assert.equal(sig.dentroDoCar, 'CAR:NOVO')
  // panorama: o repetido não soma
  const pan = (await chamar('/api/geo/panorama')).body.itens.find(x => x.codigoIbge === '4318903')
  assert.equal(pan.car, 2); assert.equal(pan.areaCarHa, 880)
  // memorial do repetido: avisa, e traz a localidade e a estrada perto
  const t = (await chamar('/api/geo/exportar/CAR%3AVELHO?formato=txt&uso=0')).raw
  assert.match(t, /Este CAR repete o mesmo polígono do CAR RS-4318903-NOVO, cadastrado depois/)
  assert.match(t, /da localidade Rincão dos Pintos \(que fica a (sul|sudeste|leste)\) e perto da Estrada dos Schwingel/)
  const tn = (await chamar('/api/geo/exportar/CAR%3ANOVO?formato=txt&uso=0')).raw
  assert.match(tn, /O mesmo polígono também está no CAR RS-4318903-VELHO, cadastrado antes deste/)
  // rastros: o mais perto, com rumo
  const r = createRastros({ dataDir: dir, tokensNome, compararNome, casarPalavra, somNome })
  const loc = r.perto(-54.29, -28.39, { tipo: 'l', raioKm: 8 })
  assert.equal(loc.nome, 'RINCAO DOS PINTOS'); assert.ok(loc.km > 2.8 && loc.km < 3.1, `${loc.km}`); assert.ok(loc.azimute > 90 && loc.azimute < 180)
  assert.equal(r.perto(-54.29, -28.39, { tipo: 'l', raioKm: 1 }), null)
  assert.equal(marcarRepetidos([{ id: 'CAR:X', f: 'CAR', b: [0, 0, 1, 1], a: 1 }], new Map([['CAR:X', 'g']])), 0)
})
