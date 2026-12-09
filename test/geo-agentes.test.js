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
import { ferramentas } from '../server/geo-ia.js'
import { buscarConhecimento, respostaConhecimento, glossario, CONHECIMENTO, TEMAS } from '../server/geo-conhecimento.js'
import { AGENTES, RE_CONCEITO, createAgentes, nomeDoAlvo, pontosDeConversa, parecerCredito, recomendacoesMercado, dividirEmDias, acaoSocioambiental } from '../server/geo-agentes.js'

const limpo = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.,/ -]+/g, ' ').replace(/\s+/g, ' ').trim()

test('base de conhecimento: acha o verbete certo, junta dois na "diferença", cai fora do que não sabe e lista por tema', () => {
  const casos = [['O que é CPR?', 'cpr'], ['o que é hipoteca de segundo grau', 'hipoteca'], ['como funciona o barter', 'barter'], ['o que é LTV', 'ltv'], ['o que é o CCIR', 'ccir'],
    ['quando se planta soja no RS?', 'calendario'], ['o que é o ZARC', 'zarc'], ['o que é a EUDR', 'eudr'], ['o que significa reserva legal', 'reserva-legal'], ['como faço para vincular áreas', 'geomap-vincular'],
    ['como faço para ler a matrícula', 'geomap-matricula'], ['o que é módulo fiscal', 'modulo-fiscal'], ['como funciona o modelo de gravidade', 'fatia-mercado'], ['quantas sacas tem uma tonelada', 'saca'],
    ['como exportar KMZ', 'geomap-exportar'], ['o que é penhor de safra', 'penhor-rural'], ['como funciona o embargo do ibama', 'embargo'], ['o que é o Pronamp', 'pronaf-pronamp']]
  for (const [q, id] of casos) assert.equal(buscarConhecimento(q)[0]?.e.id, id, q)
  const cpr = respostaConhecimento('Qual a diferença entre CPR física e financeira?')
  assert.deepEqual(cpr.ids, ['cpr']); assert.match(cpr.texto, /CPR \*\*física\*\*/); assert.match(cpr.texto, /Fonte: Lei 8\.929\/1994/)
  const dois = respostaConhecimento('qual a diferença entre hipoteca e alienação fiduciária')
  assert.deepEqual([...dois.ids].sort(), ['alienacao-fiduciaria', 'hipoteca']); assert.match(dois.texto, /Veja também/)
  assert.equal(respostaConhecimento('Costa Beber em Santo Ângelo'), null, 'nome de gente não é conceito')
  assert.equal(respostaConhecimento('quanto grão há a 30 km de Ijuí'), null)
  // todo verbete tem fonte, tema conhecido e "veja também" que existe
  const ids = new Set(CONHECIMENTO.map(e => e.id))
  for (const e of CONHECIMENTO) { assert.ok(e.fonte && TEMAS[e.tema] && e.texto.length > 60, e.id); for (const v of e.veja || []) assert.ok(ids.has(v), `${e.id} → ${v}`) }
  assert.equal(ids.size, CONHECIMENTO.length, 'ids únicos')
  const g = glossario(); for (const t of Object.values(TEMAS)) assert.ok(g.includes(t))
  // o pedido de conceito
  for (const q of ['o que é CPR', 'qual a diferença entre hipoteca e alienação', 'como funciona o ZARC', 'quantas sacas tem uma tonelada', 'quando se colhe o trigo']) assert.ok(RE_CONCEITO.test(limpo(q)), q)
  for (const q of ['quem tem custeio vencendo em Ijuí', 'garantias do Costa Beber', 'prepare a visita ao Fulano']) assert.ok(!RE_CONCEITO.test(limpo(q)), q)
})

