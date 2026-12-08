import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { ferramentas, marcacoes } from '../server/geo-ia.js'
import { createValLocal } from '../server/geo-val.js'
import { domainError } from '../server/rules.js'

const SLG = '4318903'
const quadrado = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const MERC = { soja: [800, 3, 1.8, 0.5, 100, 2500, 120, 2600, 10, 12], milho: [200, 9, 7, 5, 0, 0, 0, 0, 0, 0], trigo: [250, 3, 2.5, 2, 0, 0, 0, 0, 0, 0] }

// mesma base da pesquisa (nomes de parcela SIGEF viram produtores da base) + armazéns de um concorrente com 2 unidades
function montar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-praio-'))
  const reg = (o, x, d = 0.02) => `${JSON.stringify({ mun: SLG, c: [x + d / 2, -28.45], b: [x, -28.46, x + d, -28.44], ...o })}\t${quadrado(x, -28.46, d)}`
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-11-19', regiao: 'Teste', fontes: ['teste'], municipios: { [SLG]: 'São Luiz Gonzaga' }, mercado: { 'São Luiz Gonzaga': MERC }, contagem: { car: 2, sigef: 3 } }),
    reg({ id: 'CAR:A', f: 'CAR', car: 'RS-A', a: 600, ac: 500, mf: 30, st: 'Ativo' }, -54.96),
    reg({ id: 'CAR:B', f: 'CAR', car: 'RS-B', a: 60, ac: 50, mf: 3, st: 'Ativo' }, -54.86),
    reg({ id: 'SIGEF:1', f: 'SIGEF', nome: 'Fazenda Boa Vista - João da Costa Beber - Parcela 1', a: 300, lk: 'CAR:A', parcela: 'p1' }, -54.96, 0.01),
    reg({ id: 'SIGEF:2', f: 'SIGEF', nome: 'JOAO DA COSTA BEBER - Parte 2', a: 120, parcela: 'p2', mat: '17.622', cns: '09.961-4' }, -54.7, 0.01),
    reg({ id: 'SIGEF:3', f: 'SIGEF', nome: 'Fazenda São João', a: 80, parcela: 'p3' }, -54.6, 0.01),
    reg({ id: 'SIGEF:4', f: 'SIGEF', nome: 'PEDRO ALVES SEIBT - Parte 1', a: 50, parcela: 'p4' }, -54.5, 0.01)
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'produtores-armazem.json'), JSON.stringify({ fonte: 'CONAB teste', pontos: [[-28.455, -54.695, 1200, 'g', SLG]] }))
  fs.writeFileSync(path.join(dir, 'empresas-rs.json.gz'), zlib.gzipSync(JSON.stringify({
    v: 1, fonte: 'Receita teste', edicao: '2026-11', geradoEm: '2026-11-19', cnaes: { '0115600': 'Cultivo de soja' }, naturezas: { 2062: 'Sociedade Empresária Limitada' }, qualificacoes: { 49: 'Sócio-Administrador' },
    socios: { 11111111: [['PEDRO ALVES SEIBT', 'F', '49', '2010']], 22222222: [['MARIA SOUZA', 'F', '49', '2015']], 33333333: [['FULANO TAL', 'F', '49', '2001']] },
    itens: [{ c: '11111111000101', m: '1', f: '', d: '2010-03-01', a: '0115600', s: [], g: 'lavoura', mun: SLG, l: { lg: 'ESTRADA GERAL', b: 'INTERIOR', cep: '97800000' }, r: 'SEIBT AGRICOLA LTDA', n: '2062', k: 2500000, p: '05' }]
  })))
  // concorrente com duas unidades: uma em São Luiz Gonzaga, outra num município fora da base de teste
  fs.writeFileSync(path.join(dir, 'armazens-rs.json'), JSON.stringify({ fonte: 'CONAB teste', campos: [], pontos: [
    [-28.45, -54.69, 30000, 'g', 'coop', 'COTRIJAL COOPERATIVA AGROPECUARIA E INDUSTRIAL', SLG],
    [-28.45, -54.49, 20000, 'g', 'coop', 'COTRIJAL COOPERATIVA AGROPECUARIA E INDUSTRIAL', '4399999'],
    [-28.45, -54.95, 9000, 'c', 'priv', 'CEREALISTA OUTRA LTDA', SLG]] }))
  return { dir, store: createStore({ dataDir: path.join(dir, 'dados') }) }
}
function resposta() {
  return { status: 0, headers: {}, body: null, raw: null, partes: [], writableEnded: false, writableFinished: false,
    writeHead(s, h) { this.status = s; this.headers = h }, write(t) { this.partes.push(t) }, end(b) { this.raw = b; this.writableEnded = this.writableFinished = true }, on() {} }
}
async function chamar(geo, metodo, caminho, corpo) {
  const url = new URL(caminho, 'http://localhost'), request = Readable.from([]); request.method = metodo
  const res = resposta()
  await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => corpo || {} })
  return res
}
const dist = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(b[1] * Math.PI / 180), (a[1] - b[1]) * 110.57)

test('unidades de referência: cadastro, validação, município achado pelo ponto e exclusão', async () => {
  const { dir, store } = montar(); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await assert.rejects(chamar(geo, 'POST', '/api/geo/unidades', { nome: 'X', lat: -28.45, lng: -54.69 }), /Dê um nome/)
  await assert.rejects(chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade SP', lat: -23.5, lng: -46.6 }), /Rio Grande do Sul/)
  const u = (await chamar(geo, 'POST', '/api/geo/unidades', { nome: '  Unidade   Central ', tipo: 'val', lat: -28.455, lng: -54.695, obs: 'recebe soja e milho' })).body
  assert.equal(u.nome, 'Unidade Central'); assert.equal(u.tipo, 'val'); assert.equal(u.municipio, 'São Luiz Gonzaga', 'município pelo imóvel no ponto'); assert.match(u.id, /^u:/)
  const conc = (await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Graos Rival', tipo: 'concorrente', lat: -28.45, lng: -54.5, municipio: 'Caibaté' })).body
  assert.equal(conc.rotulo, 'Concorrente'); assert.equal(conc.municipio, 'Caibaté')
  assert.deepEqual((await chamar(geo, 'GET', '/api/geo/unidades')).body.itens.map(x => x.nome), ['Unidade Central', 'Graos Rival'])
  assert.equal((await chamar(geo, 'DELETE', `/api/geo/unidades/${conc.id.slice(2)}`)).body.ok, true)
  await assert.rejects(chamar(geo, 'DELETE', `/api/geo/unidades/${conc.id.slice(2)}`), /não encontrada/)
  assert.equal((await chamar(geo, 'GET', '/api/geo/unidades')).body.itens.length, 1)
})

test('produtores no raio pela IA: concorrente (todas as unidades ou uma), unidade cadastrada e município, com círculos e pinos', async () => {
  const { dir, store } = montar(); await store.migrate()
  const cliente = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70 })
  await store.insert('producers', { name: 'Cliente Longe', municipality: 'Santa Maria', lat: -29.7, lng: -53.8 })
  // a IA (cliente falso) chama produtores_no_raio e responde sem marcar nada: a tela recebe todos os pinos do raio
  const roteiro = []
  const pedidos = []
  const clienteIA = { beta: { messages: { create: async req => {
    pedidos.push(structuredClone(req))
    const passo = roteiro.shift()
    return passo || { stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'Pronto.' }] }
  } } } }
  const geo = createGeoIntel({ dataDir: dir, store, domainError, clienteIA })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.70 })
  const pins = (await chamar(geo, 'GET', `/api/geo/produtores-base?municipio=${SLG}`)).body.itens.filter(p => p.ponto)
  assert.ok(pins.length >= 2, 'a base de teste tem produtores com pino')
  const perguntar = async (entrada, texto = 'Pronto.') => {
    roteiro.push({ stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: `t${pedidos.length}`, name: 'produtores_no_raio', input: entrada }] },
      { stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: texto }] })
    const res = await chamar(geo, 'POST', '/api/geo/ia', { pergunta: 'Mapeie os produtores num raio' })
    const fim = res.partes.filter(p => p.startsWith('event: fim')).map(p => JSON.parse(p.match(/data: (.+)/)[1]))[0]
    const r = pedidos.at(-1).messages.at(-1).content[0]
    return { fim, saida: r.is_error ? { erro: r.content } : JSON.parse(r.content) }
  }
  // 1) concorrente sem município: raio em volta das 2 unidades da empresa
  const a = await perguntar({ lugar: 'Cotrijal', km: 8 })
  assert.equal(a.saida.centros.length, 2); assert.equal(a.saida.unidadesDaEmpresa, 2); assert.match(a.saida.centros[0].nome, /^Cotrijal Cooperativa Agropecuária e Industrial$/)
  const esperado = pins.filter(p => Math.min(dist(p.ponto, [-54.69, -28.45]), dist(p.ponto, [-54.49, -28.45])) <= 8).map(p => p.id).sort()
  assert.deepEqual(a.saida.produtoresDaBase.itens.map(x => x.id).sort(), esperado)
  assert.ok(a.saida.produtoresDaBase.itens.every(x => x.km <= 8 && x.rumo && x.unidadeMaisPerto))
  assert.deepEqual(a.saida.clientesVal.map(x => x.nome), ['Cliente Perto'], 'o cliente longe fica fora')
  // a tela recebe os círculos, os produtores, o cliente e as unidades, mesmo sem marcação no texto
  assert.equal(a.fim.mapa.circulos.length, 2); assert.equal(a.fim.mapa.circulos[0].km, 8)
  assert.deepEqual(a.fim.mapa.p.sort(), esperado); assert.deepEqual(a.fim.mapa.v, [cliente.id]); assert.ok(a.fim.referencias.v[cliente.id].ponto)
  assert.equal(a.fim.mapa.u.length, 2); assert.equal(a.fim.referencias.u[a.fim.mapa.u[0]].tipo, 'armazem')
  // 2) a mesma empresa, só a unidade de São Luiz Gonzaga
  const b = await perguntar({ lugar: 'unidade da Cotrijal', municipio: 'São Luiz Gonzaga', km: 8 })
  assert.equal(b.saida.centros.length, 1); assert.equal(b.saida.centros[0].municipio, 'São Luiz Gonzaga')
  assert.ok(b.saida.produtoresDaBase.itens.every(x => dist(pins.find(p => p.id === x.id).ponto, [-54.69, -28.45]) <= 8))
  // 3) unidade cadastrada do VAL, com a marcação no texto
  const c = await perguntar({ lugar: 'Unidade Central', km: 30, ordenar: 'distancia' }, 'Centro [[u:x]] e produtores.')
  assert.equal(c.saida.centros[0].tipo, 'Unidade do VAL'); assert.match(c.saida.centros[0].id, /^u:/)
  const kms = c.saida.produtoresDaBase.itens.map(x => x.km); assert.deepEqual(kms, [...kms].sort((x, y) => x - y), 'ordenado por distância')
  // 4) município como centro; 5) lugar que não existe
  const d = await perguntar({ lugar: 'São Luiz Gonzaga', km: 50 })
  assert.equal(d.saida.centros[0].tipo, 'Município (centro)')
  const e = await perguntar({ lugar: 'Cooperativa Inexistente', km: 20 })
  assert.match(e.saida.erro, /Não achei .*Marcar unidade aqui/)
  // marcação de unidade aceita o ID com prefixo
  assert.deepEqual(marcacoes('Cotrijal [[u:a:0]] e [[u:u:abc]]').u, ['a:0', 'u:abc'])
  assert.ok(ferramentas({}).some(f => f.name === 'buscar_lugares'))
})

