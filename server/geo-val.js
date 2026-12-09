// VAL — a assistente do Geomap que roda no próprio servidor: sem modelo de linguagem e sem custo por pergunta (não usa
// a API da Anthropic). Entende os pedidos mais comuns em português, consulta a base direto e responde no mesmo formato
// da tela (texto com marcações [[p:ID]], [[v:ID]], [[u:ID]], [[i:ID]], [[m:COD]], pinos, círculos) e com os arquivos
// prontos (Excel e PDF com produtores, matrículas e coordenadas).
//
// Pedidos que entende (com ou sem acento, em qualquer ordem razoável):
//   produtores num raio de 30 km da Cotrijal em Não-Me-Toque / ao redor da nossa unidade de Santo Ângelo / a 20 km de Ijuí
//   ... que não são clientes · só empresas · acima de 100 ha · acima de 1000 t · mais perto primeiro
//   quanto grão / potencial / armazém há a 30 km de ...
//   maiores produtores de Santo Ângelo (que não são clientes) · meus clientes em Ijuí
//   onde ficam as unidades da Cotrisal · matrícula 12345 em São Luiz Gonzaga · onde fica a Fazenda Boa Vista / Costa Beber
//   ficha do produtor Fulano de Tal (em Santo Ângelo) · tudo sobre ... · dossiê do ... → a ficha completa, com Excel e PDF
//   roteiro de visitas com os 8 maiores que não são clientes a 30 km da Cotrijal em Não-Me-Toque · roteiro para visitar
//   meus clientes a 20 km de Ijuí · ... sem volta · 30 min por visita → ordem, km, tempo, rota no mapa e Google Maps
//   ... e gere Excel / planilha / PDF
// Agentes (server/geo-agentes.js) juntam várias consultas numa resposta: visita a um produtor, semana de campo,
// parecer de crédito, socioambiental/EUDR, mercado de uma região; o Agente Consultor responde "o que é …" pela base
// de conhecimento (server/geo-conhecimento.js).
// A VAL aprende com a equipe (server/geo-aprendizado.js): pergunta ensinada vai direto para o agente certo, pergunta
// não entendida fica anotada, "aprenda: FOB é …" vira conceito da base e "o que você aprendeu?" mostra o painel.
import { horasTxt } from './geo-roteiro.js'
import { createAgentes, RE_CONCEITO, AGENTES, NOME_AGENTE, RE_AGENTE, nomeDoAlvo } from './geo-agentes.js'
import { respostaConhecimento, glossario } from './geo-conhecimento.js'
import { palavrasDoMolde, textoDoPainel } from './geo-aprendizado.js'

const semAcento = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const limpo = s => semAcento(s).replace(/[^a-z0-9.,/ -]+/g, ' ').replace(/\s+/g, ' ').trim()
const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d })
const tCurto = t => (t >= 1e6 ? `${fmt(t / 1e6, 1)} mi t` : t >= 1e3 ? `${fmt(t / 1e3, t >= 1e4 ? 0 : 1)} mil t` : `${fmt(t)} t`)
const plural = (n, um, varios) => `${fmt(n)} ${n === 1 ? um : varios}`

