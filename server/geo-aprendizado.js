// Aprendizado da VAL: a VAL e os agentes melhoram com o uso da equipe, sem modelo de linguagem e sem caixa-preta.
// Tudo fica na coleção "aprendizado" (PostgreSQL no Railway, .data/mapa.json no local), sem dado pessoal (o texto
// livre passa por limparTexto: sai CPF, CNPJ, RG, telefone e e-mail). Tipos de registro:
//   retorno  "ajudou / não ajudou" de cada resposta, com o que faltou
//   lacuna   pergunta que a VAL não entendeu, agrupada pelo molde (as palavras sem município e sem números)
//   ensino   "essa pergunta é do Agente X": a próxima pergunta parecida vai direto para o agente certo
//   verbete  conceito ensinado pela equipe; entra na base de conhecimento do Agente Consultor
//   visita   como foi a visita (positivo, neutro, negativo), os pontos de conversa que funcionaram e os motivos pelos
//            quais o produtor entrou na semana; a visita a cliente do VAL também vira interação no cadastro
// Pesos aprendidos (só com MIN_CASOS ou mais e suavizados, para não exagerar com pouco dado):
//   pontos de conversa  o Agente de Visita sobe o assunto que costuma funcionar e desce o que não funciona
//   motivos da semana   o Agente Comercial dá um bônus (até ±10 na nota) ao perfil de produtor que costuma dar resultado
import { normalizeInteraction, domainError } from './rules.js'

export const MIN_CASOS = 3
const PRIOR = 4   // peso da média geral na suavização: com 4 casos, metade vem da média
export const RESULTADOS = { positivo: 'positivo', neutro: 'neutro', negativo: 'negativo' }
const OUTCOME = { positivo: 'positive', neutro: 'neutral', negativo: 'negative' }
export const ROTULO_TEMA = {
  eudr: 'EUDR antes da compra', credito: 'crédito vencendo', mercado: 'quem compra o grão', garantia: 'garantia e margem', armazem: 'armazém próprio',
  pivo: 'pivô e irrigação', contato: 'retomar o contato', referencia: 'cliente vizinho como referência', cadastro: 'confirmar as áreas', volume: 'volume a vender'
}
// motivos da semana: r: oportunidade do radar, c: cliente da carteira em risco
export const ROTULO_MOTIVO = {
  'r:potencial': 'potencial grande', 'r:credito': 'crédito vencendo', 'r:pivo': 'pivô ou irrigação', 'r:disputa': 'grão disputado', 'r:distancia': 'perto da unidade',
  'c:concorrencia': 'concorrente forte perto', 'c:contato': 'muito tempo sem contato', 'c:intencao': 'sem intenção de venda', 'c:credito': 'crédito vencendo', 'c:distancia': 'concorrente mais perto que nós'
}
const rotuloMotivo = k => ROTULO_MOTIVO[k] || k.replace(/^[rc]:/, '')

const semAcento = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const normal = s => semAcento(s).replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d })
const pct = v => `${fmt(v * 100)}%`
const pl = (n, um, varios) => `${fmt(n)} ${n === 1 ? um : varios}`
const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')

// sem dado pessoal: e-mail e sequência de 8 dígitos ou mais (CPF, CNPJ, RG, telefone); datas ficam
export function limparTexto(s, max = 500) {
  const datas = []
  return String(s ?? '')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail removido]')
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, d => { datas.push(d); return `{{d${datas.length - 1}}}` })
    .replace(/\+?\(?\d[\d.\-/() ]{6,}\d/g, m => (m.replace(/\D/g, '').length < 8 ? m : '[número removido]'))
    .replace(/\{\{d(\d+)\}\}/g, (_, i) => datas[Number(i)])
    .replace(/\s+/g, ' ').trim().slice(0, max)
}

// palavras que não decidem o pedido (artigos, preposições, cortesia)
const VAZIAS = new Set(('o a os as um uma uns umas de do da dos das e em no na nos nas que para pra pro por com sem se me te nos ao aos a ' +
  'eu voce vc val por favor favor obrigado obrigada agora hoje isso isto esse essa este esta aqui ai la ja tambem so ' +
  'mim meu minha meus minhas nosso nossa nossos nossas seu sua').split(' '))
