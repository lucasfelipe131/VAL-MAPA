// VAL Geomap — conhecimento municipal do Brasil inteiro (5.570 municípios), sem depender da base de imóveis.
// Fonte: IBGE, Produção Agrícola Municipal (data/geo/brasil/pam-municipios.json.gz, de scripts/geo-brasil.mjs --pam).
//
// Potencial de grãos do município, no mesmo método do modelo do RS (server/geo-inteligencia.js, mercadoMunicipio):
//   · área de cada cultura = área plantada no ano mais recente publicado;
//   · rendimento médio = média dos rendimentos dos anos publicados (2021–2025), com as secas; "ano bom" = média dos
//     2 melhores; "seca" = o pior ano;
//   · potencial = área × rendimento, somando soja, milho e trigo (os grãos que a VAL compra).
// O que muda para o Brasil: o milho vem separado em 1ª e 2ª safra (tabela 839). O milho de 2ª safra (safrinha) é
// plantado depois da soja, na mesma terra; o trigo, no inverno, também. Por isso a "lavoura de verão" (a terra de
// grão do município) é só soja + milho de 1ª safra, e a safrinha e o trigo entram como colheitas a mais sobre ela.
// No RS quase não há safrinha, e o resultado fica igual ao modelo de lá.
import fs from 'node:fs'
import zlib from 'node:zlib'

export const UFS = [
  { codigo: 11, sigla: 'RO', nome: 'Rondônia', regiao: 'Norte' }, { codigo: 12, sigla: 'AC', nome: 'Acre', regiao: 'Norte' },
  { codigo: 13, sigla: 'AM', nome: 'Amazonas', regiao: 'Norte' }, { codigo: 14, sigla: 'RR', nome: 'Roraima', regiao: 'Norte' },
  { codigo: 15, sigla: 'PA', nome: 'Pará', regiao: 'Norte' }, { codigo: 16, sigla: 'AP', nome: 'Amapá', regiao: 'Norte' },
  { codigo: 17, sigla: 'TO', nome: 'Tocantins', regiao: 'Norte' }, { codigo: 21, sigla: 'MA', nome: 'Maranhão', regiao: 'Nordeste' },
  { codigo: 22, sigla: 'PI', nome: 'Piauí', regiao: 'Nordeste' }, { codigo: 23, sigla: 'CE', nome: 'Ceará', regiao: 'Nordeste' },
  { codigo: 24, sigla: 'RN', nome: 'Rio Grande do Norte', regiao: 'Nordeste' }, { codigo: 25, sigla: 'PB', nome: 'Paraíba', regiao: 'Nordeste' },
  { codigo: 26, sigla: 'PE', nome: 'Pernambuco', regiao: 'Nordeste' }, { codigo: 27, sigla: 'AL', nome: 'Alagoas', regiao: 'Nordeste' },
  { codigo: 28, sigla: 'SE', nome: 'Sergipe', regiao: 'Nordeste' }, { codigo: 29, sigla: 'BA', nome: 'Bahia', regiao: 'Nordeste' },
  { codigo: 31, sigla: 'MG', nome: 'Minas Gerais', regiao: 'Sudeste' }, { codigo: 32, sigla: 'ES', nome: 'Espírito Santo', regiao: 'Sudeste' },
  { codigo: 33, sigla: 'RJ', nome: 'Rio de Janeiro', regiao: 'Sudeste' }, { codigo: 35, sigla: 'SP', nome: 'São Paulo', regiao: 'Sudeste' },
  { codigo: 41, sigla: 'PR', nome: 'Paraná', regiao: 'Sul' }, { codigo: 42, sigla: 'SC', nome: 'Santa Catarina', regiao: 'Sul' },
  { codigo: 43, sigla: 'RS', nome: 'Rio Grande do Sul', regiao: 'Sul' }, { codigo: 50, sigla: 'MS', nome: 'Mato Grosso do Sul', regiao: 'Centro-Oeste' },
  { codigo: 51, sigla: 'MT', nome: 'Mato Grosso', regiao: 'Centro-Oeste' }, { codigo: 52, sigla: 'GO', nome: 'Goiás', regiao: 'Centro-Oeste' },
  { codigo: 53, sigla: 'DF', nome: 'Distrito Federal', regiao: 'Centro-Oeste' }
]
const UF_POR_CODIGO = new Map(UFS.map(u => [String(u.codigo), u])), UF_POR_SIGLA = new Map(UFS.map(u => [u.sigla, u]))
export const ufDoCodigo = cod => UF_POR_CODIGO.get(String(cod || '').slice(0, 2)) || null
export const ufPorSigla = s => UF_POR_SIGLA.get(String(s || '').trim().toUpperCase()) || null

