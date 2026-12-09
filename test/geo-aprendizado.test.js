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
import { respostaConhecimento, definirVerbetesDaEquipe, glossario } from '../server/geo-conhecimento.js'
import { AGENTES } from '../server/geo-agentes.js'
import { limparTexto, palavrasDoMolde, parecido, pesosAprendidos, aplicarPesosPontos, bonusAprendido, sugestoesDeMelhoria, createAprendizado, textoDoPainel, MIN_CASOS } from '../server/geo-aprendizado.js'

test('aprendizado: o texto livre sai sem dado pessoal e a pergunta vira um molde sem município', () => {
  assert.equal(limparTexto('CPF 123.456.789-09, fone (55) 99999-1234, joao@x.com.br, visita em 12/11/2026 15 sacas, R$ 1.300.000'),
    'CPF [número removido], fone [número removido], [e-mail removido], visita em 12/11/2026 15 sacas, R$ 1.300.000')
  assert.equal(limparTexto('RG 1234567890 e CNPJ 12.345.678/0001-90'), 'RG [número removido] e CNPJ [número removido]')
  assert.equal(limparTexto('x'.repeat(900), 50).length, 50)
  assert.deepEqual(palavrasDoMolde('Como estamos em São Luiz Gonzaga hoje?', { municipios: ['São Luiz Gonzaga'] }), ['como', 'estamos'])
  assert.deepEqual(palavrasDoMolde('Quanto custa o frete de 30 km para Não-Me-Toque?', { municipios: ['Não-Me-Toque'] }), ['quanto', 'custa', 'frete', '#', 'km'])
  assert.deepEqual(parecido(['a', 'b', 'c'], ['a', 'b', 'd']), { comuns: 2, jaccard: 0.5 })
})

test('aprendizado: os pesos saem das visitas, com mínimo de casos, e reordenam pontos e oportunidades', () => {
  const v = (extra) => ({ marcouPontos: true, sugeridos: ['credito', 'mercado', 'volume'], resultado: 'neutro', ...extra })
  const visitas = [v({ funcionaram: ['credito', 'mercado'] }), v({ funcionaram: ['credito'] }), v({ funcionaram: ['credito'] }), v({ funcionaram: ['credito'] }),
    { resultado: 'positivo', chaves: ['r:pivo'] }, { resultado: 'positivo', chaves: ['r:pivo'] }, { resultado: 'positivo', chaves: ['r:pivo', 'r:credito'] },
    { resultado: 'negativo', chaves: ['r:disputa'] }, { resultado: 'negativo', chaves: ['r:disputa'] }, { resultado: 'negativo', chaves: ['r:disputa'] }]
  const w = pesosAprendidos(visitas)
  assert.equal(w.visitas, 10); assert.equal(Math.round(w.basePontos * 1000), 417)
  assert.equal(w.pontos.credito.ok, 4); assert.ok(w.pontos.credito.ajuste > 0.25); assert.ok(w.pontos.volume.ajuste < -0.15); assert.ok(w.pontos.mercado.ajuste < 0)
  assert.equal(w.motivos['r:credito'].ajuste, 0, `menos de ${MIN_CASOS} casos não mexe`)
  // pontos: o que funciona sobe, mas nada passa a EUDR; o que funcionou com ele da última vez também sobe
  const pts = [{ prioridade: 1, tema: 'eudr' }, { prioridade: 3, tema: 'mercado' }, { prioridade: 2, tema: 'credito' }, { prioridade: 5, tema: 'armazem' }, { prioridade: 8, tema: 'volume' }]
  const a = aplicarPesosPontos(pts, w)
  assert.deepEqual(a.map(x => x.tema), ['eudr', 'credito', 'mercado', 'armazem', 'volume']); assert.equal(a[1].aprendido.ok, 4)
  const b = aplicarPesosPontos(pts, w, { ultimaVisita: { funcionaram: ['armazem'] } })
  assert.deepEqual(b.map(x => x.tema), ['eudr', 'credito', 'armazem', 'mercado', 'volume']); assert.equal(b[2].funcionouAntes, true)
  // oportunidades: pivô dá resultado (+), disputa não (−), crédito ainda sem casos (0)
  assert.ok(bonusAprendido(['r:pivo', 'r:potencial'], w).bonus >= 8); assert.equal(bonusAprendido(['r:pivo'], w).motivo.rotulo, 'pivô ou irrigação')
  assert.ok(bonusAprendido(['r:disputa'], w).bonus <= -8); assert.equal(bonusAprendido(['r:credito'], w).bonus, 0); assert.equal(bonusAprendido(['r:pivo'], null).bonus, 0)
  // sugestões para quem cuida do sistema
  const sug = sugestoesDeMelhoria({ pesos: w, lacunas: [{ molde: 'preco soja', exemplos: ['qual o preço da soja hoje'], vezes: 4 }],
    retornos: [{ agente: 'mercado', util: false, comentario: 'faltou o preço' }, { agente: 'mercado', util: false }, { agente: 'mercado', util: true }], nomeAgente: { mercado: 'Agente de Mercado' } })
  assert.ok(sug.some(s => /não entendeu “qual o preço da soja hoje” 4 vezes/.test(s)), sug.join('\n'))
  assert.ok(sug.some(s => /Agente de Mercado: 2 de 3 respostas não ajudaram; o que faltou: “faltou o preço”/.test(s)))
  assert.ok(sug.some(s => /volume a vender.*funcionou em só 0 de 4/.test(s))); assert.ok(sug.some(s => /pivô ou irrigação.*bônus/.test(s)))
})