test('agentes: a frase escolhe o agente certo e as consultas diretas continuam com a VAL', () => {
  const A = createAgentes({ consultas: {}, h: {} })
  const casos = [['Prepare a visita ao Costa Beber em Santo Ângelo', 'visita'], ['Vou visitar o João da Silva amanhã', 'visita'], ['briefing do Fulano de Tal', 'visita'], ['O que falar com o Pedro Schmidt?', 'visita'],
    ['Monte minha semana de visitas em São Luiz Gonzaga', 'semana'], ['plano da semana a 40 km da nossa unidade de Santo Ângelo', 'semana'], ['3 dias de campo em Ijuí', 'semana'],
    ['Posso vender a prazo para o Costa Beber?', 'credito'], ['Posso fazer barter com o Costa Beber?', 'credito'], ['O Costa Beber é bom pagador?', 'credito'], ['análise de crédito do produtor Fulano', 'credito'],
    ['Checagem EUDR da carteira', 'socioambiental'], ['Pendências socioambientais da carteira', 'socioambiental'], ['embargos em Cruz Alta', 'socioambiental'],
    ['Estratégia para ganhar mercado em Ijuí', 'mercado'], ['diagnóstico de Cruz Alta', 'mercado'], ['onde abrir uma unidade', 'mercado'], ['agente de crédito: Costa Beber', 'credito'], ['agente comercial Ijuí', 'semana'],
    ['roteiro de visitas com os 8 maiores a 30 km da Cotrijal em Não-Me-Toque', null], ['quem tem custeio de soja vencendo até junho em Ijuí', null], ['garantias do Costa Beber', null],
    ['radar de oportunidades em São Luiz Gonzaga', null], ['analise o concorrente Viera Agrocereais', null], ['carteira em risco', null], ['produtores num raio de 30 km da Cotrijal', null]]
  for (const [q, id] of casos) assert.equal(A.detectar(limpo(q)), id, q)
  assert.equal(AGENTES.length, 6); assert.ok(AGENTES.every(a => a.nome && a.papel && a.modelo && a.exemplo && a.icone))
  // o nome do produtor tirado da frase
  assert.equal(nomeDoAlvo('prepare a visita ao costa beber amanha', null, /\bprepar\w* a visita\b/), 'costa beber')
  assert.equal(nomeDoAlvo('posso vender a prazo para o joao da silva', null, /\b(?:posso vender|vender a prazo)\b/), 'joao da silva')
  assert.equal(nomeDoAlvo('o costa beber e bom pagador', null, /\b(?:e bom pagador)\b/), 'costa beber')
  const m = { chave: ' santo angelo ' }
  assert.equal(nomeDoAlvo('briefing do fulano de tal em santo angelo', m, /\bbriefing\b/), 'fulano de tal')
})

const HOJE = new Date('2026-12-09T12:00:00Z')
const fichaBase = (extra = {}) => ({
  id: 'v1', nome: 'Fulano', municipio: 'Ijuí', cliente: { id: 'v1' }, perto: { clientesVal: [], unidades: [], armazens: [] },
  numeros: { areas: 2, areaHa: 500, lavouraHa: 400, matriculas: 2, armazemT: 0, potencialT: { media: 1500, anoBom: 1900, soja: 1000, milho: 300, trigo: 200 } },
  eudr: { bloqueio: 0, conferir: 0, ok: 2, areaLivreHa: 500 }, socioambiental: { nivel: 'ok', motivos: [] }, credito: null, pivos: null, crm: { interacoes: 2, ultimaInteracao: '2026-11-20' },
  areas: [{ id: 'A', situacaoCar: 'Ativo' }, { id: 'B', situacaoCar: 'Ativo' }], ...extra
})

test('pontos de conversa: o que impede vem antes, depois o crédito vencendo, quem compra o grão e o contato', () => {
  const f = fichaBase({ eudr: { bloqueio: 1, conferir: 0, ok: 1 }, numeros: { ...fichaBase().numeros, armazemT: 3000 }, pivos: { n: 2, ha: 150, novos: 1 }, crm: { interacoes: 3, ultimaInteracao: '2026-07-01' },
    credito: { ativas: 2, valorAtivo: 800000, proximas: [{ vencimento: '2027-01-15', finalidade: 'Custeio', produto: 'SOJA', valor: 500000, banco: 'BB' }, { vencimento: '2027-09-01', finalidade: 'Investimento', produto: '', valor: 300000, banco: 'Sicredi' }] } })
  const p = pontosDeConversa({ ficha: f, mercado: [{ nome: 'Cotrijal', pct: 55 }, { nome: 'Outra', pct: 20 }], hoje: HOJE })
  assert.deepEqual(p.map(x => x.tema), ['eudr', 'credito', 'mercado', 'contato', 'armazem'])
  assert.match(p[1].texto, /custeio de soja de R\$ 500 mil vence em 15\/01\/2027 \(BB\)/); assert.match(p[2].texto, /Cotrijal \(~55%\)/); assert.match(p[3].texto, /há 161 dias/)
  // grão disputado, margem de garantia, cliente vizinho e áreas pelo nome
  const g = { totais: { matriculas: 2, margem: 400000, margemSeBaixar: 500000, inapta: 0 } }
  const q = pontosDeConversa({ ficha: fichaBase({ cliente: null, crm: null, areasPelaBase: true, perto: { clientesVal: [{ nome: 'Beltrano', km: 4.2 }] } }), mercado: [{ nome: 'A', pct: 30 }, { nome: 'B', pct: 25 }], garantias: g, hoje: HOJE })
  assert.deepEqual(q.map(x => x.tema), ['mercado', 'garantia', 'referencia', 'cadastro', 'volume'])
  assert.match(q[0].texto, /Grão disputado/); assert.match(q[1].texto, /margem livre de ~R\$ 400 mil.*R\$ 100 mil se der baixa/)
})

