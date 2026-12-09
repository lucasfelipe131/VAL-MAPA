// Garantia real pela matrícula: quanto vale a terra, quanto os ônus em vigor já comprometem e quanto sobra para uma
// nova garantia (hipoteca de uma CPR, por exemplo), com o que impede ou pede cuidado pela lei.
// Puro: o motor entrega o VTN do município (Receita Federal, R$/ha por aptidão, para o ITR), o uso do solo do imóvel
// ligado (MapBiomas) ou, sem imóvel, o do município, e a declividade (Copernicus). É triagem para a equipe: o valor
// de verdade é o do laudo de avaliação, e a decisão passa pelo jurídico.
import { documentoDoOnus, gravameDoOnus, normAto } from './geo-matricula.js'

export const LTV_PADRAO = 60   // crédito de até 60% do valor da terra nua (garantia de ~1,7 vez a dívida)
export const CATEGORIAS_VTN = [
  { id: 'lavouraBoa', rotulo: 'Lavoura, aptidão boa' }, { id: 'lavouraRegular', rotulo: 'Lavoura, aptidão regular' }, { id: 'lavouraRestrita', rotulo: 'Lavoura, aptidão restrita' },
  { id: 'pastagemPlantada', rotulo: 'Pastagem plantada' }, { id: 'silviculturaOuPastagemNatural', rotulo: 'Silvicultura ou campo nativo' }, { id: 'preservacao', rotulo: 'Preservação (mata, água e outras)' }
]
// categoria sem valor informado pelo município: usa a vizinha mais parecida
const VIZINHA = {
  lavouraBoa: ['lavouraBoa', 'lavouraRegular', 'lavouraRestrita'], lavouraRegular: ['lavouraRegular', 'lavouraBoa', 'lavouraRestrita'],
  lavouraRestrita: ['lavouraRestrita', 'lavouraRegular', 'pastagemPlantada'], pastagemPlantada: ['pastagemPlantada', 'lavouraRestrita', 'silviculturaOuPastagemNatural'],
  silviculturaOuPastagemNatural: ['silviculturaOuPastagemNatural', 'pastagemPlantada', 'preservacao'], preservacao: ['preservacao', 'silviculturaOuPastagemNatural']
}
export const vtnDaCategoria = (vtn, cat) => { for (const k of VIZINHA[cat] || [cat]) if (Number(vtn?.[k]) > 0) return Number(vtn[k]); return 0 }
const GRUPOS = ['lavoura', 'mosaico', 'pastagem', 'silvicultura', 'campo', 'mata', 'agua', 'outros']
const r2 = v => Math.round(v * 100) / 100