test('raio de captação traz os produtores com pino e os clientes do VAL', async () => {
  const { dir, store } = montar(); await store.migrate()
  await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70 })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', '/api/geo/raio?lat=-28.45&lng=-54.69&km=30')).body
  assert.ok(d.produtores.total >= 2); assert.ok(d.produtores.itens.every(x => x.ponto && x.km <= 30 && x.rumo))
  assert.deepEqual(d.produtores.clientesVal.map(x => x.nome), ['Cliente Perto']); assert.ok(d.produtores.clientesVal[0].ponto)
})

// lê uma entrada do ZIP (xlsx) pelo nome
function lerZip(buf, nome) {
  let o = 0
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const n = buf.readUInt16LE(o + 26), extra = buf.readUInt16LE(o + 28), comp = buf.readUInt32LE(o + 18), metodo = buf.readUInt16LE(o + 8)
    const arq = buf.toString('utf8', o + 30, o + 30 + n), dados = buf.subarray(o + 30 + n + extra, o + 30 + n + extra + comp)
    if (arq === nome) return (metodo === 8 ? zlib.inflateRawSync(dados) : dados).toString('utf8')
    o += 30 + n + extra + comp
  }
  return null
}

test('VAL local (sem tokens): entende os pedidos, marca o mapa e gera Excel, CSV e PDF com matrículas e coordenadas', async () => {
  const { dir, store } = montar(); await store.migrate()
  await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70 })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })   // sem cliente da Anthropic: a VAL é a local
  const st = (await chamar(geo, 'GET', '/api/geo/ia')).body
  assert.equal(st.disponivel, true); assert.equal(st.motor, 'local')
  const perguntar = async pergunta => {
    const res = await chamar(geo, 'POST', '/api/geo/ia', { pergunta })
    const ev = res.partes.filter(p => p.startsWith('event:')).map(p => ({ tipo: p.match(/^event: (\w+)/)[1], dado: JSON.parse(p.match(/data: (.+)/)[1]) }))
    return ev.find(e => e.tipo === 'fim')?.dado || { erro: ev.find(e => e.tipo === 'erro')?.dado }
  }
  // raio em volta do concorrente (todas as unidades), com pedido de planilha
  const a = await perguntar('Mapeie os produtores num raio de 8 km da Cotrijal e gere uma planilha')
  assert.equal(a.motor, 'local'); assert.match(a.resposta, /Num raio de \*\*8 km\*\* de \*\*Cotrijal Cooperativa Agropecuária e Industrial\*\* \(todas as 2 unidades/)
  assert.equal(a.mapa.circulos.length, 2); assert.ok(a.mapa.p.length >= 1); assert.equal(a.mapa.v.length, 1); assert.equal(a.mapa.u.length, 2)
  assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf']); assert.match(a.arquivos[0].url, /tipo=raio&lugar=cotrijal&km=8/i); assert.match(a.resposta, /arquivos estão prontos/)
  // uma unidade só (município no fim), só quem não é cliente
  const b = await perguntar('produtores num raio de 8 km da unidade da Cotrijal em São Luiz Gonzaga que não são clientes')
  assert.equal(b.mapa.circulos.length, 1); assert.match(b.resposta, /só os que ainda não são clientes/); assert.match(b.arquivos[0].url, /municipio=S%C3%A3o\+Luiz\+Gonzaga.*nc=1/)
  // quanto grão no raio; produtores do município; carteira; unidades; matrícula; nome; ajuda
  assert.match((await perguntar('Quanto grão há a 20 km de São Luiz Gonzaga?')).resposta, /Num raio de \*\*20 km\*\* de \*\*São Luiz Gonzaga\*\*: \d+ imóveis no CAR/)
  const m = await perguntar('maiores produtores de São Luiz Gonzaga')
  assert.match(m.resposta, /Em \*\*São Luiz Gonzaga\*\* \[\[m:4318903\]\] há/); assert.ok(m.mapa.p.length >= 1); assert.match(m.arquivos[0].url, /tipo=municipio/)
  assert.match((await perguntar('meus clientes em São Luiz Gonzaga')).resposta, /Cliente Perto \[\[v:/)
  const u = await perguntar('onde ficam as unidades da Cotrijal?')
  assert.equal(u.mapa.u.length, 2); assert.match(u.resposta, /\*\*Cotrijal Cooperativa Agropecuária e Industrial\*\* — 2 unidades/)
  const mt = await perguntar('matrícula 17622 em São Luiz Gonzaga')
  assert.deepEqual(mt.mapa.i, ['SIGEF:2']); assert.match(mt.resposta, /cartório 09\.961-4/)
  assert.ok((await perguntar('Costa Beber')).mapa.p.length >= 1)
  assert.match((await perguntar('oi')).resposta, /Sou a \*\*VAL\*\*/)
  assert.match((await perguntar('produtores num raio de 10 km da Cooperativa Inexistente')).resposta, /Não achei/)
  // arquivos: Excel de verdade, CSV e página para PDF, com matrícula, cartório e coordenadas
  const x = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=raio&lugar=Cotrijal&km=30')
  assert.equal(x.headers['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); assert.match(x.headers['Content-Disposition'], /attachment; filename="val-produtores-a-30-km-de-cotrijal/)
  const sheet = lerZip(x.raw, 'xl/worksheets/sheet1.xml')
  assert.match(sheet, /Matrícula\(s\)/); assert.match(sheet, /17622/); assert.match(sheet, /09\.961-4/); assert.match(sheet, /<v>-28\.45<\/v>/); assert.match(sheet, /google\.com\/maps/)
  assert.ok(lerZip(x.raw, '[Content_Types].xml') && lerZip(x.raw, 'xl/workbook.xml'))
  const csv = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=csv&tipo=municipio&municipio=S%C3%A3o%20Luiz%20Gonzaga')).raw
  assert.ok(csv.startsWith('\ufeffProdutor;Tipo;Cliente do VAL')); assert.match(csv, /Cliente Perto;cliente;sim/)
  const pdf = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=matricula&numero=17622')).raw
  assert.match(pdf, /<h1>Matrícula 17622<\/h1>/); assert.match(pdf, /Imprimir ou salvar em PDF/); assert.match(pdf, /size:A4 landscape/)
  await assert.rejects(chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=outro'), /inválido/)
  // o que a VAL extrai da frase
  const v = createValLocal({ consultas: { municipios: () => [{ cod: '4312658', nome: 'Não-Me-Toque' }, { cod: '4310207', nome: 'Ijuí' }] } })
  assert.deepEqual(v.lugarDoRaio('', 'produtores num raio de 30 km da cotrijal em nao-me-toque que nao sao clientes'), { lugar: 'cotrijal', municipio: 'Não-Me-Toque' })
  assert.deepEqual(v.lugarDoRaio('', 'quem esta a 20 km de ijui e gere um pdf'), { lugar: 'ijui', municipio: '' })
  assert.deepEqual(v.filtros('so empresas acima de 100 ha e mais de 2 mil t, mais perto primeiro, 10 maiores'), { tipo: 'empresa', area_min_ha: 100, potencial_min_t: 2000, ordenar: 'distancia', limite: 10 })
})

test('ficha do produtor: base e carteira, pela VAL e em Excel, CSV e PDF', async () => {
  const { dir, store } = montar(); await store.migrate()
  const perto = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70, relationship: 'client' })
  await store.insert('geo_links', { producerId: perto.id, imovelId: 'CAR:B' })
  await store.insert('interactions', { producerId: perto.id, occurredAt: '2026-11-30T10:00:00Z', notes: 'visita' })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  const base = (await chamar(geo, 'GET', `/api/geo/produtores-base?municipio=${SLG}`)).body.itens
  const joao = base.find(p => /Costa Beber/.test(p.nome)), pedro = base.find(p => /Seibt/.test(p.nome))
  assert.ok(joao && pedro, 'produtores da base no teste')
  // ficha do produtor da base
  const f = (await chamar(geo, 'GET', `/api/geo/ficha-produtor?p=${encodeURIComponent(joao.id)}`)).body
  assert.equal(f.origem, 'base'); assert.equal(f.nome, joao.nome); assert.equal(f.municipio, 'São Luiz Gonzaga')
  assert.ok(f.areas.some(a => a.id === 'SIGEF:2' && a.matriculas === '17622' && a.cns === '09.961-4' && a.lat === -28.45 && /google\.com\/maps/.test(a.mapa)))
  assert.equal(f.numeros.areas, f.areas.length); assert.ok(f.numeros.matriculas >= 1); assert.equal(f.numeros.armazemT, 1200)
  assert.equal(f.eudr.ok + f.eudr.conferir + f.eudr.bloqueio, f.areas.length)
  assert.equal(f.perto.unidades[0].nome, 'Unidade Central'); assert.ok(f.perto.unidades[0].km > 0 && f.perto.unidades[0].rumo)
  assert.ok(f.perto.armazens.length >= 1); assert.deepEqual(f.perto.clientesVal.map(x => x.nome), ['Cliente Perto'])
  assert.equal(JSON.stringify(f).match(/cpf|telefone|email/i), null, 'sem dado pessoal')
  // ficha do cliente do VAL: área vinculada e o histórico de interações (só contagem e data)
  const c = (await chamar(geo, 'GET', `/api/geo/ficha-produtor?v=${encodeURIComponent(perto.id)}`)).body
  assert.equal(c.origem, 'val'); assert.deepEqual(c.areas.map(a => a.id), ['CAR:B']); assert.equal(c.crm.interacoes, 1); assert.equal(c.crm.ultimaInteracao, '2026-11-30')
  assert.ok(!c.perto.clientesVal.some(x => x.id === perto.id), 'o próprio cliente não é vizinho dele')
  await assert.rejects(chamar(geo, 'GET', '/api/geo/ficha-produtor?p=nao-existe'), /não encontrado/)
  // a VAL entende o pedido, marca o mapa e entrega os arquivos da ficha
  const perguntar = async pergunta => {
    const res = await chamar(geo, 'POST', '/api/geo/ia', { pergunta })
    return JSON.parse(res.partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  }
  const a = await perguntar('me mostre a ficha completa do produtor João da Costa Beber em São Luiz Gonzaga e gere excel')
  assert.ok(a.resposta.includes(`**Ficha de ${joao.nome}** [[p:`), a.resposta); assert.match(a.resposta, /mat\. 17622/); assert.match(a.resposta, /Armazém próprio/); assert.match(a.resposta, /Unidade Central \[\[u:/)
  assert.ok(a.mapa.i.includes('SIGEF:2')); assert.deepEqual(a.mapa.p, [joao.id])
  assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf']); assert.match(a.arquivos[0].url, /tipo=ficha&p=/)
  const b = await perguntar('tudo sobre o Pedro Alves Seibt')
  assert.match(b.resposta, /Ficha de Pedro Alves Seibt/); assert.match(b.resposta, /Seibt Agricola Ltda|SEIBT AGRICOLA LTDA/i)
  const v = await perguntar('ficha do cliente Cliente Perto')
  assert.match(v.resposta, /\*\*cliente do VAL\*\*/); assert.match(v.resposta, /1 interação, a última em 30\/11\/2026/); assert.match(v.arquivos[0].url, /tipo=ficha&v=/)
  assert.match((await perguntar('ficha do produtor Ninguém Desconhecido')).resposta, /Não achei um produtor chamado/)
  assert.match((await perguntar('Costa Beber')).resposta, /peça "ficha de /)
  // arquivos: Excel com as abas Ficha e Áreas, CSV das áreas e a página para PDF
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=ficha&p=${encodeURIComponent(joao.id)}`)
  assert.match(x.headers['Content-Disposition'], /filename="val-ficha-joao-da-costa-beber/)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /<sheet name="Ficha" sheetId="1"[^>]*\/><sheet name="Áreas" sheetId="2"/)
  const s1 = lerZip(x.raw, 'xl/worksheets/sheet1.xml'), s2 = lerZip(x.raw, 'xl/worksheets/sheet2.xml')
  assert.match(s1, /Terra e potencial/); assert.match(s1, /Perto dele/); assert.match(s1, /1\.200 t de capacidade/)
  assert.match(s2, /17622/); assert.match(s2, /09\.961-4/); assert.match(s2, /google\.com\/maps/); assert.match(s2, /<autoFilter/)
  assert.match(lerZip(x.raw, '[Content_Types].xml'), /sheet2\.xml/)
  const csv = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=csv&tipo=ficha&v=${encodeURIComponent(perto.id)}`)).raw
  assert.ok(csv.startsWith('\ufeffImóvel;Fonte;Código do CAR')); assert.match(csv, /RS-B/)
  const pdf = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=ficha&p=${encodeURIComponent(joao.id)}`)).raw
  assert.match(pdf, new RegExp(`<h1>Ficha do produtor: ${joao.nome}</h1>`)); assert.match(pdf, /class="kpis"/); assert.match(pdf, /<h2>Crédito rural \(Banco Central\)<\/h2>/); assert.match(pdf, /Áreas \(\d+\)/)
  // cliente do VAL sem área vinculada, com o mesmo nome de um produtor da base no município: as áreas da base entram, avisadas
  const novo = await store.insert('producers', { name: 'João da Costa Beber', municipality: 'São Luiz Gonzaga', relationship: 'prospect' })
  const fn = (await chamar(geo, 'GET', `/api/geo/ficha-produtor?v=${encodeURIComponent(novo.id)}`)).body
  assert.equal(fn.areasPelaBase, true); assert.ok(fn.areas.some(a => a.id === 'SIGEF:2')); assert.equal(fn.produtorDaBase, joao.id); assert.equal(fn.numeros.armazemT, 1200)
  const t = await perguntar('ficha do cliente João da Costa Beber em São Luiz Gonzaga')
  assert.match(t.resposta, /\[\[v:/); assert.match(t.resposta, /ainda não vinculadas/)
  // com município sem ninguém com o nome: avisa e procura no estado
  assert.match((await perguntar('ficha do Pedro Alves Seibt em Ijuí')).resposta, /Ficha de Pedro Alves Seibt/)
})

test('roteiro de visitas: ordem, km, rota no mapa, navegação e arquivos, pela VAL e pela rota', async () => {
  const { dir, store } = montar(); await store.migrate()
  const perto = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70 })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  // pela rota: os produtores da base com pino, na ordem, ida e volta
  const r = (await chamar(geo, 'GET', '/api/geo/roteiro?lugar=Unidade%20Central&km=40&paradas=5')).body
  assert.equal(r.inicio.nome, 'Unidade Central'); assert.ok(r.paradas.length >= 2); assert.deepEqual(r.paradas.map(x => x.ordem), r.paradas.map((_, i) => i + 1))
  assert.ok(r.paradas.every(x => x.ref === 'p' && Number.isFinite(x.lat) && x.kmTrecho > 0 && /google\.com\/maps/.test(x.mapa)))
  assert.ok(Math.abs(r.paradas.at(-1).kmAcumulado + r.voltaKm - r.totalKm) < 0.2); assert.equal(r.minutosVisitas, r.paradas.length * 40)
  assert.ok(r.links.length >= 1 && r.links[0].url.startsWith('https://www.google.com/maps/dir/?api=1'))
  // clientes do VAL, sem volta, 30 min por visita; ponto com nome (vindo do raio)
  const c = (await chamar(geo, 'GET', '/api/geo/roteiro?lat=-28.45&lng=-54.75&nome=Minha%20unidade&km=30&quem=clientes&volta=0&minVisita=30')).body
  assert.equal(c.inicio.nome, 'Minha unidade'); assert.deepEqual(c.paradas.map(x => x.id), [perto.id]); assert.equal(c.voltaKm, 0); assert.equal(c.minutosVisitas, 30)
  // pela VAL: entende quantas paradas, filtros, o centro, e devolve a rota, a navegação e os arquivos
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('Monte um roteiro de visitas com os 5 maiores produtores a 40 km da Unidade Central')
  assert.match(a.resposta, /\*\*Roteiro de visitas\*\* saindo de \*\*Unidade Central\*\*/); assert.match(a.resposta, /km de estrada com a volta/); assert.match(a.resposta, /1\. .+ \[\[p:/)
  assert.equal(a.mapa.rota.pontos.length, r.paradas.length + 2); assert.deepEqual(a.mapa.rota.rotulos.slice(0, 2), ['S', '1']); assert.deepEqual(a.mapa.rota.pontos[0], a.mapa.rota.pontos.at(-1))
  assert.ok(a.navegacao.length >= 1 && a.navegacao.every(x => x.url.startsWith('https://www.google.com/maps/dir/')))
  assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf']); assert.match(a.arquivos[0].url, /tipo=roteiro&lugar=unidade\+central&km=40&paradas=5&quem=base/i)
  const b = await perguntar('roteiro saindo da Unidade Central para visitar meus clientes num raio de 30 km, sem volta')
  assert.deepEqual(b.mapa.v, [perto.id]); assert.match(b.resposta, /\(só ida\)/); assert.equal(b.mapa.rota.pontos.length, 2)
  assert.match((await perguntar('roteiro de visitas a 2 km da Unidade Central que não são clientes')).resposta, /Não achei produtores com pino/)
  // arquivos: Excel com as abas Roteiro e Navegação; página para imprimir com os links e a coluna de anotações
  const x = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=roteiro&lugar=Unidade%20Central&km=40&paradas=5')
  assert.match(x.headers['Content-Disposition'], /filename="val-roteiro-unidade-central/)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /<sheet name="Roteiro" sheetId="1"[^>]*\/><sheet name="Navegação" sheetId="2"/)
  const s1 = lerZip(x.raw, 'xl/worksheets/sheet1.xml'), s2 = lerZip(x.raw, 'xl/worksheets/sheet2.xml')
  assert.match(s1, /Saída: Unidade Central/); assert.match(s1, /Volta à saída/); assert.match(s1, /Anotações/); assert.match(s2, /google\.com\/maps\/dir/)
  const pdf = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=roteiro&lugar=Unidade%20Central&km=40&paradas=5')).raw
  assert.match(pdf, /<h1>Roteiro de visitas: Unidade Central<\/h1>/); assert.match(pdf, /Anotações da visita/); assert.match(pdf, /<a href="https:\/\/www\.google\.com\/maps\/dir\/\?api=1&amp;origin=/)
})

test('crédito rural vencendo: por município, raio e carteira, pela VAL, no roteiro e em arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const dia = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({
    fonte: 'Banco Central, SICOR (teste)', anos: [2025, 2026], bancos: { B1: ['BCO DO BRASIL S.A.', 'Banco público'], B2: ['COOP SICREDI', 'Cooperativa'] },
    empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'], E2: ['Investimento', 'Agrícola', 'Máquinas', 'MÁQUINAS E IMPLEMENTOS'], E3: ['Custeio', 'Agrícola', 'Lavoura', 'MILHO'] }, programas: { P0: 'Sem programa' },
    porCar: { RSA: [[dia(-200), dia(30), 'B1', 'E1', 'P0', 500000, 300, 'op1'], [dia(-100), dia(400), 'B2', 'E2', 'P0', 300000, 0, 'op2'], [dia(-150), dia(60), 'B2', 'E3', 'P0', 200000, 100, 'op3']],
      RSB: [[dia(-180), dia(20), 'B2', 'E1', 'P0', 100000, 50, 'op4']] }
  })))
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  const ver = async q => (await chamar(geo, 'GET', `/api/geo/credito-vencendo?${q}`)).body
  // município: o CAR A é do produtor da base (parcela com nome dentro); o CAR B não tem dono conhecido
  const a = await ver(`municipio=${encodeURIComponent('São Luiz Gonzaga')}`)
  assert.equal(a.total.valor, 800000); assert.equal(a.total.operacoes, 3, 'o investimento vence fora da janela de 90 dias')
  const joao = a.itens.find(x => x.ref === 'p'); assert.match(joao.nome, /Costa Beber/); assert.equal(joao.valor, 700000); assert.equal(joao.primeiroVencimento, dia(30))
  assert.ok(joao.produtos.includes('custeio soja') && joao.bancos.includes('BCO DO BRASIL S.A.'))
  assert.deepEqual(a.itens.filter(x => x.ref === 'i').map(x => [x.id, x.valor]), [['CAR:B', 100000]])
  assert.ok(a.porMes.length >= 1 && a.porProduto[0].produto === 'SOJA')
  // finalidade e produto; ordem por data; janela maior pega o investimento
  assert.equal((await ver(`municipio=${encodeURIComponent('São Luiz Gonzaga')}&finalidade=custeio&produto=soja`)).total.valor, 600000)
  assert.equal((await ver(`municipio=${encodeURIComponent('São Luiz Gonzaga')}&ord=data`)).itens[0].id, 'CAR:B')
  assert.equal((await ver(`municipio=${encodeURIComponent('São Luiz Gonzaga')}&ate=${dia(500)}`)).total.valor, 1100000)
  // raio: distância e rumo de cada um; carteira: o CAR B vinculado ao cliente vira dele
  const r = await ver('lugar=Unidade%20Central&km=40')
  assert.equal(r.centro.nome, 'Unidade Central'); assert.ok(r.itens.every(x => x.km > 0 && x.rumo))
  const cli = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.46, lng: -54.70 })
  await store.insert('geo_links', { producerId: cli.id, imovelId: 'CAR:B' })
  const c = await ver('carteira=1')
  assert.deepEqual(c.itens.map(x => [x.ref, x.id, x.valor]), [['v', cli.id, 100000]])
  assert.ok((await ver(`municipio=${encodeURIComponent('São Luiz Gonzaga')}&nc=1`)).itens.every(x => x.ref !== 'v'))
  await assert.rejects(ver('km=30'), /Diga o município/)
  // VAL: entende a janela, a linha de crédito e o escopo
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const v1 = await perguntar('Quem tem custeio de soja vencendo nos próximos 60 dias em São Luiz Gonzaga?')
  assert.match(v1.resposta, /\*\*Crédito rural vencendo\*\* de .+ \(custeio de soja\) em \*\*São Luiz Gonzaga\*\*/); assert.match(v1.resposta, /R\$ 500 mil/); assert.ok(v1.mapa.p.length === 1)
  assert.deepEqual(v1.arquivos.map(x => x.formato), ['xlsx', 'pdf']); assert.match(v1.arquivos[0].url, /tipo=credito&de=.+&municipio=S%C3%A3o\+Luiz\+Gonzaga.*finalidade=custeio&produto=soja/)
  const v2 = await perguntar('vencimentos de crédito dos meus clientes nos próximos 90 dias')
  assert.match(v2.resposta, /carteira do VAL/); assert.deepEqual(v2.mapa.v, [cli.id])
  const v3 = await perguntar('crédito vencendo a 40 km da Unidade Central')
  assert.equal(v3.mapa.circulos.length, 1); assert.match(v3.resposta, /Para visitar: peça "roteiro com quem tem crédito vencendo/)
  // roteiro pelo crédito: as paradas são quem tem mais crédito vencendo
  const ro = await perguntar('roteiro com quem tem custeio vencendo nos próximos 90 dias a 40 km da Unidade Central')
  assert.match(ro.resposta, /mais crédito rural vencendo/); assert.match(ro.resposta, /\*\*R\$ 700 mil\*\* vencendo a partir de/)
  assert.match(ro.arquivos[1].url, /credito=1/)
  const rpdf = (await chamar(geo, 'GET', ro.arquivos[1].url)).raw
  assert.match(rpdf, /Crédito vencendo/); assert.match(rpdf, /R\$\s?700\.000/)
  // arquivos: Excel com Resumo, Produtores e Operações; PDF com os meses e as linhas
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=credito&municipio=${encodeURIComponent('São Luiz Gonzaga')}&ate=${dia(500)}`)
  assert.match(x.headers['Content-Disposition'], /filename="val-credito-vencendo-sao-luiz-gonzaga/)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /<sheet name="Resumo"[^>]*\/><sheet name="Produtores"[^>]*\/><sheet name="Operações"/)
  const ops = lerZip(x.raw, 'xl/worksheets/sheet3.xml'); assert.match(ops, /MÁQUINAS E IMPLEMENTOS/); assert.match(ops, /BCO DO BRASIL/); assert.match(ops, /RS-A/)
  const pdf = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=credito&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).raw
  assert.match(pdf, /<h1>Crédito rural vencendo: São Luiz Gonzaga<\/h1>/); assert.match(pdf, /Por mês de vencimento/); assert.match(pdf, /Valor vencendo/)
})

test('crédito: operação que financia vários CARs conta uma vez e junta os imóveis do mesmo contrato', async () => {
  const { dir, store } = montar(); await store.migrate()
  const dia = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  const op = [dia(-100), dia(40), 'B1', 'E1', 'P0', 900000, 400, 'S1|1']
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'SICOR (teste)', anos: [2026], bancos: { B1: ['BCO DO BRASIL S.A.', ''] }, empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'] }, programas: {}, porCar: { RSA: [op], RSB: [op] } })))
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const mun = `municipio=${encodeURIComponent('São Luiz Gonzaga')}`
  const a = (await chamar(geo, 'GET', `/api/geo/credito-vencendo?${mun}`)).body
  assert.equal(a.total.valor, 900000); assert.equal(a.total.operacoes, 1)
  assert.equal(a.itens.length, 1, 'o CAR B, sem nome, é do mesmo contrato do CAR A: vai junto para o produtor')
  assert.equal(a.itens[0].ref, 'p'); assert.equal(a.itens[0].valor, 900000); assert.deepEqual(a.itens[0].areas.map(x => x.id).sort(), ['CAR:A', 'CAR:B']); assert.equal(a.itens[0].ligadosPeloCredito, 1)
  // donos diferentes no mesmo contrato: cada um aparece, mas o total conta a operação uma vez
  const cli = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga' })
  await store.insert('geo_links', { producerId: cli.id, imovelId: 'CAR:B' })
  const b = (await chamar(geo, 'GET', `/api/geo/credito-vencendo?${mun}`)).body
  assert.deepEqual(b.itens.map(x => x.ref).sort(), ['p', 'v']); assert.equal(b.total.valor, 900000); assert.equal(b.porMes.reduce((s, m) => s + m.valor, 0), 900000)
  // a ficha do produtor também conta a operação uma vez
  const p = (await chamar(geo, 'GET', `/api/geo/produtores-base?municipio=${SLG}`)).body.itens.find(x => /Costa Beber/.test(x.nome))
  const f = (await chamar(geo, 'GET', `/api/geo/ficha-produtor?p=${encodeURIComponent(p.id)}`)).body
  assert.equal(f.credito.operacoes, 1); assert.equal(f.credito.valorAtivo, 900000)
})

test('análise de concorrente: unidades, origem do grão, plano de ação, roteiro e relatório, pela VAL', async () => {
  const { dir, store } = montar(); await store.migrate()
  const cli = await store.insert('producers', { name: 'Cliente Perto', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.86 })
  await store.insert('geo_links', { producerId: cli.id, imovelId: 'CAR:B' })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  const o = (await chamar(geo, 'GET', '/api/geo/concorrente?lugar=Cotrijal')).body
  assert.match(o.empresa, /^Cotrijal/); assert.equal(o.unidades.length, 2); assert.equal(o.capacidadeT, 50000)
  assert.ok(o.estimativaT > 0 && o.estimativaT < o.mercadoT, 'recebe uma parte do grão da região'); assert.ok(o.km50 > 0 && o.km80 >= o.km50)
  assert.ok(o.concorrentes.some(c => /Cerealista Outra/.test(c.nome)), 'quem disputa a região')
  assert.ok(o.quem.length >= 1 && o.quem.every(q => q.t > 0 && q.chancePct > 0 && q.chancePct <= 100))
  const a = o.quem.find(q => q.ref === 'v'); assert.ok(a, 'o cliente do VAL na área aparece'); assert.equal(a.nossaUnidade, 'Unidade Central')
  assert.equal(o.plano.itens.find(x => x.ref === 'v').prioridade, 'A'); assert.ok(o.plano.metas.length >= 2)
  assert.match(o.roteiroUrl, /tipo=roteiro.*ids=/); assert.match(o.roteiroUrl, /nome=Unidade\+Central/, 'sai da nossa unidade mais perto')
  // o roteiro do plano: as paradas são exatamente os produtores escolhidos
  const ro = (await chamar(geo, 'GET', o.roteiroUrl.replace('/api/geo/val/arquivo?', '/api/geo/roteiro?'))).body
  assert.ok(ro.paradas.length >= 1); assert.match(ro.criterio, /produtores escolhidos/)
  // relatório e plano em arquivo
  const pdf = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=concorrente&lugar=Cotrijal')).raw
  assert.match(pdf, /<h1>Análise de concorrente: Cotrijal/); assert.match(pdf, /De onde vem o grão/); assert.match(pdf, /Plano de ação para atendimento/); assert.match(pdf, /Roteiro da primeira semana/)
  const x = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=concorrente&lugar=Cotrijal')
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Resumo".*name="Plano de ação".*name="Unidades".*name="Municípios".*name="Concorrência"/)
  // pela VAL: frase livre, com o nome no meio
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const v = await perguntar('Quero analisar um concorrente: analise a Cotrijal, gere um PDF como relatório e os produtores próximos às unidades e um plano de ação para atendimento')
  assert.match(v.resposta, /\*\*Análise de concorrente: Cotrijal/); assert.match(v.resposta, /\*\*De onde vem o grão\*\*/); assert.match(v.resposta, /\*\*Plano de ação para atendimento\*\*/)
  assert.equal(v.mapa.u.length, 2); assert.deepEqual(v.arquivos.map(a => a.rotulo).slice(0, 2), ['Relatório em PDF', 'Plano em Excel'])
  const w = await perguntar('onde são as unidades da Cotrijal e gere um relatório pra mim de onde vem o grão deles')
  assert.match(w.resposta, /Análise de concorrente: Cotrijal/)
  assert.match((await perguntar('onde estão os armazéns da Cotrijal?')).resposta, /\*\*Cotrijal Cooperativa Agropecuária e Industrial\*\* — 2 unidades/)
  assert.match((await perguntar('analise o concorrente São Luiz Gonzaga')).resposta, /Qual concorrente\?/, 'só o município: pede o nome')
})

test('pivôs centrais: por município, no mapa, com imóvel, dono e potencial irrigado, pela VAL e em arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'ANA e Embrapa (teste)', ultimoLevantamento: 2019,
    pivos: [[-54.955, -28.45, 80, SLG, 2010, 2019, anel(-54.955, -28.45)], [-54.85, -28.45, 50, SLG, 2017, 2019, anel(-54.85, -28.45)], [-54.65, -28.45, 30, SLG, 2005, 2014, anel(-54.65, -28.45)]] })))
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', `/api/geo/pivos?municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).body
  assert.equal(d.total.pivos, 3); assert.equal(d.total.ha, 160); assert.equal(d.total.ativos, 2)
  assert.equal(d.porMunicipio[0].municipio, 'São Luiz Gonzaga'); assert.equal(d.porMunicipio[0].pivos, 3)
  assert.ok(d.total.potencialT > 0 && d.total.potencialT === d.total.sojaT + d.total.trigoT); assert.ok(d.itens[0].potencial.totalT > 0)
  const p1 = d.itens.find(x => x.ha === 80); assert.equal(p1.imovel.id, 'CAR:A'); assert.match(p1.dono.nome, /Costa Beber/); assert.equal(p1.ativo, true)
  assert.equal(d.itens.find(x => x.ha === 30).ativo, false, 'não aparece no último levantamento')
  assert.deepEqual(d.porAno.map(a => a.ano), [2005, 2010, 2017])
  // camada do mapa: leve, com o desenho
  const c = (await chamar(geo, 'GET', '/api/geo/pivos?bbox=-55,-28.5,-54.6,-28.4')).body
  assert.equal(c.itens.length, 3); assert.ok(c.itens[0].anel.length >= 4)
  // VAL: entre municípios, raio e o estado
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const v = await perguntar('ÁREAS DE PIVÔ ENTRE SÃO LUIZ GONZAGA E SÃO MIGUEL DAS MISSÕES')
  assert.match(v.resposta, /\*\*Pivôs centrais\*\* em \*\*São Luiz Gonzaga\*\*/); assert.match(v.resposta, /\*\*3 pivôs\*\*/); assert.match(v.resposta, /Potencial produtivo irrigado/)
  assert.equal(v.mapa.contornos.length, 3); assert.deepEqual(v.arquivos.map(a => a.formato), ['xlsx', 'pdf']); assert.match(v.arquivos[0].url, /tipo=pivos&municipio=S%C3%A3o\+Luiz\+Gonzaga/)
  assert.match((await perguntar('pivôs a 10 km de São Luiz Gonzaga')).resposta, /Pivôs centrais\*\* a 10 km/)
  assert.match((await perguntar('municípios com mais pivôs no RS')).resposta, /Municípios com mais área em pivôs/)
  // arquivos
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=pivos&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Resumo".*name="Municípios".*name="Pivôs".*name="Donos"/)
  assert.match(lerZip(x.raw, 'xl/worksheets/sheet3.xml'), /RS-A/)
  const pdf = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=pivos&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).raw
  assert.match(pdf, /<h1>Pivôs centrais: São Luiz Gonzaga<\/h1>/); assert.match(pdf, /Potencial por ano/)
})

