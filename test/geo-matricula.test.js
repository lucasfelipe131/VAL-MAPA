import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import Anthropic from '@anthropic-ai/sdk'
import { createStore } from '../server/store.js'
import { createGeoIntel } from '../server/geo-inteligencia.js'
import { domainError } from '../server/rules.js'
import { CLASSES_MB } from '../server/geo-mapbiomas.js'
import { analisarMatricula, juntarEnroscos, limparDocumentos, normAto, createLeitorMatricula, ESQUEMA_MATRICULA, fichaCadastro, numeroRegistro, documentoDoOnus, gravameDoOnus } from '../server/geo-matricula.js'

// leitura fictícia de uma matrícula (nomes inventados)
const ato = (ato, data, tipo, resumo, valor = null, cancelaAtos = []) => ({ ato, data, tipo, resumo, valor, moeda: valor ? 'R$' : '', partes: [], cancelaAtos })
const onus = o => ({ ato: '', tipo: 'outro', descricao: '', credor: '', devedor: '', valor: null, moeda: 'R$', titulo: '', grau: '', dataRegistro: '', vencimento: '', processo: '', cancelado: false, canceladoPor: '', ...o })
const EXTRAIDO = {
  ehMatricula: true, legibilidade: 'boa', observacaoLeitura: '',
  imovel: { matricula: '16.213', cartorio: 'Registro de Imóveis de Santo Ângelo', cns: '09.961-4', comarca: 'Santo Ângelo', municipio: 'Santo Ângelo', uf: 'RS', denominacao: 'Fazenda Teste', rural: true, areaHa: 120, areaTexto: '120,0000 ha',
    codigoIncra: '', nirf: '', car: '', certificacaoIncra: '', georreferenciado: false, matriculaOrigem: 'T-1.234', encerrada: false, motivoEncerramento: '', dataCertidao: '2026-11-20' },
  atos: [
    ato('R-1', '2010-05-04', 'compra_venda', 'Compra por Joaquim Teste Ferraz, CPF 123.456.789-09', 500000),
    ato('R-2', '2015-03-10', 'hipoteca', 'Hipoteca de 1º grau ao Banco Alfa', 800000),
    ato('AV-3', '2018-01-15', 'cancelamento', 'Cancelamento da hipoteca do R-2', null, ['R-2']),
    ato('R-4', '2020-06-01', 'cedula_credito', 'Cédula rural hipotecária ao Banco Beta', 1500000),
    ato('R-5', '2026-02-10', 'penhora', 'Penhora em execução da Cooperativa Gama', 250000)
  ],
  proprietarios: [
    { nome: 'Joaquim Teste Ferraz', tipo: 'pessoa', fracao: '1/2', percentual: 50, conjuge: '', regimeBens: '', atoAquisicao: 'R-1', formaAquisicao: 'compra e venda', dataAquisicao: '2010-05-04', valorAquisicao: 250000 },
    { nome: 'Espólio de Rosa Teste Ferraz', tipo: 'espolio', fracao: '1/2', percentual: 50, conjuge: '', regimeBens: '', atoAquisicao: 'R-1', formaAquisicao: 'compra e venda', dataAquisicao: '2010-05-04', valorAquisicao: 250000 }
  ],
  onus: [
    onus({ ato: 'R-2', tipo: 'hipoteca', credor: 'Banco Alfa S.A.', valor: 800000, grau: '1º', dataRegistro: '2015-03-10', vencimento: '2017-12-31' }),
    onus({ ato: 'R-4/16.213', tipo: 'cedula_credito', credor: 'Banco Beta S.A.', valor: 1500000, titulo: 'CRH 40/00123', dataRegistro: '2020-06-01', vencimento: '2025-06-30' }),
    onus({ ato: 'R.5', tipo: 'penhora', credor: 'Cooperativa Gama', valor: 250000, processo: '5001234-56.2026.8.21.0029', dataRegistro: '2026-02-10' }),
    onus({ ato: 'R-6', tipo: 'hipoteca', credor: 'Banco Antigo', valor: 1000000, moeda: 'Cr$', dataRegistro: '1990-01-01' })
  ],
  alertas: [{ nivel: 'atencao', texto: 'A abertura fala em 118 ha e o R-1 em 120 ha.', ato: 'R-1' }]
}