// o molde de uma pergunta: as palavras que contam, sem os municípios citados e com os números como "#"
export function palavrasDoMolde(texto, { municipios = [] } = {}) {
  let s = ` ${normal(texto)} `
  for (const m of municipios) { const k = normal(m); if (k) s = s.split(` ${k} `).join(' ') }
  return [...new Set(s.trim().split(' ').filter(w => w && !VAZIAS.has(w)).map(w => (/^\d/.test(w) ? '#' : w)))]
}
export function parecido(a = [], b = []) {
  const A = new Set(a), B = new Set(b)
  let comuns = 0; for (const w of A) if (B.has(w)) comuns++
  return { comuns, jaccard: comuns / ((A.size + B.size - comuns) || 1) }
}
// a pergunta bate com um molde ensinado: o mesmo molde, ou quase o mesmo com 2 palavras em comum ou mais
const casaMolde = (p, q) => { if (!p.length || !q.length) return 0; if (p.join(' ') === q.join(' ')) return 1; const s = parecido(p, q); return s.comuns >= 2 && s.jaccard >= 0.75 ? s.jaccard : 0 }

export const suavizar = (sucessos, n, base) => (sucessos + PRIOR * base) / (n + PRIOR)

// pesos a partir das visitas registradas
//   pontos: entre as visitas em que a pessoa marcou o que funcionou, quantas vezes cada assunto sugerido funcionou
//   motivos: o resultado das visitas (positivo 1, neutro 0,5, negativo 0) de cada motivo pelo qual o produtor entrou
export function pesosAprendidos(visitas = []) {
  const P = {}, M = {}
  let pn = 0, pp = 0, mn = 0, mp = 0
  for (const v of visitas) {
    if (v.marcouPontos && v.sugeridos?.length) for (const tema of new Set(v.sugeridos)) { const x = P[tema] ||= { n: 0, ok: 0 }; x.n++; pn++; if ((v.funcionaram || []).includes(tema)) { x.ok++; pp++ } }
    const nota = v.resultado === 'positivo' ? 1 : v.resultado === 'neutro' ? 0.5 : 0
    if (v.chaves?.length) { mn++; mp += nota; for (const k of new Set(v.chaves)) { const x = M[k] ||= { n: 0, ok: 0 }; x.n++; x.ok += nota } }
  }
  const fechar = (O, base) => Object.fromEntries(Object.entries(O).map(([k, x]) => [k, { n: x.n, ok: x.ok, taxa: x.ok / x.n, ajuste: x.n >= MIN_CASOS ? Math.round((suavizar(x.ok, x.n, base) - base) * 1000) / 1000 : 0 }]))
  const basePontos = pn ? pp / pn : 0, baseMotivos = mn ? mp / mn : 0
  return { pontos: fechar(P, basePontos), motivos: fechar(M, baseMotivos), basePontos, baseMotivos, visitas: visitas.length }
}

// pontos de conversa com o peso aprendido (a EUDR não se mexe: vem antes de qualquer compra) e o que funcionou na
// última visita a este produtor
export function aplicarPesosPontos(pontos, pesos, { ultimaVisita = null } = {}) {
  const deuCerto = new Set(ultimaVisita?.funcionaram || [])
  return pontos.map(p => {
    if (p.tema === 'eudr') return p
    let prioridade = p.prioridade, aprendido = null
    const w = pesos?.pontos?.[p.tema]
    if (w && w.n >= MIN_CASOS && w.ajuste) { prioridade -= w.ajuste * 8; aprendido = { n: w.n, ok: w.ok, ajuste: w.ajuste } }
    if (deuCerto.has(p.tema)) prioridade -= 1.5
    prioridade = Math.max(1.5, prioridade)   // nada passa a EUDR (prioridade 1)
    return { ...p, prioridade,...(aprendido ? { aprendido } : {}), ...(deuCerto.has(p.tema) ? { funcionouAntes: true } : {}) }
  }).sort((a, b) => a.prioridade - b.prioridade)
}