test('pivôs atualizados: ANA 2022 + MapBiomas 2025 (novos, vistos, antigos) na consulta, no mapa, na VAL e no arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'ANA e Embrapa; ANA e INPE 2022; MapBiomas 2025 (teste)', ultimoLevantamento: 2025, ativoDesde: 2022,
    levantamentoAna: 2022, levantamentoHistorico: 2019, mapbiomas: { ano: 2025, vistos: 1, novos: 1 }, limiarMapbiomas: 0.3, safras: { SD: 'SAFRA DUPLA' },
    pivos: [[-54.955, -28.45, 80, SLG, 2010, 2025, anel(-54.955, -28.45), 'ana22', 'SD', 0.92],     // da ANA, visto em 2025
      [-54.85, -28.45, 50, SLG, 2022, 2022, anel(-54.85, -28.45), 'ana22', 'SD', 0.05],              // da ANA 2022, o MapBiomas não vê
      [-54.65, -28.45, 30, SLG, 2005, 2014, anel(-54.65, -28.45), 'ana', '', 0],                     // só no histórico
      [-54.75, -28.47, 40, SLG, 2025, 2025, anel(-54.75, -28.47), 'mb', '', 1]] })))                // novo, achado no MapBiomas
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', `/api/geo/pivos?municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).body
  assert.equal(d.total.pivos, 4); assert.equal(d.total.ativos, 3, 'visto em 2022 ou depois'); assert.equal(d.total.novos, 1); assert.equal(d.total.haNovos, 40); assert.equal(d.total.vistosMapbiomas, 2)
  assert.equal(d.porMunicipio[0].novos, 1); assert.match(d.fonteCurta, /ANA e INPE \(2022\) e MapBiomas \(2025\)/); assert.match(d.ativoTxt, /vistos em 2022 ou 2025/)
  const porHa = ha => d.itens.find(x => x.ha === ha)
  assert.deepEqual([porHa(80).ativo, porHa(80).vistoMapbiomas, porHa(80).safra, porHa(80).fonte], [true, true, 'safra dupla', 'ANA e INPE 2022'])
  assert.deepEqual([porHa(50).ativo, porHa(50).vistoMapbiomas], [true, null], 'da ANA 2022: ativo mesmo sem o MapBiomas (sem marca de "não visto")')
  assert.deepEqual([porHa(30).ativo, porHa(40).novo, porHa(40).fonte], [false, true, 'MapBiomas 2025'])
  assert.deepEqual(d.porAno.map(a => a.ano), [2005, 2010, 2022, 2025])
  // camada do mapa: novo e visto vêm junto
  const c = (await chamar(geo, 'GET', '/api/geo/pivos?bbox=-55,-28.5,-54.6,-28.4')).body
  assert.equal(c.mapbiomasAno, 2025); assert.equal(c.levantamentoAna, 2022); assert.equal(c.itens.find(x => x.ha === 40).novo, true); assert.equal(c.itens.find(x => x.ha === 30).ativo, false)
  // VAL: fonte, ativos e novos; o novo vai verde no mapa
  const v = JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta: 'pivôs em São Luiz Gonzaga' })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  assert.match(v.resposta, /MapBiomas \(2025\)\): \*\*4 pivôs\*\*/); assert.match(v.resposta, /3 ativos, vistos em 2022 ou 2025\)/)
  assert.match(v.resposta, /\*\*1 pivô novo\*\* desde 2022 \(40 ha\), achado no MapBiomas 2025/); assert.match(v.resposta, /\(\*\*novo\*\*, MapBiomas\)/); assert.match(v.resposta, /não aparece desde 2014/)
  assert.equal(v.mapa.contornos.filter(x => x.novo).length, 1)
  // arquivo: colunas novas
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=pivos&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)
  const aba = lerZip(x.raw, 'xl/worksheets/sheet3.xml'); assert.match(aba, /Confirmado pelo MapBiomas 2025/); assert.match(aba, /MapBiomas 2025/); assert.match(aba, /safra dupla/)
  assert.match(lerZip(x.raw, 'xl/worksheets/sheet1.xml'), /1 novos desde 2022, achados no MapBiomas 2025/)
})

