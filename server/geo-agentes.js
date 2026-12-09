// Agentes da VAL: cada agente é um "especialista" que junta várias consultas da base numa resposta só, pronta para
// usar no campo. Rodam no servidor, sem modelo de linguagem e sem custo por pergunta, sobre as mesmas consultas que a
// VAL já usa (ficha do produtor, crédito do SICOR, garantias, mercado, radar, carteira em risco, roteiro, painel).
//
//   visita          prepara a visita a um produtor: quem é, quem compra o grão perto dele, crédito vencendo,
//                   garantias, cuidados e os pontos de conversa
//   semana          monta a semana de campo numa região: clientes a defender + oportunidades + crédito vencendo,
//                   divididos em dias por região (varredura em volta do ponto de saída), cada dia com rota
//   credito         parecer para vender a prazo ou fazer barter: dívida rural em aberto, garantias, impedimentos,
//                   modalidade sugerida e documentos
//   socioambiental  EUDR, embargos e pendências da carteira, de um município ou de um produtor, com o que fazer
//   mercado         diagnóstico e estratégia de uma região: grão, quem domina, armazém, pivôs, crédito, onde atacar
//   consultor       explica conceitos (CPR, barter, hipoteca, LTV, CAR, EUDR, ZARC…) e como usar o Geomap
//
// As regras que decidem (pontos de conversa, parecer de crédito, recomendações de mercado, divisão em dias) são
// funções puras exportadas, testadas à parte.
//
// Os agentes aprendem com a equipe (server/geo-aprendizado.js): o de Visita lembra das visitas anteriores ao produtor e
// reordena os pontos de conversa pelo que costuma funcionar; o Comercial dá bônus na nota ao perfil de produtor que
// costuma dar resultado; os dois devolvem o que a tela precisa para registrar como foi a visita.
import { respostaConhecimento } from './geo-conhecimento.js'
import { aplicarPesosPontos, bonusAprendido, ROTULO_TEMA, MIN_CASOS } from './geo-aprendizado.js'

export const AGENTES = [
  { id: 'visita', nome: 'Agente de Visita', papel: 'Prepara a visita a um produtor', icone: 'pessoa',
    descricao: 'Quem é, quanto planta, quem compra o grão perto dele, crédito vencendo, garantias, cuidados e os pontos de conversa.',
    modelo: 'Prepare a visita ao produtor ', exemplo: 'Prepare a visita ao Costa Beber em Santo Ângelo' },
  { id: 'semana', nome: 'Agente Comercial', papel: 'Monta a semana de campo', icone: 'rota',
    descricao: 'Junta os clientes a defender, as oportunidades e quem tem crédito vencendo, e divide as visitas em dias, cada um com rota e PDF.',
    modelo: 'Monte minha semana de visitas em ', exemplo: 'Monte minha semana de visitas em São Luiz Gonzaga' },
  { id: 'credito', nome: 'Agente de Crédito', papel: 'Parecer para prazo ou barter', icone: 'moeda',
    descricao: 'Dívida rural em aberto, vencimentos, garantias pelas matrículas, impedimentos, a modalidade sugerida e os documentos.',
    modelo: 'Posso vender a prazo para o ', exemplo: 'Posso fazer barter com o Costa Beber?' },
  { id: 'socioambiental', nome: 'Agente Socioambiental', papel: 'EUDR, embargos e pendências', icone: 'folha',
    descricao: 'Quem tem bloqueio ou área a conferir na EUDR, embargo do IBAMA, CAR com problema e o que fazer, da carteira, de um município ou de um produtor.',
    modelo: 'Pendências socioambientais da carteira', exemplo: 'Checagem EUDR da carteira' },
  { id: 'mercado', nome: 'Agente de Mercado', papel: 'Diagnóstico e estratégia de uma região', icone: 'grafico',
    descricao: 'Quanto grão há, quem compra, armazenagem, pivôs, crédito vencendo, onde atacar primeiro e as recomendações.',
    modelo: 'Estratégia para ganhar mercado em ', exemplo: 'Estratégia para ganhar mercado em Ijuí' },
  { id: 'consultor', nome: 'Agente Consultor', papel: 'Explica conceitos e o Geomap', icone: 'livro',
    descricao: 'CPR, barter, hipoteca, LTV, CAR, SIGEF, EUDR, ZARC, calendário das culturas e como fazer cada coisa no Geomap.',
    modelo: 'O que é ', exemplo: 'Qual a diferença entre CPR física e financeira?' }
]
export const NOME_AGENTE = Object.fromEntries(AGENTES.map(a => [a.id, a.nome]))

// frases que chamam cada agente (sobre o texto sem acento e em minúsculas)
export const RE_AGENTE = {
  visita: /\b(?:prepar\w*|briefing|pauta|resumo|roteiro de conversa)(?: (?:a|o|uma|um|minha|nossa|para|pra|da|de|do))*(?: proxima)? (?:visita|reuniao|conversa|encontro)\b|\bpre ?visita\b|\b(?:vou|vamos|irei|preciso|tenho que|devo) (?:visitar|falar com|encontrar|me reunir com|ligar para|ligar pro|ligar pra)\b|\bcomo (?:abordar|chegar n[oa]|conversar com)\b|\bo que (?:falar|conversar|levar|oferecer|propor) (?:com|para|pro|pra|ao|a)\b|\bbriefing\b/,
  semana: /\b(?:minha semana|nossa semana|semana de (?:campo|visitas?|trabalho)|plano (?:da|de|pra|para a) semana|agenda (?:da|de|pra|para a) semana|(?:planej|organiz|mont)\w* (?:a |minha |nossa |uma )?(?:semana|agenda)|plano comercial|plano de campo|programacao (?:da|de) (?:semana|visitas)|(?:\d|dois|tres|quatro|cinco) dias de (?:campo|visitas?))\b/,
  credito: /\b(?:analise de credito|analisar o credito|analise o credito|parecer de credito|risco de credito|limite de credito|posso (?:vender|financiar|dar prazo|fazer barter|fazer cpr|confiar)|vender a prazo|venda a prazo|barter|capacidade de pagamento|(?:e|eh) bom pagador|bom pagador|consegue pagar|(?:aprovar|liberar) (?:o )?credito|cadastro de credito)\b/,
  socioambiental: /\b(?:eudr|desmatamento|socioambienta\w*|compliance|embargad\w*|embargos?|due diligence|rastreabilidade|pendencias? (?:ambientais|socioambientais|da carteira|dos clientes)|car (?:suspenso|cancelado|pendente)|areas? (?:criticas|bloqueadas)|risco ambiental|checagem ambiental)\b/,
  mercado: /\b(?:estrategia|como (?:ganhar|crescer|aumentar|conquistar|entrar|expandir)|ganhar (?:mercado|participacao|share|volume)|crescer (?:em|no|na)|onde (?:crescer|expandir|abrir|investir|instalar)|abrir (?:uma )?(?:unidade|filial|recebimento)|nova unidade (?:em|no|na)|expansao|diagnostico|raio ?x|resumo (?:de|do|da) (?:municipio|regiao)|analise (?:da|de) regiao|analise do municipio|como esta (?:o mercado|a regiao))\b/
}
// pedido de conceito ("o que é", "como funciona", "qual a diferença")
export const RE_CONCEITO = /\b(?:o que (?:e|eh|sao|significa|quer dizer)|oque e|que e (?:o|a|um|uma)|como funciona|para que serve|pra que serve|qual (?:e )?a diferenca|diferenca entre|explique|explica|me explica|defina|definicao|conceito de|significado|quando (?:se )?(?:planta|plantar|colhe|colher|semeia)|epoca de (?:plantio|colheita)|qual (?:o|a) (?:prazo|regra|lei)|como (?:faco|faz|fazer|consigo|posso|eu) (?:para |pra )?(?:vincular|cadastrar|marcar|ler|exportar|baixar|gerar|abrir|usar|ver|mudar|trocar|imprimir|calcular)|como (?:exportar|vincular|cadastrar|marcar|ler|gerar|abrir|usar|imprimir|calcular|converter)|quant[ao]s? (?:sacas|quilos|kg|toneladas|hectares|ha) (?:tem|da|vale|equivale|cabe)|qual (?:e )?(?:o|a) (?:umidade|impureza|janela|reserva legal)|para que (?:serve|usar))\b/
// "agente de crédito: ..." escolhe o agente pelo nome
const RE_PELO_NOME = /^agente (?:de |do |da )?(visita|comercial|credito|socioambiental|ambiental|mercado|consultor)\b[\s:,.-]*/
const ALIAS = { comercial: 'semana', ambiental: 'socioambiental' }
const GENERICO = /\b(?:clientes?|produtores?|imoveis|areas?|carteira|municipios?|regiao|rs|estado|todos|todas|ha|hectares?|empresas?|meus|nossos)\b/

// ---------------------------------------------------------------------------------------------- formato
const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d })
const tCurto = t => (t >= 1e6 ? `${fmt(t / 1e6, 1)} mi t` : t >= 1e3 ? `${fmt(t / 1e3, t >= 1e4 ? 0 : 1)} mil t` : `${fmt(t)} t`)
const real = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : `R$ ${fmt(v)}`)
const plural = (n, um, varios) => `${fmt(n)} ${n === 1 ? um : varios}`
const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
const isoDe = d => new Date(d).toISOString().slice(0, 10)
const diasAte = (iso, hoje) => Math.round((Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`) - Date.parse(`${isoDe(hoje)}T12:00:00Z`)) / 864e5)
const maisDias = (hoje, n) => isoDe(Date.parse(`${isoDe(hoje)}T12:00:00Z`) + n * 864e5)
const minuscula = s => String(s || '').replace(/^./, c => c.toLowerCase())
const horas = min => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h${m ? ` ${String(m).padStart(2, '0')}` : ''}` : `${m} min` }
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)])).toString()
const briefing = (pergunta, rotulo = 'Resposta em PDF') => ({ rotulo, formato: 'pdf', url: `/api/geo/val/arquivo?${qs({ formato: 'pdf', tipo: 'briefing', q: pergunta })}`, descricao: 'a resposta do agente numa página para imprimir ou salvar em PDF', legenda: 'A resposta do agente em PDF e os arquivos das consultas que ele usou' })