// culturas guardadas da PAM. grao: entra no potencial; safra: verao | segunda | inverno (onde a colheita fica no ano)
export const CULTURAS_PAM = [
  { chave: 'soja', codigo: 40124, tabela: 5457, nome: 'Soja', grao: true, safra: 'verao' },
  { chave: 'milho1', codigo: 114253, tabela: 839, nome: 'Milho 1ª safra', grao: true, safra: 'verao' },
  { chave: 'milho2', codigo: 114254, tabela: 839, nome: 'Milho 2ª safra (safrinha)', grao: true, safra: 'segunda' },
  { chave: 'trigo', codigo: 40127, tabela: 5457, nome: 'Trigo', grao: true, safra: 'inverno' },
  { chave: 'milho', codigo: 40122, tabela: 5457, nome: 'Milho (total)' },
  { chave: 'sorgo', codigo: 40125, tabela: 5457, nome: 'Sorgo' },
  { chave: 'arroz', codigo: 40102, tabela: 5457, nome: 'Arroz' },
  { chave: 'feijao', codigo: 40112, tabela: 5457, nome: 'Feijão' },
  { chave: 'algodao', codigo: 40099, tabela: 5457, nome: 'Algodão herbáceo' },
  { chave: 'cana', codigo: 40106, tabela: 5457, nome: 'Cana-de-açúcar' },
  { chave: 'cafe', codigo: 40139, tabela: 5457, nome: 'Café' }
]
const NOME_CULTURA = Object.fromEntries(CULTURAS_PAM.map(c => [c.chave, c.nome]))

const r2 = v => Math.round(v * 100) / 100
const media = l => (l.length ? l.reduce((s, v) => s + v, 0) / l.length : 0)

// Uma cultura no município: linhas [área plantada, produção] alinhadas com `anos`.
// Ano mais recente = o último ano da tabela com algum dado no município (o que o IBGE publicou por último).
export function resumoCultura(linhas, iRecente) {
  if (!linhas) return null
  const area = linhas[iRecente]?.[0] || 0
  const rend = linhas.filter(([a, p]) => a > 0 && p > 0).map(([a, p]) => p / a)
  if (!rend.length) return area > 0 ? { areaHa: area, rendMedio: 0, rendBom: 0, rendSeca: 0, anos: 0 } : null
  const ord = [...rend].sort((x, y) => y - x)
  return { areaHa: area, rendMedio: media(rend), rendBom: media(ord.slice(0, 2)), rendSeca: ord[ord.length - 1], anos: rend.length }
}

// Potencial de grãos do município (t): média (com as secas) e ano bom, por cultura.
export function potencialMunicipio(x, anos) {
  if (!x?.c) return null
  let iRecente = -1
  for (const linhas of Object.values(x.c)) linhas.forEach(([a, p], i) => { if ((a > 0 || p > 0) && i > iRecente) iRecente = i })
  if (iRecente < 0) return { anoRecente: null, veraoHa: 0, segundaSafraHa: 0, invernoHa: 0, mediaT: 0, anoBomT: 0, secaT: 0, tHaMedia: 0, culturas: {}, principais: [] }
  const c = {}
  for (const k of Object.keys(x.c)) c[k] = resumoCultura(x.c[k], iRecente)
  // sem a tabela 839 no município: o milho total conta como 1ª safra (como no modelo do RS)
  if (!c.milho1 && !c.milho2 && c.milho) c.milho1 = c.milho
  const graos = CULTURAS_PAM.filter(k => k.grao && c[k.chave])
  const pot = q => graos.reduce((s, k) => s + c[k.chave].areaHa * c[k.chave][q], 0)
  const veraoHa = (c.soja?.areaHa || 0) + (c.milho1?.areaHa || 0)
  const porCultura = {}
  for (const k of graos) {
    const y = c[k.chave]
    porCultura[k.chave] = { nome: k.nome, safra: k.safra, areaHa: Math.round(y.areaHa), mediaT: Math.round(y.areaHa * y.rendMedio), anoBomT: Math.round(y.areaHa * y.rendBom), tHaMedia: r2(y.rendMedio), tHaAnoBom: r2(y.rendBom), tHaSeca: r2(y.rendSeca) }
  }
  const principais = Object.entries(c).filter(([k, y]) => y && y.areaHa > 0 && k !== 'milho1' && k !== 'milho2')
    .map(([k, y]) => ({ cultura: k, nome: NOME_CULTURA[k], areaHa: Math.round(y.areaHa) })).sort((a, b) => b.areaHa - a.areaHa).slice(0, 5)
  const mediaT = pot('rendMedio')
  return {
    anoRecente: anos?.[iRecente] ?? null,
    veraoHa: Math.round(veraoHa), segundaSafraHa: Math.round(c.milho2?.areaHa || 0), invernoHa: Math.round(c.trigo?.areaHa || 0),
    mediaT: Math.round(mediaT), anoBomT: Math.round(pot('rendBom')), secaT: Math.round(pot('rendSeca')),
    tHaMedia: veraoHa > 0 ? r2(mediaT / veraoHa) : 0,   // grão por hectare de lavoura de verão, com a safrinha e o trigo
    culturas: porCultura, principais
  }
}