test('radar de oportunidades: nota com crédito vencendo, pivô novo e grão disputado, sem clientes, pela VAL e em arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const dia = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'SICOR (teste)', anos: [2026], bancos: { B1: ['BCO DO BRASIL S.A.', ''] }, empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'] }, programas: {},
    porCar: { RSA: [[dia(-100), dia(30), 'B1', 'E1', 'P0', 500000, 300, 'op1'], [dia(-100), dia(400), 'B1', 'E1', 'P0', 900000, 300, 'op2']] } })))
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'teste', ultimoLevantamento: 2025, ativoDesde: 2022, levantamentoAna: 2022, mapbiomas: { ano: 2025 }, safras: {},
    pivos: [[-54.955, -28.455, 80, SLG, 2025, 2025, anel(-54.955, -28.455), 'mb', '', 1]] })))   // dentro da parcela SIGEF:1
  await store.insert('producers', { name: 'Pedro Alves Seibt', municipality: 'São Luiz Gonzaga' })   // já é cliente: fica de fora
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', `/api/geo/radar?municipio=${encodeURIComponent('São Luiz Gonzaga')}&potMin=1`)).body
  assert.ok(d.total.candidatos >= 1); assert.ok(d.total.clientesFora >= 1, 'o cliente do VAL sai da lista'); assert.ok(!d.itens.some(x => /Seibt/i.test(x.nome)))
  const cb = d.itens.find(x => /Costa Beber/i.test(x.nome))
  assert.ok(cb, 'o dono do CAR com crédito e pivô aparece'); assert.equal(d.itens[0].id, cb.id, 'e fica em primeiro')
  assert.equal(cb.credito.valor, 500000, 'só a operação que vence nos próximos 120 dias'); assert.equal(cb.pivos.novos, 1)
  assert.ok(cb.motivos.some(m => /crédito de R\$ 500 mil vence/.test(m))); assert.ok(cb.motivos.some(m => /pivô novo desde 2022/.test(m)))
  assert.ok(cb.nota > 0 && cb.nota <= 100); assert.ok(cb.lider && cb.lider.pct > 0); assert.equal(d.total.comCredito, 1); assert.equal(d.total.comPivoNovo, 1)
  assert.match(d.roteiroUrl, /tipo=roteiro.*ids=p%3A/)
  // empresa de referência: a nota usa o grão que vai para as outras
  const e = (await chamar(geo, 'GET', `/api/geo/radar?municipio=${encodeURIComponent('São Luiz Gonzaga')}&potMin=1&empresa=cotrijal`)).body
  assert.equal(e.foco.nome, 'Cotrijal Cooperativa Agropecuária e Industrial'); assert.ok(e.itens.every(x => x.fatiaFoco != null))
  // raio de uma unidade: distância entra na nota
  const r = (await chamar(geo, 'GET', `/api/geo/radar?lugar=cotrijal&municipio=${encodeURIComponent('São Luiz Gonzaga')}&km=40&potMin=1`)).body
  assert.ok(r.centro && r.centro.municipio === 'São Luiz Gonzaga'); assert.ok(r.itens.every(x => x.km != null && x.km <= 40)); assert.ok(r.foco)
  await assert.rejects(chamar(geo, 'GET', '/api/geo/radar'), /Diga a região/)
  // pela VAL
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('radar de oportunidades em São Luiz Gonzaga')
  assert.match(a.resposta, /\*\*Radar de oportunidades\*\* em \*\*São Luiz Gonzaga\*\*/); assert.match(a.resposta, /Quem visitar primeiro:/); assert.match(a.resposta, /Costa Beber/)
  assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf', 'pdf']); assert.ok(a.mapa.p.length >= 1)
  assert.match((await perguntar('quem visitar primeiro em São Luiz Gonzaga para a Cotrijal')).resposta, /Referência: \*\*Cotrijal/)
  assert.match((await perguntar('oportunidades a 40 km da Cotrijal de São Luiz Gonzaga')).resposta, /a 40 km de \*\*Cotrijal[^*]*\*\* em São Luiz Gonzaga/)
  assert.match((await perguntar('radar de oportunidades')).resposta, /De qual região\?/)
  assert.match((await perguntar('roteiro de visitas com os 3 maiores a 30 km de São Luiz Gonzaga')).resposta, /\*\*Roteiro de visitas\*\*/, 'roteiro continua roteiro')
  // arquivo
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=radar&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Oportunidades".*name="Resumo"/)
  const pdf = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=radar&municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).raw
  assert.match(pdf, /<h1>Radar de oportunidades: São Luiz Gonzaga<\/h1>/); assert.match(pdf, /Por que visitar/)
})