test('aprendizado com o banco: ensina o agente, anota o que não entendeu, guarda conceitos e registra a visita no cadastro', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-aprende-'))
  const store = createStore({ dataDir: dir }); await store.migrate()
  let verbetes = []
  const A = createAprendizado({ store, agentesValidos: AGENTES.map(a => a.id), aoMudarVerbetes: l => { verbetes = l; definirVerbetesDaEquipe(l) } })
  // não entendeu duas vezes a mesma coisa: uma linha só
  const m = ['como', 'estamos']
  await A.registrarLacuna('Como estamos em Ijuí?', m); await A.registrarLacuna('como estamos em Cruz Alta', m)
  let p = await A.painel()
  assert.equal(p.lacunas.length, 1); assert.equal(p.lacunas[0].vezes, 2); assert.deepEqual(p.lacunas[0].exemplos, ['como estamos em Cruz Alta', 'Como estamos em Ijuí?'])
  // ensinou: a próxima parecida vai para o agente e a lacuna fecha
  await assert.rejects(A.ensinar({ pergunta: 'x', agente: 'nenhum', palavras: m }), /Escolha um dos agentes/)
  await A.ensinar({ pergunta: 'Como estamos em Ijuí?', agente: 'mercado', palavras: m })
  assert.equal((await A.rotaAprendida(['como', 'estamos'])).agente, 'mercado')
  assert.equal(await A.rotaAprendida(['como', 'vai']), null, 'parecida demais não basta')
  assert.equal((await A.painel()).lacunas.length, 0)
  // "não ajudou, era o de crédito": vira ensino
  await assert.rejects(A.registrarRetorno({ pergunta: 'x' }), /util: true ou false/)
  const r = await A.registrarRetorno({ pergunta: 'dá pra confiar no Fulano? CPF 123.456.789-09', agente: 'visita', util: false, comentario: 'era crédito, fone 55 99999-1234', agenteCerto: 'credito', palavras: ['confiar', 'fulano'] })
  assert.deepEqual(r, { ok: true, ensinou: true, agenteCerto: 'credito' })
  assert.equal((await A.rotaAprendida(['confiar', 'fulano'])).agente, 'credito')
  const crus = JSON.stringify(await store.all('aprendizado'))
  assert.ok(!/123\.456|99999/.test(crus), 'sem CPF nem telefone guardado')
  // conceito da equipe entra na base de conhecimento; apagar tira
  await assert.rejects(A.adicionarVerbete({ titulo: 'FOB', texto: 'curto' }), /explicação/)
  const fob = await A.adicionarVerbete({ titulo: 'FOB', termos: 'free on board', texto: 'Preço com o frete até o porto por conta do vendedor.' })
  assert.equal(verbetes.length, 1)
  assert.match(respostaConhecimento('o que é FOB?').texto, /frete até o porto[\s\S]*ensinado pela equipe/)
  assert.match(respostaConhecimento('o que significa free on board').texto, /FOB/)
  assert.match(glossario(), /Ensinados pela equipe\*\*: FOB/)
  await A.adicionarVerbete({ titulo: 'fob', texto: 'Free on board: o comprador paga o frete a partir do porto de embarque.' })
  assert.equal((await A.painel()).verbetes.length, 1, 'o mesmo termo atualiza')
  await A.removerVerbete(fob.id); assert.equal(respostaConhecimento('o que é FOB?'), null)
  await assert.rejects(A.removerVerbete('nao-existe'), /não encontrado/)
  // visita a cliente do VAL: vira interação no cadastro e atualiza o último contato
  const pr = await store.insert('producers', { name: 'Cliente Um', municipality: 'Ijuí' })
  await assert.rejects(A.registrarVisita({ alvo: `v:${pr.id}`, resultado: 'otimo' }), /positivo, neutro ou negativo/)
  const vis = await A.registrarVisita({ alvo: `v:${pr.id}`, nome: 'Cliente Um', resultado: 'positivo', sugeridos: ['credito', 'mercado', 'inventado'], funcionaram: ['credito', 'volume'], nota: 'Vai vender 2 mil sacas; email: fulano@x.com', origem: 'visita' })
  assert.equal(vis.noCadastro, true)
  const inter = await store.all('interactions')
  assert.equal(inter.length, 1); assert.equal(inter[0].outcome, 'positive'); assert.equal(inter[0].kind, 'visit')
  assert.match(inter[0].notes, /Vai vender 2 mil sacas; email: \[e-mail removido\] Funcionou: crédito vencendo\. \(registrado pela VAL\)/)
  assert.ok((await store.get('producers', pr.id)).lastContactAt)
  const mem = await A.memoriaDe({ v: pr.id })
  assert.equal(mem.itens.length, 1, 'a interação criada pela VAL não aparece duas vezes'); assert.deepEqual(mem.ultimaVisita.funcionaram, ['credito'])
  assert.deepEqual(mem.ultimaVisita.sugeridos, ['credito', 'mercado'], 'tema desconhecido fica fora')
  // prospect: só o aprendizado
  const pv = await A.registrarVisita({ alvo: 'p:base-1', nome: 'Prospect', resultado: 'neutro', chaves: ['r:pivo', 'x:invalido'], origem: 'semana', tipoAlvo: 'conquistar' })
  assert.equal(pv.noCadastro, false); assert.equal((await store.all('interactions')).length, 1)
  p = await A.painel({ nomeAgente: { mercado: 'Agente de Mercado', credito: 'Agente de Crédito', visita: 'Agente de Visita' } })
  assert.equal(p.totais.visitas, 2); assert.equal(p.totais.positivas, 1); assert.equal(p.totais.ensinos, 2); assert.deepEqual(p.visitas.find(x => x.alvo === 'p:base-1').chaves, ['r:pivo'])
  const txt = textoDoPainel(p, { nomeAgente: { mercado: 'Agente de Mercado', credito: 'Agente de Crédito' } })
  assert.match(txt, /\*\*O que a VAL aprendeu com a equipe\*\*/); assert.match(txt, /Perguntas ensinadas:\*\* 2/); assert.match(txt, /“Como estamos em Ijuí\?” → Agente de Mercado/)
  assert.match(txt, /Ainda poucos casos/)
  // o pedido sem o nome vale para outro produtor, mas só na rota fraca (quando a VAL não teria outro caminho)
  await A.ensinar({ pergunta: 'o Fulano Tal paga em dia', agente: 'credito', palavras: ['fulano', 'tal', 'paga', 'dia'], pedido: ['paga', 'dia'] })
  assert.equal(await A.rotaAprendida(['beltrano', 'paga', 'dia']), null, 'a forte não pega outro nome')
  assert.equal((await A.rotaAprendida(['beltrano', 'souza', 'paga', 'dia'], { fraca: true })).agente, 'credito')
  assert.equal(await A.rotaAprendida(['paga', 'imposto'], { fraca: true }), null)
  fs.rmSync(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------------------------- pela rota da VAL
const SLG = '4318903'
const quadrado = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const MERC = { soja: [800, 3, 1.8, 0.5, 100, 2500, 120, 2600, 10, 12], milho: [200, 9, 7, 5, 0, 0, 0, 0, 0, 0], trigo: [250, 3, 2.5, 2, 0, 0, 0, 0, 0, 0] }
function montar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-aprende-val-'))
  const reg = (o, x, d = 0.02) => `${JSON.stringify({ mun: SLG, c: [x + d / 2, -28.45], b: [x, -28.46, x + d, -28.44], ...o })}\t${quadrado(x, -28.46, d)}`
  fs.writeFileSync(path.join(dir, 'imoveis-teste.ndjson.gz'), zlib.gzipSync([
    JSON.stringify({ v: 1, geradoEm: '2026-11-19', regiao: 'Teste', fontes: ['teste'], municipios: { [SLG]: 'São Luiz Gonzaga' }, mercado: { 'São Luiz Gonzaga': MERC }, contagem: { car: 2, sigef: 3 } }),
    reg({ id: 'CAR:A', f: 'CAR', car: 'RS-A', a: 600, ac: 500, mf: 30, st: 'Ativo' }, -54.96),
    reg({ id: 'CAR:B', f: 'CAR', car: 'RS-B', a: 60, ac: 50, mf: 3, st: 'Ativo' }, -54.86),
    reg({ id: 'SIGEF:1', f: 'SIGEF', nome: 'Fazenda Boa Vista - João da Costa Beber - Parcela 1', a: 300, lk: 'CAR:A', parcela: 'p1' }, -54.96, 0.01),
    reg({ id: 'SIGEF:2', f: 'SIGEF', nome: 'JOAO DA COSTA BEBER - Parte 2', a: 120, parcela: 'p2', mat: '17.622', cns: '09.961-4' }, -54.7, 0.01),
    reg({ id: 'SIGEF:3', f: 'SIGEF', nome: 'Fazenda São João', a: 80, parcela: 'p3' }, -54.6, 0.01)
  ].join('\n')))
  fs.writeFileSync(path.join(dir, 'armazens-rs.json'), JSON.stringify({ fonte: 'CONAB teste', campos: [], pontos: [
    [-28.45, -54.69, 30000, 'g', 'coop', 'COTRIJAL COOPERATIVA AGROPECUARIA E INDUSTRIAL', SLG],
    [-28.45, -54.95, 9000, 'c', 'priv', 'CEREALISTA OUTRA LTDA', SLG]] }))
  const dia = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'credito-imoveis.json.gz'), zlib.gzipSync(JSON.stringify({
    fonte: 'Banco Central, SICOR (teste)', anos: [2025, 2026], bancos: { B1: ['BCO DO BRASIL S.A.', 'Banco público'] },
    empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'] }, programas: { P0: 'Sem programa' },
    porCar: { RSA: [[dia(-200), dia(30), 'B1', 'E1', 'P0', 500000, 300, 'op1']] } })))
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'teste', ultimoLevantamento: 2025, ativoDesde: 2022, levantamentoAna: 2022, mapbiomas: { ano: 2025 }, safras: {},
    pivos: [[-54.955, -28.455, 80, SLG, 2025, 2025, anel(-54.955, -28.455), 'mb', '', 1]] })))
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