// hectares por categoria do VTN. A lavoura fica no terreno mais plano: primeiro a faixa de 0 a 8% de declividade
// (aptidão boa), depois a de 8 a 20% (regular), o resto é restrita. Sem o relevo, toda a lavoura conta como regular.
// grupos: hectares por grupo do MapBiomas (qualquer escala: viram proporção da área da matrícula);
// declividade: as 6 faixas do Copernicus (0–3, 3–8, 8–12, 12–20, 20–45, 45%+), em ha ou %.
export function hectaresPorAptidao(areaHa, grupos, declividade = null) {
  const g = k => Math.max(0, Number(grupos?.[k]) || 0)
  const total = GRUPOS.reduce((s, k) => s + g(k), 0)
  if (!(areaHa > 0) || !(total > 0)) return null
  const f = areaHa / total, ha = k => g(k) * f, lav = ha('lavoura')
  let boa = 0, regular = lav
  const d = Array.isArray(declividade) && declividade.length === 6 ? declividade.map(x => Math.max(0, Number(x) || 0)) : null, sd = d ? d.reduce((s, x) => s + x, 0) : 0
  if (sd > 0) {
    boa = Math.min(lav, (d[0] + d[1]) / sd * areaHa)
    regular = Math.min(lav - boa, (d[2] + d[3]) / sd * areaHa)
  }
  return { lavouraBoa: boa, lavouraRegular: regular, lavouraRestrita: Math.max(0, lav - boa - regular), pastagemPlantada: ha('pastagem') + ha('mosaico'),
    silviculturaOuPastagemNatural: ha('silvicultura') + ha('campo'), preservacao: ha('mata') + ha('agua') + ha('outros') }
}
// valor da terra nua: hectares de cada categoria × VTN do município
export function valorDaTerra(areaHa, grupos, declividade, vtn) {
  const has = hectaresPorAptidao(areaHa, grupos, declividade); if (!has || !vtn) return null
  const partes = CATEGORIAS_VTN.map(c => { const reaisHa = vtnDaCategoria(vtn, c.id), ha = has[c.id]; return { id: c.id, rotulo: c.rotulo, ha: r2(ha), reaisHa: r2(reaisHa), reais: Math.round(ha * reaisHa) } }).filter(p => p.ha >= 0.01)
  const reais = partes.reduce((s, p) => s + p.reais, 0); if (!(reais > 0)) return null
  // vizinhos: o município não informa o VTN e o motor usou a média dos vizinhos que informam
  return { reais, porHa: Math.round(reais / areaHa), areaHa: r2(areaHa), ano: vtn.ano || null, informadoPor: vtn.informadoPor || '', vizinhos: Array.isArray(vtn.vizinhos) && vtn.vizinhos.length ? vtn.vizinhos : null, relevo: Boolean(declividade), partes }
}

const GARANTIAS = new Set(['hipoteca', 'cedula_credito', 'alienacao_fiduciaria'])
const CONSTRICOES = new Set(['penhora', 'arresto', 'sequestro'])
const pesaNoValor = o => GARANTIAS.has(o.tipo) || CONSTRICOES.has(o.tipo)
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const reaisTxt = v => `R$ ${Math.round(v).toLocaleString('pt-BR')}`
const dataBr = s => (s ? s.split('-').reverse().join('/') : '')
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
const grauNum = g => { const s = semAcento(g); return Number((s.match(/\d+/) || [])[0]) || (/primeir/.test(s) ? 1 : /segund/.test(s) ? 2 : /terceir/.test(s) ? 3 : /quart/.test(s) ? 4 : /quint/.test(s) ? 5 : 0) }
const hojeIso = () => new Date().toISOString().slice(0, 10)

export const VEREDITOS = { apta: 'Apta para garantia', ressalvas: 'Aceitar com ressalvas', inapta: 'Não aceitar agora' }