test('parecer de crédito: embargo impede, sinais pedem cautela, margem livre vira garantia e sem matrícula fica a triagem', () => {
  const emb = parecerCredito({ ficha: fichaBase({ socioambiental: { nivel: 'critico', motivos: [{ nivel: 'critico', texto: 'Embargo do IBAMA ativo na lista de 07/12', imovel: 'Fazenda X' }] } }), hoje: HOJE })
  assert.equal(emb.nivel, 'nao'); assert.match(emb.modalidade, /Só à vista/); assert.equal(emb.sinais[0].nivel, 'bloqueio')
  const levantado = parecerCredito({ ficha: fichaBase({ socioambiental: { nivel: 'critico', motivos: [{ nivel: 'critico', texto: 'Embargo fora da lista ativa do IBAMA', imovel: 'X' }] } }), hoje: HOJE })
  assert.equal(levantado.nivel, 'cautela', 'embargo fora da lista não impede, pede cautela')
  const g = { totais: { matriculas: 1, margem: 300000, inapta: 0 }, itens: [{ matricula: '6919', garantia: { veredito: 'apta', rotulo: 'Apta', margem: 300000, proximoGrau: 2, pontos: [] } }] }
  const ok = parecerCredito({ ficha: fichaBase(), garantias: g, hoje: HOJE })
  assert.equal(ok.nivel, 'garantia'); assert.equal(ok.limiteGarantia, 300000); assert.match(ok.modalidade, /hipoteca de 2º grau.*matrícula 6919.*R\$ 300 mil/)
  const car = parecerCredito({ ficha: fichaBase({ areas: [{ id: 'A', situacaoCar: 'Suspenso' }] }), garantias: g, hoje: HOJE })
  assert.equal(car.nivel, 'cautela'); assert.ok(car.sinais.some(s => s.tema === 'car'))
  const bancos = parecerCredito({ ficha: fichaBase({ credito: { ativas: 5, valorAtivo: 2e6, vencimentoFinal: '2028-01-01', bancosAtivos: ['A', 'B', 'C', 'D'], proximas: [{ vencimento: '2027-02-01', valor: 600000 }] } }), hoje: HOJE })
  assert.equal(bancos.nivel, 'cautela'); assert.ok(bancos.sinais.some(s => s.tema === 'alavancagem')); assert.ok(bancos.sinais.some(s => /R\$ 600 mil vencem nos próximos 120 dias/.test(s.texto)))
  const tri = parecerCredito({ ficha: fichaBase(), hoje: HOJE })
  assert.equal(tri.nivel, 'triagem'); assert.ok(tri.sinais.some(s => s.nivel === 'falta' && /Sem matrícula lida/.test(s.texto)))
  const todasInaptas = parecerCredito({ ficha: fichaBase(), garantias: { totais: { matriculas: 1, margem: 0, inapta: 1 }, itens: [{ matricula: '1', garantia: { veredito: 'inapta', pontos: [{ nivel: 'bloqueio', texto: 'Penhora' }] } }] }, hoje: HOJE })
  assert.equal(todasInaptas.nivel, 'cautela')
  assert.match(acaoSocioambiental('Embargo do IBAMA ativo'), /termo de desembargo/); assert.match(acaoSocioambiental('PRODES: supressão de 5 ha em 2022'), /autorização de supressão/)
})