// ---------------------------------------------------------------------------------------------- regras puras
// O que conversar na visita, em ordem de importância (até 5)
export function pontosDeConversa({ ficha: f, mercado = [], garantias: g = null, hoje = new Date(), pesos = null, ultimaVisita = null }) {
  const out = []
  const add = (prioridade, tema, texto) => out.push({ prioridade, tema, texto })
  const n = f.numeros || {}, pot = n.potencialT || {}
  if (f.eudr?.bloqueio) add(1, 'eudr', `Antes de falar de compra: ${plural(f.eudr.bloqueio, 'área tem', 'áreas têm')} bloqueio na EUDR. O grão dessas áreas não pode ir para quem exporta à União Europeia; combine de separar a origem ou de resolver o motivo (Dossiê EUDR).`)
  const prox = (f.credito?.proximas || []).find(o => diasAte(o.vencimento, hoje) >= 0)
  if (prox && diasAte(prox.vencimento, hoje) <= 150) add(2, 'credito', `O ${minuscula(prox.finalidade || 'crédito')}${prox.produto ? ` de ${String(prox.produto).toLowerCase()}` : ''} de ${real(prox.valor)} vence em ${dataBr(prox.vencimento)}${prox.banco ? ` (${prox.banco})` : ''}: chegue antes com proposta de compra da safra ou de barter para a próxima, e ofereça o recebimento na colheita.`)
  const lider = mercado[0]
  if (lider && lider.pct >= 40) add(3, 'mercado', `O grão onde ele planta tende a ir para ${lider.nome} (~${fmt(lider.pct)}%): leve um diferencial concreto (frete, fila de descarga na colheita, prazo de pagamento, armazenagem).`)
  else if (lider && lider.pct < 35) add(3, 'mercado', `Grão disputado onde ele planta (${mercado.slice(0, 3).map(x => `${x.nome} ~${fmt(x.pct)}%`).join(', ')}): relacionamento e serviço decidem. Pergunte para quem entregou na última safra e por quê.`)
  const tg = g?.totais
  if (tg?.matriculas && tg.margem > 0) add(4, 'garantia', `Tem margem livre de ~${real(tg.margem)} nas matrículas lidas: dá para estruturar prazo ou barter com garantia real${tg.margemSeBaixar > tg.margem ? ` (mais ${real(tg.margemSeBaixar - tg.margem)} se der baixa nos ônus vencidos)` : ''}.`)
  else if (tg?.matriculas && tg.inapta === tg.matriculas) add(4, 'garantia', 'As matrículas lidas têm impedimento para garantia agora: não ofereça prazo com garantia nelas sem resolver (veja o laudo).')
  else if (!tg?.matriculas && n.matriculas) add(7, 'garantia', `Peça a certidão atualizada ${n.matriculas === 1 ? 'da matrícula' : `das ${n.matriculas} matrículas`}: com ela a VAL calcula a margem de garantia.`)
  if (n.armazemT) add(5, 'armazem', `Tem armazém próprio de ~${tCurto(n.armazemT)}: pode segurar a venda. Fale de compra a fixar, preço futuro e frete na retirada.`)
  if (f.pivos?.n) add(5, 'pivo', f.pivos.novos ? `Investiu em irrigação (${plural(f.pivos.novos, 'pivô novo', 'pivôs novos')} desde 2022): oportunidade de milho de alta produtividade e trigo irrigado (semente, insumo, recebimento).` : `Tem ${plural(f.pivos.n, 'pivô', 'pivôs')} (${fmt(f.pivos.ha)} ha irrigados): produção mais estável, bom para contrato de volume.`)
  const dias = f.crm?.ultimaInteracao ? diasAte(f.crm.ultimaInteracao, hoje) * -1 : null
  if (f.crm && !f.crm.interacoes) add(6, 'contato', 'Nenhuma interação registrada no VAL: registre esta visita para o histórico e a carteira em risco.')
  else if (dias != null && dias >= 90) add(4, 'contato', `Sem contato registrado há ${fmt(dias)} dias: comece pelo relacionamento e pela safra dele antes da proposta.`)
  if (!f.cliente && f.perto?.clientesVal?.length) { const v = f.perto.clientesVal[0]; add(6, 'referencia', `Há cliente do VAL a ${fmt(v.km, 1)} km (${v.nome}): cite o atendimento na região como referência, sem expor dados de ninguém.`) }
  if (f.areasPelaBase) add(6, 'cadastro', 'As áreas vieram pelo nome na base: confirme com ele quais são dele e vincule no cadastro.')
  if (pot.media) add(8, 'volume', `Potencial de ~${tCurto(pot.media)} na safra média${pot.soja || pot.milho || pot.trigo ? ` (soja ${fmt(pot.soja)} t, milho ${fmt(pot.milho)} t, trigo ${fmt(pot.trigo)} t)` : ''}: pergunte quanto já está comprometido e quanto falta vender.`)
  // o que a equipe aprendeu (e o que funcionou na última visita a ele) reordena antes de cortar nos 5
  return aplicarPesosPontos(out.sort((a, b) => a.prioridade - b.prioridade), pesos, { ultimaVisita }).slice(0, 5)
}

// Parecer de crédito (triagem): o que impede, o que pede cautela, a modalidade e o limite pela garantia
export const NIVEIS_CREDITO = {
  nao: 'Não recomendado agora', cautela: 'Com cautela', garantia: 'Favorável com garantia real', triagem: 'Favorável na triagem (falta medir a garantia)'
}
export function parecerCredito({ ficha: f, garantias: g = null, hoje = new Date() }) {
  const sinais = []
  const add = (nivel, tema, texto) => sinais.push({ nivel, tema, texto })
  const motivos = f.socioambiental?.motivos || []
  const embargo = motivos.find(m => m.nivel === 'critico' && /embargo/i.test(m.texto) && !/fora da lista|levantad|desembarg/i.test(m.texto))
  if (embargo) add('bloqueio', 'embargo', `Embargo ambiental ativo (${embargo.imovel || 'área dele'}): comprar o grão da área embargada é infração e o crédito rural para ela é vedado.`)
  else { const crit = motivos.find(m => m.nivel === 'critico'); if (crit) add('atencao', 'socioambiental', `Alerta socioambiental crítico em ${crit.imovel || 'área dele'}: ${minuscula(crit.texto)}.`) }
  if (f.eudr?.bloqueio) add('atencao', 'eudr', `${plural(f.eudr.bloqueio, 'área com bloqueio', 'áreas com bloqueio')} na EUDR: o grão dessas áreas não serve para exportação à União Europeia.`)
  const carProb = (f.areas || []).filter(a => /cancel|suspens/i.test(a.situacaoCar || '')).length
  if (carProb) add('atencao', 'car', `CAR suspenso ou cancelado em ${plural(carProb, 'área', 'áreas')}: trava o crédito rural no banco e pesa na EUDR.`)
  const c = f.credito
  if (c?.ativas) {
    const bancos = c.bancosAtivos || c.bancos || []
    const v120 = (c.proximas || []).filter(o => { const d = diasAte(o.vencimento, hoje); return d >= 0 && d <= 120 }).reduce((s, o) => s + (o.valor || 0), 0)
    if (bancos.length >= 4) add('atencao', 'alavancagem', `Crédito rural em ${bancos.length} instituições ao mesmo tempo (${bancos.slice(0, 4).join(', ')}): sinal de alavancagem; peça o endividamento total.`)
    add('info', 'divida', `${real(c.valorAtivo)} de crédito rural em aberto em ${plural(c.ativas, 'operação', 'operações')}${c.vencimentoFinal ? `, até ${dataBr(c.vencimentoFinal)}` : ''}${v120 ? `; ${real(v120)} vencem nos próximos 120 dias` : ''}.`)
  } else add('info', 'divida', f.numeros?.areas ? 'Nenhuma operação de crédito rural em aberto nos CARs dele (SICOR).' : 'Sem área ligada a ele, não dá para ver o crédito rural pelo CAR.')
  const tg = g?.totais
  let melhor = null
  if (tg?.matriculas) {
    const aptas = (g.itens || []).filter(x => x.garantia && x.garantia.veredito !== 'inapta').sort((a, b) => (b.garantia.margem || 0) - (a.garantia.margem || 0))
    melhor = aptas[0] || null
    if (tg.margem > 0) add('ok', 'garantia', `Margem livre de ~${real(tg.margem)} nas matrículas lidas${melhor ? ` (a melhor: matrícula ${melhor.matricula}, ${melhor.garantia.rotulo.toLowerCase()})` : ''}.`)
    if (tg.inapta === tg.matriculas) add('atencao', 'garantia', 'Nenhuma matrícula lida serve de garantia agora: há impedimento em todas (veja o laudo).')
    else if (!(tg.margem > 0)) add('atencao', 'garantia', 'As matrículas lidas não têm margem livre: os ônus já tomam o limite da terra.')
    const impede = (g.itens || []).flatMap(x => (x.garantia?.pontos || []).filter(p => p.nivel === 'bloqueio').map(p => `matrícula ${x.matricula}: ${minuscula(p.texto)}`))
    if (impede.length && tg.inapta < tg.matriculas) add('info', 'garantia', `Impede em parte: ${impede[0]}`)
  } else add('falta', 'garantia', 'Sem matrícula lida: peça a certidão atualizada para medir a garantia.')
  const nivel = sinais.some(s => s.nivel === 'bloqueio') ? 'nao' : sinais.some(s => s.nivel === 'atencao') ? 'cautela' : tg?.margem > 0 ? 'garantia' : 'triagem'
  const grau = melhor?.garantia?.proximoGrau > 1 ? ` de ${melhor.garantia.proximoGrau}º grau` : ''
  const modalidade = {
    nao: 'Só à vista, e nunca com grão da área embargada. Reavalie depois da regularização (termo de desembargo).',
    cautela: `Prazo curto (vencendo logo depois da colheita), CPR física com penhor da safra e volume menor que o habitual; peça o endividamento total${tg?.matriculas ? '' : ' e a certidão da matrícula'} antes de aumentar.`,
    garantia: `Barter ou venda a prazo com CPR física e hipoteca${grau} ou alienação fiduciária${melhor ? ` na matrícula ${melhor.matricula}` : ''}, dentro da margem de ~${real(tg?.margem || 0)}.`,
    triagem: 'CPR física com penhor da safra para o volume normal; para valor maior, leia a matrícula e use garantia real.'
  }[nivel]
  return { nivel, rotulo: NIVEIS_CREDITO[nivel], sinais, modalidade, limiteGarantia: tg?.margem > 0 ? Math.round(tg.margem) : null, melhorMatricula: melhor?.matricula || '' }
}