test('matrícula: ativos e cancelados, soma em reais e enroscos', () => {
  assert.equal(normAto('R-4/16.213'), 'R4'); assert.equal(normAto('AV.3'), 'AV3'); assert.equal(normAto('r 5'), 'R5')
  const l = analisarMatricula(EXTRAIDO, { hoje: '2026-12-03' })
  assert.deepEqual(l.onus.ativos.map(o => o.ato), ['R-4/16.213', 'R.5', 'R-6'])
  assert.deepEqual(l.onus.cancelados.map(o => [o.ato, o.canceladoPor]), [['R-2', 'AV-3']], 'o AV-3 cancela o R-2')
  assert.equal(l.onus.somaAtivaReais, 1750000, 'a hipoteca em cruzeiros fica fora da soma')
  assert.equal(l.situacao, 'critico'); assert.equal(l.contagem.critico, 2)
  const txt = l.enroscos.map(e => `${e.nivel}|${e.tema}|${e.texto}`).join('\n')
  assert.match(txt, /^critico\|constricao\|Penhora ativa a favor de Cooperativa Gama, R\$ 250\.000, processo 5001234-56\.2026\.8\.21\.0029/m)
  assert.match(txt, /^critico\|dono\|Espólio de Rosa Teste Ferraz faleceu/m)
  assert.match(txt, /^atencao\|garantia\|Cédula com garantia no imóvel a favor de Banco Beta S\.A\., R\$ 1,5 mi.*já venceu e não foi baixada/m)
  assert.match(txt, /^atencao\|dono\|Condomínio: 2 proprietários/m)
  assert.match(txt, /^atencao\|georreferenciamento\|/m)
  assert.match(txt, /^info\|valores\|1 ônus em moeda antiga/m)
  assert.match(txt, /^atencao\|leitura\|A abertura fala em 118 ha/m, 'alerta da leitura entra')
  assert.doesNotMatch(txt, /certidao/, 'certidão de 13 dias não gera aviso')
  assert.match(l.resumo, /^Donos: Joaquim Teste Ferraz \(1\/2\), Espólio de Rosa Teste Ferraz \(1\/2\)\. 3 ônus ativos somando R\$ 1,75 mi\. 2 enroscos críticos: Penhora ativa/)
  // matrícula limpa: sem ônus, um dono, georreferenciada, certidão nova
  const limpa = analisarMatricula({ ...EXTRAIDO, imovel: { ...EXTRAIDO.imovel, georreferenciado: true }, onus: [], alertas: [], proprietarios: [{ ...EXTRAIDO.proprietarios[0], fracao: '', percentual: 100 }] }, { hoje: '2026-12-03' })
  assert.equal(limpa.situacao, 'ok'); assert.match(limpa.resumo, /Nenhum ônus ativo\. Sem enrosco aparente/)
  // enrosco de fora (cruzamento) recalcula a situação
  assert.equal(juntarEnroscos(limpa, [{ nivel: 'atencao', tema: 'area', texto: 'x', ato: '', origem: 'base' }]).situacao, 'atencao')
  // certidão velha e documento que não é matrícula
  assert.match(analisarMatricula({ ...EXTRAIDO, imovel: { ...EXTRAIDO.imovel, dataCertidao: '2026-01-10' } }, { hoje: '2026-12-03' }).enroscos.map(e => e.texto).join(' '), /há 327 dias/)
  assert.equal(analisarMatricula({ ...EXTRAIDO, ehMatricula: false, onus: [], proprietarios: [] }).enroscos[0].tema, 'documento')
})

test('matrícula: CPF e RG saem; CNPJ e processo ficam', () => {
  const x = limparDocumentos({ a: 'Fulano, CPF 123.456.789-09, RG nº 1234567890 SSP/RS', b: ['cpf 12345678909'], c: 'Empresa CNPJ 12.345.678/0001-90, processo 5001234-56.2026.8.21.0029', n: 5 })
  assert.equal(x.a, 'Fulano, CPF [CPF omitido], [documento omitido]'); assert.equal(x.b[0], 'cpf [CPF omitido]')
  assert.equal(x.c, 'Empresa CNPJ 12.345.678/0001-90, processo 5001234-56.2026.8.21.0029'); assert.equal(x.n, 5)
})