test('mercado: recomendações pelo diagnóstico; semana: as paradas divididas em dias por região', () => {
  const rec = recomendacoesMercado({ mercado: { concentracao: 'baixa', top3Pct: 40, empresas: [{ nome: 'A', pct: 20 }], totalT: 100000 }, armazens: { capacidadeT: 50000 },
    pivos: { total: { novos: 3, haNovos: 250, pivos: 20, ha: 1500 } }, credito: { total: { valor: 5e6, produtores: 12 }, ate: '2027-04-08' }, radar: { total: { candidatos: 30, potencialT: 40000 } } })
  assert.equal(rec.length, 5); assert.match(rec[0], /disputado/); assert.match(rec[1], /Falta armazém.*50%/); assert.match(rec[2], /3 pivôs novos/); assert.match(rec[3], /R\$ 5 mi.*08\/04\/2027/); assert.match(rec[4], /monte minha semana/)
  const dom = recomendacoesMercado({ mercado: { concentracao: 'alta', empresas: [{ nome: 'Grande', pct: 60 }], totalT: 1000 }, armazens: { capacidadeT: 2000 } })
  assert.match(dom[0], /Grande pega ~60%/); assert.match(dom[1], /Sobra armazém/)
  // 8 paradas em 4 quadrantes → 4 dias, cada um num quadrante
  const p = [[1, 1], [1.1, 0.9], [-1, 1], [-0.9, 1.1], [-1, -1], [-1.1, -0.9], [1, -1], [0.9, -1.1]].map((ponto, i) => ({ id: i, ponto }))
  const d = dividirEmDias([0, 0], p, 4)
  assert.equal(d.length, 4); assert.deepEqual(d.map(g => g.length), [2, 2, 2, 2])
  for (const g of d) assert.ok(g.every(x => Math.sign(x.ponto[0]) === Math.sign(g[0].ponto[0]) && Math.sign(x.ponto[1]) === Math.sign(g[0].ponto[1])), 'mesmo quadrante')
  assert.equal(dividirEmDias([0, 0], p, 1).length, 1); assert.equal(dividirEmDias([0, 0], p.slice(0, 3), 5).length, 3); assert.deepEqual(dividirEmDias([0, 0], [], 3), [])
  assert.deepEqual(dividirEmDias([0, 0], p, 3).map(g => g.length), [3, 3, 2])
})

// ---------------------------------------------------------------------------------------------- pela rota da VAL
const SLG = '4318903'
const quadrado = (x, y, d) => JSON.stringify({ type: 'Polygon', coordinates: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] })
const MERC = { soja: [800, 3, 1.8, 0.5, 100, 2500, 120, 2600, 10, 12], milho: [200, 9, 7, 5, 0, 0, 0, 0, 0, 0], trigo: [250, 3, 2.5, 2, 0, 0, 0, 0, 0, 0] }
function montar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-agentes-'))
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
    fonte: 'Banco Central, SICOR (teste)', anos: [2025, 2026], bancos: { B1: ['BCO DO BRASIL S.A.', 'Banco público'], B2: ['COOP SICREDI', 'Cooperativa'] },
    empreendimentos: { E1: ['Custeio', 'Agrícola', 'Lavoura', 'SOJA'], E2: ['Investimento', 'Agrícola', 'Máquinas', 'MÁQUINAS E IMPLEMENTOS'] }, programas: { P0: 'Sem programa' },
    porCar: { RSA: [[dia(-200), dia(30), 'B1', 'E1', 'P0', 500000, 300, 'op1'], [dia(-100), dia(400), 'B2', 'E2', 'P0', 300000, 0, 'op2']] } })))
  const anel = (x, y) => [x - 0.003, y - 0.003, x + 0.003, y - 0.003, x + 0.003, y + 0.003, x - 0.003, y + 0.003, x - 0.003, y - 0.003]
  fs.writeFileSync(path.join(dir, 'pivos-rs.json.gz'), zlib.gzipSync(JSON.stringify({ fonte: 'teste', ultimoLevantamento: 2025, ativoDesde: 2022, levantamentoAna: 2022, mapbiomas: { ano: 2025 }, safras: {},
    pivos: [[-54.955, -28.455, 80, SLG, 2025, 2025, anel(-54.955, -28.455), 'mb', '', 1]] })))
  return { dir, store: createStore({ dataDir: path.join(dir, 'dados') }), dia }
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

