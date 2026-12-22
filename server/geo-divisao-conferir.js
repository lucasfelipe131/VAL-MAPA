// VAL Geomap — a divisão do CAR que volta da tela, refeita e conferida no servidor: só contas, sem banco e sem a base
// aberta. O motor (geo-divisao-motor.js) junta antes o que elas usam e a mesma conta roda na worker (salvar, tarefa
// conferir de geo-divisao-tarefas.js) ou na linha principal (os cortes, e o salvar sem a worker).
//
// O que vem da tela não é tomado como certo: a SIGEF inteira sai do rascunho (a base), a certidão sai da leitura guardada,
// áreas, "a conferir", área livre e cabeçalho são refeitos, e peça fora do CAR ou peças sobrepostas → 422.
import { areaHaGeom, recortar, tirar, tirarDoContorno, coordenadasDaCertidao, outroCartorio, cnsTexto, motivoParcelaFora, MOTIVO_PARCELA_FORA } from './geo-divisao.js'
import { listaMatriculas } from './geo-exportar.js'
import { repararPoligono } from './geo-qualidade.js'
import { domainError } from './rules.js'

export const LASCA_HA = 0.01, FORA_MAX = 0.005   // sobreposição tolerada (ha); parte de uma peça que pode cair fora do CAR
const MOTIVO_CONFERIR = 'A divisa não vem do SIGEF nem das coordenadas da certidão; confira no satélite.'

// --- desenhos -----------------------------------------------------------------------------------------------------
export const partes = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
export const coordOk = c => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90
const anelOk = r => Array.isArray(r) && r.length >= 4 && r.every(coordOk)
export const geomOk = g => Boolean(g) && (g.type === 'Polygon' || g.type === 'MultiPolygon') && Array.isArray(g.coordinates) && partes(g).length > 0 && partes(g).every(p => Array.isArray(p) && p.length > 0 && p.every(anelOk))
// desenho para medir e recortar: bordas que se cruzam consertadas; sem conserto, o próprio
export const consertado = g => { try { return repararPoligono(g).geometria || g } catch { return g } }
export const caixa = g => { const c = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of partes(g)) for (const [x, y] of p[0]) { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (x > c[2]) c[2] = x; if (y > c[3]) c[3] = y } return c }
export const cruzam = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]

// --- textos e números -----------------------------------------------------------------------------------------------
export const r4 = v => Math.round(v * 1e4) / 1e4
export const texto = (v, max = 300) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max))
export const numero = v => { const t = texto(v), n = typeof v === 'number' ? v : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); return Number.isFinite(n) && n > 0 ? n : null }   // "1.234,5" → 1234,5
export const listaDe = v => (Array.isArray(v) ? v : typeof v === 'string' || typeof v === 'number' ? String(v).split(/\s*[;,]\s*/) : []).map(x => texto(x, 40)).filter(Boolean).slice(0, 20)
const fmtHa = v => `${(Math.round(v * 100) / 100).toLocaleString('pt-BR')} ha`
export const nomeDe = p => listaMatriculas(p.matriculas) || 'peça sem número'
const daLista = mats => { const t = listaMatriculas(mats); return `${t.startsWith('matrículas') ? 'das' : 'da'} ${t}` }   // "da matrícula 1", "das matrículas 1 e 2"
export const soDig = v => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '')
export const ehResto = p => /:resto$/.test(p.id)

// --- leitura de certidão: o que ela diz da matrícula (número, cartório, área e donos) e o perímetro, quando foi lido --
const donosDe = m => (m.laudo.proprietarios || []).filter(d => d?.nome).map(d => ({ nome: d.nome, fracao: d.fracao || '' }))
export function dadosDaLeitura(m, x = {}) {
  const im = m.laudo.imovel || {}, per = Array.isArray(m.perimetro?.vertices) ? m.perimetro : null
  return { leituraId: m.id, matriculas: im.matricula ? [texto(im.matricula, 40)] : x.matriculas || [], cns: texto(im.cns, 30) || x.cns || '', cartorio: texto(im.cartorio, 200) || x.cartorio || '',
    areaCertidaoHa: numero(im.areaHa) || numero(per?.areaHa) || x.areaCertidaoHa || null, proprietarios: donosDe(m), perimetro: per, confrontacoes: per?.confrontacoes || [] }
}