test('aprendizado pela VAL: ensina a pergunta, aprende conceito, lembra da visita e a semana usa os pesos', async () => {
  definirVerbetesDaEquipe([])
  const { dir, store } = montar(); await store.migrate()
  const cli = await store.insert('producers', { name: 'Cliente Longe', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.62 })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  const perguntar = async (pergunta, extra = {}) => {
    const res = await chamar(geo, 'POST', '/api/geo/ia', { pergunta, ...extra })
    const ev = res.partes.filter(p => p.startsWith('event:')).map(p => ({ tipo: p.match(/^event: (\w+)/)[1], dado: JSON.parse(p.match(/data: (.+)/)[1]) }))
    return ev.find(e => e.tipo === 'fim')?.dado || { erro: ev.find(e => e.tipo === 'erro')?.dado }
  }
  // não entendeu: fica anotado; a equipe ensina; a próxima vai para o agente
  const q = 'Como estamos em São Luiz Gonzaga?'
  const n1 = await perguntar(q)
  assert.equal(n1.aprender.naoEntendeu, true, n1.resposta); assert.equal(n1.agente, null); assert.match(n1.resposta, /Ensinar a VAL/)
  assert.equal((await chamar(geo, 'GET', '/api/geo/val/aprendizado')).body.lacunas[0].vezes, 1)
  // achou algo pelo nome, mas o pedido tem cara de pergunta: mostra o que achou e conta como não entendido
  const n0 = await perguntar('Fazenda Boa Vista hoje')
  assert.equal(n0.aprender.naoEntendeu, true, n0.resposta); assert.match(n0.resposta, /^Não entendi o pedido. Procurei/); assert.match(n0.resposta, /Fazenda Boa Vista/); assert.deepEqual(n0.arquivos, [])
  const nome = await perguntar('Fazenda Boa Vista')
  assert.equal(nome.aprender.naoEntendeu, false); assert.match(nome.resposta, /^Para “fazenda boa vista”/)
  assert.equal((await chamar(geo, 'POST', '/api/geo/val/ensinar', { pergunta: q, agente: 'mercado' })).status, 201)
  const n2 = await perguntar('como estamos em são luiz gonzaga')
  assert.equal(n2.agente?.id, 'mercado'); assert.equal(n2.aprender.aprendida.agente, 'mercado'); assert.match(n2.resposta, /porque a equipe ensinou que perguntas assim são dele/)
  // "não ajudou, era o de crédito"
  const ret = await chamar(geo, 'POST', '/api/geo/val/retorno', { pergunta: 'O João da Costa Beber paga em dia?', agente: '', util: false, comentario: 'queria o parecer', agenteCerto: 'credito' })
  assert.deepEqual(ret.body, { ok: true, ensinou: true, agenteCerto: 'credito' })
  const n3 = await perguntar('O João da Costa Beber paga em dia?')
  assert.equal(n3.agente?.id, 'credito', n3.resposta); assert.match(n3.resposta, /#### Parecer:/)
  const n4 = await perguntar('O Cliente Longe paga em dia?')   // outro nome, o mesmo pedido
  assert.equal(n4.agente?.id, 'credito', n4.resposta); assert.match(n4.resposta, /Agente de Crédito · Cliente Longe/)
  assert.equal((await chamar(geo, 'POST', '/api/geo/val/retorno', { pergunta: 'radar', util: true })).status, 201)

  // conceito ensinado no chat
  const ap = await perguntar('aprenda: FOB é o preço com o frete até o porto por conta do vendedor')
  assert.equal(ap.agente?.id, 'consultor'); assert.match(ap.resposta, /^Anotado/)
  const fob = await perguntar('o que é FOB?')
  assert.equal(fob.agente?.id, 'consultor'); assert.match(fob.resposta, /frete até o porto/); assert.match(fob.resposta, /ensinado pela equipe/)

  // visita: registro, memória e o ponto que funcionou sobe
  const v1 = await perguntar('Prepare a visita ao João da Costa Beber')
  assert.equal(v1.agente?.id, 'visita'); assert.match(v1.registro.alvo, /^p:/); assert.equal(v1.registro.tipoAlvo, 'prospect'); assert.ok(v1.registro.pontos.some(p => p.tema === 'credito'))
  assert.match(v1.resposta, /Registrar a visita/); assert.ok(!/#### Da última vez/.test(v1.resposta))
  const outro = v1.registro.pontos.find(p => p.tema !== 'credito' && p.tema !== 'eudr')
  const reg = await chamar(geo, 'POST', '/api/geo/val/visita', { ...v1.registro, resultado: 'positivo', sugeridos: v1.registro.pontos.map(p => p.tema), funcionaram: [outro.tema], nota: 'Gostou da proposta; ligar 55 99999-1234' })
  assert.equal(reg.status, 201); assert.equal(reg.body.noCadastro, false)
  const v2 = await perguntar('Prepare a visita ao João da Costa Beber')
  assert.match(v2.resposta, /#### Da última vez\n- \d\d\/\d\d\/\d{4} · visita · \*\*positivo\*\* · funcionou: /); assert.match(v2.resposta, /Gostou da proposta; ligar \[número removido\]/)
  assert.match(v2.resposta, /\(funcionou na última visita a ele\)/)
  const ordem1 = v1.registro.pontos.map(p => p.tema), ordem2 = v2.registro.pontos.map(p => p.tema)
  assert.ok(ordem2.indexOf(outro.tema) < ordem1.indexOf(outro.tema) || ordem1.indexOf(outro.tema) <= 1, `${ordem1} → ${ordem2}`)
  // visita a cliente do VAL entra no cadastro
  const rc = await chamar(geo, 'POST', '/api/geo/val/visita', { alvo: `v:${cli.id}`, nome: 'Cliente Longe', resultado: 'neutro', origem: 'semana', tipoAlvo: 'defender', chaves: ['c:contato'] })
  assert.equal(rc.body.noCadastro, true); assert.equal((await store.all('interactions')).filter(x => x.producerId === cli.id).length, 1)
  await assert.rejects(chamar(geo, 'POST', '/api/geo/val/visita', { alvo: 'p:x' }), /positivo, neutro ou negativo/)

  // semana: paradas para marcar e o bônus do perfil que deu resultado
  const w1 = await perguntar('Monte minha semana de visitas em São Luiz Gonzaga, 2 dias')
  assert.equal(w1.agente?.id, 'semana'); assert.ok(w1.paradas?.length >= 2); assert.match(w1.resposta, /Como foi a semana\?/)
  const pJoao = w1.paradas.find(p => p.tipoAlvo === 'conquistar'), pCli = w1.paradas.find(p => p.tipoAlvo === 'defender')
  assert.ok(pJoao.chaves.includes('r:pivo'), pJoao.chaves.join()); assert.equal(pCli.producerId, cli.id); assert.ok(pCli.chaves.every(k => k.startsWith('c:')))
  for (let i = 0; i < 3; i++) await chamar(geo, 'POST', '/api/geo/val/visita', { alvo: `p:outro-${i}`, nome: 'Outro', resultado: 'positivo', origem: 'semana', tipoAlvo: 'conquistar', chaves: ['r:pivo'] })
  for (let i = 0; i < 3; i++) await chamar(geo, 'POST', '/api/geo/val/visita', { alvo: `p:ruim-${i}`, nome: 'Ruim', resultado: 'negativo', origem: 'semana', tipoAlvo: 'conquistar', chaves: ['r:zzz'] })
  const w2 = await perguntar('Monte minha semana de visitas em São Luiz Gonzaga, 2 dias')
  assert.match(w2.resposta, /nota \d+ \(\+\d+ pelo que a equipe aprendeu\)/); assert.match(w2.resposta, /pivô ou irrigação deu resultado em/)

  // o painel e a planilha
  const pn = await perguntar('o que você aprendeu?')
  assert.match(pn.resposta, /O que a VAL aprendeu com a equipe/); assert.match(pn.resposta, /pivô ou irrigação: 3 de 3 visitas com resultado/)
  assert.ok(pn.painel.verbetes.some(v => v.titulo === 'FOB')); assert.equal(pn.arquivos[0].url, '/api/geo/val/arquivo?formato=xlsx&tipo=aprendizado')
  const xl = await chamar(geo, 'GET', '/api/geo/val/arquivo?formato=xlsx&tipo=aprendizado')
  assert.match(xl.headers['Content-Type'], /spreadsheetml/); assert.equal(Buffer.from(xl.raw).subarray(0, 2).toString(), 'PK')
  // apagar o conceito pela rota
  const idFob = pn.painel.verbetes.find(v => v.titulo === 'FOB').id
  assert.deepEqual((await chamar(geo, 'DELETE', `/api/geo/val/verbete?id=${idFob}`)).body, { ok: true })
  assert.ok(!/ensinado pela equipe/.test((await perguntar('o que é FOB?')).resposta))
  // nada de dado pessoal guardado
  assert.ok(!/99999/.test(JSON.stringify(await store.all('aprendizado'))))
  fs.rmSync(dir, { recursive: true, force: true })
})