// laudo: o da leitura (analisarMatricula); vtn: R$/ha do município; uso: { base: 'imovel'|'municipio', grupos,
// declividade, areaHa (do imóvel ligado), rotulo }; ltv: % do valor que pode virar crédito
export function avaliarGarantia({ laudo, vtn = null, uso = null, ltv = LTV_PADRAO, hoje = hojeIso() } = {}) {
  if (!laudo?.imovel) return null
  const im = laudo.imovel, ativos = laudo.onus?.ativos || [], donos = laudo.proprietarios || []
  const pct = Math.min(100, Math.max(10, Number(ltv) || LTV_PADRAO))
  const resumoDoAto = new Map((laudo.atos || []).map(a => [normAto(a.ato), a.resumo || '']))
  const areaHa = im.areaHa > 0 ? im.areaHa : uso?.areaHa > 0 ? uso.areaHa : 0
  const valor = uso?.grupos && vtn ? valorDaTerra(areaHa, uso.grupos, uso.declividade || null, vtn) : null
  if (valor) Object.assign(valor, { base: uso.base, imovel: uso.rotulo || '', areaDaMatricula: im.areaHa > 0 })

  // ônus que pesam sobre o valor (garantias reais e constrições), em reais
  const pesam = ativos.filter(pesaNoValor)
  const linha = o => ({ ato: o.ato, tipo: o.tipo, rotulo: o.rotulo || o.tipo, credor: o.credor || '', valor: o.valor || 0, vencimento: o.vencimento || '', grau: o.grau || '' })
  const comValor = pesam.filter(o => o.emReais !== false && o.valor > 0)
  const vencidos = comValor.filter(o => o.vencimento && o.vencimento < hoje), vigentes = comValor.filter(o => !vencidos.includes(o))
  const semValor = pesam.filter(o => !(o.valor > 0)), moedaAntiga = pesam.filter(o => o.emReais === false && o.valor > 0)
  const soma = l => l.reduce((s, o) => s + o.valor, 0)
  const somaVigente = soma(vigentes), somaVencida = soma(vencidos), comprometido = somaVigente + somaVencida

  // hipotecas em vigor (a cédula com hipoteca conta; a com penhor, não): a próxima é de grau seguinte
  const hipotecas = ativos.filter(o => o.tipo === 'hipoteca' || (o.tipo === 'cedula_credito' && gravameDoOnus(o, resumoDoAto.get(normAto(o.ato))) === 'HIPOTECA'))
  const proximoGrau = Math.max(hipotecas.length, ...hipotecas.map(o => grauNum(o.grau))) + 1

  const pontos = []
  const bloq = (tema, texto) => pontos.push({ nivel: 'bloqueio', tema, texto }), ress = (tema, texto) => pontos.push({ nivel: 'ressalva', tema, texto })
  const ref = o => `${o.ato ? ` (${o.ato}${o.credor ? `, ${o.credor}` : ''})` : o.credor ? ` (${o.credor})` : ''}`
  if (laudo.ehMatricula === false) bloq('documento', 'O arquivo não é uma certidão de matrícula: não dá para avaliar a garantia.')
  if (im.encerrada) bloq('matricula', 'Matrícula encerrada: a garantia tem de ser registrada na matrícula atual do imóvel.')
  for (const o of ativos) {
    const desc = semAcento(`${o.descricao || ''} ${resumoDoAto.get(normAto(o.ato)) || ''}`)
    if (o.tipo === 'alienacao_fiduciaria') bloq('garantia', `Alienação fiduciária${ref(o)}: o imóvel é do credor até a quitação, e quem não pode vender não pode hipotecar (Código Civil, art. 1.420). Nova garantia só depois da baixa ou como alienação fiduciária superveniente (Marco das Garantias, Lei 14.711/2023).`)
    else if (o.tipo === 'indisponibilidade') bloq('constricao', `Indisponibilidade de bens averbada${ref(o)}: a área não pode ser vendida nem gravada até o cancelamento.`)
    else if (CONSTRICOES.has(o.tipo)) bloq('constricao', `${o.rotulo || 'Constrição'} ativa${ref(o)}${o.processo ? `, processo ${o.processo}` : ''}: a área responde por dívida em juízo. Só aceite depois do levantamento.`)
    else if (o.tipo === 'promessa_venda') bloq('transmissao', `Promessa de compra e venda registrada${ref(o)}: o comprador prometido tem direito real à aquisição, e a garantia ficaria sujeita a ele.`)
    else if (o.tipo === 'clausula_restritiva' && /inalienab/.test(desc)) bloq('restricao', `Cláusula de inalienabilidade${ref(o)}: bem que não pode ser vendido não pode ser hipotecado (Código Civil, art. 1.420). Só com sub-rogação ou cancelamento judicial.`)
    else if (o.tipo === 'clausula_restritiva') ress('restricao', `${o.descricao || 'Cláusula restritiva'}${ref(o)}: peça análise jurídica antes de aceitar a área em garantia.`)
    else if (o.tipo === 'acao_judicial') ress('acao', `Ação judicial averbada${ref(o)}: quem recebe a garantia assume o risco do processo (fraude à execução).`)
    else if (o.tipo === 'usufruto') ress('posse', `Usufruto${o.credor ? ` de ${o.credor}` : ''}${o.ato ? ` (${o.ato})` : ''}: sem o usufrutuário, a garantia pega só a nua-propriedade. Peça que ele assine junto.`)
    else if (o.tipo === 'arrendamento' || o.tipo === 'comodato') ress('posse', `${o.rotulo || 'Arrendamento'} registrado${ref(o)}${o.vencimento ? ` até ${dataBr(o.vencimento)}` : ''}: o contrato continua valendo mesmo com a área gravada ou executada (Estatuto da Terra, art. 92, § 5º).`)
  }
  if (hipotecas.length) ress('grau', `${hipotecas.length === 1 ? 'Já tem 1 hipoteca sem baixa na matrícula' : `Já tem ${hipotecas.length} hipotecas sem baixa na matrícula`}: uma nova seria de ${proximoGrau}º grau (Código Civil, art. 1.476), e ${hipotecas.length === 1 ? 'o credor anterior recebe' : 'os credores anteriores recebem'} antes numa execução.`)
  if (ativos.some(o => o.tipo === 'cedula_credito' && /Rural/.test(documentoDoOnus(o, resumoDoAto.get(normAto(o.ato)))))) ress('cedula', 'Cédula rural com garantia no imóvel: vender a área depende da anuência por escrito do credor da cédula (Decreto-Lei 167/1967, art. 59).')
  if (vencidos.length) ress('baixa', `${vencidos.length === 1 ? '1 ônus vencido' : `${vencidos.length} ônus vencidos`} sem baixa (${reaisTxt(somaVencida)}: ${vencidos.map(o => `${o.ato || o.rotulo}${o.vencimento ? ` venc. ${dataBr(o.vencimento)}` : ''}`).join(', ')}): provavelmente quitado${vencidos.length > 1 ? 's' : ''}, mas pesa${vencidos.length > 1 ? 'm' : ''} até a baixa. Peça o termo de quitação e a averbação do cancelamento.`)
  if (semValor.length) ress('valores', `${semValor.length === 1 ? '1 ônus' : `${semValor.length} ônus`} sem valor no ato (${semValor.map(o => o.ato || o.rotulo).join(', ')}): a margem pode ser menor que a calculada.`)
  for (const p of donos) if (p.tipo === 'espolio') bloq('dono', `${p.nome || 'Proprietário'} faleceu e a partilha não foi registrada (espólio): garantia só com alvará judicial ou depois da partilha.`)
  if (donos.length > 1) ress('dono', `Condomínio de ${donos.length} donos: a área inteira só vai em garantia com todos assinando; cada um pode dar só a sua parte (Código Civil, art. 1.420, § 2º).`)
  const casados = donos.filter(p => p.tipo !== 'espolio' && p.tipo !== 'empresa' && p.conjuge && !/separacao (total|absoluta|convencional|obrigatoria)/.test(semAcento(p.regimeBens)))
  if (casados.length) ress('conjuge', `${casados.map(p => p.nome).join(', ')} ${casados.length > 1 ? 'são casados' : 'é casado(a)'}${casados[0].regimeBens ? ` (${casados[0].regimeBens})` : ''}: o cônjuge assina a garantia (outorga conjugal, Código Civil, art. 1.647).`)
  const cert = im.dataCertidao || ''
  if (!cert || diasEntre(cert, hoje) > 30) ress('certidao', cert ? `Certidão de ${dataBr(cert)}, com ${diasEntre(cert, hoje)} dias: antes de registrar, peça uma de inteiro teor com menos de 30 dias.` : 'Sem a data da certidão: antes de registrar, peça uma de inteiro teor com menos de 30 dias.')
  if (laudo.legibilidade === 'ruim' || laudo.legibilidade === 'parcial') ress('leitura', 'A leitura teve trechos ilegíveis: confira os ônus na certidão antes de decidir.')
  // o que o cruzamento com a base achou (área diferente da parcela SIGEF, alerta socioambiental do imóvel ligado)
  for (const e of laudo.enroscos || []) if (e.origem === 'base' && (e.tema === 'area' || (e.tema === 'socioambiental' && e.nivel === 'critico'))) ress(e.tema, e.tema === 'area' ? e.texto : `${e.texto} Crédito com essa área como garantia pode ser recusado.`)

  const limite = valor ? Math.round(valor.reais * pct / 100) : null
  const margem = valor ? Math.max(0, limite - comprometido) : null, margemSeBaixar = valor ? Math.max(0, limite - somaVigente) : null
  if (valor && comprometido >= valor.reais) ress('margem', `Os ônus somam ${reaisTxt(comprometido)}, mais que a terra nua estimada (${reaisTxt(valor.reais)}): não sobra margem.`)
  const veredito = pontos.some(p => p.nivel === 'bloqueio') ? 'inapta' : pontos.length ? 'ressalvas' : 'apta'
  const onus = { vigentes: vigentes.map(linha), vencidosSemBaixa: vencidos.map(linha), semValor: semValor.map(linha), moedaAntiga: moedaAntiga.length, somaVigente: Math.round(somaVigente), somaVencida: Math.round(somaVencida) }
  const resumo = [valor ? `Terra nua estimada em ${reaisTxt(valor.reais)} (${r2(valor.areaHa).toLocaleString('pt-BR')} ha × VTN ${valor.ano || ''} ${valor.vizinhos ? 'dos municípios vizinhos, porque o município não informa à Receita' : 'da Receita'})` :'Sem o VTN do município ou a área: o valor da terra não foi estimado',
    comprometido ? `ônus que pesam: ${reaisTxt(comprometido)}${valor ? ` (${Math.round(comprometido / valor.reais * 100)}%)` : ''}${somaVencida ? `, dos quais ${reaisTxt(somaVencida)} vencidos sem baixa` : ''}` : 'nenhum ônus com valor pesando',
    valor ? `margem até ${pct}%: ${reaisTxt(margem)}` : ''].filter(Boolean).join('; ') + `. ${VEREDITOS[veredito]}${pontos.length ? ` (${pontos.filter(p => p.nivel === 'bloqueio').length || pontos.length} ${pontos.some(p => p.nivel === 'bloqueio') ? 'impedimento' : 'ressalva'}${(pontos.filter(p => p.nivel === 'bloqueio').length || pontos.length) > 1 ? 's' : ''})` : ''}.`
  return {
    veredito, rotulo: VEREDITOS[veredito], ltv: pct, areaHa: r2(areaHa), valor, onus,
    comprometido: Math.round(comprometido), comprometidoPct: valor ? Math.round(comprometido / valor.reais * 1000) / 10 : null,
    limite, margem, margemSeBaixar, proximoGrau: veredito === 'inapta' && ativos.some(o => o.tipo === 'alienacao_fiduciaria') ? null : proximoGrau,
    pontos: pontos.sort((a, b) => (a.nivel === b.nivel ? 0 : a.nivel === 'bloqueio' ? -1 : 1)), resumo
  }
}

// soma das matrículas de um produtor: a margem só conta as que podem ir em garantia
export function somarGarantias(avaliacoes) {
  const l = avaliacoes.filter(Boolean), uteis = l.filter(g => g.veredito !== 'inapta')
  const s = (lista, f) => lista.reduce((t, g) => t + (f(g) || 0), 0)
  const valor = s(l, g => g.valor?.reais), comprometido = s(l, g => g.comprometido)
  return {
    matriculas: l.length, apta: l.filter(g => g.veredito === 'apta').length, ressalvas: l.filter(g => g.veredito === 'ressalvas').length, inapta: l.filter(g => g.veredito === 'inapta').length,
    semValor: l.filter(g => !g.valor).length, areaHa: r2(s(l, g => g.areaHa)), valor: Math.round(valor), comprometido: Math.round(comprometido),
    comprometidoPct: valor > 0 ? Math.round(comprometido / valor * 1000) / 10 : null, vencidoSemBaixa: Math.round(s(l, g => g.onus?.somaVencida)),
    margem: Math.round(s(uteis, g => g.margem)), margemSeBaixar: Math.round(s(uteis, g => g.margemSeBaixar)), valorUtil: Math.round(s(uteis, g => g.valor?.reais))
  }
}