test('de quando são os dados: cada base com fonte e data, na rota e pela VAL', async () => {
  const { dir, store } = montar(); await store.migrate()
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'teste', fontes: ['ANA e INPE 2022 (teste)'], geradoEm: '2026-12-08T10:00:00Z', ultimoLevantamento: 2025, ativoDesde: 2022, pivos: [[-54.955, -28.455, 80, SLG, 2025, 2025, anel(-54.955, -28.455), 'mb', '', 1]] })))
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', '/api/geo/fontes')).body
  const imo = d.itens.find(x => x.base === 'Imóveis rurais (CAR e SIGEF)')
  assert.equal(imo.data, '2026-11-19'); assert.match(imo.detalhe, /2 CARs e 3 parcelas SIGEF/)
  const pv = d.itens.find(x => x.base === 'Pivôs centrais'); assert.equal(pv.data, '2026-12-08'); assert.equal(pv.referencia, 'até 2025')
  assert.ok(d.itens.some(x => x.base === 'Armazéns'), 'armazéns da CONAB do teste')
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  for (const q of ['De quando são os dados?', 'os dados estão atualizados?', 'qual a fonte dos dados?']) {
    const a = await perguntar(q)
    assert.match(a.resposta, /\*\*De quando são os dados do Geomap\*\*/, q); assert.match(a.resposta, /\*\*Imóveis rurais \(CAR e SIGEF\)\*\*: 19\/11\/2026/)
  }
  assert.doesNotMatch((await perguntar('radar de oportunidades em São Luiz Gonzaga')).resposta, /De quando são os dados/)
})