// --- a conta: o que as funções abaixo usam da base e do banco -----------------------------------------------------------
// car: { id, car, nome, municipio }; geom: o contorno consertado; parcelas: as SIGEF que cruzam o contorno ({ id, mats,
// txt: o desenho em texto, foraHa: a parte fora do CAR, se já foi medida }); inteiras: as peças SIGEF inteiras do
// rascunho; leituras: Map id → leitura pronta, das que as peças citam; registrar(onde, erro): o log
export const abrirConta = ({ car, geom, parcelas, inteiras, leituras }, registrar) => ({ car, geom, parcelas: parcelas.map(s => ({ ...s })), inteiras, leituras, registrar })
const desenhoDe = s => (s.geom ??= consertado(JSON.parse(s.txt)))   // o certificado, consertado para medir
// quanto da parcela SIGEF fica fora do CAR: só da base, medido uma vez
const foraDaParcela = (conta, id) => { const s = conta.parcelas.find(x => x.id === id); return s ? (s.foraHa ??= r4(areaHaGeom(tirarDoContorno(desenhoDe(s), conta.geom)))) : 0 }
export const foraMedida = conta => Object.fromEntries(conta.parcelas.filter(s => s.foraHa !== undefined).map(s => [s.id, s.foraHa]))

// Uma peça só sai certa se o servidor a refez agora: a SIGEF inteira a partir do rascunho (a base), a certidão a partir
// da leitura guardada, com a mesma conferência da montagem (coordenadasDaCertidao). Parte separada de parcela SIGEF
// tem de caber nela e sai a conferir; o resto que veio da tela é proposta ou desenhada, a conferir. Donos só da
// leitura guardada que se liga à peça (veja `liga`).
export function reconstruir(d, conta) {
  const { inteiras } = conta
  const avisos = new Set(d.avisos)
  // a leitura se liga à peça quando o número bate (na SIGEF inteira, todas as matrículas da parcela, como na montagem)
  // e, com o CNS dos dois lados, o cartório também: mesmo número em outro cartório é outra matrícula, não se liga e avisa
  const liga = (m, mats, cns, todas = false) => {
    const im = m?.laudo.imovel || {}, lidos = listaDe(im.matricula).map(soDig).filter(Boolean), nossos = mats.map(soDig)
    if (!m || !lidos.length || !lidos.every(x => nossos.includes(x)) || (todas && lidos.length !== nossos.length)) return false
    if (!outroCartorio(im.cns, cns)) return true
    avisos.add(`A leitura ${daLista(listaDe(im.matricula))} é de outro cartório (CNS ${cnsTexto(im.cns)}); não foi ligada à peça ${daLista(mats)} (CNS ${cnsTexto(cns)}).`)
    return false
  }
  const usadas = new Set(), certidoes = []
  for (const [i, p] of d.pecas.entries()) {
    const m = (p.leituraId && conta.leituras.get(p.leituraId)) || null
    if (p.origem === 'sigef' && !p.separadaDe && !ehResto(p)) {   // SIGEF inteira: número, nome, cartório (CNS) e desenhos da base
      const s = inteiras.find(x => x.parcelaId === p.parcelaId)
      if (!s) throw domainError(`A ${nomeDe(p)} diz vir de uma parcela SIGEF que não está neste CAR. Refaça a divisão.`, 422)
      if (usadas.has(s.parcelaId)) throw domainError(`A parcela SIGEF ${s.parcelaId} aparece em mais de uma peça. Refaça a divisão.`, 422)
      usadas.add(s.parcelaId)
      const l = liga(m, s.matriculas, s.cns, true) ? dadosDaLeitura(m, p) : null   // leitura da mesma matrícula: cartório, área e donos dela
      d.pecas[i] = { ...s, cartorio: l?.cartorio || p.cartorio, areaCertidaoHa: l?.areaCertidaoHa || p.areaCertidaoHa, areaAlvoHa: p.areaAlvoHa, ...(l ? { leituraId: l.leituraId, proprietarios: l.proprietarios } : {}) }
      continue
    }
    if (p.separadaDe || ehResto(p)) {   // parte separada (e o resto) de uma parcela SIGEF: dentro dela
      const s = conta.parcelas.find(x => `sigef:${x.id}` === p.separadaDe)
      if (!s || (p.origem === 'sigef' && p.parcelaId !== s.id)) throw domainError(`A ${nomeDe(p)} diz ser parte de uma parcela SIGEF que não está neste CAR. Refaça a divisão.`, 422)
      // só o resto da parcela segue como SIGEF (e recortado: o desenho dele é a parte no CAR, em derivar)
      if (p.origem === 'sigef' && !ehResto(p)) throw domainError(`A ${nomeDe(p)} está marcada como SIGEF, mas é parte separada da parcela; só o que sobra dela segue como SIGEF. Refaça a divisão.`, 422)
      // o resto só existe ao lado de alguma matrícula separada da parcela, e com números dela
      const daParcela = (s.mats || []).map(soDig), seus = p.matriculas.map(soDig)
      if (ehResto(p) && (!d.pecas.some(q => q !== p && q.separadaDe === p.separadaDe && !ehResto(q)) || !seus.length || !seus.every(m => daParcela.includes(m))))
        throw domainError(`O que sobra da parcela SIGEF ${s.id} só fica como peça ao lado de matrículas separadas dela, e com os números dela. Refaça a divisão.`, 422)
      const fora = areaHaGeom(tirar(p.geomNoCar, desenhoDe(s)))
      if (fora > FORA_MAX * areaHaGeom(p.geomNoCar)) throw domainError(`A ${nomeDe(p)} passa ${fmtHa(fora)} para fora da parcela SIGEF de que foi separada. Refaça a divisão.`, 422)
    }
    if (p.origem === 'certidao') {
      if (!p.leituraId) throw domainError(`A ${nomeDe(p)} diz vir das coordenadas da certidão, mas a leitura dela não veio junto. Refaça a divisão.`, 422)
      certidoes.push({ i, p, m, dono: p.separadaDe ? inteiras.find(x => x.id === p.separadaDe) : null })
      continue
    }
    Object.assign(p, { conferir: true }, liga(m, p.matriculas, p.cns) ? { proprietarios: donosDe(m) } : {})   // proposta, desenhada, partes separadas
  }
  // certidões: o desenho refeito pela leitura e conferido como na montagem (maior primeiro, sem as SIGEF inteiras e as
  // certidões já postas); a parte no CAR é a do servidor. Não passa (ou sem leitura com coordenadas): vira proposta.
  for (const c of certidoes) {
    try { c.r = c.m && (!c.p.separadaDe || c.dono) ? coordenadasDaCertidao(dadosDaLeitura(c.m), conta.geom, c.dono) : null } catch (e) { conta.registrar(`${conta.car.id}, certidão ${c.p.id}`, e); c.r = null }
  }
  const postas = []
  for (const c of certidoes.filter(x => x.r?.geom).sort((a, b) => b.r.area - a.r.area)) {
    const dentro = recortar(c.r.geom, c.dono ? c.dono.geomNoCar : conta.geom), cx = dentro && caixa(dentro)
    const fixas = dentro ? [...inteiras.filter(x => x !== c.dono).map(x => x.geomNoCar), ...postas].filter(g => cruzam(caixa(g), cx)) : []
    const noCar = dentro && fixas.length ? tirar(dentro, ...fixas) : dentro
    if (!noCar) { c.r = { recusa: 'O desenho das coordenadas cai sobre matrículas já encaixadas.' }; continue }
    postas.push(noCar)
    const { perimetro: _p, confrontacoes: _c, ...dl } = dadosDaLeitura(c.m)
    d.pecas[c.i] = { ...c.p, ...dl, nome: '', origem: 'certidao', geomNoCar: noCar, geomMatricula: c.dono ? recortar(c.r.geom, consertado(c.dono.geomMatricula)) || noCar : c.r.lido,
      motivos: c.r.motivos, conferir: Boolean(c.dono) || c.r.motivos.length > 0, ...(c.r.convertidoDe ? { datumCertidao: c.r.convertidoDe } : {}) }
  }
  for (const c of certidoes) {
    if (c.r?.geom) continue
    const { perimetro: _p, confrontacoes: _c, ...dl } = c.m ? dadosDaLeitura(c.m, c.p) : {}
    d.pecas[c.i] = { ...c.p, ...dl, origem: 'proposta', conferir: true, geomMatricula: c.p.geomNoCar,
      motivos: [c.r?.recusa || (c.m ? 'A leitura desta certidão não tem coordenadas que deem para usar.' : 'A leitura desta certidão não está mais guardada.'), 'A divisa entra como proposta; confira no satélite.'] }
  }
  if (new Set(d.pecas.map(p => p.id)).size !== d.pecas.length) throw domainError('A divisão enviada repete uma peça.', 422)
  d.avisos = [...avisos]
}

