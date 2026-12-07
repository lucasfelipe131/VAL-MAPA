// Painel da carteira: regras puras sobre a linha de cada produtor (montada pelo motor em geo-inteligencia.js).
//   pendenciasProdutor  o que falta fazer com o produtor, do mais grave ao informativo
//   resumirCarteira     totais da carteira e o quadro por município do cadastro
// Nada aqui lê a base: dá para testar com objetos simples.

export const NIVEIS_PENDENCIA = { critico: 2, atencao: 1, info: 0 }
// área vinculada abaixo desta fração da declarada: faltam áreas; acima da outra: vínculo a mais ou cadastro antigo
export const COBERTURA_DECLARADA = { falta: 0.6, sobra: 1.5 }

const fmt = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d })
const plural = (n, um, varios) => `${fmt(n)} ${n === 1 ? um : varios}`
const minusculaInicial = s => (s ? s.charAt(0).toLowerCase() + s.slice(1) : '')

// x: { areas, areaHa, areaDeclaradaHa, eudr: {bloqueio, conferir, motivo}, socioambiental: {nivel, motivo}, carProblema }
export function pendenciasProdutor(x) {
  const out = []
  if (!x.areas) {
    out.push({ nivel: 'atencao', tipo: 'vincular', texto: 'Sem áreas vinculadas: vincule no mapa (Completar produtores dá as pistas)' })
    return out
  }
  const e = x.eudr || {}
  if (e.bloqueio) out.push({ nivel: 'critico', tipo: 'eudr', texto: `${plural(e.bloqueio, 'área com bloqueio', 'áreas com bloqueio')} na EUDR${e.motivo ? `: ${minusculaInicial(e.motivo)}` : ''}` })
  if (e.conferir) out.push({ nivel: 'atencao', tipo: 'eudr', texto: `${plural(e.conferir, 'área', 'áreas')} a conferir na EUDR` })
  // a triagem socioambiental crítica quase sempre já virou bloqueio na EUDR; só aparece sozinha quando não virou
  if (x.socioambiental?.nivel === 'critico' && !e.bloqueio) out.push({ nivel: 'critico', tipo: 'socioambiental', texto: `Socioambiental crítico${x.socioambiental.motivo ? `: ${minusculaInicial(x.socioambiental.motivo)}` : ''}` })
  if (x.carProblema) out.push({ nivel: 'atencao', tipo: 'car', texto: `${plural(x.carProblema, 'área com CAR', 'áreas com CAR')} cancelado, suspenso ou pendente` })
  const decl = Number(x.areaDeclaradaHa)
  if (x.areaDeclaradaHa == null || !(decl > 0)) {
    out.push({ nivel: 'info', tipo: 'cadastro', texto: `Cadastro sem área declarada (vinculados: ${fmt(x.areaHa)} ha)` })
  } else {
    const razao = x.areaHa / decl
    if (razao < COBERTURA_DECLARADA.falta) out.push({ nivel: 'atencao', tipo: 'faltam', texto: `Faltam áreas: ${fmt(x.areaHa)} ha vinculados de ${fmt(decl)} ha declarados (${fmt(razao * 100)}%)` })
    else if (razao > COBERTURA_DECLARADA.sobra) out.push({ nivel: 'info', tipo: 'sobra', texto: `${fmt(x.areaHa)} ha vinculados, mais que ${fmt(COBERTURA_DECLARADA.sobra * 100)}% dos ${fmt(decl)} ha declarados: confira os vínculos ou o cadastro` })
  }
  return out.sort((a, b) => NIVEIS_PENDENCIA[b.nivel] - NIVEIS_PENDENCIA[a.nivel])
}

// nível do produtor na EUDR: o pior das áreas; sem área, 'sem-areas'
export const nivelEudrProdutor = e => (!e || !e.areas ? 'sem-areas' : e.bloqueio ? 'bloqueio' : e.conferir ? 'conferir' : 'ok')

const r0 = v => Math.round(v || 0), r1 = v => Math.round((v || 0) * 10) / 10
export function resumirCarteira(itens) {
  const com = itens.filter(x => x.areas > 0)
  const soma = (lista, f) => lista.reduce((s, x) => s + (f(x) || 0), 0)
  const conta = (lista, f) => lista.filter(f).length
  const mun = new Map()
  for (const x of itens) {
    const k = x.municipio || 'Sem município'
    const m = mun.get(k) || { municipio: k, produtores: 0, comAreas: 0, areaHa: 0, lavouraHa: 0, potencialAnoBomT: 0, potencialMediaT: 0, bloqueio: 0, conferir: 0, pendenciasCriticas: 0 }
    m.produtores++; if (x.areas) m.comAreas++
    m.areaHa += x.areaHa || 0; m.lavouraHa += x.lavouraHa || 0; m.potencialAnoBomT += x.potencial?.anoBom || 0; m.potencialMediaT += x.potencial?.media || 0
    if (x.eudr?.nivel === 'bloqueio') m.bloqueio++; else if (x.eudr?.nivel === 'conferir') m.conferir++
    if (x.pendencias?.some(p => p.nivel === 'critico')) m.pendenciasCriticas++
    mun.set(k, m)
  }
  const porMunicipio = [...mun.values()].map(m => ({ ...m, areaHa: r0(m.areaHa), lavouraHa: r0(m.lavouraHa), potencialAnoBomT: r1(m.potencialAnoBomT), potencialMediaT: r1(m.potencialMediaT) }))
    .sort((a, b) => b.potencialMediaT - a.potencialMediaT || b.produtores - a.produtores || a.municipio.localeCompare(b.municipio, 'pt-BR'))
  const comCredito = itens.filter(x => x.credito?.operacoes)
  return {
    produtores: itens.length, comAreas: com.length, semAreas: itens.length - com.length,
    areas: soma(itens, x => x.areas), areaHa: r0(soma(itens, x => x.areaHa)), lavouraHa: r0(soma(itens, x => x.lavouraHa)),
    areaDeclaradaHa: r0(soma(itens, x => x.areaDeclaradaHa)),
    potencialAnoBomT: r1(soma(itens, x => x.potencial?.anoBom)), potencialMediaT: r1(soma(itens, x => x.potencial?.media)),
    eudr: {
      produtores: { ok: conta(com, x => x.eudr.nivel === 'ok'), conferir: conta(com, x => x.eudr.nivel === 'conferir'), bloqueio: conta(com, x => x.eudr.nivel === 'bloqueio'), semAreas: itens.length - com.length },
      areas: { ok: soma(com, x => x.eudr.ok), conferir: soma(com, x => x.eudr.conferir), bloqueio: soma(com, x => x.eudr.bloqueio) },
      areaLivreHa: r0(soma(com, x => x.eudr.areaLivreHa))
    },
    socioambiental: { critico: conta(com, x => x.socioambiental.nivel === 'critico'), atencao: conta(com, x => x.socioambiental.nivel === 'atencao'), ok: conta(com, x => x.socioambiental.nivel === 'ok') },
    historico: { produtoresComAlerta: conta(com, x => x.historico?.areasComAlerta > 0) },
    credito: { produtores: comCredito.length, operacoes: soma(comCredito, x => x.credito.operacoes), valor: r0(soma(comCredito, x => x.credito.valor)) },
    pendencias: { critico: conta(itens, x => x.pendencias?.some(p => p.nivel === 'critico')), atencao: conta(itens, x => x.pendencias?.some(p => p.nivel === 'atencao') && !x.pendencias.some(p => p.nivel === 'critico')) },
    porMunicipio
  }
}