test('carteira em risco: concorrência, contato, intenção, crédito e distância; grão em jogo, ação, VAL e arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const dia = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'SICOR (teste)', anos: [2026], bancos: { B1: ['BCO DO BRASIL S.A.', ''] }, empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'] }, programas: {},
    porCar: { RSA: [[dia(-100), dia(40), 'B1', 'E1', 'P0', 400000, 300, 'op1']] } })))
  // um cliente esquecido, com a área grande e crédito vencendo; outro em dia, com visita recente e intenção aberta; um sem local
  const esquecido = await store.insert('producers', { name: 'Cliente Esquecido', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.95 })
  const emDia = await store.insert('producers', { name: 'Cliente Em Dia', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.85 })
  await store.insert('producers', { name: 'Cliente Sem Local', municipality: 'São Luiz Gonzaga' })
  // sem área vinculada: vale o volume declarado (toneladas) e o "último contato" do cadastro
  await store.insert('producers', { name: 'Cliente Declarado', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.75, estimatedVolumeT: 900, volumeUnit: 'sc', lastContactAt: new Date(Date.now() - 10 * 864e5).toISOString() })
  await store.insert('geo_links', { producerId: esquecido.id, imovelId: 'CAR:A' })
  await store.insert('geo_links', { producerId: emDia.id, imovelId: 'CAR:B' })
  await store.insert('interactions', { producerId: emDia.id, kind: 'visit', occurredAt: new Date(Date.now() - 5 * 864e5).toISOString(), notes: 'visita' })
  await store.insert('intents', { producerId: emDia.id, commodity: 'soja', direction: 'sell', status: 'negotiating' })
  await store.insert('unidades', { nome: 'Nossa Unidade', tipo: 'val', lat: -28.2, lng: -55.3 })   // longe: o concorrente fica mais perto
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', '/api/geo/carteira-risco')).body
  assert.equal(d.total.clientes, 3); assert.equal(d.total.semLocal, 1); assert.equal(d.nossasUnidades, 1)
  const dec = d.itens.find(x => x.nome === 'Cliente Declarado'); assert.equal(dec.potencialT, 900); assert.equal(dec.diasSemContato, 10)
  const e = d.itens.find(x => x.nome === 'Cliente Esquecido'), ok = d.itens.find(x => x.nome === 'Cliente Em Dia')
  assert.equal(d.itens[0].id, e.id, 'o esquecido, com mais grão em jogo, vem primeiro'); assert.ok(e.risco > ok.risco)
  assert.ok(e.motivos.includes('nenhum contato registrado no VAL')); assert.ok(e.motivos.includes('sem intenção de venda aberta'))
  assert.equal(e.credito.valor, 400000); assert.ok(e.motivos.some(m => /crédito de R\$ 400 mil vence/.test(m)))
  assert.ok(e.pontos.distancia > 0 && e.concorrenteMaisPerto && e.nossaUnidade.nome === 'Nossa Unidade'); assert.match(e.acao, /visitar/)
  assert.equal(ok.diasSemContato, 5); assert.equal(ok.intencaoAberta, true); assert.ok(e.emJogoT > 0 && e.emJogoT <= e.potencialT)
  assert.match(d.roteiroUrl, /tipo=roteiro.*ids=v%3A/)
  // empresa de referência e município
  const f = (await chamar(geo, 'GET', `/api/geo/carteira-risco?municipio=${encodeURIComponent('São Luiz Gonzaga')}&empresa=cotrijal`)).body
  assert.equal(f.foco.nome, 'Cotrijal Cooperativa Agropecuária e Industrial'); assert.ok(f.itens.every(x => x.fatiaFoco != null)); assert.ok(f.nossasUnidades > 1, 'os armazéns da empresa contam como nossas unidades')
  // pela VAL
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('carteira em risco')
  assert.match(a.resposta, /\*\*Carteira em risco\*\*: \*\*3 clientes\*\*/); assert.match(a.resposta, /Quem defender primeiro:/); assert.match(a.resposta, /Cliente Esquecido/)
  assert.match(a.resposta, /1 cliente ficou de fora/); assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf', 'pdf']); assert.ok(a.mapa.v.length >= 1)
  assert.match((await perguntar('quais clientes posso perder em São Luiz Gonzaga para a Cotrijal?')).resposta, /Referência: \*\*Cotrijal/)
  assert.match((await perguntar('clientes sem visita')).resposta, /\*\*Carteira em risco\*\*/)
  assert.doesNotMatch((await perguntar('meus clientes em São Luiz Gonzaga')).resposta, /Carteira em risco/, 'a lista da carteira continua a mesma')
  // arquivo
  const x = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=carteira-risco')
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Clientes".*name="Resumo"/); assert.match(lerZip(x.raw, 'xl/worksheets/sheet1.xml'), /Cliente Esquecido/)
  const pdf = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=carteira-risco')).raw
  assert.match(pdf, /<h1>Carteira em risco: toda a carteira<\/h1>/); assert.match(pdf, /Grão em jogo/)
})