test('matrícula: ficha pronta para o cadastro do bem imóvel e do ônus', () => {
  assert.equal(numeroRegistro('R-7', '6.919'), 'R-7-6.919'); assert.equal(numeroRegistro('AV.12/6919', '6919'), 'AV-12-6.919'); assert.equal(numeroRegistro('r 4', 'M-16213'), 'R-4-16.213')
  assert.equal(documentoDoOnus({ titulo: 'CPR-F nº 12' }), 'CPR/CPR-F'); assert.equal(documentoDoOnus({}, 'Cédula rural pignoratícia e hipotecária'), 'Cédula Rural Pignoratícia e Hipotecária')
  assert.equal(gravameDoOnus({ tipo: 'cedula_credito' }, 'Cédula rural pignoratícia'), 'PENHOR'); assert.equal(gravameDoOnus({ tipo: 'hipoteca' }), 'HIPOTECA')
  // o exemplo da tela: R-7 da matrícula 6.919, CPR com hipoteca de 1º grau ao Banco do Brasil, vencida e sem baixa
  const tela = analisarMatricula({ ...EXTRAIDO, alertas: [],
    imovel: { ...EXTRAIDO.imovel, matricula: '6.919', denominacao: '', descricao: 'Uma fração de campo e matos', areaHa: 56.44, areaTexto: '56,44 ha' },
    atos: [ato('R-7', '2022-01-20', 'hipoteca', 'Hipoteca cedular de primeiro grau em garantia da CPR nº 22/00001-1 ao Banco do Brasil S.A', 300000)],
    onus: [onus({ ato: 'R-7', tipo: 'hipoteca', documento: 'CPR', credor: 'Banco do Brasil S.A', devedor: 'Fulano de Tal', valor: 300000, titulo: '22/00001-1', grau: '1º', dataRegistro: '2022-01-20', vencimento: '2023-01-15' })] }, { hoje: '2026-12-09' })
  const f = fichaCadastro(tela, { hoje: '2026-12-09' })
  assert.equal(f.bem[0].valor, '6919 - UMA FRAÇÃO DE CAMPO E MATOS'); assert.equal(f.bem.find(c => c.campo === 'Matrícula').valor, '6.919')
  assert.equal(f.ativos, 1); assert.equal(f.cancelados, 0)
  assert.deepEqual(f.onus[0].campos.map(c => [c.campo, c.valor]), [
    ['Nr. registro', 'R-7-6.919'], ['Tipo de documento', '2 CPR/CPR-F'], ['Tipo', 'R Registro'], ['Qtde. área', '56,44'], ['Valor registro', '300.000,00'],
    ['Saldo devedor', ''], ['Tipo de gravame', '1 HIPOTECA'], ['Débitos com terceiro', 'Sim'], ['Credor', 'BANCO DO BRASIL S.A'], ['Número do título', '22/00001-1'],
    ['Data de vencimento', '15.01.2023'], ['Status', 'P Pendente'], ['Contrato', ''],
    ['Observação', 'NÃO FOI DADA BAIXA NA MATRÍCULA. ESTÁ EM PRIMEIRO GRAU ESTA HIPOTECA. DEVEDOR: FULANO DE TAL. VENCIDA EM 15/01/2023.']])
  const porCampo = Object.fromEntries(f.onus[0].campos.map(c => [c.campo, c]))
  assert.match(porCampo['Saldo devedor'].falta, /não consta na matrícula/); assert.match(porCampo['Qtde. área'].nota, /área do imóvel/); assert.equal(porCampo['Data de vencimento'].nota, 'vencida')
  // leitura antiga (sem documento nem descrição): deduz do ato; o cancelado sai como baixado; moeda antiga avisa
  const velha = fichaCadastro(analisarMatricula(EXTRAIDO, { hoje: '2026-12-03' }), { hoje: '2026-12-03' })
  assert.equal(velha.bem[0].valor, '16213 - FAZENDA TESTE'); assert.equal(velha.ativos, 3); assert.equal(velha.cancelados, 1)
  const v = Object.fromEntries(velha.onus.map(x => [x.ato, Object.fromEntries(x.campos.map(c => [c.campo, c]))]))
  assert.equal(v['R-4/16.213']['Nr. registro'].valor, 'R-4-16.213'); assert.equal(v['R-4/16.213']['Tipo de documento'].valor, 'Cédula Rural Hipotecária'); assert.equal(v['R-4/16.213']['Tipo de gravame'].valor, '1 HIPOTECA')
  assert.equal(v['R.5']['Tipo de gravame'].valor, 'PENHORA'); assert.equal(v['R.5']['Número do título'].valor, '5001234-56.2026.8.21.0029'); assert.equal(v['R.5']['Data de vencimento'].falta, 'sem vencimento no ato')
  assert.equal(v['R-6']['Valor registro'].nota, 'em Cr$'); assert.match(v['R-6']['Observação'].valor, /VALOR EM CR\$ \(MOEDA DA ÉPOCA\)/)
  assert.equal(v['R-2']['Status'].valor, 'Baixado (AV-3)'); assert.equal(v['R-2']['Observação'].valor, 'BAIXADO NA MATRÍCULA (AV-3). ESTÁ EM PRIMEIRO GRAU ESTA HIPOTECA.')
  assert.equal(fichaCadastro(null), null)
})