// Carrega o arquivo da PAM e calcula o potencial de cada município uma vez (o arquivo é pequeno: ~1 MB comprimido).
export function carregarBrasil(arquivo) {
  if (!arquivo || !fs.existsSync(arquivo)) return null
  const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(arquivo)).toString('utf8'))
  const municipios = new Map()
  for (const [cod, x] of Object.entries(d.municipios || {})) {
    const uf = ufDoCodigo(cod); if (!uf) continue
    municipios.set(cod, { codigoIbge: cod, municipio: x.n, uf: uf.sigla, ...potencialMunicipio(x, d.anos) })
  }
  return { fonte: d.fonte, data: d.data, referencia: d.referencia, anos: d.anos, municipios }
}

// Somas por UF: terra de grão, safrinha, trigo e potencial.
export function resumoUFs(brasil, { ufsComBase = [] } = {}) {
  const base = new Set(ufsComBase)
  const por = new Map(UFS.map(u => [u.sigla, { uf: u.sigla, codigo: u.codigo, nome: u.nome, regiao: u.regiao, municipios: 0, municipiosComGrao: 0, veraoHa: 0, segundaSafraHa: 0, invernoHa: 0, mediaT: 0, anoBomT: 0, baseImoveis: base.has(u.sigla) }]))
  for (const m of brasil?.municipios?.values() || []) {
    const x = por.get(m.uf); if (!x) continue
    x.municipios++; if (m.mediaT > 0) x.municipiosComGrao++
    x.veraoHa += m.veraoHa; x.segundaSafraHa += m.segundaSafraHa; x.invernoHa += m.invernoHa; x.mediaT += m.mediaT; x.anoBomT += m.anoBomT
  }
  return [...por.values()].map(x => ({ ...x, tHaMedia: x.veraoHa > 0 ? r2(x.mediaT / x.veraoHa) : 0 }))
}

// Municípios de uma UF (ou do Brasil), ordenados por um critério. Sem a lista das culturas (vai na ficha).
export function rankingMunicipios(brasil, { uf = null, ordem = 'mediaT', limite = 50, minimoT = 0 } = {}) {
  const ok = ['mediaT', 'anoBomT', 'veraoHa', 'segundaSafraHa', 'invernoHa', 'tHaMedia']
  const k = ok.includes(ordem) ? ordem : 'mediaT', sigla = uf ? ufPorSigla(uf)?.sigla : null
  const lista = [...(brasil?.municipios?.values() || [])].filter(m => (!sigla || m.uf === sigla) && m.mediaT >= minimoT)
  return lista.sort((a, b) => b[k] - a[k]).slice(0, Math.max(1, Math.min(6000, limite))).map(({ culturas, ...m }) => m)
}

// Acha o município pelo código IBGE ou pelo nome (com a UF, porque há nomes repetidos entre estados: Bom Jesus).
const semAcento = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
export function acharMunicipio(brasil, texto, uf = null) {
  const t = String(texto || '').trim()
  if (/^\d{7}$/.test(t)) return brasil?.municipios?.get(t) || null
  const m = t.match(/^(.*?)(?:\s*[-/,(]\s*|\s+)([A-Za-z]{2})\)?$/), sigla = ufPorSigla(uf)?.sigla || (m && ufPorSigla(m[2]) ? ufPorSigla(m[2]).sigla : null)
  const nome = semAcento(m && ufPorSigla(m[2]) ? m[1] : t)
  const achados = [...(brasil?.municipios?.values() || [])].filter(x => semAcento(x.municipio) === nome && (!sigla || x.uf === sigla))
  return achados.length === 1 ? achados[0] : achados.length > 1 ? { ambiguo: true, opcoes: achados.map(x => ({ codigoIbge: x.codigoIbge, municipio: x.municipio, uf: x.uf })) } : null
}