test('agentes pela VAL: visita, crédito, socioambiental, mercado, semana e consultor, com o PDF da resposta', async () => {
  const { dir, store, dia } = montar(); await store.migrate()
  await store.insert('producers', { name: 'Cliente Longe', municipality: 'São Luiz Gonzaga', lat: -28.45, lng: -54.62 })
  const geo = createGeoIntel({ dataDir: dir, store, domainError })
  await chamar(geo, 'POST', '/api/geo/unidades', { nome: 'Unidade Central', tipo: 'val', lat: -28.45, lng: -54.75 })
  const st = (await chamar(geo, 'GET', '/api/geo/ia')).body
  assert.equal(st.motor, 'local'); assert.deepEqual(st.agentes.map(a => a.id), ['visita', 'semana', 'credito', 'socioambiental', 'mercado', 'consultor'])
  const perguntar = async (pergunta, extra = {}) => {
    const res = await chamar(geo, 'POST', '/api/geo/ia', { pergunta, ...extra })
    const ev = res.partes.filter(p => p.startsWith('event:')).map(p => ({ tipo: p.match(/^event: (\w+)/)[1], dado: JSON.parse(p.match(/data: (.+)/)[1]) }))
    return ev.find(e => e.tipo === 'fim')?.dado || { erro: ev.find(e => e.tipo === 'erro')?.dado }
  }
  // a ficha agora traz os próximos vencimentos e os pivôs das áreas
  const base = (await chamar(geo, 'GET', `/api/geo/produtores-base?municipio=${SLG}`)).body.itens, joao = base.find(p => /Costa Beber/.test(p.nome))
  const f = (await chamar(geo, 'GET', `/api/geo/ficha-produtor?p=${encodeURIComponent(joao.id)}`)).body
  assert.deepEqual(f.credito.proximas.map(o => [o.vencimento, o.produto, o.banco]), [[dia(30), 'SOJA', 'BCO DO BRASIL S.A.'], [dia(400), 'MÁQUINAS E IMPLEMENTOS', 'COOP SICREDI']])
  assert.deepEqual(f.credito.bancosAtivos, ['BCO DO BRASIL S.A.', 'COOP SICREDI']); assert.deepEqual(f.pivos, { n: 1, ha: 80, novos: 1 })

  const v = await perguntar('Prepare a visita ao João da Costa Beber')
  assert.equal(v.agente?.id, 'visita', v.resposta); assert.equal(v.agente.nome, 'Agente de Visita')
  assert.match(v.resposta, /\*\*Agente de Visita · João da Costa Beber\*\*/); assert.match(v.resposta, /#### Quem compra o grão perto dele/); assert.match(v.resposta, /Cotrijal/)
  assert.match(v.resposta, /#### Pontos de conversa/); assert.match(v.resposta, /custeio de soja de R\$ 500 mil vence em/); assert.match(v.resposta, /pivô novo/)
  assert.match(v.resposta, /nossa unidade mais perto: Unidade Central/); assert.ok(v.mapa.p.includes(joao.id))
  assert.match(v.arquivos[0].url, /tipo=briefing&q=Prepare/); assert.ok(v.arquivos.some(a => /tipo=ficha/.test(a.url)))
  assert.equal(JSON.stringify(v).match(/cpf|telefone|e-?mail/i), null, 'sem dado pessoal')

  const c = await perguntar('Posso fazer barter com o João da Costa Beber?')
  assert.equal(c.agente?.id, 'credito'); assert.match(c.resposta, /#### Parecer: Favorável na triagem/); assert.match(c.resposta, /Sem matrícula lida/); assert.match(c.resposta, /R\$ 800 mil de crédito rural em aberto/)
  assert.match(c.resposta, /vence .*custeio de soja · R\$ 500 mil · BCO DO BRASIL/)

  const s = await perguntar('Checagem EUDR da carteira')
  assert.equal(s.agente?.id, 'socioambiental'); assert.match(s.resposta, /carteira do VAL/); assert.match(s.resposta, /Sem área vinculada/); assert.ok(s.arquivos.some(a => a.url === '/relatorio.html?carteira'))
  const sp = await perguntar('EUDR do João da Costa Beber')
  assert.equal(sp.agente?.id, 'socioambiental'); assert.match(sp.resposta, /Agente Socioambiental · João da Costa Beber/); assert.match(sp.arquivos[0].url, /relatorio\.html\?eudr=areas&ids=/)
  const sm = await perguntar('embargos em São Luiz Gonzaga')
  assert.equal(sm.agente?.id, 'socioambiental'); assert.match(sm.resposta, /Agente Socioambiental · São Luiz Gonzaga/)

  const m = await perguntar('Estratégia para ganhar mercado em São Luiz Gonzaga')
  assert.equal(m.agente?.id, 'mercado'); assert.match(m.resposta, /#### Diagnóstico/); assert.match(m.resposta, /\*\*Quem compra:\*\* Cerealista Outra Ltda 66,9% · Cotrijal/); assert.match(m.resposta, /#### Recomendações/)
  assert.match(m.resposta, /Sobra armazém/); assert.match(m.resposta, /pivô novo desde 2022/); assert.ok(m.mapa.p.includes(joao.id))
  assert.ok(m.arquivos.some(a => /tipo=mercado/.test(a.url)))

  const w = await perguntar('Monte minha semana de visitas em São Luiz Gonzaga, 2 dias')
  assert.equal(w.agente?.id, 'semana'); assert.match(w.resposta, /Agente Comercial · semana em São Luiz Gonzaga/)
  assert.match(w.resposta, /#### Dia 1 /); assert.ok(!/#### Dia 2/.test(w.resposta), 'duas visitas cabem num dia'); assert.ok(!/~0 t em jogo/.test(w.resposta)); assert.match(w.resposta, /Cliente Longe/); assert.ok(w.arquivos.some(a => a.rotulo === 'Dia 1 (roteiro)' && /tipo=roteiro/.test(a.url) && /ids=(v|p)%3A/.test(a.url)), w.arquivos.map(a => a.url).join(' | '))
  assert.ok(w.mapa.rota?.pontos?.length >= 2); assert.ok(w.navegacao.every(n => /^Dia \d/.test(n.rotulo) && /^https:\/\/www\.google\.com\/maps\//.test(n.url)))

  const k = await perguntar('O que é CPR?')
  assert.equal(k.agente?.id, 'consultor'); assert.match(k.resposta, /Lei 8\.929\/1994/)
  const k2 = await perguntar('LTV')   // não é nome de ninguém: cai no conhecimento
  assert.equal(k2.agente?.id, 'consultor'); assert.match(k2.resposta, /margem livre/)
  const k3 = await perguntar('barter', { agente: 'consultor' })   // agente escolhido na tela
  assert.equal(k3.agente?.id, 'consultor'); assert.match(k3.resposta, /Barter \(troca de insumo por grão\)/)
  const gl = await perguntar('glossário')
  assert.match(gl.resposta, /O que a VAL explica/)
  const aj = await perguntar('ajuda')
  assert.match(aj.resposta, /\*\*Agente de Visita\*\*/)
  // as consultas diretas continuam sem agente
  const r = await perguntar('Radar de oportunidades em São Luiz Gonzaga')
  assert.equal(r.agente, null); assert.match(r.resposta, /Radar de oportunidades/)

  // a resposta em PDF: roda de novo e sai a página, sem as marcações do mapa e só com links seguros
  const pdf = await chamar(geo, 'GET', `/api/geo/val/arquivo?formato=pdf&tipo=briefing&q=${encodeURIComponent('Prepare a visita ao João da Costa Beber')}`)
  assert.match(pdf.headers['Content-Type'], /text\/html/); assert.match(pdf.raw, /<h1>Agente de Visita<\/h1>/); assert.match(pdf.raw, /<h2>Pontos de conversa<\/h2>/)
  assert.ok(!pdf.raw.includes('[[')); assert.ok(!/href="(?!\/api\/geo\/|\/relatorio\.html|https:\/\/www\.google\.com\/maps\/)/.test(pdf.raw))
  await assert.rejects(chamar(geo, 'GET', '/api/geo/val/arquivo?formato=pdf&tipo=briefing'), /Falta a pergunta/)
})

test('IA do Claude: as ferramentas dos agentes e da base de conhecimento', () => {
  const F = ferramentas({ metricas: ['x'], grupos: { a: 'b' } })
  const ag = F.find(f => f.name === 'rodar_agente'), kb = F.find(f => f.name === 'consultar_conhecimento')
  assert.deepEqual(ag.input_schema.properties.agente.enum, ['visita', 'semana', 'credito', 'socioambiental', 'mercado']); assert.deepEqual(ag.input_schema.required, ['agente', 'pedido'])
  assert.deepEqual(kb.input_schema.required, ['pergunta'])
})