// cliente falso da API: guarda o pedido e devolve a leitura
const clienteFalso = (resposta, pedidos = []) => ({ beta: { messages: { stream: params => { pedidos.push(params); return { finalMessage: async () => (typeof resposta === 'function' ? resposta(params) : resposta) } } } } })
const ok = x => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 9000, output_tokens: 3000 }, content: [{ type: 'text', text: JSON.stringify(x) }] })

test('matrícula: pedido à API com PDF e fotos, saída estruturada e recusa', async () => {
  const pedidos = []
  const leitor = createLeitorMatricula({ cliente: clienteFalso(ok(EXTRAIDO), pedidos), limiteDia: 2 })
  const r = await leitor.ler([{ ext: 'pdf', dados: Buffer.from('%PDF-1.4') }, { ext: 'jpg', dados: Buffer.from([0xff, 0xd8]) }])
  const p = pedidos[0]
  assert.equal(p.model, 'claude-opus-5-5'); assert.deepEqual(p.output_config.format, { type: 'json_schema', schema: ESQUEMA_MATRICULA }); assert.equal(p.output_config.effort, 'high')
  assert.equal(p.fallbacks, 'default'); assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01'])
  assert.deepEqual(p.messages[0].content.map(c => c.type), ['document', 'image', 'text'])
  assert.equal(p.messages[0].content[0].source.media_type, 'application/pdf'); assert.equal(p.messages[0].content[1].source.media_type, 'image/jpeg')
  assert.match(r.extraido.atos[0].resumo, /\[CPF omitido\]/, 'CPF que escapou na leitura é tirado')
  assert.equal(r.uso.saida, 3000)
  // todo objeto do esquema é fechado e com todos os campos obrigatórios
  const fechado = s => (s.type === 'object' ? s.additionalProperties === false && Object.keys(s.properties).every(k => s.required.includes(k)) && Object.values(s.properties).every(fechado) : s.type === 'array' ? fechado(s.items) : true)
  assert.ok(fechado(ESQUEMA_MATRICULA))
  // recusa e limite por dia
  await assert.rejects(createLeitorMatricula({ cliente: clienteFalso({ stop_reason: 'refusal', content: [] }) }).ler([{ ext: 'pdf', dados: Buffer.from('x') }]), /recusa/)
  await leitor.ler([{ ext: 'png', dados: Buffer.from('x') }])
  await assert.rejects(leitor.ler([{ ext: 'png', dados: Buffer.from('x') }]), /Limite de 2 leituras/)
  assert.equal(createLeitorMatricula({ apiKey: '' }).status().disponivel, false)
})

test('matrícula: esquema enxuto, API que recusa o esquema e tipos conferidos no servidor', async () => {
  // sem listas fixas (enum) nem números que aceitam nulo: é o que deixava a gramática grande demais na API
  const tem = (s, f) => Boolean(f(s) || (s.properties && Object.values(s.properties).some(p => tem(p, f))) || (s.items && tem(s.items, f)))
  assert.equal(tem(ESQUEMA_MATRICULA, s => Boolean(s.enum)), false, 'sem enum')
  assert.equal(tem(ESQUEMA_MATRICULA, s => Boolean(s.anyOf)), false, 'sem anyOf')
  // 1ª chamada recusada como em produção; a 2ª, sem o esquema, devolve o JSON no meio de texto
  const pedidos = []
  const erro = Object.assign(new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"The compiled grammar is too large, which would cause performance issues."}}'), { status: 400 })
  const cliente = { beta: { messages: { stream: p => { pedidos.push(p); return { finalMessage: async () => { if (pedidos.length === 1) throw erro; return { stop_reason: 'end_turn', model: 'claude-opus-5-5', content: [{ type: 'text', text: `Segue:\n${JSON.stringify({ ...EXTRAIDO, onus: [{ ...EXTRAIDO.onus[2], tipo: 'Penhora', valor: 0 }, { ato: 'R-9', tipo: 'xpto' }] })}\nFim.` }] } } } } } } }
  const r = await createLeitorMatricula({ cliente }).ler([{ ext: 'pdf', dados: Buffer.from('%PDF') }])
  assert.equal(pedidos.length, 2); assert.equal(r.comEsquema, false)
  assert.ok(pedidos[0].output_config.format); assert.equal(pedidos[1].output_config.format, undefined)
  assert.match(pedidos[1].messages[0].content.at(-1).text, /Responda só com um objeto JSON/)
  assert.deepEqual(r.extraido.onus.map(o => [o.tipo, o.valor, o.credor]), [['penhora', null, 'Cooperativa Gama'], ['outro', null, '']])
  assert.equal(r.extraido.imovel.matricula, '16.213'); assert.equal(r.extraido.proprietarios[1].tipo, 'espolio')
  // outro erro 400 (arquivo ruim) não tenta de novo
  let n = 0
  const ruim = { beta: { messages: { stream: () => ({ finalMessage: async () => { n++; throw Object.assign(new Error('400 Could not process PDF'), { status: 400 }) } }) } } }
  await assert.rejects(createLeitorMatricula({ cliente: ruim }).ler([{ ext: 'pdf', dados: Buffer.from('x') }]), /Could not process PDF/)
  assert.equal(n, 1)
})