// Recomendações para uma região, a partir do diagnóstico
export function recomendacoesMercado({ mercado: d = null, armazens: a = null, pivos: pv = null, radar: r = null, credito: c = null, foco = null }) {
  const out = []
  const lider = d?.empresas?.[0]
  if (d?.concentracao === 'baixa') out.push(`Mercado disputado (as 3 maiores ficam com ${fmt(d.top3Pct)}%): ganha quem atende melhor. Concorra em frete, fila de descarga na colheita e prazo de pagamento, e concentre as visitas nos primeiros do radar.`)
  else if (lider && lider.pct >= 35) out.push(`${lider.nome} pega ~${fmt(lider.pct)}% do grão: entre pelos produtores mais longe das unidades dela e pelos que têm crédito vencendo; não vale disputar quem está colado no armazém dela.`)
  else if (d?.concentracao === 'moderada') out.push(`Algumas empresas pesam mais (${d.empresas.slice(0, 2).map(e => `${e.nome} ${fmt(e.pct)}%`).join(', ')}): mire os produtores onde a fatia delas é menor.`)
  const safra = d?.totalT || 0, cap = a?.capacidadeT || 0
  if (safra && cap) {
    const pct = cap / safra * 100
    if (pct < 80) out.push(`Falta armazém: os armazéns da área guardam ${fmt(pct)}% da safra média. Recebimento rápido na colheita e armazenagem para o produtor são argumento forte; avalie um ponto de recebimento.`)
    else if (pct > 150) out.push(`Sobra armazém (${fmt(pct)}% da safra cabe nos armazéns da área): a disputa é por preço e relacionamento, não por espaço.`)
  }
  if (pv?.total?.novos) out.push(`${plural(pv.total.novos, 'pivô novo', 'pivôs novos')} desde 2022 (${fmt(pv.total.haNovos)} ha): produtor investindo. Ofereça o pacote do milho e do trigo irrigado (semente, insumo, recebimento do milho).`)
  else if (pv?.total?.pivos >= 10) out.push(`${plural(pv.total.pivos, 'pivô', 'pivôs')} na área (${fmt(pv.total.ha)} ha irrigados): produção estável, bom para contrato de volume e milho.`)
  const cv = c?.total
  if (cv?.valor > 0) out.push(`${real(cv.valor)} de crédito rural vencendo até ${dataBr(c.ate)} em ${plural(cv.produtores, 'produtor', 'produtores')} fora da carteira: janela para barter e compra antecipada; comece por quem tem mais.`)
  if (foco && !foco.naoAchada && foco.pct != null) out.push(foco.pct < 10 ? `A fatia da ${foco.nome} aqui é ~${fmt(foco.pct, 1)}%: meta realista é ganhar 2 a 3 pontos com os 10 primeiros do radar nesta safra.` : `A ${foco.nome} já tem ~${fmt(foco.pct, 1)}% (${foco.posicao}ª): defenda a carteira (peça "carteira em risco") antes de abrir frente nova.`)
  if (r?.total?.candidatos) out.push(`${plural(r.total.candidatos, 'produtor fora da carteira tem', 'produtores fora da carteira têm')} 200 t ou mais na safra média (~${tCurto(r.total.potencialT)}): peça "monte minha semana" para transformar o radar em visitas.`)
  return out
}

// Divide as paradas em dias por região: varredura do ângulo em volta do centro, começando depois do maior vazio
export function dividirEmDias(centro, paradas, dias) {
  const n = paradas.length; if (!n) return []
  const k = Math.max(1, Math.min(dias, n))
  const cosLat = Math.cos(centro[1] * Math.PI / 180)
  const ang = paradas.map((p, i) => ({ i, a: Math.atan2(p.ponto[1] - centro[1], (p.ponto[0] - centro[0]) * cosLat) })).sort((x, y) => x.a - y.a)
  let ini = 0, maior = -1
  for (let j = 0; j < n; j++) { const prox = j + 1 < n ? ang[j + 1].a : ang[0].a + 2 * Math.PI, gap = prox - ang[j].a; if (gap > maior) { maior = gap; ini = (j + 1) % n } }
  const ordem = [...ang.slice(ini), ...ang.slice(0, ini)].map(x => paradas[x.i])
  const out = []
  let pos = 0
  for (let d = 0; d < k; d++) { const tam = Math.floor(n / k) + (d < n % k ? 1 : 0); out.push(ordem.slice(pos, pos + tam)); pos += tam }
  return out.filter(l => l.length)
}

// o que fazer com cada motivo socioambiental
export function acaoSocioambiental(motivo = '') {
  const m = String(motivo).toLowerCase()
  if (/fora da lista|levantad|desembarg/.test(m)) return 'o embargo saiu da lista ativa do IBAMA: peça o termo de desembargo para confirmar'
  if (/embargo/.test(m)) return 'não compre grão da área embargada; peça o termo de desembargo ou o compromisso de regularização'
  if (/ind[ií]gena/.test(m)) return 'sobreposição com terra indígena: confira o perímetro do CAR com o produtor e tire a área do contrato'
  if (/conserva|parque|reserva biol|esta[cç][aã]o ecol/.test(m)) return 'sobreposição com unidade de conservação: confira o limite e o plano de manejo'
  if (/supress|desmat|prodes|abert|convers|mata/.test(m)) return 'peça a autorização de supressão (ASV) ou a prova de que é anterior a 2021, e confira no Dossiê EUDR'
  if (/car|cadastro/.test(m)) return 'peça a regularização do CAR (recibo atualizado)'
  if (/pol[ií]gono|geoloc|v[eé]rtice|sobrepos/.test(m)) return 'corrija o polígono antes de mandar ao TRACES'
  return 'abra o Dossiê EUDR para ver o motivo por área'
}

// o nome do produtor na frase: tira o pedido do agente, o município e as palavras das pontas
const PONTAS = new Set(('a o os as ao aos à um uma de do da dos das em no na com para pra pro e me nos minha meu nossa nosso seu sua produtor produtora cliente ' +
  'senhor senhora sr sra seu dona prepare prepara preparar prepara faca faz monte monta gere gera quero preciso visita visitar reuniao conversa encontro proxima ' +
  'amanha hoje depois semana que vem logo cedo tarde manha segunda terca quarta quinta sexta sabado domingo dia analise analisar parecer credito ' +
  'posso vender prazo fazer barter cpr limite risco bom pagador consegue pagar aprovar liberar cadastro eudr situacao socioambiental checagem pendencias ' +
  'ambiental ambientais embargos embargo desmatamento compliance agente sobre como esta tem ele ela isso ficha ver ' +
  // verbos que chegam por pergunta ensinada à VAL ("o Fulano paga em dia?", "dá pra confiar no Fulano?")
  'paga pagar pagou pagando confiar confiavel confianca deve devendo dividas divida honesto serio vale pena atender da').split(' '))