// bônus na nota de uma oportunidade pelos motivos que costumam dar resultado (±10 no máximo)
export function bonusAprendido(chaves = [], pesos = null, { teto = 10 } = {}) {
  let b = 0, forte = null
  for (const k of chaves) {
    const w = pesos?.motivos?.[k]; if (!w || w.n < MIN_CASOS || !w.ajuste) continue
    const v = w.ajuste * 40; b += v
    if (!forte || Math.abs(v) > Math.abs(forte.v)) forte = { chave: k, rotulo: rotuloMotivo(k), v, n: w.n, ok: w.ok }
  }
  const bonus = Math.max(-teto, Math.min(teto, Math.round(b)))
  return { bonus, motivo: bonus ? forte : null }
}

// o que melhorar no sistema, a partir do que a equipe marcou (lista para quem cuida do Geomap)
export function sugestoesDeMelhoria({ retornos = [], lacunas = [], pesos = null, nomeAgente = {} }) {
  const out = []
  const abertas = lacunas.filter(l => !l.resolvida).sort((a, b) => (b.vezes || 1) - (a.vezes || 1))
  for (const l of abertas.slice(0, 3)) if ((l.vezes || 1) >= 2) out.push(`A VAL não entendeu “${l.exemplos?.[0] || l.molde}” ${fmt(l.vezes)} vezes: ensine o agente certo na próxima vez que aparecer, ou peça a quem cuida do Geomap uma consulta nova para isso.`)
  const porAgente = {}
  for (const r of retornos) { const k = r.agente || 'consulta'; const x = porAgente[k] ||= { n: 0, nao: 0, faltou: [] }; x.n++; if (!r.util) { x.nao++; if (r.comentario) x.faltou.push(r.comentario) } }
  for (const [k, x] of Object.entries(porAgente)) if (x.n >= 3 && x.nao / x.n >= 0.4) out.push(`${nomeAgente[k] || 'Consultas diretas'}: ${fmt(x.nao)} de ${fmt(x.n)} respostas não ajudaram${x.faltou.length ? `; o que faltou: ${x.faltou.slice(-3).map(c => `“${c.slice(0, 90)}”`).join(', ')}` : ''}.`)
  for (const [tema, w] of Object.entries(pesos?.pontos || {})) if (w.n >= MIN_CASOS && w.ajuste <= -0.12) out.push(`Ponto de conversa “${ROTULO_TEMA[tema] || tema}” funcionou em só ${fmt(w.ok)} de ${fmt(w.n)} visitas: a VAL já baixou a prioridade; vale revisar o texto desse ponto.`)
  for (const [k, w] of Object.entries(pesos?.motivos || {})) if (w.n >= MIN_CASOS && w.ajuste >= 0.12) out.push(`Produtores com “${rotuloMotivo(k)}” deram resultado em ${pct(w.taxa)} das visitas: a VAL já dá bônus na semana; vale subir esse peso no radar para todos.`)
  return out
}