test('matrícula: rota envia, lê em segundo plano, cruza com a base e guarda o laudo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-mat-'))
  const q = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-12-03', regiao: 'Teste', fontes: ['t'], municipios: { 4317509: 'Santo Ângelo' }, mercado: {}, contagem: { car: 1, sigef: 2 } }),
    `${JSON.stringify({ id: 'CAR:A', f: 'CAR', car: 'RS-4317509-A', a: 130, mun: '4317509', c: [-54.265, -28.305], b: [-54.27, -28.31, -54.26, -28.30] })}\t${q(-54.27, -28.31, 0.01)}`,
    `${JSON.stringify({ id: 'SIGEF:1', f: 'SIGEF', parcela: 'p1', a: 110, mat: '16213', cns: '09.961-4', nome: 'Fazenda Teste', lk: 'CAR:A', mun: '4317509', c: [-54.265, -28.305], b: [-54.27, -28.31, -54.26, -28.30] })}\t${q(-54.27, -28.31, 0.01)}`,
    `${JSON.stringify({ id: 'SIGEF:2', f: 'SIGEF', parcela: 'p2', a: 50, mat: '16213', cns: '11.111-1', nome: 'Outro cartório', mun: '4317509', c: [-54.2, -28.2], b: [-54.21, -28.21, -54.19, -28.19] })}\t${q(-54.21, -28.21, 0.02)}`
  ].join('\n')))
  // histórico do MapBiomas: a parcela teve mata e campo abertos depois de 2008, e parte deles depois de 2020
  fs.writeFileSync(path.join(dir, 'mapbiomas-historico.tsv.gz'), zlib.gzipSync([JSON.stringify({ fonte: 'MapBiomas teste', anos: { base: 2008, corte: 2020, atual: 2025 }, municipios: {} }), 'SIGEF:1\t20,10,90,30,60,4,7,0,110'].join('\n')))
  // uso do solo da parcela (MapBiomas) e VTN do município (Receita), para a garantia
  const vMb = o => CLASSES_MB.map(c => o[c.id] || 0).join(',')
  fs.writeFileSync(path.join(dir, 'mapbiomas-imoveis.tsv.gz'), zlib.gzipSync([JSON.stringify({ fonte: 'MapBiomas teste', ano: 2025, colecao: '11', municipios: { 4317509: CLASSES_MB.map(c => ({ soja: 600, campo: 300, mata: 100 })[c.id] || 0) } }), `SIGEF:1\t${vMb({ soja: 80, campo: 20, mata: 10 })}`].join('\n')))
  fs.writeFileSync(path.join(dir, 'municipios-estrutura.json'), JSON.stringify({ geradoEm: '2026-12-08', fontes: { vtn: 'Receita Federal, VTN 2026' }, itens: { 4317509: { vtn: { ano: 2026, lavouraBoa: 15000, lavouraRegular: 12000, lavouraRestrita: 10000, pastagemPlantada: 9000, silviculturaOuPastagemNatural: 8000, preservacao: 5000, informadoPor: 'município' } } } }))
  const store = createStore({ dataDir: path.join(dir, 'dados') }); await store.migrate()
  const prod = await store.insert('producers', { name: 'Pedro Outro Nome', municipality: 'Santo Ângelo' })
  const geo = createGeoIntel({ dataDir: dir, store, domainError, clienteIA: clienteFalso(ok(EXTRAIDO)) })
  const chamar = async (metodo, caminho, corpo) => {
    const url = new URL(caminho, 'http://localhost'), request = Readable.from(corpo ? [Buffer.from(JSON.stringify(corpo))] : []); request.method = metodo
    const res = { status: 0, headers: {}, body: null, raw: null, writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.raw = b } }
    await geo.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.status = s; r.body = b }, readBody: async () => corpo || {} })
    return res
  }
  assert.equal((await chamar('GET', '/api/geo/matriculas/status')).body.disponivel, true)
  await assert.rejects(chamar('POST', '/api/geo/matriculas', { arquivos: [{ nome: 'mat.docx', dados: 'eA==' }] }), /Tipo não aceito/)
  await assert.rejects(chamar('POST', '/api/geo/matriculas', { arquivos: [] }), /Envie o PDF/)
  const env = await chamar('POST', '/api/geo/matriculas', { imovelId: 'SIGEF:1', producerId: prod.id, arquivos: [{ nome: 'matricula 16213.pdf', dados: Buffer.from('%PDF-1.4 teste').toString('base64') }] })
  assert.equal(env.status, 202); assert.equal(env.body.status, 'lendo')
  await geo.aguardarMatricula(env.body.id)
  const m = (await chamar('GET', `/api/geo/matriculas/${env.body.id}`)).body
  assert.equal(m.status, 'pronto', m.erro); assert.equal(m.laudo.situacao, 'critico'); assert.equal(m.modelo, 'claude-opus-5-5')
  // a ficha pronta para o cadastro vem junto (montada da leitura guardada)
  assert.equal(m.cadastro.bem[0].valor, '16213 - FAZENDA TESTE'); assert.equal(m.cadastro.ativos, 3); assert.equal(m.cadastro.cancelados, 1)
  const r4 = Object.fromEntries(m.cadastro.onus[0].campos.map(c => [c.campo, c.valor]))
  assert.deepEqual([r4['Nr. registro'], r4['Tipo de documento'], r4['Tipo'], r4['Valor registro'], r4['Tipo de gravame'], r4['Data de vencimento'], r4['Status']], ['R-4-16.213', 'Cédula Rural Hipotecária', 'R Registro', '1.500.000,00', '1 HIPOTECA', '30.06.2025', 'P Pendente'])
  assert.deepEqual(m.imoveis.map(x => [x.id, x.por]), [['SIGEF:1', 'escolhido']], 'a parcela de outro cartório (CNS diferente) não entra')
  const base = m.laudo.enroscos.filter(e => e.origem === 'base').map(e => e.texto).join('\n')
  assert.match(base, /Área da matrícula \(120 ha\) diferente da parcela SIGEF p1 \(110 ha\), 8% de diferença/)
  assert.match(base, /Nenhum proprietário tem o nome de Pedro Outro Nome/)
  assert.match(base, /MapBiomas \(2008 × 2025\): no imóvel SIGEF Fazenda Teste, 30 ha de mata nativa viraram uso agropecuário e 60 ha de vegetação nativa viraram lavoura ou silvicultura depois de 2008\. Abertura depois de 22\/07\/2008 não conta como área rural consolidada/)
  assert.match(base, /MapBiomas \(2020 × 2025\): no imóvel SIGEF Fazenda Teste, 4 ha de mata nativa viraram lavoura, silvicultura ou pastagem plantada e 7 ha de vegetação nativa viraram lavoura ou silvicultura depois de 2020\. Pela data de corte do regulamento europeu/)
  assert.equal(m.imoveis[0].historico.alerta, true); assert.equal(m.imoveis[0].historico.agro2008Pct, 18.2)
  // o PDF ficou nos documentos do produtor, como matrícula
  const docs = await store.files.list(prod.id)
  assert.deepEqual(docs.map(d => [d.nome, d.categoria]), [['matricula 16213.pdf', 'matricula']]); assert.deepEqual(m.documentoIds, [docs[0].id])
  // listas por imóvel e por produtor; ler de novo a partir do documento guardado
  assert.equal((await chamar('GET', '/api/geo/matriculas?imovelId=SIGEF%3A1')).body.itens[0].situacao, 'critico')
  assert.equal((await chamar('GET', `/api/geo/matriculas?producerId=${prod.id}`)).body.itens[0].matricula, '16.213')
  const de = await chamar('POST', '/api/geo/matriculas', { documentoId: docs[0].id })
  await geo.aguardarMatricula(de.body.id)
  const m2 = (await chamar('GET', `/api/geo/matriculas/${de.body.id}`)).body
  assert.equal(m2.producerId, prod.id); assert.deepEqual(m2.imoveis.map(x => x.id), ['SIGEF:1'], 'acha a parcela pelo número da matrícula e o cartório')
  assert.equal((await store.files.list(prod.id)).length, 1, 'não duplica o documento')
  assert.equal((await chamar('DELETE', `/api/geo/matriculas/${de.body.id}`)).body.removed, true)
  // garantia: terra nua pelo VTN × uso do solo da parcela ligada, ônus que pesam e o que impede (penhora, espólio)
  const g = m.garantia
  assert.equal(g.valor.base, 'imovel'); assert.equal(g.valor.ano, 2026); assert.equal(g.valor.areaHa, 120); assert.equal(g.valor.relevo, false)
  assert.equal(g.valor.reais, Math.round(80 * 120 / 110 * 12000) + Math.round(20 * 120 / 110 * 8000) + Math.round(10 * 120 / 110 * 5000), 'sem relevo, a lavoura conta como aptidão regular')
  assert.equal(g.veredito, 'inapta'); assert.equal(g.comprometido, 1750000, 'cédula vencida + penhora; a hipoteca em cruzeiros fica fora')
  assert.match(g.pontos.filter(x => x.nivel === 'bloqueio').map(x => x.texto).join('\n'), /Penhora ativa \(R\.5, Cooperativa Gama\)[\s\S]*Espólio de Rosa Teste Ferraz faleceu/)
  assert.equal((await chamar('GET', `/api/geo/matriculas/${env.body.id}?ltv=80`)).body.garantia.ltv, 80)
  // por produtor, da carteira e pelo número da matrícula
  const gp = (await chamar('GET', `/api/geo/garantias?v=${prod.id}`)).body
  assert.equal(gp.nome, 'Pedro Outro Nome'); assert.deepEqual([gp.totais.matriculas, gp.totais.inapta, gp.totais.margem], [1, 1, 0]); assert.equal(gp.itens[0].matricula, '16.213')
  assert.deepEqual((await chamar('GET', '/api/geo/garantias')).body.clientes.map(c => [c.nome, c.totais.matriculas]), [['Pedro Outro Nome', 1]])
  assert.equal((await chamar('GET', '/api/geo/garantias?matricula=16.213&municipio=Santo%20%C3%82ngelo')).body.itens.length, 1)
  assert.equal((await chamar('GET', '/api/geo/garantias?matricula=999')).body.itens.length, 0)
  await assert.rejects(chamar('GET', '/api/geo/garantias?v=nao-existe'), /não encontrado/)
  const csv = String((await chamar('GET', `/api/geo/val/arquivo?formato=csv&tipo=garantias&v=${prod.id}`)).raw)
  assert.match(csv, /Terra nua estimada \(R\$\)/); assert.match(csv, /16\.213/); assert.match(csv, /Não aceitar agora/); assert.match(csv, /IMPEDE: Penhora ativa/)
  // a VAL local responde pelas matrículas lidas
  const geoVal = createGeoIntel({ dataDir: dir, store, domainError })
  const perguntarVal = async pergunta => {
    const url = new URL('http://localhost/api/geo/ia'), request = Readable.from([]); request.method = 'POST'
    const partes = [], res = { writeHead() {}, write(x) { partes.push(String(x)) }, end(x) { if (x) partes.push(String(x)); this.writableEnded = true } }
    await geoVal.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { r.body = b }, readBody: async () => ({ pergunta }) })
    const fim = partes.find(p => p.startsWith('event: fim')); return fim ? JSON.parse(fim.match(/data: (.+)/)[1]) : { erro: partes.join('') }
  }
  const rv = await perguntarVal('Quais as garantias do Pedro Outro Nome?')
  assert.equal(rv.motor, 'local', JSON.stringify(rv).slice(0, 300)); assert.match(rv.resposta, /\*\*Garantias de Pedro Outro Nome\*\* .*— 1 matrícula lida/); assert.match(rv.resposta, /\*\*Matrícula 16\.213\*\* \(Santo Ângelo\) — \*\*Não aceitar agora\*\*/)
  assert.match(rv.resposta, /\*\*Impede:\*\* Penhora ativa/); assert.deepEqual(rv.arquivos.map(a => a.formato), ['xlsx', 'pdf']); assert.match(rv.arquivos[0].url, new RegExp(`tipo=garantias&v=${prod.id}`))
  const rm = await perguntarVal('quanto sobra livre para hipoteca na matrícula 16.213?')
  assert.match(rm.resposta, /^\*\*Garantia da matrícula 16\.213\*\*:/); assert.match(rm.arquivos[0].url, /tipo=garantias&matricula=16213/)
  const rc = await perguntarVal('garantias da carteira com 70%')
  assert.match(rc.resposta, /^\*\*Garantias da carteira\*\*: 1 cliente do VAL com matrícula lida/); assert.match(rc.resposta, /margem livre até 70%/); assert.match(rc.arquivos[0].url, /ltv=70/)
  assert.match((await perguntarVal('garantia da matrícula 4444')).resposta, /Não há leitura da matrícula 4444 no Geomap/)
  const r70 = await perguntarVal('quanto o Pedro Outro Nome tem livre para garantia com 70%?')
  assert.match(r70.resposta, /^\*\*Garantias de Pedro Outro Nome\*\*/); assert.match(r70.resposta, /Margem livre até 70%/); assert.match(r70.arquivos[0].url, /&ltv=70$/)
  assert.match((await perguntarVal('margem de garantia do Ninguém Desconhecido')).resposta, /Não achei um produtor chamado “Ninguém Desconhecido”/)
  // falha da API vira erro na leitura, sem derrubar nada
  const geo2 = createGeoIntel({ dataDir: dir, store, domainError, clienteIA: clienteFalso(() => { throw new Error('caiu') }) })
  const url = new URL('http://localhost/api/geo/matriculas'), request = Readable.from([Buffer.from(JSON.stringify({ arquivos: [{ nome: 'a.png', dados: 'eA==' }] }))]); request.method = 'POST'
  const res = { writeHead() {}, end() {} }; let corpo
  await geo2.handle({ request, response: res, url, segments: url.pathname.split('/').filter(Boolean), json: (r, s, b) => { corpo = b }, readBody: async () => ({}) })
  await geo2.aguardarMatricula(corpo.id)
  const falha = await store.get('matriculas', corpo.id)
  assert.equal(falha.status, 'erro'); assert.match(falha.erro, /caiu/)
  // sem chave da API: 503
  const geo3 = createGeoIntel({ dataDir: dir, store, domainError })
  const semChave = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY
  try {
    const g = createGeoIntel({ dataDir: dir, store, domainError })
    const u = new URL('http://localhost/api/geo/matriculas'), rq = Readable.from([Buffer.from(JSON.stringify({ arquivos: [{ nome: 'a.png', dados: 'eA==' }] }))]); rq.method = 'POST'
    await assert.rejects(g.handle({ request: rq, response: res, url: u, segments: u.pathname.split('/').filter(Boolean), json: () => {}, readBody: async () => ({}) }), e => e.statusCode === 503)
  } finally { if (semChave !== undefined) process.env.ANTHROPIC_API_KEY = semChave }
  assert.ok(geo3)
})