test('onde ficam as unidades dos concorrentes: pelo nome, sem nome (município ou raio) e o que não é unidade', async () => {
  const { dir, store } = montar(); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Grãos Rival', tipo: 'concorrente', lat: -28.45, lng: -54.85 })
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  // com a palavra "concorrente", a pergunta de lugar continua respondendo onde ficam (não vira análise)
  const a = await perguntar('Onde ficam as unidades do concorrente Cotrijal?')
  assert.match(a.resposta, /\*\*Cotrijal Cooperativa Agropecuária e Industrial\*\* — 2 unidades, 50 mil t de capacidade/); assert.equal(a.mapa.u.length, 2); assert.match(a.resposta, /-28\.45000, -54\.69000/)
  assert.match(a.resposta, /peça "analise o concorrente cotrijal"/); assert.deepEqual(a.arquivos.map(x => x.formato), ['xlsx', 'pdf'])
  // várias empresas na mesma frase, marca e jeito de escrever: "C.Vale" (sigla), "3 Tentos" (número), "Coopatrigo" (marca)
  const v = createValLocal({ consultas: { municipios: () => [] } })
  assert.ok(v.status().disponivel)
  // sem nome: todos os armazéns e unidades do município ou do raio, por empresa
  const b = await perguntar('onde ficam os concorrentes em São Luiz Gonzaga?')
  assert.match(b.resposta, /\*\*Armazéns e unidades em São Luiz Gonzaga\*\*/); assert.match(b.resposta, /Cotrijal/); assert.match(b.resposta, /Cerealista Outra/); assert.match(b.resposta, /Grãos Rival/)
  const c = await perguntar('onde estão os armazéns concorrentes a 10 km da Unidade Central?')
  assert.match(c.resposta, /a 10 km de Unidade Central/); assert.equal(c.mapa.circulos.length, 1)
  // não é unidade nem armazém: procura nas áreas e nos produtores
  assert.match((await perguntar('onde fica a Fazenda Boa Vista?')).resposta, /Áreas com o nome/)
  // pedido de análise continua sendo análise
  assert.match((await perguntar('onde ficam as unidades da Cotrijal e de onde vem o grão deles')).resposta, /Análise de concorrente: Cotrijal/)
})