// ---------------------------------------------------------------------------------------------- memória
export function createAprendizado({ store, agentesValidos = [], hoje = () => new Date(), aoMudarVerbetes = () => {} }) {
  const validos = new Set(agentesValidos)
  let cache = null, pesosCache = null
  const agora = () => new Date(hoje()).toISOString()
  async function preparar() {
    if (cache) return cache
    cache = await store.all('aprendizado')
    pesosCache = null
    aoMudarVerbetes(cache.filter(x => x.tipo === 'verbete'))
    return cache
  }
  const doTipo = async tipo => (await preparar()).filter(x => x.tipo === tipo)
  const mudou = () => { cache = null; pesosCache = null }
  async function inserir(d) { const x = await store.insert('aprendizado', d); mudou(); await preparar(); return x }
  async function atualizar(x, d) { const { id, createdAt, updatedAt, ...resto } = x; const y = await store.update('aprendizado', id, { ...resto, ...d }); mudou(); await preparar(); return y }
  const erro = (msg, status = 422) => domainError(msg, status)

  // pergunta não entendida: uma linha por molde, com quantas vezes e até 3 exemplos
  async function registrarLacuna(pergunta, palavras) {
    const molde = palavras.join(' '); if (!molde) return null
    const ja = (await doTipo('lacuna')).find(l => l.molde === molde && !l.resolvida)
    const ex = limparTexto(pergunta, 200)
    if (ja) return atualizar(ja, { vezes: (ja.vezes || 1) + 1, ultima: agora(), exemplos: [...new Set([ex, ...(ja.exemplos || [])])].slice(0, 3) })
    return inserir({ tipo: 'lacuna', molde, palavras, vezes: 1, exemplos: [ex], ultima: agora(), resolvida: false })
  }

  // "essa pergunta é do Agente X"
  // pedido: as palavras do pedido sem o nome do produtor ("paga dia" em "o Fulano paga em dia?"), para valer com outro nome
  async function ensinar({ pergunta, agente, palavras, pedido = [] }) {
    if (!validos.has(agente)) throw erro('Escolha um dos agentes da VAL.')
    if (!palavras?.length) throw erro('A pergunta não tem palavras que a VAL possa guardar.')
    const molde = palavras.join(' '), ex = limparTexto(pergunta, 200), ped = pedido.length >= 2 && pedido.length < palavras.length ? pedido : []
    const ja = (await doTipo('ensino')).find(e => e.molde === molde)
    const r = ja ? await atualizar(ja, { agente, pedido: ped, vezes: (ja.vezes || 1) + 1, exemplo: ex, ultima: agora() }) : await inserir({ tipo: 'ensino', molde, palavras, pedido: ped, agente, exemplo: ex, vezes: 1, ultima: agora() })
    for (const l of (await doTipo('lacuna')).filter(l => !l.resolvida && casaMolde(l.palavras || [], palavras))) await atualizar(l, { resolvida: true, agente })
    return r
  }
  // forte: o mesmo molde (ou quase); fraca (só quando a VAL não teria outro caminho): todas as palavras do pedido
  // ensinado estão na pergunta, e o resto cabe num nome
  async function rotaAprendida(palavras, { fraca = false } = {}) {
    if (!palavras?.length) return null
    let melhor = null
    for (const e of await doTipo('ensino')) {
      let s = casaMolde(e.palavras || [], palavras)
      if (!s && fraca && e.pedido?.length >= 2 && e.pedido.every(w => palavras.includes(w)) && palavras.length - e.pedido.length <= 5) s = 0.5
      if (s && (!melhor || s > melhor.s)) melhor = { s, e }
    }
    return melhor && validos.has(melhor.e.agente) ? { agente: melhor.e.agente, exemplo: melhor.e.exemplo, vezes: melhor.e.vezes || 1 } : null
  }

  async function registrarRetorno({ pergunta, agente = '', util, comentario = '', agenteCerto = '', palavras = [], pedido = [] }) {
    if (typeof util !== 'boolean') throw erro('Diga se a resposta ajudou (util: true ou false).')
    const p = limparTexto(pergunta, 300); if (!p) throw erro('Falta a pergunta.')
    const r = await inserir({ tipo: 'retorno', pergunta: p, molde: palavras.join(' '), agente: validos.has(agente) ? agente : '', util, comentario: limparTexto(comentario, 500),
      agenteCerto: validos.has(agenteCerto) && agenteCerto !== agente ? agenteCerto : '', data: agora() })
    const ensino = r.agenteCerto ? await ensinar({ pergunta, agente: r.agenteCerto, palavras, pedido }) : null
    return { ok: true, ensinou: Boolean(ensino), agenteCerto: r.agenteCerto }
  }

  // conceitos da equipe (base de conhecimento)
  async function adicionarVerbete({ titulo, termos = [], texto, fonte = '' }) {
    const t = limparTexto(titulo, 80), x = limparTexto(texto, 1500)
    if (t.length < 2) throw erro('Diga o termo (ex.: FOB).')
    if (x.length < 10) throw erro('Escreva a explicação (pelo menos uma frase).')
    const ts = [...new Set([t, ...(Array.isArray(termos) ? termos : String(termos).split(/[,;]/))].map(s => normal(limparTexto(s, 60))).filter(s => s.length >= 2))].slice(0, 8)
    const ja = (await doTipo('verbete')).find(v => normal(v.titulo) === normal(t))
    const d = { titulo: t.replace(/^./, c => c.toUpperCase()), termos: ts, texto: x, fonte: limparTexto(fonte, 120) || 'Equipe', data: agora() }
    return ja ? atualizar(ja, d) : inserir({ tipo: 'verbete', ...d })
  }
  async function removerVerbete(id) {
    const v = (await doTipo('verbete')).find(x => x.id === String(id))
    if (!v) throw erro('Conceito não encontrado.', 404)
    await store.remove('aprendizado', v.id); mudou(); await preparar()
    return { ok: true }
  }

  // como foi a visita: aprendizado + interação no cadastro do cliente do VAL
  async function registrarVisita({ alvo = '', nome = '', municipio = '', resultado, funcionaram = [], sugeridos = [], chaves = [], origem = 'visita', tipoAlvo = '', producerId = '', nota = '' }) {
    if (!RESULTADOS[resultado]) throw erro('Diga como foi: positivo, neutro ou negativo.')
    if (!/^[pvi]:.{1,80}$/.test(String(alvo))) throw erro('Falta o produtor da visita.')
    const lista = (l, max) => (Array.isArray(l) ? l : []).map(x => String(x).slice(0, 40)).filter(Boolean).slice(0, max)
    const sug = lista(sugeridos, 8).filter(x => ROTULO_TEMA[x]), fun = lista(funcionaram, 8).filter(x => sug.includes(x))
    const reg = { tipo: 'visita', alvo: String(alvo), nome: limparTexto(nome, 120), municipio: limparTexto(municipio, 60), resultado, sugeridos: sug, funcionaram: fun, marcouPontos: sug.length > 0,
      chaves: lista(chaves, 8).filter(k => /^[rc]:[a-z]+$/.test(k)), origem: origem === 'semana' ? 'semana' : 'visita', tipoAlvo: ['defender', 'conquistar', 'cliente', 'prospect'].includes(tipoAlvo) ? tipoAlvo : '',
      nota: limparTexto(nota, 600), data: agora() }
    let interacao = null
    const pid = String(producerId || (alvo.startsWith('v:') ? alvo.slice(2) : ''))
    if (pid) {
      const pr = await store.get('producers', pid)
      if (pr) {
        const temas = fun.map(t => ROTULO_TEMA[t]).join(', ')
        const notes = [reg.nota, temas ? `Funcionou: ${temas}.` : '', '(registrado pela VAL)'].filter(Boolean).join(' ')
        const data = normalizeInteraction({ producerId: pr.id, kind: 'visit', occurredAt: reg.data, outcome: OUTCOME[resultado], notes })
        interacao = await store.insert('interactions', data)
        if (!pr.lastContactAt || new Date(pr.lastContactAt) < new Date(data.occurredAt)) await store.update('producers', pr.id, { ...pr, lastContactAt: data.occurredAt })
      }
    }
    const r = await inserir({ ...reg, ...(interacao ? { interacaoId: interacao.id } : {}) })
    return { ok: true, id: r.id, noCadastro: Boolean(interacao) }
  }

  async function pesos() { await preparar(); return (pesosCache ||= pesosAprendidos(cache.filter(x => x.tipo === 'visita'))) }

  // o que a equipe já registrou deste produtor: visitas pela VAL e as interações do cadastro (cliente do VAL)
  async function memoriaDe({ v = '', p = '', clienteId = '' } = {}) {
    const alvos = new Set([v && `v:${v}`, p && `p:${p}`, clienteId && `v:${clienteId}`].filter(Boolean))
    const visitas = (await doTipo('visita')).filter(x => alvos.has(x.alvo)).sort((a, b) => String(b.data).localeCompare(String(a.data)))
    const pid = v || clienteId
    const daVal = new Set(visitas.map(x => x.interacaoId).filter(Boolean))
    const inter = pid ? (await store.all('interactions')).filter(x => x.producerId === pid && !daVal.has(x.id)).sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt))) : []
    const RES = { positive: 'positivo', neutral: 'neutro', negative: 'negativo' }
    const itens = [...visitas.map(x => ({ data: x.data, tipo: 'visita', resultado: x.resultado, funcionaram: x.funcionaram || [], nota: x.nota || '' })),
      ...inter.map(x => ({ data: x.occurredAt, tipo: x.kind === 'visit' ? 'visita' : x.kind === 'call' ? 'ligação' : x.kind === 'message' ? 'mensagem' : x.kind === 'meeting' ? 'reunião' : 'contato', resultado: RES[x.outcome] || '', funcionaram: [], nota: limparTexto(x.notes || '', 200) }))]
      .sort((a, b) => String(b.data).localeCompare(String(a.data)))
    return { itens: itens.slice(0, 5), ultimaVisita: visitas[0] || null }
  }

  // o painel: números, pesos, lacunas, sugestões e os conceitos da equipe
  async function painel({ nomeAgente = {} } = {}) {
    const todos = await preparar()
    const por = t => todos.filter(x => x.tipo === t)
    const retornos = por('retorno'), lacunas = por('lacuna'), ensinos = por('ensino'), verbetes = por('verbete'), visitas = por('visita')
    const w = await pesos()
    const porAgente = {}
    for (const r of retornos) { const x = porAgente[r.agente || ''] ||= { n: 0, sim: 0 }; x.n++; if (r.util) x.sim++ }
    const ord = (a, b) => String(b.data || b.ultima || b.updatedAt).localeCompare(String(a.data || a.ultima || a.updatedAt))
    return {
      totais: { retornos: retornos.length, ajudaram: retornos.filter(r => r.util).length, ensinos: ensinos.length, verbetes: verbetes.length, visitas: visitas.length,
        positivas: visitas.filter(v => v.resultado === 'positivo').length, neutras: visitas.filter(v => v.resultado === 'neutro').length, negativas: visitas.filter(v => v.resultado === 'negativo').length,
        lacunasAbertas: lacunas.filter(l => !l.resolvida).length },
      porAgente: Object.entries(porAgente).map(([id, x]) => ({ id, nome: nomeAgente[id] || 'Consultas diretas', n: x.n, sim: x.sim })).sort((a, b) => b.n - a.n),
      pesos: w,
      pontos: Object.entries(w.pontos).map(([tema, x]) => ({ tema, rotulo: ROTULO_TEMA[tema] || tema, ...x })).sort((a, b) => b.ajuste - a.ajuste || b.n - a.n),
      motivos: Object.entries(w.motivos).map(([chave, x]) => ({ chave, rotulo: rotuloMotivo(chave), ...x })).sort((a, b) => b.ajuste - a.ajuste || b.n - a.n),
      lacunas: lacunas.filter(l => !l.resolvida).sort((a, b) => (b.vezes || 1) - (a.vezes || 1) || ord(a, b)),
      ensinos: [...ensinos].sort(ord), verbetes: [...verbetes].sort(ord), retornos: [...retornos].sort(ord), visitas: [...visitas].sort(ord),
      sugestoes: sugestoesDeMelhoria({ retornos, lacunas, pesos: w, nomeAgente })
    }
  }

  return { preparar, registrarLacuna, ensinar, rotaAprendida, registrarRetorno, adicionarVerbete, removerVerbete, registrarVisita, pesos, memoriaDe, painel, palavrasDoMolde }
}