const RE_KM = /(\d+(?:[.,]\d+)?)\s*(?:km|kms|quilometros?)\b/
const RE_RAIO = /\b(raio|ao redor|em volta|em torno|perto d|proxim|arredores|vizinhan)/
const RE_ARQUIVO = /\b(pdf|excel|planilha|xlsx|csv|exporta|baixar|arquivo|relatorio)\b/
const RE_FICHA = /\b(ficha|dossie|perfil|tudo sobre|me (fala|fale|conte|diga) (tudo )?sobre|quem e (o|a) (produtor|produtora)|informacoes (completas )?(do|da|de|sobre))\b/
// palavras do pedido que vêm antes do nome na ficha ("me mostre a ficha completa do produtor ...")
const ANTES_DO_NOME = new Set(['me', 'nos', 'mostre', 'mostra', 'gere', 'gera', 'abra', 'abre', 'monte', 'monta', 'quero', 'preciso', 'traga', 'traz', 'faca', 'faz', 'ver', 'a', 'o', 'uma', 'um', 'ficha', 'dossie', 'perfil', 'completa', 'completo', 'tudo', 'informacoes', 'completas', 'resumo', 'sobre', 'de', 'do', 'da', 'dos', 'das', 'produtor', 'produtora', 'cliente', 'fala', 'fale', 'conte', 'diga', 'quem', 'e'])
const RE_NAO_CLIENTE = /\b(nao (sao|e|sejam|forem) (nossos |meus )?clientes?|sem (vinculo|cliente)|ainda nao|prospec|nao clientes?|novos)\b/
// palavras que encerram o nome do lugar dentro da frase
const FIM_LUGAR = /\s(?:que |e gere|e gera|gere|gerar|em pdf|em excel|numa planilha|na planilha|com (?:as |os )?matr|com coord|ordenad|mais perto|so os|so as|somente|apenas|acima de|com mais de|com pelo menos|e (?:me )?(?:mostre|liste|mande)|para (?:o|um) (?:excel|pdf)|com (?:os |as )?(?:\d|maiores|principais|clientes|meus|nossos)|para (?:os |as )?\d|visitando|para visitar|pra visitar|sem voltar?|so ida|vencendo|vence|vencem|com (?:credito|custeio|financiamento|vencimento)|de (?:credito|custeio)|nos proxim|no proxim|na proxim|ate (?:o fim|o final|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|em (?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|entre (?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|e volta|ida e volta|num raio|no raio|em um raio|ate \d)\b.*$/
const RE_ROTEIRO = /\b(roteiro|rota|itinerario|percurso|visitas|visitar)\b/
const RE_PIVO = /\b(pivos?|pivot|pivots|irrigacao|irrigad[oa]s?)\b/
// fatia de mercado de uma região ("quem domina o grão em X", "para onde vai o grão de X", "qual a fatia da C.Vale em X")
// mercado do RS por município: "onde a C.Vale é forte", "mapa de mercado da Cotrijal", "quem lidera o grão em cada município"
const RE_FORCA = /\bonde (a |o |as |os )?[a-z0-9 .&-]{2,60}? (e|esta|sao|estao|tem|fica) (mais )?(forte|fortes|fraca|fraco|fracas|fracos|lider|lidera|presente)\b|\b(mapa|forca|presenca|fatia|participacao) (de mercado |no mercado )?d[aoe]s? [a-z0-9 .&-]{2,60}? (no|pelo|em todo o|em todo) (rs|estado|rio grande do sul)\b|\bmapa (do|de) mercado\b|\bmapa (dos|de) lideres\b|\b(quem lidera|lider|lideres|lideranca) .{0,30}\b(em cada|por) municipio\b|\b(quem lidera|lideres|lider) .{0,30}\b(no|do) (rs|estado|rio grande do sul)\b/
// carteira em risco: os clientes mais expostos a levar o grão para um concorrente
const RE_GARANTIA = /\b(garantias?|hipotecar|hipotecavel|margem (de garantia|livre|para (garantia|hipoteca|credito))|livre para (hipoteca|garantia)|terra (livre|desembaracada|sem onus))\b/
const RE_RISCO =/\b(carteira em risco|clientes? em risco|clientes? (que )?(posso|podemos|vou|vamos|pode|podem) perder|risco de perder|perder (clientes|o cliente|a carteira)|defender (a |minha |nossa )?carteira|clientes? (sem|que nao (tem|recebem?)) (visita|contato)|clientes? esquecidos|retencao (de|da) (clientes|carteira)|reter (os )?clientes)\b/
// de quando são os dados: a fonte e a data de cada base
const RE_DADOS =/\b(de quando (sao|e|vem) (os dados|a base|essas? informacoes|esses dados)|data dos dados|quao atualizad|(estao|sao|e|esta) atualizad[ao]s?|dados (estao )?(atualizados|recentes)|atualizacao (dos dados|da base)|fontes? (dos dados|da base|das informacoes)|de onde (vem|saem) (os dados|as informacoes)|quando (foi|foram) atualizad)\b/
// radar de oportunidades: quem visitar primeiro numa região (nota com os motivos)
const RE_RADAR = /\b(radar|oportunidades?|quem (devo |vale |)?(visitar|prospectar|atacar)|onde prospectar|prioridades? (de|para|da) (visita|visitas|prospeccao)|melhores (alvos|leads|oportunidades|prospects?)|lista quente|leads? quentes?)\b/
const RE_MERCADO = /\b(quem domina|domina o grao|dominam|fatia de mercado|market share|participacao (das empresas|de mercado|no mercado)|para onde vai (o grao|a safra|a producao)|quem (recebe|fica com|compra|leva) o grao|lider(es)? (do|no|de) (grao|mercado)|lideranca|fatia d[aoe]s? (empresas|armazens|cooperativas)|qual (e )?a fatia|fatia d[aoe] .+ (em|no|na)|concentracao do mercado|mercado de graos)\b/
// pergunta de lugar ("onde ficam as unidades do concorrente X") e pedido de análise (origem do grão, plano, relatório)
const RE_ONDE = /\b(onde (fica|ficam|sao|estao|esta|tem|existem|ha)|localizacao|localize|localizar|aponte|apontar|mostre no mapa|marque no mapa|coordenadas d)\b/
const RE_ANALISE = /\b(analis|avali|de onde (vem|vi?em|sai|saem|chega|chegam|recebe|recebem|compra|compram)|origem|captacao|plano de acao|relatorio|quem (entrega|vende)|area de influencia)/
const RE_CONCORRENTE = /\b(concorrentes?|concorrencia|analis[ea]r?|avali[ae]r?|de onde (vem|vi?em|sai|saem|chega|chegam|recebe|recebem|compra|compram)|origem d[oa]s? (grao|graos|safra|soja|milho|trigo)|captacao|area de influencia|quem (entrega|vende) (para|pra|na|no)|plano de acao)\b/
// o nome da empresa (ou lugar) numa frase livre: separa pelos trechos que não são nome ("de onde vem o grão",
// "e gere um relatório", vírgulas) e tira as palavras do pedido; fica o trecho com mais palavras
const SEPARA_EMPRESA = /\b(?:de onde (?:vem|vi?em|sai|saem|chega|chegam|recebe|recebem|compra|compram)|origem|bacia de captacao|area de captacao|area de influencia|captacao|quem (?:entrega|vende)|plano de acao|e (?:gere|gera|faca|faz|monte|mostre|me|tambem|um|uma|os|as)|gere|gerar|com|para|pra|que|num raio|no raio|em um raio|perto|proximos?|ao redor|em volta)\b|[,;:!?()]|\.(?=\s|$)/g
const FORA_DO_NOME = new Set(('onde sao estao ficam fica esta tem quais qual me mostre mostra mostrar liste lista listar ver veja quero queria preciso saber faca faz fazer analise analisa analisar avalie avaliar avaliacao estude estudar estudo levante levantar mapeie mapear entender conhecer ' +
  'relatorio relatorios pdf excel planilha arquivo do da de dos das o a os as um uma e unidades unidade filiais filial armazens armazem silos silo concorrente concorrentes concorrencia empresa empresas sobre deles delas dele dela eles elas ' +
  'grao graos safra vem vi chega recebe compra mim nos nosso nossa produtores produtor atender atendimento atendermos acao plano raio km completo completa geral detalhado detalhada favor por ' +
  'seja possivel eu voce vc gostaria consegue conseguir pode poderia isso este esse esta essa aqui agora hoje entao tambem ai la so apenas sempre ' +
  'tenha ter capacidade buscar busque busca procure procurar encontre encontrar achar ache todas todos toda todo localize localizar aponte apontar mapa marque lugares endereco enderecos ' +
  'ltda sa industrial agroindustrial cooperativa agropecuaria agricola comercio ' +
  'fatia qual mercado participacao domina dominam lider lideres lideranca vai recebe fica leva concentracao market share regiao municipio').split(' '))
// trechos da frase que podem ser o nome, do mais comprido ao mais curto (quem chama tenta um por um)
export function candidatosEmpresa(t, m = null) {
  let s = ` ${t} `
  if (m) s = s.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
  // "da CVale, Coopatrigo e 3 Tentos": vírgula e " e " separam empresas; o número fica ("3 tentos" é "Três Tentos")
  const partes = s.replace(RE_KM, ' ').split(SEPARA_EMPRESA).flatMap(p => (p || '').split(/\s+e\s+/))
    .map(p => p.split(/\s+/).filter(w => w && !FORA_DO_NOME.has(w)).join(' ')).filter(p => p.length >= 3 && !/^[\d\s]+$/.test(p))
  return [...new Set(partes)].sort((a, b) => b.split(' ').length - a.split(' ').length || b.length - a.length).slice(0, 6)
}
export const empresaDaFrase = (t, m = null) => candidatosEmpresa(t, m)[0] || ''
const RE_CREDITO = /\b(credito|custeio|financiamentos?|vencimentos?|vencendo|vence|vencem|pronaf|pronamp|emprestimos?|dividas?)\b/
const MESES_NOME = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const RE_MES = '(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)'
const mesDe = s => MESES_NOME.findIndex(m => m.startsWith(s.slice(0, 3)))
const iso = d => d.toISOString().slice(0, 10)
const fimDoMes = (a, m) => iso(new Date(Date.UTC(a, m + 1, 0)))
// janela de vencimento dita na frase ("próximos 90 dias", "até março", "em maio de 2027", "até 31/03", "entre março e junho")
export function janelaDaFrase(t, hoje = new Date()) {
  const h = iso(hoje), ano = hoje.getUTCFullYear(), mesAtual = hoje.getUTCMonth()
  const proximoAno = (m, a) => (a ? Number(a.length === 2 ? `20${a}` : a) : m >= mesAtual ? ano : ano + 1)
  const mais = d => iso(new Date(Date.parse(`${h}T12:00:00Z`) + d * 864e5))
  let m
  if ((m = t.match(new RegExp(`\\bentre ${RE_MES}(?: de (\\d{4}))? e ${RE_MES}(?: de (\\d{4}))?`)))) {
    const m1 = mesDe(m[1]), a1 = proximoAno(m1, m[2]), m2 = mesDe(m[3]), a2 = m[4] ? Number(m[4]) : m2 >= m1 ? a1 : a1 + 1
    return { de: iso(new Date(Date.UTC(a1, m1, 1))) < h ? h : iso(new Date(Date.UTC(a1, m1, 1))), ate: fimDoMes(a2, m2), rotulo: `de ${MESES_NOME[m1].replace('marco', 'março')} a ${MESES_NOME[m2].replace('marco', 'março')}` }
  }
  if ((m = t.match(/\b(?:proxim[oa]s?|nos proxim[oa]s|nas proximas)\s+(\d{1,3})\s+(dias|semanas|meses)\b/))) { const n = Number(m[1]) * (m[2] === 'semanas' ? 7 : m[2] === 'meses' ? 30 : 1); return { de: h, ate: mais(n), rotulo: `nos próximos ${m[1]} ${m[2]}` } }
  if (/\bproximo mes\b/.test(t)) return { de: h, ate: mais(30), rotulo: 'no próximo mês' }
  if (/\bproxima semana\b/.test(t)) return { de: h, ate: mais(7), rotulo: 'na próxima semana' }
  if (/\b(neste|este|esse|nesse) mes\b/.test(t)) return { de: h, ate: fimDoMes(ano, mesAtual), rotulo: 'neste mês' }
  if (/\bate o (fim|final) do ano\b/.test(t)) return { de: h, ate: `${ano}-12-31`, rotulo: 'até o fim do ano' }
  if ((m = t.match(/\bate (?:o dia |dia )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) {
    const mm = Number(m[2]) - 1, a = proximoAno(mm, m[3]), d = iso(new Date(Date.UTC(a, mm, Number(m[1]))))
    return { de: h, ate: d < h ? h : d, rotulo: `até ${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}` }
  }
  if ((m = t.match(new RegExp(`\\bate (?:o (?:fim|final) de |o mes de |fim de )?${RE_MES}(?: de (\\d{4}))?\\b`)))) { const mm = mesDe(m[1]), a = proximoAno(mm, m[2]); return { de: h, ate: fimDoMes(a, mm), rotulo: `até ${MESES_NOME[mm].replace('marco', 'março')}` } }
  if ((m = t.match(new RegExp(`\\b(?:em|no mes de|durante|para) ${RE_MES}(?: de (\\d{4}))?\\b`)))) {
    const mm = mesDe(m[1]), a = proximoAno(mm, m[2]), ini = iso(new Date(Date.UTC(a, mm, 1)))
    return { de: ini < h ? h : ini, ate: fimDoMes(a, mm), rotulo: `em ${MESES_NOME[mm].replace('marco', 'março')}` }
  }
  return { de: h, ate: mais(90), rotulo: 'nos próximos 90 dias' }
}
// finalidade e produto do crédito citados na frase
export function linhaDeCredito(t) {
  const finalidade = /\bcusteio\b/.test(t) ? 'custeio' : /\binvestimento\b/.test(t) ? 'investimento' : /\bcomercializacao\b/.test(t) ? 'comercializacao' : ''
  const P = [['soja', 'soja'], ['milho', 'milho'], ['trigo', 'trigo'], ['arroz', 'arroz'], ['feijao', 'feijao'], ['aveia', 'aveia'], ['canola', 'canola'], ['cevada', 'cevada'], ['bovinos?|gado|pecuaria', 'bovinos'],
    ['maquinas?|implementos', 'maquinas'], ['tratore?s?', 'trator'], ['colheitadeiras?|colhedeiras?', 'colheitadeiras'], ['armazens?|silos?', 'armazem'], ['correcao (intensiva )?do solo|calcario', 'correcao']]
  const p = P.find(([re]) => new RegExp(`\\b(${re})\\b`).test(t))
  return { finalidade, produto: p ? p[1] : '' }
}

// "o que você aprendeu", "aprendizado da VAL"
const RE_APRENDEU = /\b(o que (voce|vc|a val|os agentes) (ja )?(aprendeu|aprenderam)|aprendizado (da val|dos agentes)|painel (de|do) aprendizado|como (a val|voce|vc|os agentes) (esta|estao|vem|vao) (aprendendo|melhorando)|o que a equipe (ja )?ensinou)\b/
// "aprenda: FOB é …", "anote que FOB significa …"
const RE_ENSINE = /^\s*(?:val[,:]?\s+)?(?:aprenda|aprende|anote|anota|memorize|grave|guarde)(?:\s+que)?\s*[:,-]?\s*(.{2,60}?)\s+(?:é|e|eh|significa|quer dizer|=)\s+(.{10,})$/is

export function createValLocal({ consultas, aprendizado = null }) {
  const status = () => ({ disponivel: true, motor: 'local', modelo: 'VAL (Geomap, sem custo por pergunta)', limiteDia: null, agentes: AGENTES })

  // município citado na frase: o nome mais comprido que aparece inteiro
  let muns = null
  const municipios = () => (muns ||= consultas.municipios().map(m => ({ ...m, chave: ` ${limpo(m.nome).replace(/-/g, ' ')} ` })).sort((a, b) => b.chave.length - a.chave.length))
  const acharMunicipio = t => { const s = ` ${t.replace(/[-,;:!?.]/g, ' ')} `; return municipios().find(m => s.includes(m.chave)) || null }
  // todos os municípios citados ("entre São Luiz Gonzaga e São Miguel das Missões"), na ordem da frase
  const acharMunicipios = t => {
    let s = ` ${t.replace(/[-,;:!?.]/g, ' ')} `; const achados = []
    for (const m of municipios()) { const i = s.indexOf(m.chave); if (i >= 0) { achados.push({ m, i }); s = s.slice(0, i + 1) + '#'.repeat(m.chave.length - 2) + s.slice(i + m.chave.length - 1) } }
    return achados.sort((a, b) => a.i - b.i).map(x => x.m)
  }

  function filtros(t) {
    const f = {}
    if (RE_NAO_CLIENTE.test(t)) f.so_nao_clientes = true
    if (/\b(so|somente|apenas) (as )?empresas?\b/.test(t)) f.tipo = 'empresa'
    else if (/\b(so|somente|apenas) (as )?(pessoas?|produtores pessoa)\b/.test(t)) f.tipo = 'pessoa'
    const ha = t.match(/\b(?:acima de|mais de|com mais de|pelo menos|minimo de)\s*(\d+(?:[.,]\d+)?)\s*(?:ha|hectares?)\b/); if (ha) f.area_min_ha = Number(ha[1].replace(/\./g, '').replace(',', '.'))
    const pt = t.match(/\b(?:acima de|mais de|com mais de|pelo menos|minimo de)\s*(\d+(?:[.,]\d+)?)\s*(mil )?(?:t|ton|toneladas?)\b/); if (pt) f.potencial_min_t = Number(pt[1].replace(/\./g, '').replace(',', '.')) * (pt[2] ? 1000 : 1)
    if (/\b(mais perto|mais proxim|por distancia|ordem de distancia)/.test(t)) f.ordenar = 'distancia'
    const lim = t.match(/\b(\d{1,2}) (maiores|principais|primeiros)\b/); if (lim) f.limite = Math.min(60, Number(lim[1]))
    return f
  }
  // lugar do raio: o que vem depois do km (ou de "ao redor de"), até onde começam os filtros; " em <Município>" no fim vira o município
  function lugarDoRaio(original, t) {
    let resto = ''
    const mk = t.match(RE_KM)
    if (mk) resto = t.slice(mk.index + mk[0].length)
    else { const mr = t.match(/\b(?:ao redor|em volta|em torno|perto|proximo|arredores|raio|saindo|partindo|a partir)\b/); if (mr) resto = t.slice(mr.index + mr[0].length) }
    resto = (' ' + resto).replace(FIM_LUGAR, '').trim()
    for (let i = 0; i < 5; i++) resto = resto.replace(/^[,.;:\s]+/, '').replace(/^(?:de|da|do|das|dos|a|ao|em|a partir|partir|saindo|partindo|desde|redor|volta|torno|nossa|nosso|minha|meu)\b\s*/, '')
    resto = resto.replace(/[,.;:\s]+$/, '')
    let municipio = ''
    const mEm = resto.match(/^(.*\S)\s+em\s+(.+)$/)
    if (mEm) { const m = acharMunicipio(mEm[2]); if (m) { municipio = m.nome; resto = mEm[1] } }
    return { lugar: resto.trim(), municipio }
  }

  async function perguntar({ pergunta, agente: agentePedido = '' }, { aoPasso = () => {} } = {}) {
    const t0 = Date.now(), original = String(pergunta || '').trim().slice(0, 600)
    if (!original) throw new Error('Escreva a pergunta.')
    const t = limpo(original), passos = []
    const passo = texto => { passos.push(texto); aoPasso({ texto, n: passos.length }) }
    const querArquivo = RE_ARQUIVO.test(t)
    if (aprendizado) await aprendizado.preparar().catch(() => null)
    const palavras = aprendizado ? moldeDe(original) : []
    let r = null, aprendida = null, me
    if (/^(oi|ola|bom dia|boa tarde|boa noite|ajuda|help|o que (voce|vc) faz)\b/.test(t) || /^como (funciona|usar)( a val| o geomap| voce| isso)?$/.test(t) || t.length < 3) r = ajuda()
    else if (RE_APRENDEU.test(t)) r = await painelAprendizado()
    else if ((me = original.match(RE_ENSINE))) r = await ensinarConceito(me)
    else if (/\b(glossario|o que (voce|vc|a val) (sabe|explica)|lista de conceitos|quais conceitos)\b/.test(t)) r = { texto: glossario(), agente: 'consultor' }
    // agente pedido pela tela (ou pela IA): roda direto; depois, o que a equipe ensinou ("perguntas assim são do
    // Agente X"); senão, conceito ("o que é CPR") e os agentes pela frase
    if (!r && agentes.ids.has(agentePedido)) r = await agentes.rodar(agentePedido, original, t, passo)
    if (!r && aprendizado && palavras.length) {
      const rota = await aprendizado.rotaAprendida(palavras).catch(() => null)
      if (rota && agentes.ids.has(rota.agente)) { r = await agentes.rodar(rota.agente, original, t, passo); if (r) aprendida = rota }
    }
    if (!r && RE_CONCEITO.test(t)) { const kb = respostaConhecimento(original); if (kb) r = { texto: kb.texto, agente: 'consultor' } }
    if (!r) { const id = agentes.detectar(t); if (id) r = await agentes.rodar(id, original, t, passo) }
    if (r) { /* respondido por um agente */ }
    else if (RE_PIVO.test(t) && !RE_FICHA.test(t)) r = await pivos(original, t, passo)
    else if (RE_DADOS.test(t)) r = dadosDaBase()
    else if (RE_GARANTIA.test(t) && !RE_KM.test(t)) r = await garantias(original, t, passo)
    else if (RE_RISCO.test(t) && !RE_FICHA.test(t) && !/\b(roteiro|rota|itinerario|percurso)\b/.test(t)) r = await carteiraRisco(original, t, passo)
    else if (RE_RADAR.test(t) && !RE_FICHA.test(t) && !/\b(roteiro|rota|itinerario|percurso)\b/.test(t)) r = await radar(original, t, passo)
    else if (RE_FORCA.test(t) && !RE_FICHA.test(t) && !RE_ROTEIRO.test(t) && !acharMunicipios(t).length) r = await mercadoRS(original, t, passo)
    else if (RE_MERCADO.test(t) && !RE_FICHA.test(t) && !RE_ROTEIRO.test(t)) r = await mercado(original, t, passo)
    else if (RE_ONDE.test(t) && !RE_ANALISE.test(t) && !RE_ROTEIRO.test(t) && !RE_CREDITO.test(t) && !/\bprodutor/.test(t)) r = await lugares(original, t, passo)
    else if (RE_CONCORRENTE.test(t) && !(RE_ROTEIRO.test(t) && !/\b(plano de acao|analis|concorren)/.test(t)) && !RE_CREDITO.test(t) && !RE_FICHA.test(t)) r = await concorrente(original, t, passo)
    else if (RE_ROTEIRO.test(t) && !RE_FICHA.test(t)) r = await roteiro(original, t, passo)
    else if (RE_CREDITO.test(t) && !RE_FICHA.test(t)) r = await creditoVencendo(original, t, passo)
    else if (RE_FICHA.test(t) && !RE_KM.test(t)) r = await fichaPorNome(original, t, passo)
    else if (/\bmatricula\b/.test(t) && /\d/.test(t)) r = await porMatricula(original, t, passo)
    else if (RE_KM.test(t) || RE_RAIO.test(t)) r = /\b(quanto|potencial|grao|graos|armazem|armazenagem|safra|fatia|participacao|mercado)\b/.test(t) && !/\bprodutor/.test(t) ? await graoNoRaio(original, t, passo) : await produtoresNoRaio(original, t, passo)
    else if (/\b(onde (fica|ficam|sao|estao|esta|tem)|unidades|filiais|armazens|silos)\b/.test(t) && !/\bprodutor/.test(t)) r = await lugares(original, t, passo)
    else if (/\b(meus clientes|nossos clientes|clientes do val|carteira)\b/.test(t)) r = await carteira(t, passo)
    else if (/\b(produtor|produtores|prospect|maiores|quem planta|potencial)\b/.test(t) && acharMunicipio(t)) r = await produtoresMunicipio(t, passo)
    else {
      // antes da busca por nome: um pedido que a equipe ensinou com outro nome ("o Fulano paga em dia?")
      if (aprendizado && palavras.length) {
        const rota = await aprendizado.rotaAprendida(palavras, { fraca: true }).catch(() => null)
        if (rota && agentes.ids.has(rota.agente)) { r = await agentes.rodar(rota.agente, original, t, passo); if (r) aprendida = rota }
      }
      if (!r) r = await porNome(original, t, passo)
    }
    // pergunta que a VAL não entendeu: fica anotada para a equipe ensinar (e para quem cuida do Geomap)
    if (r.naoEntendeu && aprendizado && palavras.length) await aprendizado.registrarLacuna(original, palavras).catch(() => null)
    if (aprendida) r.texto += `\n\nA VAL chamou o ${NOME_AGENTE[aprendida.agente]} porque a equipe ensinou que perguntas assim são dele.`
    const refs = await consultas.referencias({ i: r.marcas?.i || [], p: r.marcas?.p || [], v: r.marcas?.v || [], u: r.marcas?.u || [], m: r.marcas?.m || [] })
    const mapa = { i: Object.keys(refs.i), p: Object.keys(refs.p), v: Object.keys(refs.v || {}), u: Object.keys(refs.u || {}), circulos: r.circulos || [], ...(r.rota ? { rota: r.rota } : {}), ...(r.rotas?.length > 1 ? { rotas: r.rotas } : {}), ...(r.contornos ? { contornos: r.contornos } : {}), ...(r.panorama ? { panorama: r.panorama } : {}) }
    let texto = r.texto.replace(/\[\[([imepvu]):([^\]\s|]{1,80})\]\]/g, (tudo, tp, id) => (refs[tp]?.[id] ? tudo : ''))
    if (r.arquivos?.length && querArquivo) texto += '\n\nOs arquivos estão prontos nos botões abaixo.'
    const agente = r.agente && NOME_AGENTE[r.agente] ? { id: r.agente, nome: NOME_AGENTE[r.agente] } : null
    return { resposta: texto, referencias: refs, mapa, arquivos: r.arquivos || [], navegacao: r.navegacao || [], passos, agente, motor: 'local', ms: Date.now() - t0, cortada: false, recusou: false, uso: null, modelo: 'VAL',
      aprender: aprendizado ? { naoEntendeu: Boolean(r.naoEntendeu), aprendida: aprendida ? { agente: aprendida.agente } : null } : null,
      registro: r.registro || null, paradas: r.paradas?.length ? r.paradas : null, painel: r.painel || null }
  }

  const arquivos = (params, rotulo = 'a lista') => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)])).toString()
    return [{ rotulo: 'Excel (.xlsx)', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: `${rotulo} com áreas, matrículas e coordenadas` },
      { rotulo: 'PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'página pronta para imprimir ou salvar em PDF' }]
  }
  const linhaProd = x => `${x.nome} [[p:${x.id}]] — ${x.municipio}${x.km != null ? ` · ${fmt(x.km, 1)} km a ${x.rumo}` : ''}${x.areaHa ? ` · ${fmt(x.areaHa)} ha` : ''}${x.potencialT ? ` · ~${tCurto(x.potencialT)}` : ''}${x.cliente ? ` · **cliente** (${x.cliente.nome || x.cliente})` : ''}`

  async function produtoresNoRaio(original, t, passo) {
    const { lugar, municipio } = lugarDoRaio(original, t), km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30, f = filtros(t)
    if (!lugar && !municipio) return { texto: 'Me diga o centro do raio: o nome da unidade, do concorrente ou do município. Ex.: "produtores num raio de 30 km da Cotrijal em Não-Me-Toque".' }
    passo(`Mapeando produtores a ${fmt(km)} km de ${lugar || municipio}${municipio && lugar ? ` (${municipio})` : ''}`)
    let d
    try { d = await consultas.produtoresRaio({ lugar: lugar || municipio, municipio: lugar ? municipio : '', km, ...f, limite: f.limite || 25 }) } catch (e) { return { texto: e.message } }
    const c = d.centros, b = d.produtoresDaBase
    const centroTxt = c.length > 1 ? `**${c[0].nome}** (todas as ${c.length} unidades com armazém na CONAB${d.unidadesDaEmpresa > c.length ? `, de ${d.unidadesDaEmpresa}` : ''})` : `**${c[0].nome}**${c[0].municipio ? ` (${c[0].tipo.toLowerCase()} em ${c[0].municipio})` : ''}`
    const L = [`Num raio de **${fmt(km)} km** de ${centroTxt}${c.length === 1 && c[0].id ? ` [[u:${c[0].id}]]` : ''}: **${plural(b.total, 'produtor', 'produtores')}** da base com pino, somando ~${tCurto(b.potencialT)} na safra média${f.so_nao_clientes ? ' (só os que ainda não são clientes)' : `; ${fmt(b.naoClientes)} ainda não são clientes (~${tCurto(b.potencialNaoClientesT)})`}. ${d.clientesVal.length ? `Clientes do VAL no raio: ${d.clientesVal.slice(0, 6).map(x => `${x.nome} [[v:${x.id}]]`).join(', ')}${d.clientesVal.length > 6 ? ` e mais ${d.clientesVal.length - 6}` : ''}.` : 'Nenhum cliente do VAL com pino ou área no raio.'}`]
    if (b.itens.length) L.push('', f.ordenar === 'distancia' ? 'Os mais perto:' : 'Os de maior potencial:', ...b.itens.slice(0, f.limite || 15).map((x, i) => `${i + 1}. ${linhaProd(x)}`))
    const alertas = c.filter(x => x.alerta)
    if (alertas.length) L.push('', `⚠ Atenção: ${alertas.length === 1 ? alertas[0].alerta : `em ${alertas.length} unidades a coordenada da CONAB fica fora do município declarado`}. Se a unidade fica em outro lugar, marque a posição certa no mapa (clique direito → Marcar unidade aqui) ou peça o raio pelo município.`)
    if (d.alternativas?.length && c.length === 1) L.push('', `Também achei: ${d.alternativas.slice(0, 4).map(a => `${a.nome}${a.municipio ? ` (${a.municipio})` : ''}`).join('; ')}. Diga o município para trocar o centro.`)
    L.push('', 'Os nomes são pistas de cadastros públicos (SIGEF, CONAB, CNPJ, outorga de água): confirme com o produtor. O mapa mostra o círculo, os produtores (verde), os clientes (azul) e as unidades.')
    return {
      texto: L.join('\n'),
      marcas: { p: b.itens.map(x => x.id), v: d.clientesVal.map(x => x.id), u: c.map(x => x.id).filter(Boolean) },
      circulos: c.map(x => ({ lat: x.lat, lng: x.lng, km, nome: x.nome })),
      arquivos: arquivos({ tipo: 'raio', lugar: lugar || municipio, municipio: lugar ? municipio : '', km, nc: f.so_nao_clientes, tp: f.tipo, potMin: f.potencial_min_t, areaMin: f.area_min_ha, ord: f.ordenar }, 'Produtores do raio')
    }
  }

  async function graoNoRaio(original, t, passo) {
    const { lugar, municipio } = lugarDoRaio(original, t), km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30
    passo(`Somando grão, clientes e armazéns a ${fmt(km)} km de ${lugar || municipio}`)
    let d
    try { d = await consultas.raioLugar({ lugar: lugar || municipio, municipio: lugar ? municipio : '', km }) } catch (e) { return { texto: e.message } }
    const L = [`Num raio de **${fmt(km)} km** de **${d.centro.nome}**: ${fmt(d.imoveisCar)} imóveis no CAR, ${fmt(d.lavouraEstimadaHa)} ha de lavoura estimada e **~${tCurto(d.potencialMediaT)}** de potencial na safra média (${tCurto(d.potencialAnoBomT)} em ano bom).`,
      `O VAL tem **${fmt(d.val.fatiaDoPotencialPct, 1)}%** desse potencial (${plural(d.val.produtoresComArea, 'produtor', 'produtores')} com área vinculada).`,
      d.armazens.capacidadeT ? `Os armazéns da CONAB no raio guardam ${tCurto(d.armazens.capacidadeT)}, ${fmt(d.armazens.safraQueCabePct)}% da safra possível${d.armazens.safraQueCabePct < 100 ? ': falta armazém' : ': sobra armazém'}. Maiores: ${d.armazens.maiores.slice(0, 4).map(a => `${a.nome} (${tCurto(a.capacidadeT)}, ${fmt(a.km, 1)} km)`).join('; ')}.` : 'Não há armazém da CONAB com endereço no raio.',
      '', 'Por distância:', ...d.faixas.map(f => `- ${f.km} km: ~${tCurto(f.potencialT)}, ${f.comValPct}% com o VAL${f.armazemT ? `, armazéns ${tCurto(f.armazemT)}` : ''}`)]
    if (d.maioresSemCliente.length) L.push('', 'Maiores áreas sem cliente:', ...d.maioresSemCliente.slice(0, 8).map((x, i) => `${i + 1}. ${x.nome || 'Sem nome no registro'} [[i:${x.id}]] — ${x.municipio} · ${fmt(x.areaHa)} ha · ~${tCurto(x.potencialT)} · ${fmt(x.km, 1)} km`))
    return { texto: L.join('\n'), marcas: { i: d.maioresSemCliente.map(x => x.id), u: d.centro.id ? [d.centro.id] : [] }, circulos: [{ lat: d.centro.lat, lng: d.centro.lng, km, nome: d.centro.nome }],
      arquivos: arquivos({ tipo: 'raio', lugar: lugar || municipio, municipio: lugar ? municipio : '', km }, 'Produtores do raio') }
  }

  async function produtoresMunicipio(t, passo) {
    const m = acharMunicipio(t), f = filtros(t)
    passo(`Procurando produtores da base em ${m.nome}`)
    const d = await consultas.produtoresBase({ municipios: [m.nome], so_nao_clientes: f.so_nao_clientes === true, tipo: f.tipo, area_min_ha: f.area_min_ha, potencial_min_t: f.potencial_min_t, ordenar: 'potencial', limite: f.limite || 15 })
    const L = [`Em **${m.nome}** [[m:${m.cod}]] há **${plural(d.total, 'produtor', 'produtores')}** da base${f.so_nao_clientes ? ' que ainda não são clientes' : ''} (${fmt(d.comPin)} com pino no mapa). Os de maior potencial:`, '',
      ...d.itens.map((x, i) => `${i + 1}. ${linhaProd(x)}`), '', 'Os nomes são pistas de cadastros públicos: confirme com o produtor.']
    return { texto: L.join('\n'), marcas: { p: d.itens.map(x => x.id), m: [m.cod] }, arquivos: arquivos({ tipo: 'municipio', municipio: m.nome, nc: f.so_nao_clientes, tp: f.tipo, potMin: f.potencial_min_t, areaMin: f.area_min_ha }, `Produtores de ${m.nome}`) }
  }
  // os agentes usam as mesmas consultas e os ajudantes de frase desta VAL
  const agentes = createAgentes({ consultas, h: { acharMunicipio, acharMunicipios, acharProdutor, lugarDoRaio }, aprendizado })
  agentes.ids = new Set(AGENTES.map(a => a.id))
  // o molde da pergunta para o aprendizado: as palavras que contam, sem os municípios citados
  const moldeDe = pergunta => palavrasDoMolde(pergunta, { municipios: acharMunicipios(limpo(pergunta)).map(m => m.nome) })
  // o pedido sem o nome do produtor, para os agentes que pedem um nome (visita, crédito, socioambiental de um produtor)
  const pedidoDe = (pergunta, agente) => {
    if (!['visita', 'credito', 'socioambiental'].includes(agente)) return []
    const t = limpo(pergunta), nome = nomeDoAlvo(t, acharMunicipio(t), RE_AGENTE[agente])
    if (nome.length < 3) return []
    const doNome = new Set(palavrasDoMolde(nome)), p = moldeDe(pergunta)
    return p.filter(w => !doNome.has(w))
  }

  async function painelAprendizado() {
    if (!aprendizado) return { texto: 'O aprendizado da VAL precisa do banco do Geomap, que não está ligado neste servidor.' }
    const d = await aprendizado.painel({ nomeAgente: NOME_AGENTE })
    return { texto: textoDoPainel(d, { nomeAgente: NOME_AGENTE }), painel: { verbetes: d.verbetes.map(v => ({ id: v.id, titulo: v.titulo })) },
      arquivos: [{ rotulo: 'Aprendizado em Excel', formato: 'xlsx', url: '/api/geo/val/arquivo?formato=xlsx&tipo=aprendizado', descricao: 'avaliações, perguntas não entendidas, ensinadas, conceitos, visitas e pesos', legenda: 'Tudo o que a equipe registrou, para quem cuida do Geomap' }] }
  }
  async function ensinarConceito(m) {
    if (!aprendizado) return { texto: 'Para a VAL aprender conceitos, o servidor precisa do banco do Geomap.' }
    const termo = m[1].replace(/^(?:o|a|os|as|um|uma)\s+/i, '').replace(/["“”]/g, '').trim(), texto = m[2].trim().replace(/^./, c => c.toUpperCase())
    try { await aprendizado.adicionarVerbete({ titulo: termo, termos: [termo], texto }) } catch (e) { return { texto: e.message } }
    return { texto: `Anotado. Quando alguém perguntar “o que é ${termo}”, o Agente Consultor responde:\n\n**${termo.replace(/^./, c => c.toUpperCase())}** — ${texto}\n\nPara corrigir, ensine de novo com o mesmo termo; para apagar, peça “o que você aprendeu?”.`, agente: 'consultor' }
  }

  async function carteira(t, passo) {
    const m = acharMunicipio(t)
    passo(`Consultando a carteira do VAL${m ? ` em ${m.nome}` : ''}`)
    const d = await consultas.produtoresVal({ municipios: m ? [m.nome] : [], limite: 40 })
    const L = [`**${plural(d.total, 'cliente', 'clientes')}** do VAL${m ? ` em ${m.nome}` : ''}:`, '', ...d.itens.map(x => `- ${x.nome} [[v:${x.id}]] — ${x.municipio}${x.areasVinculadas ? ` · ${plural(x.areasVinculadas, 'área vinculada', 'áreas vinculadas')}` : ' · sem área vinculada'}${x.consultor ? ` · ${x.consultor}` : ''}`)]
    return { texto: L.join('\n'), marcas: { v: d.itens.map(x => x.id), m: m ? [m.cod] : [] }, arquivos: m ? arquivos({ tipo: 'municipio', municipio: m.nome }, `Produtores de ${m.nome}`) : [] }
  }

  async function lugares(original, t, passo) {
    const m = acharMunicipio(t)
    // num raio, o lugar do raio não é o nome procurado ("armazéns concorrentes a 30 km da nossa unidade de X")
    const raio = (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d)\b/.test(t)) ? lugarDoRaio(original, t) : null
    const nome = raio?.lugar ? '' : empresaDaFrase(t, m)
    // sem nome de empresa: todos os armazéns (concorrentes) do município ou do raio, juntos por empresa
    if (!nome && (m || raio?.lugar)) {
      passo(`Listando os armazéns e unidades ${raio?.lugar ? `a ${fmt(Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30)} km de ${raio.lugar}` : `em ${m.nome}`}`)
      let d
      try { d = await consultas.armazensArea(raio?.lugar ? { lugar: raio.lugar, municipio: raio.municipio, km: Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30 } : { municipios: acharMunicipios(t).map(x => x.nome) }) } catch (e) { return { texto: e.message } }
      if (!d.itens.length) return { texto: `Não há armazém da CONAB nem unidade cadastrada ${d.centro ? `a ${fmt(d.km)} km de ${d.centro.nome}` : `em ${d.escopo}`}.` }
      const L = [`**Armazéns e unidades ${d.centro ? `a ${fmt(d.km)} km de ${d.centro.nome}` : `em ${d.escopo}`}**: ${plural(d.total, 'unidade', 'unidades')} de ${plural(d.empresas.length, 'empresa', 'empresas')}, ${tCurto(d.capacidadeT)} de capacidade (CONAB).`, '',
        ...d.empresas.slice(0, 15).map(g => `- **${g.nome}** (${g.dono.toLowerCase()}): ${plural(g.unidades, 'unidade', 'unidades')}${g.capacidadeT ? `, ${tCurto(g.capacidadeT)}` : ''} · ${g.municipios.slice(0, 3).join(', ')} ${g.ids.slice(0, 4).map(id => `[[u:${id}]]`).join(' ')}`),
        ...(d.empresas.length > 15 ? [`… e mais ${d.empresas.length - 15} empresas.`] : []), '',
        'Os losangos no mapa são as unidades (clique para o raio de captação). Para saber de onde vem o grão de uma delas e o plano de ação, peça "analise o concorrente <nome>".']
      return { texto: L.join('\n'), marcas: { u: d.itens.slice(0, 120).map(x => x.id) }, circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [] }
    }
    if (!nome) return { texto: 'De quem são as unidades? Diga o nome da empresa (ex.: "onde ficam as unidades da C.Vale, da Coopatrigo e da 3 Tentos") ou o município ("onde ficam os concorrentes em São Luiz Gonzaga").' }
    // uma ou várias empresas na frase ("todas as unidades da CVale, Coopatrigo, 3 Tentos"), na ordem em que vieram
    const nomes = candidatosEmpresa(t, m).sort((a, b) => t.indexOf(a.split(' ')[0]) - t.indexOf(b.split(' ')[0]))
    passo(`Procurando ${nomes.map(n => `“${n}”`).join(', ')} entre os armazéns da CONAB e as unidades cadastradas`)
    let grupos
    try { grupos = await consultas.unidadesDasEmpresas({ nomes, municipio: m?.nome || '' }) } catch (e) { return { texto: e.message } }
    // não é unidade nem armazém: pode ser uma fazenda ou um produtor ("onde fica a Fazenda Boa Vista")
    if (!grupos.length) return porNome(original, t, passo)
    const todas = /\b(todas|todos|lista completa|completa|cada uma)\b/.test(t) || grupos.length > 1, max = todas ? 80 : 25
    const L = []
    for (const g of grupos) {
      L.push(`**${g.nome}** — ${plural(g.unidades, 'unidade', 'unidades')}${g.capacidadeT ? `, ${tCurto(g.capacidadeT)} de capacidade` : ''}, em ${plural(g.municipios.length, 'município', 'municípios')}${limpo(g.nome).replace(/[^a-z0-9]/g, '').includes(g.busca.replace(/[^a-z0-9]/g, '')) ? '' : ` (busquei “${g.busca}”)`}:`)
      L.push(...g.itens.slice(0, max).map(x => `- ${x.municipio || x.nome} [[u:${x.id}]]${x.capacidadeT ? ` · ${fmt(x.capacidadeT)} t` : ''}${x.especie ? ` · ${x.especie}` : ''} · ${x.ponto[1].toFixed(5)}, ${x.ponto[0].toFixed(5)}`))
      if (g.itens.length > max) L.push(`… e mais ${g.itens.length - max} no Excel.`)
      L.push('')
    }
    const naoAchei = nomes.filter(n => !grupos.some(g => g.busca === n) && nomes.length > 1 && n.split(' ').length <= 3)
    if (naoAchei.length && grupos.length) L.push(`Não achei ${naoAchei.map(n => `“${n}”`).join(', ')} nos armazéns da CONAB: confira o nome (como está no armazém) ou cadastre a unidade no mapa.`, '')
    L.push(`Os losangos no mapa marcam onde ficam; clique numa unidade para o raio de captação. O Excel e o PDF trazem todas as unidades com capacidade e coordenadas.${grupos.some(g => g.empresa) ? ` Para saber de onde vem o grão e montar o plano de ação, peça "analise o concorrente ${grupos.find(g => g.empresa).busca}".` : ''}`)
    const q = new URLSearchParams({ tipo: 'unidades', nome: grupos.map(g => g.busca).join('|'), ...(m ? { municipio: m.nome } : {}) }).toString()
    return { texto: L.join('\n'), marcas: { u: grupos.flatMap(g => g.itens.map(x => x.id)).slice(0, 400) },
      arquivos: [{ rotulo: 'Unidades em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'todas as unidades com capacidade e coordenadas', legenda: 'Todas as unidades: empresa, município, capacidade, armazenagem, latitude, longitude e link do Google Maps' },
        { rotulo: 'Unidades em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'lista para imprimir ou salvar em PDF' }] }
  }

  async function porMatricula(original, t, passo) {
    const numero = (t.match(/matricula\s*(?:n[o.]?|numero)?\s*([\d.\-/ ,e]+)/) || [])[1]?.trim() || ''
    const m = acharMunicipio(t)
    passo(`Procurando a matrícula ${numero}${m ? ` em ${m.nome}` : ''}`)
    const d = await consultas.matricula({ numero, municipio: m?.nome || '' })
    if (!d.itens.length) return { texto: `Não achei a matrícula ${numero}${m ? ` em ${m.nome}` : ''} nas parcelas do SIGEF e nos CAR com matrícula. O CAR nem sempre traz a matrícula; tente pelo nome da fazenda.` }
    const L = [`Matrícula **${numero}**${m ? ` em ${m.nome}` : ''}: ${plural(d.itens.length, 'área', 'áreas')} na base.`, '', ...d.itens.slice(0, 20).map(x => `- ${x.nome || 'Sem nome no registro'} [[i:${x.id}]] — ${x.fonte} · ${x.municipio} · ${fmt(x.areaHa, 1)} ha${x.cns ? ` · cartório ${x.cns}` : ''}`)]
    return { texto: L.join('\n'), marcas: { i: d.itens.map(x => x.id) }, arquivos: arquivos({ tipo: 'matricula', numero, municipio: m?.nome || '' }, `Matrícula ${numero}`) }
  }

  async function porNome(original, t, passo) {
    const m = acharMunicipio(t)
    let nome = t.replace(/\b(onde fica|onde esta|onde ficam|ache|achar|procure|procurar|busque|buscar|encontre|mostre|areas? d[aoe]s?|terras? d[aoe]s?|imoveis d[aoe]s?|fazendas? d[aoe]s?|produtor|quem e|o|a|os|as|e gere.*|gere.*|em pdf.*|em excel.*)\b/g, ' ').replace(/\s+/g, ' ').trim()
    if (m) nome = (' ' + nome + ' ').replace(m.chave.trim(), ' ').replace(/\s(em|no|na|de)\s*$/, '').trim()
    if (nome.length < 3) return { ...ajuda(), naoEntendeu: true }
    passo(`Procurando “${nome}” nos cadastros`)
    // com município na frase: primeiro só nele; sem nada lá, no estado todo
    let d = m ? await consultas.buscarNome({ nome, municipio: m.nome, estrito: true }) : null
    if (!d || !(d.imoveisComPistaDoNome?.length || d.produtoresDaBase?.length || d.produtoresVal?.length)) d = await consultas.buscarNome({ nome, municipio: m?.nome || '' })
    const doMun = x => (m && x.municipio === m.nome ? 0 : 1)   // com município na frase, as áreas dele vêm primeiro
    const im = [...(d.imoveisComPistaDoNome || [])].sort((a, b) => doMun(a) - doMun(b)), pros = d.produtoresDaBase || [], val = d.produtoresVal || []
    if (!im.length && !pros.length && !val.length) {
      // não é nome de ninguém: pode ser um conceito ("CPR", "LTV", "reserva legal")
      const kb = respostaConhecimento(original)
      if (kb) return { texto: kb.texto, agente: 'consultor' }
      return { texto: `Não achei “${nome}”${m ? ` em ${m.nome}` : ''} nas áreas do SIGEF, no Censo, nos produtores da base nem na carteira. Tente outro pedaço do nome ou o sobrenome.${aprendizado ? ' Se era um pedido para um dos agentes, toque nele em **Ensinar a VAL** logo abaixo: da próxima vez ela acerta.' : ''}\n\n${ajuda().texto}`, naoEntendeu: true }
    }
    // achou algo, mas o pedido tem cara de pergunta (ou só achou imóvel sem nome): mostra o que achou e conta como
    // "não entendi", para a equipe ensinar e quem cuida do Geomap ver
    const pareceFrase = /\b(qual|quais|quanto|quantos|quantas|como|quando|porque|por que|preco|precos|cotacao|hoje|amanha|ontem|devo|posso|pode|consigo|existe|vale a pena)\b/.test(nome) || nome.split(' ').length > 6
    const naoEntendeu = pareceFrase || (!val.length && !pros.length && im.every(x => !x.nome))
    const L = [naoEntendeu ? `Não entendi o pedido. Procurei “${nome}” como nome${m ? ` em ${m.nome}` : ''} e achei só isto:` : `Para “${nome}”${m ? ` em ${m.nome}` : ''}:`]
    if (val.length) L.push('', 'Na carteira do VAL:', ...val.slice(0, 5).map(x => `- ${x.nome} [[v:${x.id}]] — ${x.municipio}`))
    if (pros.length) L.push('', 'Produtores da base:', ...pros.slice(0, 8).map(x => `- ${linhaProd(x)}`))
    if (im.length) L.push('', 'Áreas com o nome:', ...im.slice(0, 10).map(x => `- ${x.nome || 'Sem nome'} [[i:${x.id}]] — ${x.fonte} · ${x.municipio} · ${fmt(x.areaHa, 1)} ha${x.matricula ? ` · mat. ${x.matricula}` : ''}`))
    if (val.length || pros.length) { const um = val[0] || pros[0]; L.push('', `Para a ficha completa (áreas, matrículas, crédito, EUDR e o que fica perto), peça "ficha de ${um.nome}${um.municipio ? ` em ${um.municipio}` : ''}".`) }
    if (naoEntendeu && aprendizado) L.push('', 'Se era um pedido para um dos agentes, toque nele em **Ensinar a VAL** logo abaixo. Se nenhum serve, a pergunta já ficou anotada para quem cuida do Geomap.')
    return { texto: L.join('\n'), marcas: { i: im.map(x => x.id), p: pros.map(x => x.id), v: val.map(x => x.id) }, arquivos: naoEntendeu ? [] : arquivos({ tipo: 'nome', nome, municipio: m?.nome || '' }, `Áreas de ${nome}`), ...(naoEntendeu ? { naoEntendeu: true } : {}) }
  }

  // crédito rural vencendo: janela, finalidade/produto e escopo (meus clientes, raio de um lugar ou município)
  const realC = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : `R$ ${fmt(v)}`)
  const dataC = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
  function escopoDoCredito(original, t) {
    if (/\b((meus|nossos) clientes|minha carteira|nossa carteira|carteira|clientes do val)\b/.test(t) && !RE_NAO_CLIENTE.test(t)) return { carteira: true, rotulo: 'na carteira do VAL' }
    if (RE_KM.test(t) || RE_RAIO.test(t)) {
      const { lugar, municipio } = lugarDoRaio(original, t), km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30
      if (lugar || municipio) return { lugar: lugar || municipio, municipio: lugar ? municipio : '', km }
    }
    const m = acharMunicipio(t); if (m) return { municipios: [m.nome], municipioArq: m.nome, cod: m.cod }
    return null
  }
  async function creditoVencendo(original, t, passo) {
    const esc = escopoDoCredito(original, t)
    if (!esc) return { texto: 'Onde procuro? Diga o município, um raio ("a 30 km da Cotrijal em Não-Me-Toque") ou "meus clientes". Ex.: "quem tem custeio de soja vencendo até março em Santo Ângelo".' }
    const j = janelaDaFrase(t), l = linhaDeCredito(t), f = filtros(t), ord = /\b(mais cedo|primeiros? a vencer|por data|ordem de vencimento|vence primeiro)\b/.test(t) ? 'data' : 'valor'
    const pd = { ...esc, de: j.de, ate: j.ate, finalidade: l.finalidade, produto: l.produto, nc: f.so_nao_clientes === true, ordenar: ord }
    passo(`Somando o crédito rural (SICOR) que vence ${j.rotulo}${esc.carteira ? ' na carteira' : esc.lugar ? ` a ${fmt(esc.km)} km de ${esc.lugar}` : ` em ${esc.municipios[0]}`}`)
    let d
    try { d = await consultas.vencimentos(pd) } catch (e) { return { texto: e.message } }
    const tt = d.total, linha = [l.finalidade, l.produto].filter(Boolean).join(' de ')
    const onde = d.centro ? ` a ${fmt(d.km)} km de **${d.centro.nome}**${d.centro.id ? ` [[u:${d.centro.id}]]` : ''}` : esc.carteira ? ' na **carteira do VAL**' : ` em **${d.escopo}**${esc.cod ? ` [[m:${esc.cod}]]` : ''}`
    if (!d.itens.length) return { texto: `Não achei crédito rural${linha ? ` de ${linha}` : ''} vencendo de ${dataC(d.de)} a ${dataC(d.ate)}${onde}${f.so_nao_clientes ? ' entre quem ainda não é cliente' : ''}. Tente uma janela maior ("nos próximos 6 meses") ou tire o produto.`, circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [] }
    const L = [`**Crédito rural vencendo** de ${dataC(d.de)} a ${dataC(d.ate)}${linha ? ` (${linha})` : ''}${onde}: **${plural(tt.produtores, 'produtor', 'produtores')}**${tt.imoveisSemNome ? ` e ${plural(tt.imoveisSemNome, 'imóvel sem nome no CAR', 'imóveis sem nome no CAR')}` : ''}, **${realC(tt.valor)}** em ${plural(tt.operacoes, 'operação', 'operações')}${f.so_nao_clientes ? ' (só quem ainda não é cliente)' : tt.clientes && !esc.carteira ? `; ${plural(tt.clientes, 'já é cliente', 'já são clientes')} do VAL` : ''}.`]
    if (d.porMes.length > 1) L.push(`Por mês: ${d.porMes.slice(0, 8).map(m => `${m.rotulo} ${realC(m.valor)}`).join(' · ')}.`)
    if (d.porProduto.length) L.push(`Principais linhas: ${d.porProduto.slice(0, 4).map(p => `${p.finalidade.toLowerCase()} ${String(p.produto || '').toLowerCase()} ${realC(p.valor)}`.replace(/\s+/g, ' ')).join(' · ')}.`)
    L.push('', ord === 'data' ? 'Os primeiros a vencer:' : 'Os maiores valores:', ...d.itens.slice(0, f.limite || 15).map((x, i) => `${i + 1}. ${x.nome} [[${x.ref}:${x.id}]] — ${x.municipio} · **${realC(x.valor)}** em ${plural(x.operacoes, 'operação', 'operações')} · vence ${x.primeiroVencimento === x.ultimoVencimento ? `em ${dataC(x.primeiroVencimento)}` : `de ${dataC(x.primeiroVencimento)} a ${dataC(x.ultimoVencimento)}`} · ${x.produtos.slice(0, 2).join(', ')} · ${x.bancos.slice(0, 2).join(', ')}${x.areas.length > 1 ? ` · ${x.areas.length} imóveis${x.ligadosPeloCredito ? ` (${x.ligadosPeloCredito} pelo mesmo contrato)` : ''}` : ''}${x.km != null ? ` · ${fmt(x.km, 1)} km a ${x.rumo}` : ''}${x.cliente && x.ref !== 'v' ? ' · **cliente**' : ''}`))
    if (d.centro?.alerta) L.push('', `⚠ Atenção: ${d.centro.alerta}`)
    L.push('', `Fonte: Banco Central (SICOR). O tomador não é identificado: a ligação com o produtor é pelo CAR do imóvel financiado; a operação que financia vários imóveis conta uma vez, e os imóveis do mesmo contrato ficam juntos${tt.imoveisLigadosPeloCredito ? ` (${plural(tt.imoveisLigadosPeloCredito, 'imóvel sem nome foi ligado', 'imóveis sem nome foram ligados')} a um produtor assim)` : ''}. Vencimento é a data final contratada; renegociação e pagamento antecipado não aparecem.`)
    if (d.centro) L.push(`Para visitar: peça "roteiro com quem tem ${linha || 'crédito'} vencendo ${j.rotulo} a ${fmt(d.km)} km de ${esc.lugar}".`)
    const arq = { tipo: 'credito', de: d.de, ate: d.ate, lugar: esc.lugar, municipio: esc.lugar ? esc.municipio : esc.municipioArq, km: esc.lugar ? esc.km : '', carteira: esc.carteira, nc: f.so_nao_clientes, finalidade: l.finalidade, produto: l.produto, ord: ord === 'data' ? 'data' : '' }
    const q = new URLSearchParams(Object.entries(arq).filter(([, v]) => v !== undefined && v !== '' && v !== null && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)])).toString()
    const top = d.itens.slice(0, 40)
    return {
      texto: L.join('\n'),
      marcas: { p: top.filter(x => x.ref === 'p').map(x => x.id), v: top.filter(x => x.ref === 'v').map(x => x.id), i: top.filter(x => x.ref === 'i').map(x => x.id), u: d.centro?.id ? [d.centro.id] : [], m: esc.cod ? [esc.cod] : [] },
      circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      arquivos: [{ rotulo: 'Vencimentos em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'produtores e cada operação: vencimento, produto, banco, valor, CAR e coordenadas', legenda: 'Resumo por mês e produto, produtores e cada operação (vencimento, produto, banco, valor, CAR, coordenadas)' },
        { rotulo: 'Vencimentos em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'página pronta para imprimir ou salvar em PDF' }]
    }
  }

  // para onde vai o grão de uma região: a fatia de cada empresa (modelo de gravidade), o líder, a concentração e,
  // se a frase cita uma empresa ("qual a fatia da C.Vale em São Luiz Gonzaga"), a posição dela
  async function mercado(original, t, passo) {
    const ms = acharMunicipios(t), raio = (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d)\b/.test(t)) ? lugarDoRaio(original, t) : null
    const km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30
    const pd = raio?.lugar ? { lugar: raio.lugar, municipio: raio.municipio, km } : ms.length ? { municipios: ms.map(m => m.nome) } : null
    if (!pd && /\b(rs|rio grande do sul|estado|cada municipio|por municipio|todo o estado)\b/.test(t)) return mercadoRS(original, t, passo)
    if (!pd) return { texto: 'De qual região? Diga o município ("quem domina o grão em São Luiz Gonzaga"), o raio ("fatia de mercado a 30 km da nossa unidade de Santo Ângelo") ou o estado ("quem lidera o grão no RS", "onde a C.Vale é forte").' }
    // empresa citada: o que sobra da frase sem os municípios e sem as palavras do pedido
    let semMun = ` ${t} `; for (const m of ms) semMun = semMun.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
    // só quando a frase pede a fatia (ou a posição) de alguém: "qual a fatia da C.Vale", "posição da Cotrijal"
    const pedeEmpresa = !raio?.lugar && /\b(fatia|posicao|participacao|parte|quanto (pega|leva|recebe|fica)) d[aoe]s?\b/.test(t) && !/\bfatia d[aoe]s? (empresas|armazens|cooperativas|mercado)\b/.test(t)
    const empresa = pedeEmpresa ? (candidatosEmpresa(semMun.replace(/\b(grao|graos|safra|producao|armazens|empresas|cooperativas|quem|quanto|pega|parte|posicao)\b/g, ' ')).find(c => c.length >= 3) || '') : ''
    passo(`Somando para onde vai o grão ${pd.lugar ? `a ${fmt(km)} km de ${pd.lugar}` : `de ${pd.municipios.join(', ')}`} (modelo de gravidade, safra média)`)
    let d
    try { d = await consultas.mercado({ ...pd, empresa }) } catch (e) { return { texto: e.message } }
    if (!d.empresas.length) return { texto: `Não há armazém da CONAB a até ${d.modelo.alcanceKm} km dos imóveis ${d.centro ? `a ${fmt(d.km)} km de ${d.centro.nome}` : `de ${d.escopo}`}.` }
    const onde = d.centro ? `a ${fmt(d.km)} km de **${d.centro.nome}**${d.centro.id ? ` [[u:${d.centro.id}]]` : ''}` : `de **${d.escopo}**`
    const L = [`**Para onde vai o grão** ${onde} (safra média ~${tCurto(d.totalT)}; estimativa pelo modelo de gravidade):`, '',
      ...d.empresas.slice(0, 8).map((e, i) => `${i + 1}. **${e.nome}** — ${fmt(e.pct, 1)}% · ~${tCurto(e.t)} · ${plural(e.unidades, 'unidade recebe', 'unidades recebem')}${e.principais[0] ? ` (mais: ${e.principais.slice(0, 2).map(u => `${u.municipio} [[u:${u.id}]]`).join(', ')})` : ''}`),
      '', `As 3 maiores ficam com ${fmt(d.top3Pct, 1)}%; concentração ${d.concentracao} (HHI ${fmt(d.hhi)}: ${d.concentracao === 'baixa' ? 'mercado disputado' : d.concentracao === 'moderada' ? 'algumas empresas pesam mais' : 'uma ou duas empresas dominam'}).`]
    if (d.destaque) L.push(d.destaque.naoAchada ? `Não achei “${d.destaque.busca}” entre os armazéns da CONAB.` : d.destaque.posicao ? `**${d.destaque.nome}**: ${d.destaque.posicao}ª posição, com ${fmt(d.destaque.pct, 1)}% (~${tCurto(d.destaque.t)}).` : `**${d.destaque.nome}** não tem armazém que alcance esta região (até ${d.modelo.alcanceKm} km).`)
    if (d.porMunicipio.length > 1) L.push('', 'Líder em cada município:', ...d.porMunicipio.slice(0, 10).map(m => `- ${m.municipio}: ${m.lider ? `${m.lider.nome} ${fmt(m.lider.pct, 1)}%` : '—'}`))
    if (d.semArmazemT) L.push('', `${tCurto(d.semArmazemT)} ficam sem armazém da CONAB a até ${d.modelo.alcanceKm} km.`)
    L.push('', 'O mapa marca as unidades das empresas que mais recebem. Para a análise de uma delas com o plano de ação, peça "analise o concorrente <nome>". Não conta o armazém do próprio produtor.')
    const q = new URLSearchParams(Object.entries({ tipo: 'mercado', municipio: pd.municipios ? pd.municipios.join(',') : '', lugar: pd.lugar || '', km: pd.lugar ? km : '', empresa }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    return {
      texto: L.join('\n'),
      marcas: { u: [...(d.centro?.id ? [d.centro.id] : []), ...d.empresas.slice(0, 8).flatMap(e => e.principais.map(u => u.id))] },
      circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      arquivos: [{ rotulo: 'Fatias em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'empresas e municípios', legenda: 'Fatia de cada empresa, unidades que recebem e o líder de cada município' },
        { rotulo: 'Fatias em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' }]
    }
  }

  // mercado do RS por município: quem lidera cada um e, com empresa ("onde a C.Vale é forte"), onde ela é forte, onde
  // recebe mais grão e onde disputa atrás do líder; o Panorama do mapa abre no modo certo
  async function mercadoRS(original, t, passo) {
    const resto = ` ${t} `.replace(/\b(onde|quem|lidera|lider|lideres|lideranca|e|esta|estao|sao|tem|fica|mais|forte|fortes|fraca|fraco|fracas|fracos|presente|presenca|forca|mapa|fatia|participacao|mercado|de|do|da|dos|das|no|na|pelo|em|todo|o|a|os|as|rs|rio grande do sul|estado|cada|por|municipio|municipios|grao|graos|compra|safra)\b/g, ' ')
    const empresa = candidatosEmpresa(resto).find(c => c.length >= 3) || ''
    passo(empresa ? `Somando a fatia de “${empresa}” em cada município do RS (modelo de gravidade, safra média)` : 'Somando quem lidera a compra de grão em cada município do RS (modelo de gravidade, safra média)')
    let d
    try { d = await consultas.mercadoRS({ empresa }) } catch (e) { return { texto: e.message } }
    const f = d.foco && !d.foco.naoAchada ? d.foco : null
    const L = []
    if (empresa && !f) L.push(`Não achei “${empresa}” entre os armazéns da CONAB. Mostro quem lidera cada município.`, '')
    if (f) {
      L.push(`**${f.nome} no mercado de grãos do RS** (estimativa pelo modelo de gravidade, safra média): **${f.posicaoRS}ª** do estado, ~**${tCurto(f.t)}** (${fmt(f.pct, 1)}% do grão do RS), ${plural(f.unidades, 'unidade', 'unidades')} com ${tCurto(f.capacidadeT)} de capacidade; **líder em ${plural(f.municipiosLider, 'município', 'municípios')}** e recebe grão de ${plural(f.municipios, 'município', 'municípios')}.`, '',
        'Onde é mais forte (fatia do grão do município):', ...f.fortes.slice(0, 8).map((x, i) => `${i + 1}. ${x.municipio} [[m:${x.codigoIbge}]] — ${fmt(x.pct, 1)}% · ${x.posicao}ª${x.lider ? ` (líder: ${x.lider.nome} ${fmt(x.lider.pct, 1)}%)` : ' · **líder**'}`), '',
        `Onde recebe mais grão: ${f.maiores.slice(0, 6).map(x => `${x.municipio} ~${tCurto(x.t)} (${fmt(x.pct, 1)}%)`).join(' · ')}.`)
      if (f.disputa.length) L.push('', 'Onde disputa atrás do líder (municípios grandes em que já recebe grão):', ...f.disputa.slice(0, 6).map(x => `- ${x.municipio} [[m:${x.codigoIbge}]]: ${fmt(x.pct, 1)}% (${x.posicao}ª); líder ${x.lider.nome} ${fmt(x.lider.pct, 1)}%`))
      L.push('', `Abri o Panorama na fatia da ${f.nome.split(' ')[0]} em cada município. Para os produtores e o plano de ação perto das unidades, peça "analise o concorrente ${f.busca}".`)
    } else {
      L.push(`**Quem lidera a compra de grão em cada município do RS** (safra média ~${tCurto(d.totalT)}; modelo de gravidade com os armazéns da CONAB): ${d.lideres.length} empresas lideram ao menos um município.`, '',
        'As que lideram mais municípios:', ...d.lideres.slice(0, 10).map((e, i) => `${i + 1}. **${e.nome}** — ${plural(e.municipiosLider, 'município', 'municípios')} · ~${tCurto(e.t)} (${fmt(e.pct, 1)}% do RS)`), '',
        `Maiores no estado pelo grão: ${d.maiores.slice(0, 6).map(e => `${e.nome} ${fmt(e.pct, 1)}%`).join(' · ')}.`, '',
        'Abri o Panorama em Mercado: cada município pintado pela empresa líder (as 8 que lideram mais municípios têm cor própria). Para uma empresa, peça "onde a C.Vale é forte".')
    }
    L.push('É estimativa para orientar a estratégia, não dado de entrega; não conta o armazém do próprio produtor.')
    const q = new URLSearchParams(Object.entries({ tipo: 'mercado-rs', empresa: f ? f.busca : '' }).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)])).toString()
    return {
      texto: L.join('\n'),
      marcas: { m: f ? [...new Set([...f.fortes.slice(0, 8), ...f.disputa.slice(0, 6)].map(x => x.codigoIbge))] : [] },
      panorama: { metrica: 'mercado', modo: f ? 'fatia' : 'lider', empresa: f ? f.busca : '' },
      arquivos: [{ rotulo: 'Mercado do RS em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: f ? 'a fatia dela em cada município' : 'o líder de cada município', legenda: 'Cada município com o líder, o 2º, a concentração' + (f ? ' e a fatia da empresa' : '') },
        { rotulo: 'Mercado do RS em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' }]
    }
  }

  // carteira em risco: os clientes do VAL pelo grão em jogo (potencial × risco), com os motivos, a ação sugerida, o
  // roteiro dos 8 primeiros e a lista completa em Excel. Sem região: a carteira toda.
  async function carteiraRisco(original, t, passo) {
    const ms = acharMunicipios(t)
    let pd = {}
    if (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d|da unidade|das unidades|nossa unidade)\b/.test(t)) {
      let { lugar, municipio } = lugarDoRaio(original, t)
      const md = !municipio && lugar.match(/^(.+?)\s+(?:de|do|da)\s+(.+)$/)
      if (md) { const m2 = acharMunicipio(md[2]); if (m2 && m2.chave.trim() === md[2].replace(/-/g, ' ').trim()) { lugar = md[1]; municipio = m2.nome } }
      if (lugar || municipio) pd = { lugar: lugar || municipio, municipio: lugar ? municipio : '', km: Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 50 }
    }
    if (!pd.lugar && ms.length) pd = { municipios: ms.map(m => m.nome) }
    // empresa de referência ("para a C.Vale", "da C.Vale"): a que está do nosso lado
    let empresa = ''
    if (!pd.lugar) {
      let resto = ` ${t} `; for (const m of ms) resto = resto.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
      const mm = resto.match(/\b(?:para|pra|pela|pelo|da|do) (?:a |o )?([a-z0-9][a-z0-9 .&-]{1,40})/)
      if (mm && !/^(carteira|minha|nossa|risco|clientes?|concorrencia|concorrente|empresa)\b/.test(mm[1])) empresa = candidatosEmpresa(mm[1].replace(/\b(em|no|na|que|com|sem|risco|clientes?|carteira)\b.*$/, ' ')).find(c => c.length >= 3) || ''
    }
    passo(`Medindo o risco de cada cliente ${pd.lugar ? `a ${fmt(pd.km)} km de ${pd.lugar}` : pd.municipios ? `em ${pd.municipios.join(', ')}` : 'da carteira'}: concorrência no ponto, contato, intenção de venda, crédito vencendo e distância das unidades`)
    let d
    try { d = await consultas.carteiraRisco({ ...pd, empresa }) } catch (e) { return { texto: e.message } }
    const tt = d.total, foco = d.foco && !d.foco.naoAchada ? d.foco : null
    const onde = d.centro ? ` a ${fmt(d.km)} km de **${d.centro.nome}**${d.centro.unidades > 1 ? ` (${d.centro.unidades} unidades)` : d.centro.municipio ? ` em ${d.centro.municipio}` : ''}` : pd.municipios ? ` em **${d.escopo}**` : ''
    if (!d.itens.length) return { texto: `Nenhum cliente do VAL com pino ou área vinculada${onde || ' na carteira'}.${tt.semLocal ? ` ${plural(tt.semLocal, 'cliente não tem', 'clientes não têm')} pino nem área vinculada: marque no mapa para entrarem na conta.` : ''}` }
    const L = [`**Carteira em risco**${onde}: **${plural(tt.clientes, 'cliente', 'clientes')}** do VAL, ~${tCurto(tt.potencialT)} de potencial e **~${tCurto(tt.emJogoT)} em jogo** (potencial × risco).`,
      `Sinais: ${plural(tt.altoRisco, 'com risco alto', 'com risco alto')} (60+) · ${plural(tt.semContato90, 'sem contato', 'sem contato')} há 90 dias ou mais · ${plural(tt.semIntencao, 'sem intenção', 'sem intenção')} de venda aberta · ${plural(tt.comCredito, 'com crédito', 'com crédito')} vencendo${d.nossasUnidades ? ` · ${plural(tt.concorrenteMaisPerto, 'com concorrente', 'com concorrente')} bem mais perto que a nossa unidade` : ''}.`]
    if (foco) L.push(`Referência: **${foco.nome}**; o risco sobe onde o grão do cliente tende a ir para outras empresas.`)
    else if (d.foco?.naoAchada) L.push(`Não achei “${d.foco.busca}” entre os armazéns da CONAB; o risco usa a empresa mais forte no ponto de cada cliente.`)
    if (!d.nossasUnidades) L.push('Sem unidade do VAL cadastrada no mapa, a distância até a nossa unidade não entra (clique direito → Marcar unidade aqui).')
    if (tt.semLocal) L.push(`${plural(tt.semLocal, 'cliente ficou', 'clientes ficaram')} de fora por não ter pino nem área vinculada.`)
    L.push('', 'Quem defender primeiro:', ...d.itens.slice(0, 10).map((x, i) => `${i + 1}. **${x.nome}** [[v:${x.id}]] — ${x.municipio || '—'} · **risco ${x.risco}** · ~${tCurto(x.emJogoT)} em jogo · ${x.motivos.join(' · ')} → ${x.acao}`), '',
      `O risco soma concorrência no ponto (até 30), tempo sem contato (25), sem intenção aberta (10), crédito vencendo (15)${d.nossasUnidades ? ' e concorrente mais perto que a nossa unidade (20)' : ''}. ${d.roteiroUrl ? 'O roteiro com os 8 de mais grão em jogo sai pronto no botão; o' : 'O'} Excel traz todos com a ação sugerida. Registre as visitas no VAL para o risco de contato baixar.`)
    const q = new URLSearchParams(Object.entries({ tipo: 'carteira-risco', municipio: pd.municipios ? pd.municipios.join(',') : pd.municipio || '', lugar: pd.lugar || '', km: pd.lugar ? pd.km : '', empresa }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    return {
      texto: L.join('\n'),
      marcas: { v: d.itens.slice(0, 25).map(x => x.id), u: d.centro?.ids?.slice(0, 25) || [] },
      circulos: d.centro && d.centro.unidades === 1 ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      arquivos: [{ rotulo: 'Carteira em risco em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'cada cliente com o risco, os motivos e a ação', legenda: 'Risco, grão em jogo, por que, ação sugerida, último contato, intenção, crédito, concorrente e coordenadas' },
        { rotulo: 'Carteira em risco em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' },
        ...(d.roteiroUrl ? [{ rotulo: 'Roteiro dos 8 primeiros', formato: 'pdf', url: d.roteiroUrl, descricao: 'as visitas na ordem mais curta, com os links do Google Maps' }] : [])]
    }
  }

  // de quando são os dados: cada base com a fonte, a data e o período
  function dadosDaBase() {
    const itens = consultas.fontes ? consultas.fontes() : []
    if (!itens.length) return { texto: 'A base ainda está carregando; tente de novo em alguns segundos.' }
    const dataBr = s => (s ? s.split('-').reverse().join('/') : 'sem data')
    return { texto: ['**De quando são os dados do Geomap** (cada base com a fonte, a data em que foi baixada e o período):', '',
      ...itens.map(x => `- **${x.base}**: ${dataBr(x.data)}${x.referencia ? ` · ${x.referencia}` : ''} · ${x.fonte}${x.detalhe ? ` · ${x.detalhe}` : ''}`), '',
      'Para atualizar, veja "Atualização dos dados" no README; a lista também aparece na ajuda do mapa (tecla ?).'].join('\n') }
  }

  // radar de oportunidades: os produtores da região que ainda não são clientes, pela nota (potencial, crédito vencendo,
  // pivô, grão disputado e distância), com os motivos, o roteiro dos 8 primeiros e a lista completa em Excel
  async function radar(original, t, passo) {
    const ms = acharMunicipios(t)
    let pd = null
    if (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d|da unidade|das unidades|nossa unidade)\b/.test(t)) {
      let { lugar, municipio } = lugarDoRaio(original, t)
      // "da C.Vale de Júlio de Castilhos": o fim é o município da unidade
      const md = !municipio && lugar.match(/^(.+?)\s+(?:de|do|da)\s+(.+)$/)
      if (md) { const m2 = acharMunicipio(md[2]); if (m2 && m2.chave.trim() === md[2].replace(/-/g, ' ').trim()) { lugar = md[1]; municipio = m2.nome } }
      if (lugar || municipio) pd = { lugar: lugar || municipio, municipio: lugar ? municipio : '', km: Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30 }
    }
    if (!pd && ms.length) pd = { municipios: ms.map(m => m.nome) }
    if (!pd) return { texto: 'De qual região? Diga os municípios ("radar de oportunidades em São Luiz Gonzaga e Caibaté"), um raio ("oportunidades a 40 km da C.Vale de Júlio de Castilhos") ou a empresa de referência ("quem visitar primeiro em Tupanciretã para a C.Vale").' }
    // empresa de referência só com "para a X" / "pela X" (no raio de uma empresa ela já vem do centro)
    let empresa = ''
    if (pd.municipios) {
      let resto = ` ${t} `; for (const m of ms) resto = resto.replace(new RegExp(`\s(?:em|de|no|na|do|da)?\s*${m.chave.trim().replace(/ /g, '[ -]')}\b`), ' ')
      const mm = resto.match(/\b(?:para|pra|pela|pelo) (?:a |o )?([a-z0-9][a-z0-9 .&-]{1,40})/)
      if (mm) empresa = candidatosEmpresa(mm[1].replace(/\b(visitar|prospectar|primeiro|semana|mes|safra|venda|compra)\b.*$/, ' ')).find(c => c.length >= 3) || ''
    }
    passo(`Montando o radar ${pd.lugar ? `a ${fmt(pd.km)} km de ${pd.lugar}` : `em ${pd.municipios.join(', ')}`}: potencial, crédito vencendo, pivôs e quem compra o grão de cada produtor`)
    let d
    try { d = await consultas.radar({ ...pd, empresa }) } catch (e) { return { texto: e.message } }
    const tt = d.total
    const onde = d.centro ? `a ${fmt(d.km)} km de **${d.centro.nome}**${d.centro.unidades > 1 ? ` (${d.centro.unidades} unidades)` : d.centro.municipio ? ` em ${d.centro.municipio}` : ''}` : `em **${d.escopo}**`
    if (!d.itens.length) return { texto: `Nenhum produtor da base com pelo menos ${fmt(d.modelo.potencialMinT)} t na safra média ${onde} fora da carteira do VAL${tt.clientesFora ? ` (${plural(tt.clientesFora, 'cliente ficou', 'clientes ficaram')} de fora)` : ''}.` }
    const L = [`**Radar de oportunidades** ${onde}: **${plural(tt.candidatos, 'produtor', 'produtores')}** da base que ainda não são clientes do VAL, ~**${tCurto(tt.potencialT)}** na safra média${tt.clientesFora ? ` (${plural(tt.clientesFora, 'cliente ficou', 'clientes ficaram')} de fora)` : ''}.`,
      `Sinais: ${plural(tt.comCredito, 'tem', 'têm')} crédito rural vencendo nos próximos ${d.modelo.creditoDias} dias (${realC(tt.creditoValor)}) · ${plural(tt.comPivo, 'tem pivô', 'têm pivô')}${tt.comPivoNovo ? ` (${fmt(tt.comPivoNovo)} com pivô novo desde 2022)` : ''}${tt.criticos ? ` · ${plural(tt.criticos, 'com alerta socioambiental crítico', 'com alerta socioambiental crítico')}` : ''}.`]
    if (d.foco) L.push(`Referência: **${d.foco.nome}**; a nota sobe onde o grão hoje tende a ir para outras empresas.`)
    else if (empresa) L.push(`Não achei “${empresa}” entre os armazéns da CONAB; a nota usa o grão disputado por todas as empresas.`)
    L.push('', 'Quem visitar primeiro:', ...d.itens.slice(0, 10).map((x, i) => `${i + 1}. **${x.nome}** [[p:${x.id}]] — ${x.municipio} · **nota ${x.nota}** · ${x.motivos.join(' · ')}`), '',
      `A nota soma potencial (até 35), crédito vencendo (20), pivô (15), grão disputado (15)${d.centro ? ' e distância (10)' : ''}; alerta crítico tira 25. ${d.roteiroUrl ? 'O roteiro com os 8 primeiros sai pronto no botão; o' : 'O'} Excel traz a lista completa com os motivos e as coordenadas. Nomes são pistas de cadastros públicos: confirme com o produtor.`)
    const q = new URLSearchParams(Object.entries({ tipo: 'radar', municipio: pd.municipios ? pd.municipios.join(',') : pd.municipio || '', lugar: pd.lugar || '', km: pd.lugar ? pd.km : '', empresa }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    return {
      texto: L.join('\n'),
      marcas: { p: d.itens.slice(0, 25).map(x => x.id), u: d.centro?.ids?.slice(0, 25) || [] },
      circulos: d.centro && d.centro.unidades === 1 ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      arquivos: [{ rotulo: 'Radar em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'a lista completa com a nota e os motivos', legenda: 'Cada produtor com a nota, por que visitar, crédito vencendo, pivôs, quem compra o grão perto e as coordenadas' },
        { rotulo: 'Radar em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' },
        ...(d.roteiroUrl ? [{ rotulo: 'Roteiro dos 8 primeiros', formato: 'pdf', url: d.roteiroUrl, descricao: 'as visitas na ordem mais curta, com os links do Google Maps' }] : [])]
    }
  }

  // análise de concorrente: unidades, de onde vem o grão (modelo de gravidade), quem disputa a região, produtores perto
  // das unidades e o plano de ação para atendimento; relatório em PDF, plano em Excel e o roteiro da primeira semana
  const pctTxt = v => `${fmt(v, 1)}%`
  async function concorrente(original, t, passo) {
    const m = acharMunicipio(t), nomes = candidatosEmpresa(t, m), km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || ''
    if (!nomes.length) return { texto: 'Qual concorrente? Diga o nome como aparece no armazém. Ex.: "analise o concorrente Viera Agrocereais", "de onde vem o grão da Três Tentos", "plano de ação para os produtores perto da Cotrijal em Não-Me-Toque".' }
    // tenta os trechos da frase até achar uma empresa com armazém ("que seja possível analisar: a Viera Agrocereais")
    let a = null, nome = nomes[0], erro = null
    for (const n of nomes) {
      passo(`Achando as unidades de “${n}”${m ? ` em ${m.nome}` : ''} nos armazéns da CONAB`)
      try { a = await consultas.concorrente({ lugar: n, municipio: m?.nome || '', km }); nome = n; break } catch (e) { erro ||= e; if (!/Não achei|não é um armazém/i.test(e.message)) break }
    }
    if (!a) return { texto: erro?.message || 'Não achei esse concorrente nos armazéns da CONAB.' }
    passo('Estimando de onde vem o grão (modelo de gravidade) e montando o plano de ação')
    const o = a.o, pl = a.plano, top = pl.itens.filter(x => x.prioridade !== 'D').slice(0, 10)
    const L = [`**Análise de concorrente: ${o.empresa}** — ${plural(o.unidades.length, 'unidade', 'unidades')}, ${tCurto(o.capacidadeT)} de capacidade (CONAB):`,
      ...o.unidades.slice(0, 8).map(u => `- ${u.municipio || u.nome} [[u:${u.id}]] · ${tCurto(u.capacidadeT)} · recebe ~${tCurto(u.recebeT)} por safra`), '',
      `**De onde vem o grão** (estimativa pelo modelo de gravidade): ~${tCurto(o.estimativaT)} por safra média (${tCurto(o.estimativaAnoBomT)} em ano bom), ${fmt(o.giro, 1)} vez a capacidade. Metade vem de até ${fmt(o.km50, 1)} km das unidades e 80% de até ${fmt(o.km80, 1)} km; fica com ${pctTxt(o.fatiaPct)} do grão da região.`,
      `Por município: ${o.porMunicipio.slice(0, 6).map(x => `${x.municipio} ${tCurto(x.t)} (${pctTxt(x.fatiaPct)})`).join(' · ')}.`,
      `Quem disputa a região: ${o.concorrentes.slice(0, 5).map(c => `${c.nome} ${pctTxt(c.pct)}`).join(' · ')}.`, '',
      '**Produtores perto das unidades** (os que mais tendem a entregar para eles):',
      ...o.quem.slice(0, 8).map((q, i) => `${i + 1}. ${q.nome} [[${q.ref}:${q.id}]] — ${q.municipio}${q.areaHa ? ` · ${fmt(q.areaHa)} ha` : ''} · ~${tCurto(q.t)} para o concorrente (${q.chancePct}% do potencial) · ${fmt(q.km, 1)} km da unidade${q.credito ? ` · crédito de ${realC(q.credito.valor)} vence em ${dataC(q.credito.primeiroVencimento)}` : ''}${q.cliente ? ' · **cliente do VAL**' : ''}`), '',
      `**Plano de ação para atendimento**: ${pl.prioridades.map(p => `${p.prioridade}. ${p.titulo} — ${plural(p.produtores, 'produtor', 'produtores')} (${tCurto(p.t)})`).join(' · ')}.`,
      ...(top.length ? ['Começar por:', ...top.slice(0, 6).map(x => `- **${x.prioridade}** ${x.nome} [[${x.ref}:${x.id}]] — ${x.acao} Quando: ${x.quando}.`)] : []),
      `Metas: ${pl.metas.join(' ')}`]
    if (o.alternativas?.length) L.push('', `Também achei: ${o.alternativas.map(x => `${x.nome}${x.municipio ? ` (${x.municipio})` : ''}`).join('; ')}.`)
    L.push('', 'O relatório em PDF traz as unidades, a origem do grão por município e por distância, quem disputa a região e o plano com a ação e o prazo de cada produtor; o roteiro da primeira semana sai pronto. É estimativa para orientar a prospecção, não dado de entrega.')
    const q = new URLSearchParams(Object.entries({ tipo: 'concorrente', lugar: nome, municipio: m?.nome || '', km }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    const pinos = [...new Map([...o.quem.slice(0, 25), ...top].map(x => [`${x.ref}:${x.id}`, x])).values()]
    return {
      texto: L.join('\n'),
      marcas: { u: o.unidades.map(u => u.id), p: pinos.filter(x => x.ref === 'p').map(x => x.id), v: pinos.filter(x => x.ref === 'v').map(x => x.id), i: pinos.filter(x => x.ref === 'i').map(x => x.id) },
      circulos: o.unidades.slice(0, 8).map(u => ({ lat: u.lat, lng: u.lng, km: o.km50 || 10, nome: `${u.nome}: metade do grão` })),
      arquivos: [{ rotulo: 'Relatório em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'análise do concorrente e plano de ação', legenda: 'Unidades, origem do grão, concorrência, produtores perto das unidades e plano de ação com prazo' },
        { rotulo: 'Plano em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'plano de ação, unidades, municípios e concorrência' },
        ...(a.roteiroUrl ? [{ rotulo: 'Roteiro da 1ª semana', formato: 'pdf', url: a.roteiroUrl, descricao: 'as primeiras visitas do plano na ordem mais curta' }] : [])]
    }
  }

  // pivôs centrais (ANA e Embrapa): por município, num raio ou no estado; área, potencial irrigado, quando apareceram,
  // imóvel, dono (pista da base) e outorga de irrigação; os contornos no mapa
  async function pivos(original, t, passo) {
    const ms = acharMunicipios(t)
    let pd = null
    if (RE_KM.test(t) || /\b(raio|ao redor|em volta|perto d)\b/.test(t)) { const { lugar, municipio } = lugarDoRaio(original, t); if (lugar || municipio) pd = { lugar: lugar || municipio, municipio: lugar ? municipio : '', km: Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30 } }
    if (!pd && ms.length) pd = { municipios: ms.map(m => m.nome) }
    if (!pd && /\b(rs|rio grande do sul|estado|ranking|municipios|onde (tem|ha|existem))\b/.test(t)) pd = { todos: true, leve: true }
    if (!pd) return { texto: 'Onde procuro os pivôs? Diga os municípios ("pivôs entre São Luiz Gonzaga e São Miguel das Missões"), um raio ("pivôs a 30 km de Cruz Alta") ou "municípios com mais pivôs no RS".' }
    passo(pd.todos ? 'Somando os pivôs centrais do RS por município' : `Mapeando os pivôs ${pd.municipios ? `em ${pd.municipios.join(', ')}` : `a ${fmt(pd.km)} km de ${pd.lugar}`}`)
    let d
    try { d = await consultas.pivos(pd) } catch (e) { return { texto: e.message } }
    const tt = d.total
    const L = [`**Pivôs centrais** ${pd.todos ? 'no **Rio Grande do Sul**' : pd.municipios ? `em **${d.escopo}**` : `a ${fmt(d.km)} km de **${d.centro.nome}**${d.centro.id ? ` [[u:${d.centro.id}]]` : ''}`} (${d.fonteCurta || `ANA e Embrapa, levantamentos por satélite até ${d.ultimoLevantamento}`}): **${plural(tt.pivos, 'pivô', 'pivôs')}**, **${fmt(tt.ha)} ha** irrigados (${fmt(tt.ativos)} ${d.ativoTxt || `no levantamento de ${d.ultimoLevantamento}`}).`]
    if (d.mapbiomasAno && tt.pivos) L.push(tt.novos ? `**${plural(tt.novos, 'pivô novo', 'pivôs novos')}** desde ${d.levantamentoAna} (${fmt(tt.haNovos)} ha), ${tt.novos === 1 ? 'achado' : 'achados'} no MapBiomas ${d.mapbiomasAno} fora do levantamento da ANA.` : `Nenhum pivô novo desde ${d.levantamentoAna} no MapBiomas ${d.mapbiomasAno}.`)
    if (tt.pivos) L.push(`Potencial produtivo irrigado: ~**${tCurto(tt.potencialT)} por ano** (${tCurto(tt.sojaT)} de soja no verão e ${tCurto(tt.trigoT)} de trigo no inverno, na produtividade de ano bom), ${tCurto(tt.ganhoIrrigacaoT)} a mais que no ano médio graças à irrigação.`)
    L.push('', pd.todos ? 'Municípios com mais área em pivôs:' : 'Por município:', ...d.porMunicipio.slice(0, pd.todos ? 15 : 10).map((m, i) => `${pd.todos ? `${i + 1}. ` : '- '}${m.municipio}: ${plural(m.pivos, 'pivô', 'pivôs')}, ${fmt(m.ha)} ha${m.irrigadoPct != null && m.pivos ? ` (${fmt(m.irrigadoPct, 1)}% da lavoura de verão)` : ''}${m.potencialT ? ` · ~${tCurto(m.potencialT)} por ano` : ''}`))
    const anos = d.porAno.filter(a => a.ano)
    if (anos.length > 1) L.push('', `Quando apareceram (primeiro levantamento em que o pivô aparece): ${anos.map(a => `${a.ano} +${fmt(a.pivos)}`).join(' · ')}.`)
    if (!pd.todos && d.itens.length) {
      L.push('', 'Maiores pivôs:', ...d.itens.slice(0, 8).map((x, i) => `${i + 1}. ${fmt(x.ha, 1)} ha — ${x.municipio}${x.imovel ? ` · no imóvel ${x.imovel.nome ? `“${x.imovel.nome}”` : 'sem nome'} [[i:${x.imovel.id}]]` : ''}${x.dono ? ` · ${x.dono.nome} [[${x.dono.ref}:${x.dono.id}]]${x.dono.cliente ? ' (**cliente**)' : ''}` : ''} · desde ${x.primeiroAno || '?'}${x.novo ? ' (**novo**, MapBiomas)' : ''}${x.safra ? ` · ${x.safra}` : ''}${x.ativo ? '' : ` · não aparece desde ${x.ultimoAno || '?'}`} · outorga ${x.outorga ? (x.outorga.valida ? 'válida' : 'vencida') : 'não achada'}`))
      if (d.donos.length) L.push('', `Quem tem mais pivôs (pista da base): ${d.donos.slice(0, 5).map(g => `${g.nome} [[${g.ref}:${g.id}]] ${plural(g.pivos, 'pivô', 'pivôs')}, ${fmt(g.ha)} ha`).join(' · ')}.`)
      L.push('', `Outorga de irrigação perto do pivô: ${fmt(tt.outorgaValida)} válidas, ${fmt(tt.outorgaVencida)} vencidas, ${fmt(tt.semOutorga)} sem outorga achada a até 1,5 km.`)
    }
    L.push('', `Potencial: área × produtividade de ano bom do município (IBGE); com água garantida o ano bom vira o normal. Os pivôs estão desenhados no mapa${pd.todos ? ' (aproxime para ver; ligue a camada Pivôs centrais)' : ''}. O Excel traz cada pivô com imóvel, matrícula, dono, outorga e coordenadas.`)
    const arq = { tipo: 'pivos', municipio: pd.municipios ? pd.municipios.join(',') : '', lugar: pd.lugar || '', km: pd.lugar ? pd.km : '', todos: pd.todos ? '1' : '' }
    const q = new URLSearchParams(Object.entries(arq).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    const mostrar = pd.todos ? [] : d.itens.slice(0, 400)
    return {
      texto: L.join('\n'),
      marcas: { i: d.itens.slice(0, 8).filter(x => x.imovel).map(x => x.imovel.id), p: d.donos.slice(0, 5).filter(g => g.ref === 'p').map(g => g.id), v: d.donos.slice(0, 5).filter(g => g.ref === 'v').map(g => g.id), u: d.centro?.id ? [d.centro.id] : [] },
      circulos: d.centro ? [{ lat: d.centro.lat, lng: d.centro.lng, km: d.km, nome: d.centro.nome }] : [],
      contornos: mostrar.map(x => ({ anel: x.anel.map(([lng, lat]) => [lat, lng]), rot: `Pivô de ${fmt(x.ha, 1)} ha`, sub: `${x.municipio} · desde ${x.primeiroAno || '?'}${x.novo ? ' · novo (MapBiomas)' : ''}${x.ativo ? '' : ` · não aparece desde ${x.ultimoAno || '?'}`}${x.dono ? ` · ${x.dono.nome}` : ''}`, ativo: x.ativo, novo: x.novo })),
      arquivos: [{ rotulo: 'Pivôs em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'municípios, cada pivô e os donos', legenda: 'Por município (área, % da lavoura, potencial irrigado), cada pivô com imóvel, matrícula, dono, outorga e coordenadas' },
        { rotulo: 'Pivôs em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' }]
    }
  }

  // roteiro de visitas: centro (unidade, concorrente, município), quantas paradas, quem (base ou clientes), filtros;
  // a ordem mais curta ida e volta, o tempo do dia, a rota no mapa e os links de navegação do Google Maps
  async function roteiro(original, t, passo) {
    let { lugar, municipio } = lugarDoRaio(original, t)
    if (!lugar) {   // "saindo da Cotrijal ... num raio de 30 km": o lugar vem antes do km
      const ms = t.match(/\b(?:saindo|partindo|a partir) d[aoe]s? (.+)$/)
      if (ms) { let s = (' ' + ms[1]).replace(FIM_LUGAR, '').trim(); const mEm = s.match(/^(.*\S)\s+em\s+(.+)$/); if (mEm) { const mm = acharMunicipio(mEm[2]); if (mm) { municipio = mm.nome; s = mEm[1] } } lugar = s }
    }
    if (!lugar && !municipio) { const m = acharMunicipio(t); if (m) municipio = m.nome }
    if (!lugar && !municipio) return { texto: 'De onde sai o roteiro? Diga a unidade, o concorrente ou o município. Ex.: "roteiro de visitas com os 8 maiores que não são clientes a 30 km da Cotrijal em Não-Me-Toque".' }
    const f = filtros(t), km = Number((t.match(RE_KM) || [])[1]?.replace(',', '.')) || 30
    const nP = t.match(/\b(\d{1,2})\s+(?:paradas|visitas|produtores|propriedades|fazendas|clientes|maiores|principais|primeiros)\b/) || t.match(/\b(?:os|as|com)\s+(\d{1,2})\s+(?:que|com|de|mais)\b/)
    const paradas = Math.min(20, Number(nP?.[1]) || f.limite || 10)
    const quem = !f.so_nao_clientes && /\b((meus|nossos) clientes|clientes do val|visitar (os |meus |nossos )?clientes|so (os )?clientes)\b/.test(t) ? 'clientes' : 'base'
    const volta = /\b(sem volta|sem voltar|so ida|nao precisa voltar)\b/.test(t) ? '0' : ''
    const mv = t.match(/\b(\d+(?:[.,]\d+)?)\s*(min|minutos|h|hora|horas)\s*(?:por|cada|de|em cada)\s*(?:visita|parada|produtor)/) || t.match(/\bvisitas? de (\d+(?:[.,]\d+)?)\s*(min|minutos|h|hora|horas)\b/)
    const minVisita = mv ? Math.round(Number(mv[1].replace(',', '.')) * (/^h/.test(mv[2]) ? 60 : 1)) : ''
    // "roteiro com quem tem custeio vencendo até março": as paradas saem do crédito rural vencendo na janela
    const cred = RE_CREDITO.test(t) ? { credito: '1', ...(({ de, ate }) => ({ de, ate }))(janelaDaFrase(t)), ...linhaDeCredito(t) } : {}
    const pd = { lugar: lugar || municipio, municipio: lugar ? municipio : '', km, paradas, quem, nc: f.so_nao_clientes, tp: f.tipo, potMin: f.potencial_min_t, areaMin: f.area_min_ha, volta, minVisita, ...cred }
    passo(`Escolhendo ${paradas} ${cred.credito ? 'produtores com crédito vencendo' : quem === 'clientes' ? 'clientes' : 'produtores'} a ${fmt(km)} km de ${lugar || municipio} e montando a ordem das visitas`)
    let r
    try { r = await consultas.roteiro(pd) } catch (e) { return { texto: e.message } }
    const ini = r.inicio
    if (!r.paradas.length) return { texto: `Não achei ${quem === 'clientes' ? 'clientes do VAL' : 'produtores com pino'} a ${fmt(km)} km de **${ini.nome}** com esses filtros. Aumente o raio (ex.: "a 50 km") ou tire um filtro.`, marcas: { u: ini.id ? [ini.id] : [] }, circulos: [{ lat: ini.lat, lng: ini.lng, km, nome: ini.nome }] }
    const L = [`**Roteiro de visitas** saindo de **${ini.nome}**${/^munic/i.test(ini.tipo) ? ' (centro do município)' : ini.municipio && !/^ponto/i.test(ini.tipo) ? ` (${ini.tipo.toLowerCase()} em ${ini.municipio})` : ''}${ini.id ? ` [[u:${ini.id}]]` : ''}: **${plural(r.paradas.length, 'parada', 'paradas')}**, ~${fmt(r.totalKm)} km de estrada${r.voltar ? ' com a volta' : ' (só ida)'}. São ~${horasTxt(r.minutosEstrada)} dirigindo e ${horasTxt(r.minutosVisitas)} de visitas (${r.minutosPorVisita} min cada): **${horasTxt(r.minutosTotal)}** no dia.`,
      `Critério: ${r.criterio} (${plural(r.candidatos, 'candidato', 'candidatos')} no raio).${r.creditoVencendo ? ` Crédito vencendo somado das paradas: ${realC(r.creditoVencendo)}.` : r.potencialT ? ` Potencial somado das paradas: ~${tCurto(r.potencialT)} na safra média.` : ''}`, '',
      ...r.paradas.map(x => `${x.ordem}. ${x.nome} [[${x.ref}:${x.id}]] — ${x.municipio} · ${fmt(x.kmTrecho, 1)} km do ${x.ordem === 1 ? 'ponto de saída' : 'anterior'} · chega em ~${x.chegada}${x.creditoVencendo ? ` · **${realC(x.creditoVencendo)}** vencendo a partir de ${dataC(x.vence)}` : ''}${x.areaHa ? ` · ${fmt(x.areaHa)} ha` : ''}${x.potencialT ? ` · ~${tCurto(x.potencialT)}` : ''}${x.cliente && x.ref !== 'v' ? ' · **cliente**' : ''}`)]
    if (r.voltar) L.push(`Volta à saída: ${fmt(r.voltaKm, 1)} km.`)
    if (r.minutosTotal > 600) L.push('', `O dia passa de 10 h: peça menos paradas (ex.: "com ${Math.max(3, Math.floor(r.paradas.length * 600 / r.minutosTotal))} paradas"), visitas mais curtas ("30 min por visita") ou divida em dois roteiros.`)
    if (ini.alerta) L.push('', `⚠ Atenção: ${ini.alerta}`)
    if (r.alternativas?.length) L.push('', `Também achei: ${r.alternativas.map(a => `${a.nome}${a.municipio ? ` (${a.municipio})` : ''}`).join('; ')}. Diga o município para trocar a saída.`)
    L.push('', `Os botões abaixo abrem a navegação no Google Maps no celular (até 3 paradas por link) e o roteiro em Excel ou PDF, com espaço para anotar cada visita. Distâncias estimadas pela linha reta × ${String(r.fatorEstrada).replace('.', ',')}; o Google traça a rota real.`)
    const q = new URLSearchParams(Object.entries({ tipo: 'roteiro', ...pd }).filter(([, v]) => v !== undefined && v !== '' && v !== null && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)])).toString()
    const pontos = [[ini.lat, ini.lng], ...r.paradas.map(x => [x.lat, x.lng]), ...(r.voltar ? [[ini.lat, ini.lng]] : [])]
    return {
      texto: L.join('\n'),
      marcas: { p: r.paradas.filter(x => x.ref === 'p').map(x => x.id), v: r.paradas.filter(x => x.ref === 'v').map(x => x.id), i: r.paradas.filter(x => x.ref === 'i').map(x => x.id), u: ini.id ? [ini.id] : [] },
      circulos: [{ lat: ini.lat, lng: ini.lng, km, nome: ini.nome }],
      rota: { pontos, rotulos: ['S', ...r.paradas.map(x => String(x.ordem)), ...(r.voltar ? [''] : [])] },
      navegacao: r.links.map(l => ({ rotulo: l.rotulo, url: l.url })),
      arquivos: [{ rotulo: 'Roteiro em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'paradas na ordem, km, horários estimados, coordenadas e os links de navegação', legenda: 'Paradas na ordem, km, horários estimados, coordenadas, links de navegação e espaço para anotações' },
        { rotulo: 'Roteiro em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'página para imprimir e levar a campo' }]
    }
  }

  // ficha do produtor: acha quem é pelo nome (carteira primeiro, depois a base) e junta tudo numa resposta, com Excel e PDF
  const NIVEL = { critico: 'crítico', atencao: 'atenção', ok: 'sem alerta' }
  const real = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : `R$ ${fmt(v)}`)
  const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
  function nomeDaFicha(t, m) {
    let s = ` ${t} `.replace(/\s(?:e gere|e gera|gere|gerar|em pdf|em excel|numa planilha|na planilha|com (?:as |os )?matr|para (?:o|um) (?:excel|pdf)|e (?:me )?(?:mostre|mande|liste))\b.*$/, ' ')
    if (m) s = s.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
    else s = s.replace(/\s(?:em|no|na)\s+[a-z][a-z -]*$/, ' ')   // município que a base não tem: procura no estado todo
    const w = s.trim().split(/\s+/).filter(Boolean)
    while (w.length && ANTES_DO_NOME.has(w[0])) w.shift()
    while (w.length && /^(de|do|da|em|no|na|e)$/.test(w[w.length - 1])) w.pop()
    return w.join(' ')
  }
  // garantia pelas matrículas lidas: de um produtor, de uma matrícula ou da carteira toda
  const ANTES_DA_GARANTIA = new Set([...ANTES_DO_NOME, 'quais', 'qual', 'quanto', 'quanta', 'as', 'os', 'garantia', 'garantias', 'real', 'reais', 'margem', 'livre', 'livres', 'analise', 'analisar', 'avalie', 'avaliar',
    'avaliacao', 'veja', 'calcule', 'calcular', 'capacidade', 'hipoteca', 'hipotecas', 'hipotecar', 'terra', 'terras', 'area', 'areas', 'para', 'em', 'como', 'pelas', 'pela', 'nas', 'na', 'no', 'matriculas', 'lidas', 'ainda', 'sobra', 'sobram', 'tem', 'pode', 'consegue', 'dar', 'oferecer', 'com', 'sem', 'onus'])
  function nomeDaGarantia(t, m) {
    let s = ` ${t} `.replace(/\s(?:com|a|ate|de)?\s*\d{2,3}\s*(?:%|por ?cento)?(?=\s)/g, ' ')   // o percentual de crédito ("com 70%") não é nome
    if (m) s = s.replace(new RegExp(`\\s(?:em|de|no|na|do|da)?\\s*${m.chave.trim().replace(/ /g, '[ -]')}\\b`), ' ')
    else s = s.replace(/\s(?:em|no|na)\s+[a-z][a-z -]*$/, ' ')
    const w = s.trim().split(/\s+/).filter(Boolean)
    while (w.length && ANTES_DA_GARANTIA.has(w[0])) w.shift()
    const n = ` ${w.join(' ')} `.replace(/\s(?:tem|possui|pode|podem|consegue|sobra|sobram|ainda|livre|livres|e gere|e gera|gere|em pdf|em excel|para (?:dar )?(?:em )?garantia|de garantia|em garantia|como garantia|para hipoteca|nas? matriculas?|pelas? matriculas?)\b.*$/, ' ').trim().split(/\s+/).filter(Boolean)
    while (n.length && /^(de|do|da|dos|das|em|no|na|e)$/.test(n[n.length - 1])) n.pop()
    return n.join(' ')
  }
  async function garantias(original, t, passo) {
    const mLtv = original.match(/(\d{2,3})\s*%/) || t.match(/\b(\d{2,3}) ?por ?cento\b/), ltv =mLtv && Number(mLtv[1]) >= 10 && Number(mLtv[1]) <= 100 ? Number(mLtv[1]) : ''
    const m = acharMunicipio(t), mMat = t.match(/\bmatricula\s*(?:n[o.]?\s*|numero\s*)?(\d[\d.]{0,9})/)
    let d, alvo = null, pedido = {}
    if (mMat) {
      pedido = { matricula: mMat[1].replace(/\./g, ''), municipio: m?.nome || '' }
      passo(`Procurando a leitura da matrícula ${mMat[1]}${m ? ` de ${m.nome}` : ''}`)
      d = await consultas.garantias({ ...pedido, ltv })
      if (!d.itens.length) return { texto: `Não há leitura da matrícula ${mMat[1]}${m ? ` de ${m.nome}` : ''} no Geomap. Leia a certidão pelo botão **Matrícula** (na busca ou no cartão do imóvel): o laudo traz a garantia pronta.` }
    } else {
      const nome = /\b(carteira|meus clientes|nossos clientes|clientes do val|todos os clientes|dos clientes)\b/.test(t) ? '' : nomeDaGarantia(t, m)
      if (nome.length >= 3) {
        const achado = await acharProdutor(original, nome, m, passo, { pergunta: 'De quem são as garantias?', exemplo: 'garantias de <nome> em <município>', botao: 'peça as garantias com o nome dele' })
        if (!achado.alvo) return achado
        alvo = achado.alvo; pedido = alvo
        passo('Avaliando as matrículas lidas: terra nua pelo VTN, ônus que pesam e o que impede')
        d = await consultas.garantias({ ...alvo, ltv })
        if (!d.itens.length) return { texto: `${d.nome} ${alvo.v ? `[[v:${alvo.v}]]` : `[[p:${alvo.p}]]`} ainda não tem matrícula lida no Geomap. Envie a certidão pela ficha do produtor (**Ler matrícula**) ou pelo cartão do imóvel: o laudo sai com o dono, os ônus e a garantia.`, marcas: alvo.v ? { v: [alvo.v] } : { p: [alvo.p] } }
      } else {
        passo('Avaliando as matrículas lidas dos clientes do VAL')
        d = await consultas.garantias({ ltv })
        if (!d.clientes.length) return { texto: 'Nenhum cliente do VAL tem matrícula lida ainda. Leia as certidões pela ficha de cada produtor (**Ler matrícula**): a VAL soma a terra, os ônus e a margem de garantia de cada um.' }
      }
    }
    const pctTxt = v => `${fmt(v, 1)}%`
    const linhaMat = x => {
      const g = x.garantia; if (!g) return `- Matrícula ${x.matricula}: leitura incompleta`
      return [`- **Matrícula ${x.matricula}**${x.municipio ? ` (${x.municipio})` : ''} — **${g.rotulo}** · ${g.valor ? `terra nua ~${real(g.valor.reais)} em ${fmt(g.areaHa)} ha${g.valor.vizinhos ? ' (VTN dos municípios vizinhos)' : ''}` : 'sem o VTN do município'} · ônus ${real(g.comprometido)}${g.comprometidoPct != null ? ` (${pctTxt(g.comprometidoPct)})` : ''} · margem ${g.margem != null ? real(g.margem) : '—'}${g.proximoGrau > 1 ? ` · nova hipoteca seria de ${g.proximoGrau}º grau` : ''}`,
        ...g.pontos.slice(0, 3).map(p => `  - ${p.nivel === 'bloqueio' ? '**Impede:**' : 'Ressalva:'} ${p.texto}`)].join('\n')
    }
    const L = []
    const tt = d.totais, ltvTxt = d.ltv || d.itens?.[0]?.garantia?.ltv || 60
    if (d.clientes) {
      L.push(`**Garantias da carteira**: ${plural(d.clientes.length, 'cliente', 'clientes')} do VAL com matrícula lida (${plural(tt.matriculas, 'matrícula', 'matrículas')}: ${tt.apta} apta${tt.apta === 1 ? '' : 's'}, ${tt.ressalvas} com ressalvas, ${tt.inapta} para não aceitar agora).`,
        `Terra nua estimada ~${real(tt.valor)}, ônus que pesam ${real(tt.comprometido)}${tt.comprometidoPct != null ? ` (${pctTxt(tt.comprometidoPct)})` : ''}; **margem livre até ${ltvTxt}%: ${real(tt.margem)}**${tt.margemSeBaixar > tt.margem ? ` (${real(tt.margemSeBaixar)} depois das baixas dos vencidos)` : ''}.`, '',
        'Quem tem mais margem:', ...d.clientes.slice(0, 10).map((c, i) => `${i + 1}. **${c.nome}** [[v:${c.id}]] — margem ${real(c.totais.margem)} · ${plural(c.totais.matriculas, 'matrícula', 'matrículas')}${c.totais.inapta ? ` (${c.totais.inapta} para não aceitar)` : ''} · ônus ${real(c.totais.comprometido)}${c.municipio ? ` · ${c.municipio}` : ''}`))
      if (d.semLeitura) L.push('', `${plural(d.semLeitura, 'cliente ainda não tem', 'clientes ainda não têm')} matrícula lida: leia pela ficha de cada um para entrar na conta.`)
    } else if (alvo) {
      L.push(`**Garantias de ${d.nome}** ${alvo.v ? `[[v:${alvo.v}]]` : `[[p:${alvo.p}]]`} — ${plural(tt.matriculas, 'matrícula lida', 'matrículas lidas')}`,
        `- Terra nua estimada: **~${real(tt.valor)}** em ${fmt(tt.areaHa)} ha (VTN da Receita × uso do solo)`,
        `- Ônus que pesam: ${real(tt.comprometido)}${tt.comprometidoPct != null ? ` (${pctTxt(tt.comprometidoPct)})` : ''}${tt.vencidoSemBaixa ? `, dos quais ${real(tt.vencidoSemBaixa)} vencidos sem baixa` : ''}`,
        `- **Margem livre até ${ltvTxt}%: ${real(tt.margem)}**${tt.margemSeBaixar > tt.margem ? ` (${real(tt.margemSeBaixar)} depois das baixas)` : ''}${tt.inapta ? ` — ${plural(tt.inapta, 'matrícula ficou', 'matrículas ficaram')} de fora por impedimento` : ''}`, '', 'Por matrícula:', ...d.itens.map(linhaMat))
    } else L.push(`**Garantia da matrícula ${mMat[1]}**${m ? ` de ${m.nome}` : ''}:`, ...d.itens.map(linhaMat))
    L.push('', 'O valor é o da terra nua pelo VTN que o município informa à Receita (costuma ficar abaixo do mercado; quando o município não informa, a média dos vizinhos que informam), e os ônus contam pelo valor registrado, não pelo saldo de hoje. É triagem: o aceite passa pelo laudo de avaliação e pelo jurídico, com a certidão atualizada.')
    const q = new URLSearchParams(Object.entries({ tipo: 'garantias', ...pedido, ltv }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()
    return {
      texto: L.join('\n'),
      marcas: { v: d.clientes ? d.clientes.slice(0, 25).map(c => c.id) : alvo?.v ? [alvo.v] : [], p: alvo?.p ? [alvo.p] : [] },
      arquivos: [{ rotulo: 'Garantias em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&${q}`, descricao: 'uma linha por matrícula e a aba dos ônus', legenda: 'Terra nua, ônus em vigor e vencidos, comprometido, limite, margem, próxima hipoteca, parecer e o que impede' },
        { rotulo: 'Garantias em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&${q}`, descricao: 'relatório para imprimir ou salvar em PDF' }]
    }
  }

  async function fichaPorNome(original, t, passo) {
    const m = acharMunicipio(t), nome = nomeDaFicha(t, m)
    if (nome.length < 3) return m ? produtoresMunicipio(t, passo) : { texto: 'De quem é a ficha? Diga o nome do produtor e, se souber, o município. Ex.: "ficha do produtor Costa Beber em Santo Ângelo".' }
    const achado = await acharProdutor(original, nome, m, passo, { pergunta: 'De qual é a ficha?', exemplo: 'ficha de <nome> em <município>', botao: 'use o botão **Ficha** do cartão' })
    if (!achado.alvo) return achado
    const { alvo } = achado
    passo('Juntando áreas, matrículas, crédito, EUDR e vizinhança')
    const f = await consultas.ficha(alvo), n = f.numeros, pt = n.potencialT, c = f.credito
    const quem = alvo.v ? `[[v:${f.id}]]` : `[[p:${f.id}]]`
    return montarFicha(f, alvo, quem, n, pt, c, { foraDoMun: achado.foraDoMun, m })
  }
  // o produtor pelo nome (e o município, se veio): na carteira primeiro, depois na base; { alvo: {v|p}, escrito } ou a
  // resposta pronta (não achou, ou achou mais de um)
  async function acharProdutor(original, nome, m, passo, { pergunta, exemplo, botao }) {
    // o nome como a pessoa escreveu (com maiúsculas e acentos), para a resposta
    const ws = original.split(/\s+/), alvoW = nome.split(' ')
    let escrito = nome
    for (let i = 0; i + alvoW.length <= ws.length; i++) if (alvoW.every((w, k) => limpo(ws[i + k]) === w)) { escrito = ws.slice(i, i + alvoW.length).join(' ').replace(/^["“'(]+|["”'),.;:!?]+$/g, ''); break }
    passo(`Procurando “${escrito}”${m ? ` em ${m.nome}` : ''} na carteira e na base`)
    // com município: só nele (carteira e base); sem ninguém lá, no estado todo
    const doMun = x => !m || limpo(x.municipio) === limpo(m.nome)
    let d = m ? await consultas.buscarNome({ nome, municipio: m.nome, estrito: true }) : null, foraDoMun = false
    let val = (d?.produtoresVal || []).filter(doMun), pros = d?.produtoresDaBase || []
    if (!val.length && !pros.length) { d = await consultas.buscarNome({ nome, municipio: '' }); val = d.produtoresVal || []; pros = d.produtoresDaBase || []; foraDoMun = Boolean(m) && (val.length + pros.length > 0) }
    pros = [...pros].sort((a, b) => (b.potencialT || 0) - (a.potencialT || 0))
    const exato = x => limpo(x.nome) === nome
    let alvo = null
    const valEx = val.filter(exato), prosEx = pros.filter(exato)
    if (val.length === 1 || valEx.length === 1) alvo = { v: (valEx[0] || val[0]).id }
    else if (!val.length && (pros.length === 1 || prosEx.length === 1)) alvo = { p: (prosEx[0] || pros[0]).id }
    if (!alvo) {
      if (!val.length && !pros.length) {
        // sem produtor com esse nome: as áreas com o nome (parcela, Censo, CAR) ainda ajudam a achar quem é
        const r = await porNome(original, `${nome}${m ? ` em ${m.chave.trim()}` : ''}`, passo)
        const achou = ['i', 'p', 'v'].some(k => r.marcas?.[k]?.length)
        return achou ? { ...r, texto: `Não achei um produtor chamado “${escrito}”${m ? ` em ${m.nome}` : ''} na carteira nem na base de produtores, mas achei áreas com o nome:\n\n${r.texto}` }
          : { texto: `Não achei um produtor chamado “${escrito}”${m ? ` em ${m.nome}` : ''} na carteira, na base de produtores nem nas áreas. Tente o sobrenome, outro pedaço do nome ou sem o município.` }
      }
      const L = [`Achei mais de um produtor para “${escrito}”${m ? (foraDoMun ? ` (nenhum em ${m.nome}; estes são de outros municípios)` : ` em ${m.nome}`) : ''}. ${pergunta}`, '']
      if (val.length) L.push('Na carteira do VAL:', ...val.slice(0, 6).map(x => `- ${x.nome} [[v:${x.id}]] — ${x.municipio}`), '')
      if (pros.length) L.push('Na base:', ...pros.slice(0, 8).map(x => `- ${linhaProd(x)}`), '')
      L.push(`Peça com o nome completo e o município (ex.: "${exemplo}"), ou clique no nome e ${botao}.`)
      return { texto: L.join('\n'), marcas: { p: pros.slice(0, 8).map(x => x.id), v: val.slice(0, 6).map(x => x.id) } }
    }
    return { alvo, escrito, foraDoMun }
  }
  function montarFicha(f, alvo, quem, n, pt, c, { foraDoMun, m }) {
    const L = [`**Ficha de ${f.nome}** ${quem} — ${f.tipo === 'empresa' ? 'empresa' : 'pessoa'}${f.municipio ? ` de ${f.municipio}` : ''} · ${f.cliente ? (alvo.v ? '**cliente do VAL**' : `**já é cliente do VAL** (${f.cliente.nome}${f.cliente.id ? ` [[v:${f.cliente.id}]]` : ''})`) : 'ainda não é cliente do VAL'}`, ...(foraDoMun ? [`(Em ${m.nome} não achei ninguém com esse nome; esta é a ficha do que achei em ${f.municipio || 'outro município'}.)`] : []), '']
    L.push(n.areas ? `- **Terra:** ${plural(n.areas, 'área', 'áreas')}${n.matriculas ? ` (${plural(n.matriculas, 'matrícula', 'matrículas')})` : ''}, ${fmt(n.areaHa)} ha, ${fmt(n.lavouraHa)} ha de lavoura estimada${n.porte ? `, ${n.porte.toLowerCase()} (${fmt(n.modulosFiscais, 1)} MF)` : ''}${f.areasPelaBase ? ' — achadas pelo mesmo nome na base, **ainda não vinculadas** ao cliente: confira e vincule no cadastro' : ''}` : '- **Terra:** nenhuma área ligada a ele na base (o nome veio de outro cadastro)')
    if (pt.media) L.push(`- **Potencial:** ~${tCurto(pt.media)} na safra média (com as secas), ~${tCurto(pt.anoBom)} em ano bom${pt.soja || pt.milho || pt.trigo ? ` (soja ${fmt(pt.soja)} · milho ${fmt(pt.milho)} · trigo ${fmt(pt.trigo)} t)` : ''}`)
    if (n.armazemT) L.push(`- **Armazém próprio:** ${tCurto(n.armazemT)} de capacidade (CONAB)`)
    if (n.areas) L.push(`- **Socioambiental:** ${NIVEL[f.socioambiental.nivel] || f.socioambiental.nivel}${f.socioambiental.motivos[0] ? ` (${f.socioambiental.motivos[0].texto})` : ''} · **EUDR:** ${f.eudr.bloqueio ? `${plural(f.eudr.bloqueio, 'área com bloqueio', 'áreas com bloqueio')}, ` : ''}${f.eudr.conferir ? `${fmt(f.eudr.conferir)} a conferir, ` : ''}${fmt(f.eudr.ok)} ${f.eudr.ok === 1 ? 'livre' : 'livres'} (${fmt(f.eudr.areaLivreHa)} ha sem bloqueio)`)
    if (c) L.push(`- **Crédito rural:** ${c.ativas ? `${plural(c.ativas, 'operação em aberto', 'operações em aberto')}, ${real(c.valorAtivo)}${c.vencimentoFinal ? ` até ${dataBr(c.vencimentoFinal)}` : ''}` : 'nada em aberto'}${c.bancos.length ? ` · ${c.bancos.slice(0, 3).join(', ')}` : ''} (${plural(c.operacoes, 'operação', 'operações')} no SICOR)`)
    else if (n.areas) L.push('- **Crédito rural:** nenhuma operação do SICOR nos CARs dele')
    if (f.empresas.length) L.push(`- **Empresas:** ${f.empresas.slice(0, 3).map(e => `${e.razaoSocial} (CNPJ ${e.cnpj})`).join('; ')}`)
    if (f.crm) L.push(`- **No VAL:** ${f.crm.relacionamento || 'sem relacionamento definido'}${f.crm.consultor ? ` · consultor ${f.crm.consultor}` : ''} · ${f.crm.interacoes ? `${plural(f.crm.interacoes, 'interação', 'interações')}, a última em ${dataBr(f.crm.ultimaInteracao)}` : 'nenhuma interação registrada'}`)
    if (f.perto) {
      const u = f.perto.unidades[0], a = f.perto.armazens[0], viz = f.perto.clientesVal
      L.push(`- **Perto dele:** ${[u && `${u.nome} [[u:${u.id}]] a ${fmt(u.km, 1)} km (${u.rumo})`, a && `armazém ${a.nome} a ${fmt(a.km, 1)} km`, viz.length ? `clientes vizinhos ${viz.slice(0, 3).map(x => `${x.nome} [[v:${x.id}]] (${fmt(x.km, 1)} km)`).join(', ')}` : 'nenhum cliente do VAL a até 30 km'].filter(Boolean).join(' · ')}`)
    }
    if (f.areas.length) L.push('', 'Áreas:', ...f.areas.slice(0, 12).map((x, i) => `${i + 1}. ${x.imovel === `CAR ${x.car}` ? 'Imóvel sem nome no CAR' : x.imovel} [[i:${x.id}]] — ${x.fonte} · ${x.municipio} · ${fmt(x.areaHa, 1)} ha${x.matriculas ? ` · mat. ${x.matriculas}` : ''}${x.lat != null ? ` · ${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}` : ''}${x.risco !== 'ok' ? ` · ⚠ ${NIVEL[x.risco]}` : ''}`), ...(f.areas.length > 12 ? [`… e mais ${f.areas.length - 12} no Excel.`] : []))
    L.push('', 'Os nomes são pistas de cadastros públicos: confirme com o produtor. A ficha completa (com CAR, parcela, solo, crédito por área e o link de cada área no Google Maps) sai no Excel e no PDF abaixo.')
    return { texto: L.join('\n'), marcas: { i: f.areas.map(x => x.id), p: alvo.p ? [alvo.p] : [], v: [...(alvo.v ? [alvo.v] : f.cliente?.id ? [f.cliente.id] : []), ...(f.perto?.clientesVal || []).slice(0, 3).map(x => x.id)], u: f.perto?.unidades?.[0] ? [f.perto.unidades[0].id] : [] },
      arquivos: [{ rotulo: 'Ficha em Excel', formato: 'xlsx', url: `/api/geo/val/arquivo?formato=xlsx&tipo=ficha&${alvo.v ? 'v' : 'p'}=${encodeURIComponent(f.id)}`, descricao: `ficha de ${f.nome}: resumo e uma linha por área, com matrícula e coordenadas` },
        { rotulo: 'Ficha em PDF', formato: 'pdf', url: `/api/geo/val/arquivo?formato=pdf&tipo=ficha&${alvo.v ? 'v' : 'p'}=${encodeURIComponent(f.id)}`, descricao: 'página pronta para imprimir ou salvar em PDF' }] }
  }

  function ajuda() {
    return { texto: ['Sou a **VAL**, a assistente do Geomap. Respondo direto da base, sem custo por pergunta.', '',
      '**Agentes** (juntam várias consultas numa resposta pronta para o campo):',
      ...AGENTES.map(a => `- **${a.nome}** — ${a.papel.toLowerCase()}: "${a.exemplo}"`), '',
      '**Consultas diretas**, por exemplo:', '',
      '- "Produtores num raio de 30 km da Cotrijal em Não-Me-Toque" (ou da sua unidade, de um município; com "que não são clientes", "só empresas", "acima de 100 ha", "mais perto primeiro")',
      '- "Quanto grão há a 20 km de Santo Ângelo?"',
      '- "Maiores produtores de Cruz Alta que não são clientes"',
      '- "Ficha do produtor Costa Beber em Santo Ângelo" (tudo dele numa página: áreas, matrículas, coordenadas, potencial, crédito rural, EUDR, empresas e o que fica perto; com Excel e PDF)',
      '- "Roteiro de visitas com os 8 maiores que não são clientes a 30 km da Cotrijal em Não-Me-Toque" (ordem mais curta ida e volta, km, horário de cada parada, rota no mapa, navegação no Google Maps e PDF para levar a campo; também "roteiro para visitar meus clientes a 20 km de Ijuí")',
      '- "Quem tem custeio de soja vencendo até março a 30 km da Cotrijal em Não-Me-Toque" (crédito rural do Banco Central por produtor: valor, vencimento, produto e banco; também "vencimentos dos meus clientes nos próximos 90 dias", "crédito vencendo em maio em Ijuí" e "roteiro com quem tem custeio vencendo...")',
      '- "Radar de oportunidades em São Luiz Gonzaga" (quem visitar primeiro: nota com potencial, crédito vencendo, pivô novo e grão disputado, com os motivos, o roteiro dos 8 primeiros e o Excel; também "oportunidades a 40 km da C.Vale de Júlio de Castilhos")',
      '- "Carteira em risco" (os clientes do VAL mais expostos a levar o grão para um concorrente: risco com concorrência, tempo sem contato, intenção de venda, crédito vencendo e distância, o grão em jogo, a ação sugerida e o roteiro; também "clientes em risco em Ijuí para a C.Vale")',
      '- "Garantias do Costa Beber" · "Quanto sobra para hipoteca na matrícula 6919?" · "Garantias da carteira" (pelas matrículas lidas: terra nua pelo VTN da Receita, ônus que pesam, margem livre e o que impede, com Excel e PDF)',
      '- "Meus clientes em Ijuí"',
      '- "Onde ficam as unidades da Cotrisal?" · "Onde a C.Vale é forte?" (mapa de mercado do RS) · "Pivôs entre São Luiz Gonzaga e São Miguel das Missões"',
      '- "Matrícula 17622 em São Luiz Gonzaga" · "Onde fica a Fazenda Boa Vista?" · "Costa Beber"',
      '', '**A VAL aprende com a equipe:** marque **Ajudou?** nas respostas, ensine o agente certo quando ela errar, registre como foi cada visita e ensine conceitos ("aprenda: FOB é …"). Peça "o que você aprendeu?" para ver o painel.',
      '', 'Em qualquer lista, peça "e gere Excel" ou "em PDF": a planilha sai com as áreas, os números de matrícula, o CAR, a parcela SIGEF e as coordenadas de cada produtor.',
      'Para que a VAL ache a sua unidade pelo nome, cadastre no mapa: clique direito → Marcar unidade aqui.'].join('\n') }
  }

  // POST /api/geo/ia: mesmos eventos da tela ("passo", "fim" ou "erro")
  async function responder(request, response, body) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    const enviar = (tipo, dados) => { if (!response.writableEnded) response.write(`event: ${tipo}\ndata: ${JSON.stringify(dados)}\n\n`) }
    try { enviar('fim', await perguntar(body || {}, { aoPasso: p => enviar('passo', p) })) }
    catch (e) { enviar('erro', { mensagem: e.message || 'A VAL não conseguiu responder.' }) }
    finally { response.end() }
  }
  return { status, perguntar, responder, filtros, lugarDoRaio, moldeDe, pedidoDe, agentes: AGENTES }
}