test('todas as unidades de várias empresas: sigla (C.Vale), marca (Coopatrigo) e número (3 Tentos)', async () => {
  const { dir, store } = montar(); await store.migrate()
  fs.writeFileSync(path.join(dir, 'armazens-rs.json'), JSON.stringify({ fonte: 'CONAB teste', campos: [], pontos: [
    [-28.45, -54.69, 18000, 'g', 'coop', 'C.VALE - COOPERATIVA AGROINDUSTRIAL', SLG], [-28.40, -54.60, 12000, 'g', 'coop', 'C.VALE - COOPERATIVA AGROINDUSTRIAL', '4399999'],
    [-28.44, -54.95, 30000, 'g', 'coop', 'COOPERATIVA TRITICOLA REGIONAL SAO LUIZENSE LTDA', SLG],
    [-28.45, -54.85, 12000, 'g', 'priv', 'TRES TENTOS AGROINDUSTRIAL S/A', SLG], [-28.50, -54.80, 8000, 'c', 'priv', 'TRES TENTOS AGROINDUSTRIAL S/A', SLG],
    [-28.47, -54.86, 2000, 'c', 'priv', 'TENTOS DO SUL COMERCIAL AGRICOLA LTDA', SLG],
    [-28.46, -54.70, 5000, 'g', 'priv', 'COOPERATIVA DOS AGRICULTORES DO VALE DO JAGUARI LTDA', SLG]] }))
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('TENHA CAPACIDADE DE BUSCAR TODAS UNIDADES DA CVALE, COOPATRIGO, 3 TENTOS')
  assert.match(a.resposta, /\*\*C\.vale - Cooperativa Agroindustrial\*\* — 2 unidades, 30 mil t/i)
  assert.match(a.resposta, /\*\*Cooperativa Tritícola Regional São Luizense Ltda\*\* — 1 unidade, 30 mil t de capacidade, em 1 município \(busquei “coopatrigo”\)/)
  assert.match(a.resposta, /\*\*Três Tentos Agroindustrial S\/A\*\* — 2 unidades, 20 mil t/); assert.doesNotMatch(a.resposta, /Tentos do Sul|Vale do Jaguari/)
  assert.doesNotMatch(a.resposta, /busquei “cvale”/, 'é o mesmo nome, só escrito junto')
  assert.equal(a.mapa.u.length, 5); assert.match(a.arquivos[0].url, /tipo=unidades&nome=cvale%7Ccoopatrigo%7C3\+tentos/)
  // o Excel traz todas, com coordenadas
  const x = await chamar(geo, 'GET', a.arquivos[0].url)
  const sheet = lerZip(x.raw, 'xl/worksheets/sheet1.xml'); assert.match(sheet, /Tritícola Regional São Luizense/); assert.match(sheet, /google\.com\/maps/); assert.equal((sheet.match(/<row /g) || []).length, 6)
  // a mesma escrita vale para a análise de concorrente
  assert.match((await perguntar('analise o concorrente 3 Tentos')).resposta, /Análise de concorrente: Três Tentos/)
  assert.match((await perguntar('onde ficam as unidades da c.vale?')).resposta, /C\.vale - Cooperativa Agroindustrial\*\* — 2 unidades/i)
})

test('para onde vai o grão: fatia de cada empresa, líder, concentração e a empresa pedida, pela VAL e em arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const mun = encodeURIComponent('São Luiz Gonzaga')
  const d = (await chamar(geo, 'GET', `/api/geo/destino-grao?municipio=${mun}&empresa=cerealista`)).body
  assert.ok(d.totalT > 0); assert.deepEqual(d.empresas.map(e => e.nome).sort(), ['Cerealista Outra Ltda', 'Cotrijal Cooperativa Agropecuária e Industrial'])
  assert.ok(Math.abs(d.empresas.reduce((s, e) => s + e.pct, 0) - 100) < 0.5, 'as fatias fecham 100%'); assert.ok(d.hhi > 0 && ['baixa', 'moderada', 'alta'].includes(d.concentracao))
  assert.equal(d.porMunicipio[0].municipio, 'São Luiz Gonzaga'); assert.equal(d.porMunicipio[0].lider.nome, d.empresas[0].nome)
  assert.equal(d.destaque.nome, 'Cerealista Outra Ltda'); assert.ok(d.destaque.posicao >= 1)
  assert.ok(d.empresas[0].principais[0].id.startsWith('a:'))
  await assert.rejects(chamar(geo, 'GET', '/api/geo/destino-grao'), /Diga o município/)
  // pela VAL
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('Quem domina o grão em São Luiz Gonzaga?')
  assert.match(a.resposta, /\*\*Para onde vai o grão\*\* de \*\*São Luiz Gonzaga\*\*/); assert.match(a.resposta, /concentração (baixa|moderada|alta)/)
  assert.doesNotMatch(a.resposta, /Não achei/, '"quem domina" não pede empresa nenhuma')
  assert.ok(a.mapa.u.length >= 2); assert.match(a.arquivos[0].url, /tipo=mercado&municipio=S%C3%A3o\+Luiz\+Gonzaga/)
  const b = await perguntar('qual a fatia da Cotrijal em São Luiz Gonzaga?')
  assert.match(b.resposta, /\*\*Cotrijal Cooperativa Agropecuária e Industrial\*\*: \dª posição, com/)
  assert.match((await perguntar('para onde vai o grão?')).resposta, /De qual região\?/)
  // arquivos
  const x = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=xlsx&tipo=mercado&municipio=${mun}`)
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Empresas".*name="Municípios".*name="Resumo"/)
  const pdf = (await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=mercado&municipio=${mun}&empresa=cotrijal`)).raw
  assert.match(pdf, /<h1>Para onde vai o grão: São Luiz Gonzaga<\/h1>/); assert.match(pdf, /Concentração/)
})

test('mercado do RS: líder e concentração de cada município, a fatia de uma empresa, pela VAL (abre o panorama) e em arquivo', async () => {
  const { dir, store } = montar(); await store.migrate()
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  const d = (await chamar(geo, 'GET', '/api/geo/mercado-rs')).body
  assert.ok(d.totalT > 0 && d.municipios >= 1); assert.ok(d.lideres.length >= 1 && d.lideres[0].municipiosLider >= 1)
  const slg = d.itens.find(x => x.municipio === 'São Luiz Gonzaga')
  assert.ok(slg.lider && slg.lider.pct > 0 && slg.hhi > 0); assert.ok(['baixa', 'moderada', 'alta'].includes(slg.concentracao))
  // mesmo modelo da consulta por município: o líder e a fatia batem com destino-grao
  const r = (await chamar(geo, 'GET', `/api/geo/destino-grao?municipio=${encodeURIComponent('São Luiz Gonzaga')}`)).body
  assert.equal(slg.lider.nome, r.porMunicipio[0].lider.nome); assert.ok(Math.abs(slg.lider.pct - r.porMunicipio[0].lider.pct) < 0.2)
  // a fatia de uma empresa em cada município
  const e = (await chamar(geo, 'GET', '/api/geo/mercado-rs?empresa=cotrijal')).body
  assert.equal(e.foco.nome, 'Cotrijal Cooperativa Agropecuária e Industrial'); assert.ok(e.foco.posicaoRS >= 1 && e.foco.pct > 0)
  assert.ok(e.itens.find(x => x.municipio === 'São Luiz Gonzaga').foco.pct > 0)
  assert.equal((await chamar(geo, 'GET', '/api/geo/mercado-rs?empresa=nao%20existe%20xyz')).body.foco.naoAchada, true)
  // pela VAL: estado e empresa; o panorama abre no modo certo
  const perguntar = async pergunta => JSON.parse((await chamar(geo, 'POST', '/api/geo/ia', { pergunta })).partes.find(p => p.startsWith('event: fim')).match(/data: (.+)/)[1])
  const a = await perguntar('quem lidera o grão no RS?')
  assert.match(a.resposta, /\*\*Quem lidera a compra de grão em cada município do RS\*\*/); assert.deepEqual(a.mapa.panorama, { metrica: 'mercado', modo: 'lider', empresa: '' })
  const b = await perguntar('onde a Cotrijal é forte?')
  assert.match(b.resposta, /\*\*Cotrijal Cooperativa Agropecuária e Industrial no mercado de grãos do RS\*\*/); assert.match(b.resposta, /Onde é mais forte/)
  assert.equal(b.mapa.panorama.modo, 'fatia'); assert.match(b.arquivos[0].url, /tipo=mercado-rs&empresa=/)
  assert.equal((await perguntar('mapa de mercado da Cotrijal no RS')).mapa.panorama.modo, 'fatia')
  assert.match((await perguntar('para onde vai o grão no RS?')).resposta, /Quem lidera a compra de grão/, 'sem município, "no RS" vai para o estado')
  // o que já existia continua: município, onde ficam as unidades
  assert.match((await perguntar('Quem domina o grão em São Luiz Gonzaga?')).resposta, /\*\*Para onde vai o grão\*\* de \*\*São Luiz Gonzaga\*\*/)
  assert.doesNotMatch((await perguntar('onde ficam as unidades da Cotrijal?')).resposta, /mercado de grãos do RS/)
  // arquivos
  const x = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=mercado-rs&empresa=cotrijal')
  assert.match(lerZip(x.raw, 'xl/workbook.xml'), /name="Municípios".*name="Empresas líderes".*name="Resumo"/)
  assert.match(lerZip(x.raw, 'xl/worksheets/sheet1.xml'), /São Luiz Gonzaga/)
  const pdf = (await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=mercado-rs')).raw
  assert.match(pdf, /<h1>Mercado de grãos do RS: quem lidera cada município<\/h1>/); assert.match(pdf, /Quem lidera mais municípios/)
})