// o painel em texto (resposta da VAL a "o que você aprendeu?")
export function textoDoPainel(d, { nomeAgente = {} } = {}) {
  const t = d.totais
  const L = ['**O que a VAL aprendeu com a equipe**', '',
    `- **Respostas avaliadas:** ${fmt(t.retornos)}${t.retornos ? ` (${pl(t.ajudaram, 'ajudou', 'ajudaram')}, ${pct(t.ajudaram / t.retornos)})` : ''}${d.porAgente.length ? ` · ${d.porAgente.slice(0, 6).map(a => `${a.nome.replace(/^Agente (de |do )?/, '')} ${fmt(a.sim)}/${fmt(a.n)}`).join(' · ')}` : ''}`,
    `- **Perguntas ensinadas:** ${fmt(t.ensinos)} (vão direto para o agente certo)`,
    `- **Conceitos da equipe:** ${fmt(t.verbetes)}`,
    `- **Visitas registradas pela VAL:** ${fmt(t.visitas)}${t.visitas ? ` (${pl(t.positivas, 'positiva', 'positivas')}, ${pl(t.neutras, 'neutra', 'neutras')}, ${pl(t.negativas, 'negativa', 'negativas')})` : ''}`]
  const pontos = d.pontos.filter(x => x.n >= MIN_CASOS)
  L.push('', '#### Pontos de conversa (Agente de Visita)')
  if (pontos.length) L.push(...pontos.map(x => `- ${x.rotulo}: funcionou em ${fmt(x.ok)} de ${fmt(x.n)} visitas (${pct(x.taxa)}; média ${pct(d.pesos.basePontos)})${x.ajuste >= 0.03 ? ' → **sobe**' : x.ajuste <= -0.03 ? ' → desce' : ''}`))
  else L.push(`- Ainda poucos casos: com ${MIN_CASOS} visitas registradas por assunto a VAL começa a reordenar os pontos. Registre cada visita no botão **Registrar a visita** da resposta do Agente de Visita.`)
  const motivos = d.motivos.filter(x => x.n >= MIN_CASOS)
  L.push('', '#### Perfis que dão resultado (Agente Comercial)')
  if (motivos.length) L.push(...motivos.map(x => { const b = Math.max(-10, Math.min(10, Math.round(x.ajuste * 40))); return `- ${x.rotulo}: ${fmt(x.ok, 1)} de ${fmt(x.n)} visitas com resultado (${pct(x.taxa)}; média ${pct(d.pesos.baseMotivos)})${b ? ` → ${b > 0 ? '+' : ''}${b} na nota` : ''}` }))
  else L.push(`- Ainda poucos casos: marque como foi cada visita em **Como foi a semana?** na resposta do Agente Comercial; com ${MIN_CASOS} visitas por motivo a nota da semana passa a considerar o que deu certo.`)
  if (d.lacunas.length) L.push('', '#### O que a VAL ainda não entende', ...d.lacunas.slice(0, 6).map(l => `- “${l.exemplos?.[0] || l.molde}”${(l.vezes || 1) > 1 ? ` (${fmt(l.vezes)} vezes)` : ''}`), '- Quando aparecer de novo, toque no agente certo em **Ensinar a VAL** logo abaixo da resposta.')
  if (d.ensinos.length) L.push('', '#### Perguntas ensinadas', ...d.ensinos.slice(0, 6).map(e => `- “${e.exemplo}” → ${nomeAgente[e.agente] || e.agente}`))
  if (d.verbetes.length) L.push('', '#### Conceitos ensinados pela equipe', ...d.verbetes.slice(0, 10).map(v => `- **${v.titulo}** — ${v.texto.slice(0, 140)}${v.texto.length > 140 ? '…' : ''} (${dataBr(v.data)})`))
  L.push('', '#### O que melhorar', ...(d.sugestoes.length ? d.sugestoes.map((s, i) => `${i + 1}. ${s}`) : ['- Nada pendente. Continue marcando **Ajudou?** nas respostas e registrando as visitas: é assim que a VAL aprende.']))
  L.push('', 'Para ensinar um conceito, escreva "aprenda: FOB é …" ou use **Ensinar um conceito** abaixo. A planilha traz tudo o que a equipe registrou, para quem cuida do Geomap.')
  return L.join('\n')
}