// nenhuma parcela SIGEF do CAR sai da divisão salva: fica inteira, ou separada em partes (com o resto) que a cobrem
function conferirParcelas(d, conta) {
  for (const s of conta.inteiras) {
    if (d.pecas.some(p => p.origem === 'sigef' && !p.separadaDe && p.parcelaId === s.parcelaId)) continue
    const partes = d.pecas.filter(p => p.separadaDe === s.id).map(p => p.geomNoCar)
    const falta = partes.length ? areaHaGeom(tirar(s.geomNoCar, ...partes)) : s.areaNoCarHa
    if (falta > Math.max(LASCA_HA, FORA_MAX * s.areaNoCarHa)) throw domainError('As parcelas do SIGEF deste CAR não podem sair da divisão.', 422)
  }
}

// a divisão a salvar (já refeita): cada peça dentro do CAR (até 0,5% dela fora) e nenhuma sobreposição acima de 0,01 ha
function conferirDesenhos(d, conta) {
  for (const p of d.pecas) {
    const area = areaHaGeom(p.geomNoCar), nome = nomeDe(p)
    if (area < LASCA_HA) throw domainError(`A ${nome} ficou sem área. Refaça a divisão.`, 422)
    const fora = areaHaGeom(tirarDoContorno(p.geomNoCar, conta.geom))
    if (fora > FORA_MAX * area) throw domainError(`A ${nome} passa ${fmtHa(fora)} para fora do contorno do CAR. Refaça a divisão.`, 422)
  }
  const caixas = d.pecas.map(p => caixa(p.geomNoCar))
  for (let i = 0; i < d.pecas.length; i++) for (let j = i + 1; j < d.pecas.length; j++) {
    if (!cruzam(caixas[i], caixas[j])) continue
    const junto = areaHaGeom(recortar(d.pecas[i].geomNoCar, d.pecas[j].geomNoCar))
    if (junto > LASCA_HA) throw domainError(`A ${nomeDe(d.pecas[i])} e a ${nomeDe(d.pecas[j])} se sobrepõem em ${fmtHa(junto)}. Refaça a divisão.`, 422)
  }
}