export function nomeDoAlvo(t, municipio, re) {
  let s = ` ${t} `
  if (re) s = s.replace(new RegExp(re.source, 'g'), ' ')
  s = s.replace(/\s(?:e gere|e gera|gere|gerar|em pdf|em excel|e me (?:mande|mostre))\b.*$/, ' ')
  if (municipio) s = s.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${municipio.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
  else s = s.replace(/\s(?:em|no|na)\s+[a-z][a-z -]*$/, ' ')
  s = s.replace(/[?!.,;:]+/g, ' ')
  const w = s.trim().split(/\s+/).filter(Boolean)
  while (w.length && PONTAS.has(w[0])) w.shift()
  while (w.length && PONTAS.has(w[w.length - 1])) w.pop()
  return w.join(' ')
}

// ---------------------------------------------------------------------------------------------- os agentes
// consultas: as mesmas da VAL local; h: ajudantes da VAL (acharMunicipio, acharMunicipios, acharProdutor, lugarDoRaio)
export function createAgentes({ consultas, h, hoje = () => new Date(), aprendizado = null }) {
  const RE_KM = /(\d+(?:[.,]\d+)?)\s*(?:km|kms|quilometros?)\b/

  // qual agente a frase chama (ou null). A ordem importa: a visita e o crédito precisam de um nome; a semana e o
  // mercado, de uma região; o socioambiental vale sem nada (a carteira)
  function detectar(t) {
    const p = t.match(RE_PELO_NOME); if (p) return ALIAS[p[1]] || p[1]
    if (RE_AGENTE.semana.test(t)) return 'semana'
    if (RE_AGENTE.credito.test(t)) return 'credito'
    if (RE_AGENTE.visita.test(t)) return 'visita'
    if (RE_AGENTE.socioambiental.test(t)) return 'socioambiental'
    if (RE_AGENTE.mercado.test(t)) return 'mercado'
    return null
  }

  // a região do pedido: raio de um lugar ("a 40 km da nossa unidade de Santo Ângelo") ou municípios
  function regiao(original, t) {
    if (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d|da unidade|das unidades|nossa unidade)\b/.test(t)) {
      let { lugar, municipio } = h.lugarDoRaio(original, t)
      const md = !municipio && lugar && lugar.match(/^(.+?)\s+(?:de|do|da)\s+(.+)$/)
      if (md) { const m2 = h.acharMunicipio(md[2]); if (m2 && m2.chave.trim() === md[2].replace(/-/g, ' ').trim()) { lugar = md[1]; municipio = m2.nome } }
      if (lugar || municipio) return { lugar: lugar || municipio, municipio: lugar ? municipio : '', km: Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30 }
    }
    const ms = h.acharMunicipios(t)
    if (ms.length) return { municipios: ms.map(m => m.nome), cods: ms.map(m => m.cod) }
    return null
  }
  const pedidoDaRegiao = r => (r.lugar ? { lugar: r.lugar, municipio: r.municipio, km: r.km } : { municipios: r.municipios })
  const escopoTxt = r => (r.lugar ? `${fmt(r.km)} km de ${r.lugar}${r.municipio ? ` (${r.municipio})` : ''}` : r.municipios.join(', '))
  // empresa de referência só com "para a X" / "pela X"
  function empresaDaFrase(t, r) {
    let resto = ` ${t} `
    for (const c of r?.cods || []) { const m = h.acharMunicipios(t).find(x => x.cod === c); if (m) resto = resto.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ') }
    // a primeira "para a X" que não é parte do pedido ("estratégia para ganhar mercado … para a C.Vale")
    const mm = [...resto.matchAll(/\b(?:para|pra|pela|pelo) (?:a |o )?([a-z0-9][a-z0-9 .&-]{1,40}?)(?=\s(?:para|pra|pela|pelo)\s|\s*$)/g)]
      .find(x => !/^(ganhar|crescer|aumentar|conquistar|entrar|expandir|minha|nossa|semana|regiao|o mercado|mercado|visitar|prospectar)\b/.test(x[1]))
    if (!mm) return ''
    return mm[1].replace(/\b(em|no|na|que|com|sem|visitar|prospectar|semana|mes|safra)\b.*$/, '').trim()
  }
  const seguro = p => Promise.resolve(p).catch(e => ({ erro: e.message || 'falhou' }))
  const semPesos = { pontos: {}, motivos: {}, basePontos: 0, baseMotivos: 0, visitas: 0 }
  const pesosDaEquipe = async () => (aprendizado ? aprendizado.pesos().catch(() => semPesos) : semPesos)

  async function rodar(id, original, t, passo) {
    const r = await ({ visita, semana, credito, socioambiental, mercado, consultor }[id] || (() => null))(original, t, passo)
    return r ? { ...r, agente: id } : null
  }

  // ------------------------------------------------------------------ Agente de Visita
  async function visita(original, t, passo) {
    const m = h.acharMunicipio(t), nome = nomeDoAlvo(t, m, RE_AGENTE.visita)
    if (nome.length < 3 || GENERICO.test(nome)) return null   // "vou visitar meus clientes": é roteiro, não visita
    const achado = await h.acharProdutor(original, nome, m, passo, { pergunta: 'Qual deles você vai visitar?', exemplo: 'prepare a visita ao <nome> em <município>', botao: 'peça a visita com o nome completo' })
    if (!achado.alvo) return achado
    const alvo = achado.alvo
    passo('Juntando a ficha, o crédito rural, as garantias, quem compra o grão perto dele e o que a equipe já registrou')
    const f = await consultas.ficha(alvo)
    const clienteId = alvo.v ? '' : f.cliente?.id || ''
    const [g, merc, pesos, mem] = await Promise.all([
      seguro(consultas.garantias({ ...alvo })),
      f.ponto && consultas.mercadoNoPonto ? seguro(consultas.mercadoNoPonto({ lat: f.ponto.lat, lng: f.ponto.lng })) : [],
      pesosDaEquipe(),
      aprendizado ? aprendizado.memoriaDe({ ...alvo, clienteId }).catch(() => null) : null
    ])
    const gar = g && !g.erro ? g : null, mercado = Array.isArray(merc) ? merc : []
    const quem = alvo.v ? `[[v:${f.id}]]` : `[[p:${f.id}]]`, n = f.numeros, pot = n.potencialT || {}
    const nossa = (f.perto?.unidades || []).find(u => /VAL/.test(u.tipo)), arm = f.perto?.armazens?.[0]
    const cab = `**Agente de Visita · ${f.nome}** ${quem} — ${f.tipo === 'empresa' ? 'empresa' : 'pessoa'}${f.municipio ? ` de ${f.municipio}` : ''} · ${f.cliente ? '**cliente do VAL**' : 'ainda não é cliente do VAL'}${f.crm ? `${f.crm.relacionamento ? ` · ${f.crm.relacionamento}` : ''}${f.crm.consultor ? ` · consultor ${f.crm.consultor}` : ''}${f.crm.ultimaInteracao ? ` · último contato ${dataBr(f.crm.ultimaInteracao)}` : ''}` : ''}`
    const L = [cab]
    if (achado.foraDoMun) L.push(`(Não achei esse nome no município pedido; esta é a de ${f.municipio || 'outro município'}.)`)
    const resumo = [n.areas ? `${n.porte ? `${n.porte.toLowerCase()} ` : ''}com ${fmt(n.areaHa)} ha e ~${tCurto(pot.media || 0)} na safra média` : 'sem área ligada na base',
      mercado[0] ? `o grão da região dele tende a ir para ${mercado[0].nome} (~${fmt(mercado[0].pct)}%)` : '',
      f.credito?.ativas ? `${real(f.credito.valorAtivo)} de crédito rural em aberto` : '',
      f.eudr?.bloqueio ? `${plural(f.eudr.bloqueio, 'área com bloqueio', 'áreas com bloqueio')} na EUDR` : ''].filter(Boolean)
    L.push('', '#### Em resumo', `${resumo.join('; ')}.`.replace(/^./, c => c.toUpperCase()))
    L.push('', '#### O produtor')
    L.push(n.areas ? `- **Terra:** ${plural(n.areas, 'área', 'áreas')}${n.matriculas ? ` (${plural(n.matriculas, 'matrícula', 'matrículas')})` : ''}, ${fmt(n.areaHa)} ha, ${fmt(n.lavouraHa)} ha de lavoura estimada${n.porte ? ` · ${n.porte.toLowerCase()}` : ''}${f.areasPelaBase ? ' — achadas pelo nome, **ainda não vinculadas**' : ''}` : '- **Terra:** nenhuma área ligada a ele na base')
    if (pot.media) L.push(`- **Potencial:** ~${tCurto(pot.media)} na safra média (soja ${fmt(pot.soja)} t · milho ${fmt(pot.milho)} t · trigo ${fmt(pot.trigo)} t); ~${tCurto(pot.anoBom)} em ano bom`)
    if (n.armazemT || f.pivos?.n) L.push(`- **Estrutura:** ${[n.armazemT ? `armazém próprio de ${tCurto(n.armazemT)}` : '', f.pivos?.n ? `${plural(f.pivos.n, 'pivô', 'pivôs')} (${fmt(f.pivos.ha)} ha${f.pivos.novos ? `, ${f.pivos.novos} novo${f.pivos.novos > 1 ? 's' : ''} desde 2022` : ''})` : ''].filter(Boolean).join(' · ')}`)
    if (f.empresas?.length) L.push(`- **Empresas:** ${f.empresas.slice(0, 2).map(e => e.razaoSocial).join('; ')}`)
    L.push('', '#### Quem compra o grão perto dele (estimativa)')
    if (mercado.length) L.push(`- ${mercado.slice(0, 4).map(x => `${x.nome} ~${fmt(x.pct)}%`).join(' · ')} (modelo de gravidade no ponto dele, armazéns da CONAB a até 60 km)`)
    else L.push('- Sem armazém da CONAB a até 60 km do ponto dele (ou sem ponto no mapa).')
    if (arm || nossa) L.push(`- ${[arm ? `Armazém mais perto: ${arm.nome} a ${fmt(arm.km, 1)} km (${arm.rumo})` : '', nossa ? `nossa unidade mais perto: ${nossa.nome} [[u:${nossa.id}]] a ${fmt(nossa.km, 1)} km` : 'nenhuma unidade do VAL cadastrada perto (clique direito → Marcar unidade aqui)'].filter(Boolean).join(' · ')}`)
    L.push('', '#### Crédito rural (Banco Central)')
    const c = f.credito
    if (c?.ativas) {
      L.push(`- ${real(c.valorAtivo)} em aberto em ${plural(c.ativas, 'operação', 'operações')}${(c.bancosAtivos || c.bancos)?.length ? ` · ${(c.bancosAtivos || c.bancos).slice(0, 3).join(', ')}` : ''}`)
      const prox = (c.proximas || []).slice(0, 3)
      if (prox.length) L.push(`- Próximos vencimentos: ${prox.map(o => `${dataBr(o.vencimento)} ${minuscula(o.finalidade)}${o.produto ? ` de ${String(o.produto).toLowerCase()}` : ''} ${real(o.valor)}`).join(' · ')}`)
    } else L.push(n.areas ? '- Nenhuma operação em aberto nos CARs dele (SICOR).' : '- Sem área ligada, não dá para ver o crédito pelo CAR.')
    L.push('', '#### Garantias (matrículas lidas)')
    if (gar?.totais?.matriculas) L.push(`- ${plural(gar.totais.matriculas, 'matrícula lida', 'matrículas lidas')}: terra nua ~${real(gar.totais.valor)}, ônus ${real(gar.totais.comprometido)}, **margem livre ~${real(gar.totais.margem)}**${gar.totais.inapta ? ` (${gar.totais.inapta} com impedimento)` : ''}`)
    else L.push('- Nenhuma matrícula lida: leve o pedido da certidão atualizada; com ela a VAL calcula a margem de garantia.')
    const cuidados = []
    if (f.socioambiental?.nivel && f.socioambiental.nivel !== 'ok') cuidados.push(`- Socioambiental **${f.socioambiental.nivel === 'critico' ? 'crítico' : 'atenção'}**: ${minuscula(f.socioambiental.motivos?.[0]?.texto || '')} → ${acaoSocioambiental(f.socioambiental.motivos?.[0]?.texto)}`)
    if (f.eudr?.conferir) cuidados.push(`- ${plural(f.eudr.conferir, 'área a conferir', 'áreas a conferir')} na EUDR (abra o Dossiê EUDR).`)
    const carProb = (f.areas || []).filter(a => /cancel|suspens|pendent/i.test(a.situacaoCar || ''))
    if (carProb.length) cuidados.push(`- CAR ${[...new Set(carProb.map(a => a.situacaoCar.toLowerCase()))].join('/')} em ${plural(carProb.length, 'área', 'áreas')}.`)
    L.push('', '#### Cuidados', ...(cuidados.length ? cuidados : ['- Nenhum alerta socioambiental nas áreas dele.']))
    // o que a equipe já registrou dele (visitas pela VAL e interações do cadastro)
    if (mem?.itens?.length) L.push('', '#### Da última vez', ...mem.itens.slice(0, 3).map(x => `- ${dataBr(x.data)} · ${x.tipo}${x.resultado ? ` · **${x.resultado}**` : ''}${x.funcionaram?.length ? ` · funcionou: ${x.funcionaram.map(t => ROTULO_TEMA[t] || t).join(', ')}` : ''}${x.nota ? ` · “${x.nota.slice(0, 160)}${x.nota.length > 160 ? '…' : ''}”` : ''}`))
    const pontos = pontosDeConversa({ ficha: f, mercado, garantias: gar, hoje: hoje(), pesos, ultimaVisita: mem?.ultimaVisita || null })
    const notaPonto = p => (p.funcionouAntes ? ' (funcionou na última visita a ele)' : p.aprendido?.ajuste > 0 ? ` (a equipe marcou que funcionou em ${fmt(p.aprendido.ok)} de ${fmt(p.aprendido.n)} visitas)` : '')
    if (pontos.length) L.push('', '#### Pontos de conversa', ...pontos.map((p, i) => `${i + 1}. ${p.texto}${notaPonto(p)}`))
    if (pesos.visitas && Object.values(pesos.pontos).some(w => w.n >= MIN_CASOS && w.ajuste)) L.push('A ordem já considera o que a equipe registrou nas visitas anteriores.')
    L.push('', '#### Depois da visita', `- Toque em **Registrar a visita** logo abaixo: diga como foi e quais pontos funcionaram. A VAL aprende com isso${alvo.v || clienteId ? ', e a visita entra no cadastro do cliente (a carteira em risco usa o último contato)' : ''}.`, '- Se acertar volume, abra a intenção de venda.', '', 'Os nomes vêm de cadastros públicos e o mercado é estimativa: confirme com o produtor.')
    const idQ = alvo.v ? 'v' : 'p'
    return {
      registro: { alvo: `${idQ}:${f.id}`, nome: f.nome, municipio: f.municipio || '', origem: 'visita', tipoAlvo: f.cliente ? 'cliente' : 'prospect', producerId: alvo.v ? f.id : clienteId,
        pontos: pontos.map(p => ({ tema: p.tema, rotulo: ROTULO_TEMA[p.tema] || p.tema })) },
      texto: L.join('\n'),
      marcas: { [idQ]: [f.id], i: (f.areas || []).slice(0, 10).map(a => a.id), u: nossa ? [nossa.id] : [] },
      arquivos: [briefing(original, 'Visita em PDF'),
        { rotulo: 'Ficha em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&tipo=ficha&${idQ}=${encodeURIComponent(f.id)}`, descricao: 'a ficha completa com todas as áreas' },
        ...(gar?.totais?.matriculas ? [{ rotulo: 'Garantias em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&tipo=garantias&${idQ}=${encodeURIComponent(f.id)}`, descricao: 'uma linha por matrícula' }] : [])]
    }
  }

  // ------------------------------------------------------------------ Agente Comercial (semana de campo)
  const NUM = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8 }
  const numDe = s => Number(s) || NUM[s] || 0
  async function semana(original, t, passo) {
    const reg = regiao(original, t)
    if (!reg) return { texto: 'Em qual região? Diga o município ("monte minha semana em São Luiz Gonzaga") ou o raio da unidade ("semana de visitas a 40 km da nossa unidade de Santo Ângelo"). Dá para dizer os dias e as visitas por dia ("3 dias, 6 visitas por dia").' }
    const mD = t.match(/\b(\d|um|uma|dois|duas|tres|quatro|cinco)\s+dias?\b/), mV = t.match(/\b(\d{1,2}|dois|tres|quatro|cinco|seis|sete|oito)\s+(?:visitas|paradas|produtores)\s+(?:por|ao|cada|num|em cada)\s+dia\b/)
    const dias = Math.min(5, Math.max(1, numDe(mD?.[1]) || 4)), porDia = Math.min(8, Math.max(2, numDe(mV?.[1]) || 5)), vagas = dias * porDia
    const pd = pedidoDaRegiao(reg), esc = escopoTxt(reg), h0 = hoje()
    passo(`Montando ${dias} dias de campo em ${esc}: clientes em risco, oportunidades do radar e crédito vencendo nos próximos 60 dias`)
    const [risco, radar, cred] = await Promise.all([seguro(consultas.carteiraRisco(pd)), seguro(consultas.radar(pd)),
      seguro(consultas.vencimentos({ ...pd, de: isoDe(h0), ate: maisDias(h0, 60), nc: true, ordenar: 'valor' }))])
    if (risco.erro && radar.erro) return { texto: radar.erro }
    const pesos = await pesosDaEquipe()
    const chavesDe = (x, pre) => Object.entries(x.pontos || {}).filter(([, v]) => v > 0).map(([k]) => `${pre}:${k}`)
    const defesa = (risco.itens || []).filter(x => x.ponto && x.risco >= 40)
    // oportunidades pela nota do radar + o bônus do que a equipe aprendeu (perfil que costuma dar resultado)
    const ataque = (radar.itens || []).filter(x => x.ponto && x.risco !== 'critico').map(x => ({ ...x, aprendido: bonusAprendido(chavesDe(x, 'r'), pesos) }))
      .sort((a, b) => (b.nota + b.aprendido.bonus) - (a.nota + a.aprendido.bonus) || b.potencialT - a.potencialT)
    const nDef = Math.min(defesa.length, Math.max(ataque.length ? Math.ceil(vagas * 0.4) : vagas, vagas - ataque.length))
    const bonusTxt = a => (a.bonus ? ` (${a.bonus > 0 ? '+' : ''}${a.bonus} pelo que a equipe aprendeu)` : '')
    const escolhidos = [...defesa.slice(0, nDef).map(x => ({ ref: 'v', id: x.id, nome: x.nome, municipio: x.municipio, ponto: x.ponto, tipo: 'defender', chaves: chavesDe(x, 'c'), linha: `defender · risco ${x.risco}${x.emJogoT ? ` · ~${tCurto(x.emJogoT)} em jogo` : ''} · ${x.motivos.slice(0, 2).join(' · ')}${x.acao && !x.motivos.slice(0, 2).some(mt => x.acao.includes(mt)) ? ` → ${x.acao}` : ''}`, t: x.emJogoT })),
      ...ataque.slice(0, vagas - Math.min(nDef, defesa.length)).map(x => ({ ref: 'p', id: x.id, nome: x.nome, municipio: x.municipio, ponto: x.ponto, tipo: 'conquistar', chaves: chavesDe(x, 'r'), linha: `conquistar · nota ${x.nota}${bonusTxt(x.aprendido)} · ${x.motivos.slice(0, 2).join(' · ')}`, t: x.potencialT, credito: x.credito }))]
    if (!escolhidos.length) return { texto: `Não achei clientes em risco nem oportunidades com pino em ${esc}. ${risco.total?.semLocal ? 'Marque o pino ou vincule as áreas dos clientes para eles entrarem na conta. ' : ''}Tente uma região maior ("a 50 km de …").` }
    const centro = radar.centro ? [radar.centro.lng, radar.centro.lat] : risco.centro ? [risco.centro.lng, risco.centro.lat]
      : [escolhidos.reduce((s, x) => s + x.ponto[0], 0) / escolhidos.length, escolhidos.reduce((s, x) => s + x.ponto[1], 0) / escolhidos.length]
    // poucas visitas não se espalham: os dias pedidos, mas sem passar do que as visitas enchem
    const grupos = dividirEmDias(centro, escolhidos, Math.min(dias, Math.ceil(escolhidos.length / porDia)))
    const saida = reg.lugar ? { lugar: reg.lugar, municipio: reg.municipio } : { lugar: reg.municipios[0], municipio: '' }
    passo(`Dividindo ${plural(escolhidos.length, 'visita', 'visitas')} em ${plural(grupos.length, 'dia', 'dias')} por região e traçando a rota de cada dia`)
    const rotas = await Promise.all(grupos.map((g, i) => seguro(consultas.roteiro({ ...saida, km: 100, paradas: g.length, ids: g.map(x => `${x.ref}:${x.id}`).join(','), criterio: `semana em ${esc}, dia ${i + 1}` }))))
    const porId = new Map(escolhidos.map(x => [`${x.ref}:${x.id}`, x]))
    const tDef = escolhidos.filter(x => x.tipo === 'defender'), tAtq = escolhidos.filter(x => x.tipo === 'conquistar')
    const comCred = tAtq.filter(x => x.credito).length
    const L = [`**Agente Comercial · semana em ${esc}**: ${plural(grupos.length, 'dia', 'dias')} de campo com ${plural(escolhidos.length, 'visita', 'visitas')} — **${plural(tDef.length, 'cliente a defender', 'clientes a defender')}**${tDef.reduce((s, x) => s + x.t, 0) ? ` (~${tCurto(tDef.reduce((s, x) => s + x.t, 0))} em jogo)` : ''} e **${plural(tAtq.length, 'oportunidade', 'oportunidades')}** (~${tCurto(tAtq.reduce((s, x) => s + x.t, 0))} na safra média)${comCred ? `, ${plural(comCred, 'delas com', 'delas com')} crédito vencendo` : ''}.`]
    if (!risco.erro && !risco.nossasUnidades) L.push('Sem unidade do VAL cadastrada no mapa, cada dia sai do centro do pedido (clique direito → Marcar unidade aqui para sair da sua unidade).')
    const aprendidos = Object.entries(pesos.motivos).filter(([, w]) => w.n >= MIN_CASOS && Math.abs(w.ajuste) >= 0.03).sort((a, b) => b[1].ajuste - a[1].ajuste)
    if (aprendidos.length) L.push(`A nota das oportunidades já considera o que a equipe registrou: ${aprendidos.slice(0, 3).map(([k, w]) => `${bonusAprendido([k], pesos).motivo?.rotulo || k} deu resultado em ${fmt(w.ok, 1)} de ${fmt(w.n)} visitas (${w.ajuste > 0 ? 'sobe' : 'desce'})`).join('; ')}.`)
    const arquivos = [briefing(original, 'Semana em PDF')], navegacao = [], desenho = [], paradas = []
    rotas.forEach((r, i) => {
      if (r.erro || !r.paradas?.length) { L.push('', `#### Dia ${i + 1}`, `- Não deu para montar a rota: ${r.erro || 'sem paradas com ponto'}.`); return }
      for (const x of r.paradas) { const e = porId.get(`${x.ref}:${x.id}`); paradas.push({ alvo: `${x.ref}:${x.id}`, nome: x.nome, municipio: x.municipio || '', dia: i + 1, ordem: x.ordem, tipoAlvo: e?.tipo === 'defender' ? 'defender' : 'conquistar', chaves: e?.chaves || [], producerId: x.ref === 'v' ? x.id : '' }) }
      const muns = [...new Set(r.paradas.map(x => x.municipio).filter(Boolean))].slice(0, 3)
      L.push('', `#### Dia ${i + 1} · ${muns.join(', ')} · ${plural(r.paradas.length, 'visita', 'visitas')} · ~${fmt(r.totalKm)} km · ${horas(r.minutosTotal)}`,
        ...r.paradas.map(x => { const e = porId.get(`${x.ref}:${x.id}`); return `${x.ordem}. **${x.nome}** [[${x.ref}:${x.id}]] — ${x.municipio} · chega ~${x.chegada} · ${e ? e.linha : ''}` }))
      arquivos.push({ rotulo: `Dia ${i + 1} (roteiro)`, formato: 'pdf', url: `/api/geo/val/arquivo?${qs({ formato: 'pdf', tipo: 'roteiro', ...saida, km: 100, paradas: r.paradas.length, ids: grupos[i].map(x => `${x.ref}:${x.id}`).join(','), criterio: `semana em ${esc}, dia ${i + 1}` })}`, descricao: `as visitas do dia ${i + 1} na ordem mais curta, com horários e espaço para anotações` })
      for (const l of r.links || []) navegacao.push({ rotulo: `Dia ${i + 1} · ${l.rotulo}`, url: l.url })
      desenho.push({ pontos: [[r.inicio.lat, r.inicio.lng], ...r.paradas.map(x => [x.lat, x.lng]), ...(r.voltar ? [[r.inicio.lat, r.inicio.lng]] : [])], rotulos: ['S', ...r.paradas.map(x => `${i + 1}.${x.ordem}`), ...(r.voltar ? [''] : [])], dia: i + 1 })
    })
    const credFora = (cred.itens || []).filter(x => !porId.has(`${x.ref}:${x.id}`)).slice(0, 5)
    if (credFora.length) L.push('', '#### Crédito vencendo em 60 dias (fora da carteira e fora da semana)', ...credFora.map(x => `- ${x.nome} [[${x.ref}:${x.id}]] — ${x.municipio} · ${real(x.valor)} vence ${dataBr(x.primeiroVencimento)} · ${x.produtos.slice(0, 2).join(', ')}`), '- Para trocar alguém da semana por eles, peça "roteiro com quem tem custeio vencendo …".')
    L.push('', '#### Como usar', '- Cada dia tem o roteiro em PDF (ordem mais curta, horários e espaço para anotar) e a navegação no Google Maps no celular.',
      `- Critério: clientes do VAL com risco 40+ (carteira em risco) e produtores fora da carteira pela nota do radar (potencial, crédito vencendo, pivô, grão disputado); até ${porDia} visitas por dia.`,
      '- Depois de cada dia, marque como foi cada visita em **Como foi a semana?** logo abaixo: a visita a cliente entra no cadastro (o risco de contato baixa) e a VAL aprende que perfil de produtor dá resultado para montar a próxima semana.')
    const radarQ = qs({ tipo: 'radar', municipio: reg.municipios ? reg.municipios.join(',') : reg.municipio, lugar: reg.lugar, km: reg.lugar ? reg.km : '' })
    if (!radar.erro) arquivos.push({ rotulo: 'Radar em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${radarQ}`, descricao: 'todas as oportunidades com a nota e os motivos' })
    if (!risco.erro) arquivos.push({ rotulo: 'Carteira em risco (Excel)', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${radarQ.replace('tipo=radar', 'tipo=carteira-risco')}`, descricao: 'todos os clientes com o risco e a ação' })
    return {
      texto: L.join('\n'),
      marcas: { v: tDef.map(x => x.id), p: tAtq.map(x => x.id), u: radar.centro?.ids?.slice(0, 5) || [] },
      rotas: desenho, rota: desenho[0] || null, navegacao, arquivos, paradas
    }
  }

  // ------------------------------------------------------------------ Agente de Crédito
  async function credito(original, t, passo) {
    const m = h.acharMunicipio(t), nome = nomeDoAlvo(t, m, RE_AGENTE.credito)
    if (nome.length < 3 || GENERICO.test(nome)) return { texto: 'Para quem é a análise? Diga o nome do produtor e, se souber, o município. Ex.: "posso vender a prazo para o Costa Beber em Santo Ângelo?", "análise de crédito do …", "posso fazer barter com o …".' }
    const achado = await h.acharProdutor(original, nome, m, passo, { pergunta: 'Para qual deles é a análise?', exemplo: 'análise de crédito do <nome> em <município>', botao: 'peça a análise com o nome completo' })
    if (!achado.alvo) return achado
    const alvo = achado.alvo
    passo('Somando o crédito rural em aberto (SICOR), as garantias das matrículas lidas e os impedimentos')
    const [f, g] = await Promise.all([consultas.ficha(alvo), seguro(consultas.garantias({ ...alvo }))])
    const gar = g && !g.erro ? g : null, p = parecerCredito({ ficha: f, garantias: gar, hoje: hoje() })
    const quem = alvo.v ? `[[v:${f.id}]]` : `[[p:${f.id}]]`, n = f.numeros, pot = n.potencialT || {}, c = f.credito
    const ICONE = { bloqueio: '**Impede:**', atencao: '**Atenção:**', falta: '**Falta:**', ok: '**A favor:**', info: '' }
    const L = [`**Agente de Crédito · ${f.nome}** ${quem} — ${f.municipio || 'município não informado'} · ${f.cliente ? 'cliente do VAL' : 'ainda não é cliente do VAL'}`, '',
      `#### Parecer: ${p.rotulo}`, p.modalidade, ...(p.limiteGarantia ? [`Limite pela garantia (margem livre das matrículas lidas): **~${real(p.limiteGarantia)}**.`] : []), '',
      '#### Por quê', ...p.sinais.map(s => `- ${ICONE[s.nivel] ? `${ICONE[s.nivel]} ` : ''}${s.texto}`)]
    if (c?.ativas) {
      L.push('', '#### Dívida rural em aberto (Banco Central, SICOR)', `- ${real(c.valorAtivo)} em ${plural(c.ativas, 'operação', 'operações')}, de ${plural((c.bancosAtivos || c.bancos).length, 'instituição', 'instituições')}: ${(c.bancosAtivos || c.bancos).slice(0, 5).join(', ')}`)
      if (c.proximas?.length) L.push(...c.proximas.slice(0, 5).map(o => `- vence ${dataBr(o.vencimento)}: ${minuscula(o.finalidade)}${o.produto ? ` de ${String(o.produto).toLowerCase()}` : ''} · ${real(o.valor)} · ${o.banco}`))
    }
    if (gar?.totais?.matriculas) {
      L.push('', '#### Garantias pelas matrículas lidas', `- Terra nua ~${real(gar.totais.valor)} em ${fmt(gar.totais.areaHa)} ha · ônus que pesam ${real(gar.totais.comprometido)} · margem livre ~${real(gar.totais.margem)}`)
      L.push(...(gar.itens || []).slice(0, 5).filter(x => x.garantia).map(x => `- Matrícula ${x.matricula}${x.municipio ? ` (${x.municipio})` : ''}: **${x.garantia.rotulo}** · margem ${x.garantia.margem != null ? real(x.garantia.margem) : '—'}${x.garantia.proximoGrau > 1 ? ` · nova hipoteca seria de ${x.garantia.proximoGrau}º grau` : ''}`))
    }
    L.push('', '#### Capacidade', `- ${pot.media ? `Potencial de ~${tCurto(pot.media)} na safra média (~${tCurto(pot.anoBom)} em ano bom) em ${fmt(n.lavouraHa)} ha de lavoura estimada` : 'Sem potencial calculado (nenhuma área ligada a ele na base)'}${n.armazemT ? ` · armazém próprio de ${tCurto(n.armazemT)}` : ''}${f.pivos?.n ? ` · ${plural(f.pivos.n, 'pivô', 'pivôs')}` : ''}`)
    L.push('', '#### Para fechar', '- Certidão da matrícula atualizada, CCIR do ano, ITR e recibo do CAR; contrato de arrendamento se a terra não for dele; autorização do cônjuge para a garantia real.',
      '- Registre a CPR em entidade autorizada pelo Banco Central e a garantia no cartório de imóveis.', '',
      'É triagem com dados públicos: o SICOR mostra o contratado e o vencimento, não o saldo de hoje nem dívidas fora do crédito rural, e a terra vale pelo VTN da Receita. A decisão é da política de crédito.')
    const idQ = alvo.v ? 'v' : 'p'
    return {
      texto: L.join('\n'),
      marcas: { [idQ]: [f.id], i: (f.areas || []).slice(0, 10).map(a => a.id) },
      arquivos: [briefing(original, 'Parecer em PDF'),
        ...(gar?.totais?.matriculas ? [{ rotulo: 'Garantias em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&tipo=garantias&${idQ}=${encodeURIComponent(f.id)}`, descricao: 'uma linha por matrícula e a aba dos ônus' }] : []),
        { rotulo: 'Ficha em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&tipo=ficha&${idQ}=${encodeURIComponent(f.id)}`, descricao: 'a ficha completa, com o crédito por área' }]
    }
  }

  // ------------------------------------------------------------------ Agente Socioambiental
  async function socioambiental(original, t, passo) {
    const ms = h.acharMunicipios(t), carteira = /\b(carteira|meus clientes|nossos clientes|clientes do val|clientes)\b/.test(t)
    const nome = carteira ? '' : nomeDoAlvo(t, ms[0] || null, RE_AGENTE.socioambiental)
    // um produtor ("EUDR do Costa Beber")
    if (!carteira && nome.length >= 3 && !GENERICO.test(nome) && !/\b(rs|estado|rio grande)\b/.test(nome)) {
      const achado = await h.acharProdutor(original, nome, ms[0] || null, passo, { pergunta: 'De qual deles?', exemplo: 'EUDR do <nome> em <município>', botao: 'abra o Dossiê EUDR no cadastro' })
      if (!achado.alvo) return achado
      const alvo = achado.alvo
      passo('Conferindo EUDR, embargos, PRODES, MapBiomas e o CAR de cada área')
      const f = await consultas.ficha(alvo), e = f.eudr || {}
      const quem = alvo.v ? `[[v:${f.id}]]` : `[[p:${f.id}]]`
      const ruins = (f.areas || []).filter(a => a.eudr !== 'ok' || a.risco !== 'ok' || /cancel|suspens/i.test(a.situacaoCar || ''))
      const L = [`**Agente Socioambiental · ${f.nome}** ${quem} — EUDR: **${fmt(e.bloqueio)}** com bloqueio, ${fmt(e.conferir)} a conferir, ${fmt(e.ok)} ${e.ok === 1 ? 'livre' : 'livres'} (${fmt(e.areaLivreHa)} ha sem bloqueio) · socioambiental ${f.socioambiental?.nivel === 'critico' ? '**crítico**' : f.socioambiental?.nivel === 'atencao' ? 'atenção' : 'sem alerta'}.`]
      if (!f.numeros.areas) L.push('', 'Nenhuma área ligada a ele: vincule as áreas no mapa para a checagem.')
      else if (ruins.length) L.push('', '#### Áreas com pendência', ...ruins.slice(0, 12).map(a => { const mot = a.eudrMotivo || a.riscoMotivo || (a.situacaoCar ? `CAR ${a.situacaoCar.toLowerCase()}` : ''); return `- ${a.imovel} [[i:${a.id}]] — ${a.municipio} · ${fmt(a.areaHa, 1)} ha · EUDR ${a.eudr === 'bloqueio' ? '**bloqueio**' : a.eudr === 'conferir' ? 'conferir' : 'ok'}${mot ? `: ${minuscula(mot)}` : ''} → ${acaoSocioambiental(mot)}` }))
      else L.push('', 'Nenhuma pendência: todas as áreas estão livres na EUDR e sem alerta socioambiental.')
      L.push('', 'O Dossiê EUDR traz o parecer por área e o GeoJSON para o TRACES (só com as áreas sem bloqueio). Indício de satélite se confirma com a autorização de supressão e o CAR.')
      const dossie = alvo.v ? `/relatorio.html?eudr=${encodeURIComponent(f.id)}` : `/relatorio.html?eudr=areas&ids=${encodeURIComponent((f.areas || []).slice(0, 50).map(a => a.id).join(','))}`
      return { texto: L.join('\n'), marcas: { [alvo.v ? 'v' : 'p']: [f.id], i: ruins.slice(0, 25).map(a => a.id) },
        arquivos: [{ rotulo: 'Dossiê EUDR', formato: 'pdf', url: dossie, descricao: 'parecer por área e o arquivo para o TRACES' }, briefing(original, 'Checagem em PDF')] }
    }
    // um município ou o estado (imóveis críticos)
    if (!carteira && (ms.length || /\b(rs|estado|rio grande do sul|imoveis|areas)\b/.test(t))) {
      const munNomes = ms.map(m => m.nome), haMin = Number((t.match(/\b(?:acima de|mais de|com mais de|pelo menos)\s*(\d+(?:[.,]\d+)?)\s*(?:ha|hectares?)\b/) || [])[1]?.replace(/\./g, '').replace(',', '.')) || undefined
      const so = /\bembarg/.test(t) ? 'embargo' : ''
      passo(`Listando os imóveis com alerta crítico ${munNomes.length ? `em ${munNomes.join(', ')}` : 'no RS'}`)
      const base = { ...(munNomes.length ? { municipios: munNomes } : {}), ...(haMin ? { area_min_ha: haMin } : {}) }
      const [crit, aten, hist] = await Promise.all([seguro(consultas.imoveis({ ...base, risco: 'critico', ordenar: 'area', limite: 50 })), seguro(consultas.imoveis({ ...base, risco: 'atencao', limite: 1 })), seguro(consultas.imoveis({ ...base, com_alerta_historico: true, limite: 1 }))])
      if (crit.erro) return { texto: crit.erro }
      let itens = crit.itens || []
      if (so) itens = itens.filter(x => /embargo/i.test(x.risco?.motivo || ''))
      const onde = munNomes.length ? munNomes.join(', ') : 'no RS'
      const L = [`**Agente Socioambiental · ${onde}**${haMin ? ` (acima de ${fmt(haMin)} ha)` : ''}: **${fmt(crit.total)}** ${crit.total === 1 ? 'imóvel crítico' : 'imóveis críticos'} (embargo ativo, terra indígena, UC de proteção integral ou supressão depois de 2021), ${fmt(aten.total || 0)} em atenção e ${fmt(hist.total || 0)} com alerta de conversão depois de 2008 (MapBiomas).`]
      if (so) L.push(itens.length ? `Com embargo ativo entre os ${fmt(Math.min(50, crit.total))} maiores críticos: ${plural(itens.length, 'imóvel', 'imóveis')}.` : `Nenhum dos ${fmt(Math.min(50, crit.total))} maiores críticos tem embargo ativo na lista do IBAMA; os motivos são os de baixo.`)
      if (so && !itens.length) itens = crit.itens || []
      if (itens.length) L.push('', '#### Os maiores', ...itens.slice(0, 12).map(x => { const mot = x.risco?.motivo || ''; return `- ${x.nome || 'Imóvel sem nome no CAR'} [[i:${x.id}]] — ${x.municipio} · ${fmt(x.areaHa, 1)} ha${x.produtoresVal?.length ? ` · **cliente do VAL** (${x.produtoresVal.slice(0, 2).join(', ')})` : ''} · ${minuscula(mot)} → ${acaoSocioambiental(mot)}` }))
      L.push('', 'Comprar grão de área embargada também é infração: confira a origem antes de receber. Para a carteira do VAL, peça "pendências socioambientais da carteira".')
      return { texto: L.join('\n'), marcas: { i: itens.slice(0, 40).map(x => x.id), m: ms.map(m => m.cod) }, arquivos: [briefing(original, 'Lista em PDF')] }
    }
    // a carteira do VAL
    passo('Conferindo EUDR, embargos, CAR e alertas de satélite de todos os clientes do VAL')
    const d = await consultas.painelCarteira(), itens = d.itens || []
    const com = itens.filter(x => x.areas), bloq = com.filter(x => x.eudr.nivel === 'bloqueio'), conf = com.filter(x => x.eudr.nivel === 'conferir')
    const crit = com.filter(x => x.socioambiental.nivel === 'critico' && x.eudr.nivel !== 'bloqueio'), carP = com.filter(x => x.carProblema), hist = com.filter(x => x.historico?.areasComAlerta)
    const sem = itens.filter(x => !x.areas)
    const L = [`**Agente Socioambiental · carteira do VAL**: ${plural(itens.length, 'cliente', 'clientes')}, ${fmt(com.length)} com áreas vinculadas. EUDR: **${fmt(bloq.length)}** com bloqueio, ${fmt(conf.length)} a conferir, ${fmt(com.length - bloq.length - conf.length)} livres${sem.length ? `; ${plural(sem.length, 'cliente sem área vinculada fica', 'clientes sem área vinculada ficam')} fora da checagem` : ''}.`]
    if (d.base?.embargos?.consultadoEm) L.push(`Embargos conferidos na lista ativa do IBAMA em ${dataBr(d.base.embargos.consultadoEm)}.`)
    const linha = x => `- **${x.nome}** [[v:${x.id}]] — ${x.municipio || '—'} · ${x.eudr.bloqueio ? `${plural(x.eudr.bloqueio, 'área com bloqueio', 'áreas com bloqueio')}` : x.eudr.conferir ? `${plural(x.eudr.conferir, 'área a conferir', 'áreas a conferir')}` : ''}${x.eudr.motivo ? `: ${minuscula(x.eudr.motivo)}` : x.socioambiental.motivo ? `: ${minuscula(x.socioambiental.motivo)}` : ''} → ${acaoSocioambiental(x.eudr.motivo || x.socioambiental.motivo)}`
    if (bloq.length) L.push('', '#### Resolver primeiro (bloqueio)', ...bloq.slice(0, 10).map(linha))
    if (crit.length) L.push('', '#### Socioambiental crítico', ...crit.slice(0, 6).map(linha))
    if (conf.length) L.push('', '#### Conferir', ...conf.slice(0, 10).map(linha), ...(conf.length > 10 ? [`… e mais ${conf.length - 10} no Painel da carteira.`] : []))
    if (carP.length || hist.length) L.push('', '#### Outros sinais', ...(carP.length ? [`- CAR cancelado, suspenso ou pendente: ${carP.slice(0, 6).map(x => `${x.nome} [[v:${x.id}]]`).join(', ')}${carP.length > 6 ? ` e mais ${carP.length - 6}` : ''} → peça a regularização do CAR`] : []),
      ...(hist.length ? [`- Conversão de vegetação nativa depois de 2008 (MapBiomas): ${hist.slice(0, 6).map(x => `${x.nome} [[v:${x.id}]]`).join(', ')}${hist.length > 6 ? ` e mais ${hist.length - 6}` : ''} → confira a autorização de supressão`] : []))
    if (sem.length) L.push('', `#### Sem área vinculada`, `- ${sem.slice(0, 8).map(x => x.nome).join(', ')}${sem.length > 8 ? ` e mais ${sem.length - 8}` : ''}: vincule as áreas no mapa (Completar produtores dá as pistas) para entrarem na checagem.`)
    if (!bloq.length && !conf.length && !crit.length && com.length) L.push('', 'Nenhuma pendência na EUDR nem alerta crítico nas áreas vinculadas.')
    L.push('', 'A EUDR vale a partir de 30/12/2026 para empresas grandes e médias. O Dossiê EUDR de cada cliente traz o parecer por área e o arquivo para o TRACES.')
    const top = [...bloq, ...crit, ...conf].slice(0, 3)
    return {
      texto: L.join('\n'),
      marcas: { v: [...bloq, ...crit, ...conf].slice(0, 30).map(x => x.id) },
      arquivos: [{ rotulo: 'Painel da carteira', formato: 'pdf', url: '/relatorio.html?carteira', descricao: 'todos os clientes com filtros, mapa e CSV' }, briefing(original, 'Pendências em PDF'),
        ...top.map(x => ({ rotulo: `Dossiê EUDR: ${x.nome.split(' ').slice(0, 2).join(' ')}`, formato: 'pdf', url: `/relatorio.html?eudr=${encodeURIComponent(x.id)}`, descricao: 'parecer por área e o arquivo para o TRACES' }))]
    }
  }

  // ------------------------------------------------------------------ Agente de Mercado
  async function mercado(original, t, passo) {
    const reg = regiao(original, t)
    if (!reg) return { texto: 'De qual região? Diga o município ("estratégia para ganhar mercado em Ijuí") ou o raio ("diagnóstico a 40 km da nossa unidade de Santo Ângelo"). Para ver a sua posição, diga a empresa: "… para a C.Vale".' }
    const pd = pedidoDaRegiao(reg), esc = escopoTxt(reg), empresa = empresaDaFrase(t, reg), h0 = hoje()
    passo(`Diagnóstico de ${esc}: para onde vai o grão, armazéns, pivôs, crédito vencendo e as oportunidades`)
    const [d, a, r, pv, c] = await Promise.all([seguro(consultas.mercado({ ...pd, empresa })), seguro(consultas.armazensArea(pd)), seguro(consultas.radar({ ...pd, empresa })),
      seguro(consultas.pivos(pd)), seguro(consultas.vencimentos({ ...pd, de: isoDe(h0), ate: maisDias(h0, 120), nc: true, ordenar: 'valor' }))])
    if (d.erro && r.erro) return { texto: d.erro }
    const foco = d.destaque && !d.destaque.naoAchada && d.destaque.posicao ? d.destaque : d.destaque?.naoAchada ? { naoAchada: true, busca: d.destaque.busca } : null
    const L = [`**Agente de Mercado · ${esc}**`, '', '#### Diagnóstico']
    if (!d.erro && d.empresas?.length) {
      const cap = a.erro ? 0 : a.capacidadeT || 0
      L.push(`- **Grão:** ~${tCurto(d.totalT)} na safra média (estimativa)${cap ? `; armazéns da CONAB e unidades cadastradas: ${tCurto(cap)} em ${plural(a.total, 'unidade', 'unidades')} de ${plural(a.empresas.length, 'empresa', 'empresas')} (cabe ${fmt(cap / d.totalT * 100)}% da safra)` : ''}`)
      L.push(`- **Quem compra:** ${d.empresas.slice(0, 4).map(e => `${e.nome} ${fmt(e.pct, 1)}%`).join(' · ')} — concentração ${d.concentracao} (HHI ${fmt(d.hhi)})`)
    }
    if (foco?.posicao) L.push(`- **${foco.nome}:** ${foco.posicao}ª, com ~${fmt(foco.pct, 1)}% (~${tCurto(foco.t)})`)
    else if (foco?.naoAchada) L.push(`- Não achei “${foco.busca}” entre os armazéns da CONAB.`)
    if (!pv.erro && pv.total?.pivos) L.push(`- **Pivôs:** ${plural(pv.total.pivos, 'pivô', 'pivôs')}, ${fmt(pv.total.ha)} ha irrigados, ~${tCurto(pv.total.potencialT)} por ano${pv.total.novos ? ` · ${pv.total.novos} novo${pv.total.novos > 1 ? 's' : ''} desde 2022` : ''}`)
    if (!c.erro && c.total?.valor) L.push(`- **Crédito vencendo até ${dataBr(c.ate)}:** ${real(c.total.valor)} em ${plural(c.total.produtores, 'produtor', 'produtores')} fora da carteira`)
    if (!r.erro) L.push(`- **Oportunidades:** ${plural(r.total.candidatos, 'produtor', 'produtores')} fora da carteira com 200 t ou mais (~${tCurto(r.total.potencialT)})${r.total.clientesFora ? `; ${plural(r.total.clientesFora, 'cliente', 'clientes')} do VAL na área` : ''}`)
    if (!r.erro && r.itens?.length) L.push('', '#### Onde atacar primeiro', ...r.itens.slice(0, 6).map((x, i) => `${i + 1}. **${x.nome}** [[p:${x.id}]] — ${x.municipio} · nota ${x.nota} · ${x.motivos.slice(0, 3).join(' · ')}`))
    const rec = recomendacoesMercado({ mercado: d.erro ? null : d, armazens: a.erro ? null : a, pivos: pv.erro ? null : pv, radar: r.erro ? null : r, credito: c.erro ? null : c, foco: foco?.posicao ? foco : null })
    if (rec.length) L.push('', '#### Recomendações', ...rec.map((x, i) => `${i + 1}. ${x}`))
    const lider = d.empresas?.[0]
    L.push('', '#### Próximos passos', `- "Monte minha semana em ${reg.lugar ? `${fmt(reg.km)} km de ${reg.lugar}` : reg.municipios[0]}" (Agente Comercial) para virar visitas.`,
      ...(lider ? [`- "Analise o concorrente ${lider.nome.split(' ').slice(0, 3).join(' ')}" para o plano de ação na área dele.`] : []), '- Fatias e oportunidades são estimativas para orientar a estratégia, não dado de entrega.')
    const q = (tipo, extra = {}) => qs({ tipo, municipio: reg.municipios ? reg.municipios.join(',') : reg.municipio, lugar: reg.lugar, km: reg.lugar ? reg.km : '', ...extra })
    return {
      texto: L.join('\n'),
      marcas: { p: r.erro ? [] : r.itens.slice(0, 15).map(x => x.id), u: d.erro ? [] : d.empresas.slice(0, 4).flatMap(e => e.principais.slice(0, 3).map(u => u.id)), m: reg.cods || [] },
      circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      arquivos: [briefing(original, 'Diagnóstico em PDF'),
        ...(d.erro ? [] : [{ rotulo: 'Fatias em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q('mercado', { empresa })}`, descricao: 'fatia de cada empresa e o líder de cada município' }]),
        ...(r.erro ? [] : [{ rotulo: 'Radar em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q('radar', { empresa })}`, descricao: 'as oportunidades com a nota e os motivos' }]),
        ...(pv.erro || !pv.total?.pivos ? [] : [{ rotulo: 'Pivôs em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q('pivos')}`, descricao: 'cada pivô com imóvel, dono provável e outorga' }])]
    }
  }

  // ------------------------------------------------------------------ Agente Consultor
  async function consultor(original) {
    const kb = respostaConhecimento(original, { minimo: 8 })
    if (kb) return { texto: kb.texto }
    return { texto: 'Não achei esse assunto na base de conhecimento da VAL. Pergunte "o que é …" ou "como funciona …" sobre crédito rural, CPR, barter, garantias, CAR, SIGEF, matrícula, EUDR, embargos, ZARC, calendário das culturas ou como usar o Geomap; peça "glossário" para ver a lista.' }
  }

  return { detectar, rodar, regiao, catalogo: AGENTES }
}