test('erros da API viram texto simples, sem nome de fornecedor nem de modelo na tela', async () => {
  const h = new Headers(), corpo = m => ({ type: 'error', error: { type: 'x', message: m } })
  const casos = [
    [new Anthropic.APIConnectionError({ message: 'Connection error.' }), /^Sem conexão com o serviço de leitura\. Tente de novo em instantes\.$/],
    [Anthropic.APIError.generate(401, corpo('invalid x-api-key'), undefined, h), /^A chave do serviço de leitura foi recusada/],
    [Anthropic.APIError.generate(400, corpo('model claude-opus-5-5: Could not process PDF'), undefined, h), /^O serviço de leitura recusou o arquivo/],
    [Anthropic.APIError.generate(429, corpo('rate limited'), undefined, h), /^Muitas leituras ao mesmo tempo/],
    [Anthropic.APIError.generate(529, corpo('Overloaded'), undefined, h), /^O serviço de leitura falhou agora/]
  ]
  const original = console.error; console.error = () => {}
  try {
    for (const [erro, texto] of casos) {
      const cliente = { beta: { messages: { stream: () => ({ finalMessage: async () => { throw erro } }) } } }
      const e = await createLeitorMatricula({ cliente }).ler([{ ext: 'pdf', dados: Buffer.from('%PDF') }]).then(() => null, x => x)
      assert.equal(e?.statusCode, 502); assert.match(e.message, texto); assert.doesNotMatch(e.message, /anthropic|claude|opus|sonnet|haiku/i)
    }
  } finally { console.error = original }
})