// refaz as contas: áreas, desenho da matrícula das partes recortadas, área livre e cabeçalho do CAR
export function derivar(d, conta) {
  for (const p of d.pecas) {
    const solta = ehResto(p) || p.origem === 'proposta' || p.origem === 'desenhada'   // desenho = a parte no CAR
    if (solta) p.geomMatricula = p.geomNoCar
    const calculo = solta ? p.geomNoCar : consertado(p.geomMatricula)
    p.areaNoCarHa = r4(areaHaGeom(p.geomNoCar))
    p.areaMatriculaHa = solta ? p.areaNoCarHa : r4(areaHaGeom(calculo))
    p.foraDoCarHa = solta ? 0 : p.origem === 'sigef' ? foraDaParcela(conta, p.parcelaId) : r4(areaHaGeom(tirar(calculo, conta.geom)))
    if (solta || p.separadaDe) p.conferir = true
    // parcela separada que passa para fora do CAR: o motivo (com a área de fora) e o campo saem da base, nunca da tela;
    // a parte que vem da certidão não leva (o desenho dela é o da certidão, veja motivoParcelaFora)
    p.motivos = p.motivos.filter(m => !MOTIVO_PARCELA_FORA.test(m)); delete p.parcelaForaDoCarHa
    if (p.conferir && !p.motivos.length) p.motivos = [MOTIVO_CONFERIR]
    const foraParcela = p.separadaDe && p.origem !== 'certidao' ? foraDaParcela(conta, String(p.separadaDe).replace(/^sigef:/, '')) : 0
    if (foraParcela > LASCA_HA) { p.motivos.push(motivoParcelaFora(foraParcela)); p.parcelaForaDoCarHa = foraParcela }
  }
  const { car, geom } = conta, ocupado = d.pecas.map(p => p.geomNoCar), livre = ocupado.length ? tirar(geom, ...ocupado) : geom
  d.livre = { geom: livre, areaHa: r4(areaHaGeom(livre)) }
  d.car = { id: car.id, car: texto(car.car), nome: texto(car.nome), municipio: texto(car.municipio), areaHa: r4(areaHaGeom(geom)) }
}

// Salvar: a divisão da tela ({ pecas, avisos }) refeita e conferida, { divisao, foraHa, falhas }, ou { recusa: {
// mensagem, statusCode }, falhas } quando não pode ser salva. A recusa volta como dado porque erro que sai da worker
// traz só o texto; erro técnico (recorte que quebra) segue como erro. falhas: o que vai para o log ({ onde, mensagem }).
export function conferirDivisao({ divisao, ...dados }) {
  const falhas = [], conta = abrirConta(dados, (onde, e) => falhas.push({ onde, mensagem: e?.message || String(e) }))
  try {
    reconstruir(divisao, conta); conferirParcelas(divisao, conta); conferirDesenhos(divisao, conta); derivar(divisao, conta)
  } catch (e) {
    if (e?.statusCode) return { recusa: { mensagem: e.message, statusCode: e.statusCode }, falhas }
    throw e
  }
  return { divisao, foraHa: foraMedida(conta), falhas }
}
