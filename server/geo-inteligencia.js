// VAL Geomap — motor geo: imóveis rurais (CAR + SIGEF), busca por matrícula e por nome,
// potencial por imóvel calibrado pelo IBGE e vínculo de áreas a produtores.
//
// Módulo independente: não altera produtores, intenções, interações nem o motor mapa-rules-v1.
// Os vínculos ficam na coleção própria `geo_links`. A base (data/geo/imoveis.ndjson.gz) é gerada
// por scripts/geo-build.mjs e só é carregada na primeira chamada a /api/geo (não atrasa o /live).
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { classificar, piorNivel, porte, modulosPorMunicipio, NIVEIS } from './geo-socioambiental.js'
import { createFontesMunicipio, areaHa, pontoCentral } from './geo-municipio.js'
import { carregarBrasil, resumoUFs, rankingMunicipios as rankingBrasil, acharMunicipio, ufDoCodigo, ufPorSigla } from './geo-brasil.js'
import { municipalityMesh } from './malhas.js'
import { createEmpresas, formatarCnpj, GRUPOS } from './geo-empresas.js'
import { montarProspectos, filtrarProspectos, primeirosNomes, nomeProdutor } from './geo-prospeccao.js'
import { createGeoIA } from './geo-ia.js'
import { perimetro, memorial, memorialSimples, memorialTecnico, usoDoSolo, kml, geojson, gpx, csvVertices, memorialHtml, zip, shapefileZip, direcao } from './geo-exportar.js'
import { nomeHumano, marcarRepetidos, repararPoligono, consertarMojibake } from './geo-qualidade.js'
import { baixarEmbargos, cruzarEmbargos, embargosNovos, juntarEmbargos, chaveTad } from './geo-embargos.js'
import { planilhaXlsx, planilhaCsv, paginaPdf, paginaBriefing } from './geo-planilha.js'
import { createValLocal } from './geo-val.js'
import { buscarConhecimento, definirVerbetesDaEquipe } from './geo-conhecimento.js'
import { createAprendizado, ROTULO_TEMA, ROTULO_MOTIVO, MIN_CASOS } from './geo-aprendizado.js'
import { AGENTES, NOME_AGENTE } from './geo-agentes.js'
import { createRasterMB, usoMapBiomas, resumoCobertura, CLASSES_MB, GRUPOS_MB } from './geo-mapbiomas.js'
import { createLeitorMatricula, analisarMatricula, juntarEnroscos, TIPOS_ARQ_MATRICULA, MAX_MATRICULA, MAX_ARQUIVOS, fichaCadastro } from './geo-matricula.js'
import { createRastros } from './geo-rastros.js'
import { EUDR, NIVEIS_EUDR, geometriaEudr, parecerEudr, geojsonTraces } from './geo-eudr.js'
import { pendenciasProdutor, resumirCarteira, nivelEudrProdutor, NIVEIS_PENDENCIA, COBERTURA_DECLARADA } from './geo-carteira.js'
import { ordenarParadas, medirRota, linksGoogleMaps, horasTxt, kmReta, FATOR_ESTRADA, VELOCIDADE_KMH } from './geo-roteiro.js'
import { avaliarGarantia, somarGarantias, LTV_PADRAO } from './geo-garantia.js'
import { createMotorDivisao } from './geo-divisao-motor.js'

// ---------------------------------------------------------------------------------------------
// Funções puras (testadas em test/geo-inteligencia.test.js)
// ---------------------------------------------------------------------------------------------
const soDig = s => String(s ?? '').replace(/\D/g, '').replace(/^0+/, '')

// Números de matrícula comparáveis. Cobre o que aparece no SIGEF e nos cartórios:
// "12.345" → 12345; "R.6-0986" e "AV-2/986" (registro/averbação da matrícula 986) → 986; "M-1.234" → 1234;
// listas com vírgula, ponto e vírgula, " e ", espaço ("33561 33562") ou hífen entre duas matrículas ("5215-5350").
export function normMats(value) {
  return String(value ?? '').replace(/\([^)]*\)/g, ' ').split(/[;,|\n]+|\s+e\s+/i).flatMap(tok => {
    let s = tok.trim().replace(/[–—]/g, '-').replace(/^(matr[ií]cula|mat\.?)\s*[-.:nº°]*\s*/i, '')
    if (/^(r|av)\b|^(r|av)[.\-\d]/i.test(s)) s = s.split(/[-/]/).pop()
    else if (/^m\s*[-.]/i.test(s)) s = s.replace(/^m\s*[-.]\s*/i, '')
    s = s.trim()
    const partes = /^\d[\d.]*\s*-\s*\d[\d.]*$/.test(s) ? s.split('-')
      : /^\d[\d.]*(\s+\d[\d.]*)+$/.test(s) ? s.split(/\s+/)
        : s.split(/\s*\/\s*/)
    return partes.map(soDig).filter(x => x.length >= 1 && x.length <= 9)
  })
}

// Nomes: sem acento, minúsculas, sem palavras genéricas de imóvel. "Fazenda São José – Gleba 2 – João Costa Beber"
// vira [sao, jose, joao, costa, beber]. Partículas (de, da, dos…), números e palavras que não identificam a pessoa
// ("Família Seibt", "Grupo Jaeger", "Genor Brum Filho") saem dos dois lados.
const GENERICOS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'em', 'fazenda', 'faz', 'fda', 'sitio', 'estancia', 'granja', 'chacara', 'parte', 'gleba', 'lote', 'area', 'parcela', 'remanescente', 'imovel', 'rural', 'agropecuaria', 'ltda', 'me', 'epp', 'sa', 'outros', 'outro', 'espolio', 'e/ou', 'matricula', 'mat', 'n',
  'familia', 'grupo', 'irmaos', 'irmao', 'herdeiros', 'herdeiro', 'sucessao', 'sucessores', 'condominio', 'cia', 'filho', 'filha', 'neto', 'neta', 'junior', 'jr', 'sobrinho'])
export const slugNome = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
// abreviações comuns nos cadastros ("Faz. Sta. Maria", "N. Sra. Aparecida", "Fco.")
const ABREV = { sta: 'santa', sto: 'santo', sra: 'senhora', sr: 'senhor', fco: 'francisco', gja: 'granja', est: 'estancia' }
export const tokensNome = s => slugNome(s).split(' ').map(t => ABREV[t] || t).filter(t => t.length >= 2 && !GENERICOS.has(t) && !/^\d+$/.test(t))
// Som do nome: grafias que soam igual no RS (sobrenomes alemães e italianos, nomes com h, y, w, z…) viram a mesma
// chave: Schmidt = Smidt = Schmitt, Schneider = Snaider, Wagner = Vagner, Souza = Sousa, Hoffmann = Hofman,
// Mueller = Müller, Becker = Beker, Ceolin = Ceolim, Manoel = Manuel, Thomaz = Tomas.
const SONS = new Map()
export function somNome(t) {
  let s = SONS.get(t); if (s !== undefined) return s
  s = somCalc(String(t)); if (SONS.size > 400000) SONS.clear(); SONS.set(t, s); return s
}
function somCalc(t) {
  return t.replace(/^h/, '').replace(/oel(?=$|[^a-z])/g, 'uel')
    .replace(/ph/g, 'f').replace(/th/g, 't').replace(/sch/g, 's').replace(/sh/g, 's').replace(/ch/g, 'x')
    .replace(/ck/g, 'k').replace(/qu/g, 'k').replace(/q/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
    .replace(/g(?=[ei])/g, 'j').replace(/w/g, 'v').replace(/y/g, 'i').replace(/z/g, 's').replace(/dt/g, 't').replace(/ts/g, 's')
    .replace(/ei/g, 'ai').replace(/ie/g, 'i').replace(/oe/g, 'o').replace(/ue/g, 'u').replace(/ae/g, 'e')
    .replace(/lh/g, 'li').replace(/nh/g, 'ni').replace(/h/g, '')
    .replace(/m(?=[bp])/g, 'n').replace(/([a-z])\1+/g, '$1').replace(/m$/, 'n')
}

// Distância de edição (com troca de letras vizinhas), parando cedo acima de `max`.
function distancia(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let ant2 = null, ant = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let menor = i
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(ant[j] + 1, cur[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (ant2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, ant2[j - 2] + 1)
      cur.push(v); if (v < menor) menor = v
    }
    if (menor > max) return max + 1
    ant2 = ant; ant = cur
  }
  return ant[b.length]
}
// Quanto uma palavra buscada vale contra uma palavra do registro: 1 = igual ou prefixo ("Edel" acha "Edelmar");
// 0,9 = grafia parecida ("Franscisco" ≈ "Francisco", "Ceolim" ≈ "Ceolin"): mesma inicial, 5+ letras, 1 letra de
// diferença (2 com 8+ letras). 0 = não casa.
export function casarPalavra(w, x) {
  if (x === w || (w.length >= 4 && x.startsWith(w))) return 1
  // registro uma letra mais curto ("Edelma" para "Edelmar"); com mais, já é outro nome ("Back" não é "Backes")
  if (x.length >= 4 && w.startsWith(x) && w.length - x.length === 1) return 0.9
  if (w.length >= 5 && x.length >= 5 && w[0] === x[0]) {
    const max = Math.min(w.length, x.length) >= 8 ? 2 : 1
    if (distancia(w, x, max) <= max) return 0.9
  }
  // mesmo som (Smidt ≈ Schmidt, Vagner ≈ Wagner): 4+ letras e a chave com 3+ letras
  if (w.length >= 4 && x.length >= 4) { const s = somNome(w); if (s.length >= 3 && s === somNome(x)) return 0.9 }
  return 0
}
// Compara a busca com o nome do registro: quais palavras casaram, se alguma só pela grafia parecida, e a pontuação
// (fração das palavras buscadas, com bônus se aparecem na ordem).
export function compararNome(consulta, nome) {
  const q = Array.isArray(consulta) ? consulta : tokensNome(consulta)
  const t = Array.isArray(nome) ? nome : tokensNome(nome)
  const casou = q.map(() => 0)
  if (!q.length || !t.length) return { s: 0, casou, aproximado: false }
  let soma = 0, achou = 0, ultimo = -1, emOrdem = 0
  q.forEach((w, k) => {
    let melhor = 0, onde = -1
    for (let i = 0; i < t.length && melhor < 1; i++) { const v = casarPalavra(w, t[i]); if (v > melhor) { melhor = v; onde = i } }
    if (melhor) { casou[k] = melhor; soma += melhor; achou++; if (onde > ultimo) emOrdem++; ultimo = onde }
  })
  if (!achou) return { s: 0, casou, aproximado: false }
  const s = Math.round(Math.min(1, (soma / q.length) * (0.9 + 0.1 * (emOrdem / achou))) * 100) / 100
  return { s, casou, aproximado: casou.some(v => v > 0 && v < 1) }
}
export const pontuarNome = (consulta, nome) => compararNome(consulta, nome).s

// Documentos: lista fechada de tipos, até 10 MB, nome sem caminho nem caracteres de controle
export const MAX_DOC = 10 * 1024 * 1024
export const TIPOS_DOC = { pdf: 'application/pdf', kml: 'application/vnd.google-earth.kml+xml', kmz: 'application/vnd.google-earth.kmz', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv', txt: 'text/plain', zip: 'application/zip' }
export const CATEGORIAS_DOC = ['matricula', 'car', 'kml', 'laudo', 'contrato', 'outro']
export const nomeArquivo = s => (String(s || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 150) || 'documento')
export function lerBinario(request, max) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0, parou = false
    request.on('data', c => { if (parou) return; total += c.length; if (total > max) { parou = true; reject(Object.assign(new Error(`Arquivo maior que ${Math.round(max / 1048576)} MB.`), { statusCode: 413 })); request.resume(); return } partes.push(c) })
    request.on('end', () => { if (!parou) resolve(Buffer.concat(partes)) })
    request.on('error', reject)
  })
}
const ORDEM_REL = { nome: 0, parecido: 1, parcial: 2, sobrenome: 3 }
// busca que começa por tipo de imóvel ("Fazenda do Coqueiro", "Sítio Paraíso"): é nome de fazenda, não sobrenome
export const ehFazenda = s => /^(fazenda|faz|sitio|granja|gja|estancia|chacara|cabanha|agropecuaria|haras|rancho|recanto)\b/.test(slugNome(s))
const SOBRENOME_RARO = 40   // registros na base com a palavra; acima disso um sobrenome sozinho não identifica

// Ponto dentro de Polygon/MultiPolygon GeoJSON (furos descontados).
function anelContem(pt, anel) { let d = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d } return d }
export function contemPonto(g, pt) {
  if (!g) return false
  const polis = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
  return polis.some(p => anelContem(pt, p[0]) && !p.slice(1).some(h => anelContem(pt, h)))
}
export const confianca = s => (s >= 0.99 ? 'alta' : s >= 0.66 ? 'média' : 'baixa')

// Potencial por imóvel calibrado pelo IBGE. Para cada município:
//   com o satélite (MapBiomas, lavouraSat): a lavoura de grão que a imagem mostra no imóvel (soja, lavouras
//     temporárias e metade do mosaico de usos; arroz irrigado e lavoura perene não entram) × o fator do município
//     (lavoura de verão do IBGE ÷ soma da lavoura de grão vista nos imóveis, entre 0 e 1,3), sem passar da área-base.
//     Mata, campo, pastagem, silvicultura, água e área urbana não têm potencial.
//   sem o satélite (imóvel fora do recorte, ou a base sem o arquivo): o jeito antigo, área-base × fator, com
//     área-base = área consolidada do CAR (se declarada; senão a área total) e fator = lavoura de verão do IBGE ÷ soma
//     das áreas-base (teto 100%); no município com satélite, o fator é a fração média de lavoura dos outros imóveis.
//   potencial = lavoura × (soja, milho e trigo na proporção plantada no município)
// Parcelas SIGEF ligadas a um CAR não somam (a terra já está no CAR).
export const FATOR_SATELITE_MAX = 1.3
export function mercadoMunicipio(c) {
  if (!c) return null
  const cu = k => ({ area: c[k][0], bom: c[k][1], med: c[k][2], seca: c[k][3], custeio2425: { ha: c[k][4], rsha: c[k][5] }, custeio2526: { ha: c[k][6], rsha: c[k][7] }, julOut2025: c[k][8], julOut2026: c[k][9] })
  // milho = 1ª safra (verão); milho2 = safrinha, quando o arquivo traz (bases de fora do RS): colheita a mais sobre a
  // mesma terra, por isso não entra na lavoura de verão
  const soja = cu('soja'), milho = cu('milho'), trigo = cu('trigo'), milho2 = c.milho2 ? cu('milho2') : null, verao = soja.area + milho.area
  const pot = q => soja.area * soja[q] + milho.area * milho[q] + trigo.area * trigo[q] + (milho2 ? milho2.area * milho2[q] : 0)
  return { soja, milho, trigo, ...(milho2 ? { milho2 } : {}), verao, potBom: pot('bom'), potMed: pot('med'), thaBom: pot('bom') / verao, thaMed: pot('med') / verao }
}
export function calibrar(imoveis, mercadoPorCodigo, { lavouraSat = null } = {}) {
  const existe = new Set(imoveis.map(r => r.id))
  const soma = new Map(), somaSat = new Map(), baseComSat = new Map()
  for (const r of imoveis) {
    r.dup = Boolean(r.lk && existe.has(r.lk))
    r.base = r.ac > 0 ? Math.min(r.ac, r.a || r.ac) : (r.a || 0)
    const s = lavouraSat ? lavouraSat(r) : null
    if (s == null) delete r.sat; else r.sat = Math.max(0, Math.min(s, r.a || s))
    if (r.dup || r.gem) continue
    soma.set(r.mun, (soma.get(r.mun) || 0) + r.base)
    if (r.sat != null) { somaSat.set(r.mun, (somaSat.get(r.mun) || 0) + r.sat); baseComSat.set(r.mun, (baseComSat.get(r.mun) || 0) + r.base) }
  }
  const porId = new Map(imoveis.map(r => [r.id, r]))
  for (const r of imoveis) {
    if (r.dup) continue
    const m = mercadoPorCodigo[r.mun], s = soma.get(r.mun) || 0, ss = somaSat.get(r.mun) || 0
    if (m && ss > 0) {
      const f = Math.min(FATOR_SATELITE_MAX, m.verao / ss)
      if (r.sat != null) { r.fator = f; r.lav = Math.min(r.sat * f, r.base || r.a || 0); r.lavFonte = 'satelite' }
      else { r.fator = Math.min(1, ss * f / (baseComSat.get(r.mun) || 1)); r.lav = r.base * r.fator; r.lavFonte = 'area' }
    } else { r.fator = m && s > 0 ? Math.min(1, m.verao / s) : 1; r.lav = r.base * r.fator; r.lavFonte = 'area' }
    r.pot = potencialDe(r.lav, m)
  }
  // parcela SIGEF dentro de um CAR: a parte dela na lavoura do CAR, proporcional à área. Fica fora da soma do
  // município (a terra já está no CAR), mas é o que vale quando só a parcela é do produtor.
  for (const r of imoveis) {
    if (!r.dup) continue
    const car = porId.get(r.lk), m = mercadoPorCodigo[r.mun]
    r.fator = car.fator
    // com o satélite, a lavoura vista na própria parcela (no mesmo fator do município); senão, a parte proporcional
    r.lav = r.sat != null && car.lavFonte === 'satelite' ? Math.min(car.lav, r.sat * car.fator, r.base || r.a || 0)
      : car.a > 0 ? Math.min(car.lav, car.lav * (r.a || 0) / car.a) : 0
    r.lavFonte = car.lavFonte
    r.pot = potencialDe(r.lav, m)
  }
}
// med = safra média (PAM 2021–2025, com as secas): é o número principal do Geomap. bom = média dos 2 melhores anos.
// soja, milho e trigo repartem a safra média.
// Com a safrinha (milho2), o milho do resultado soma as duas safras e `safrinha` diz quanto é de 2ª safra.
export function potencialDe(lavouraHa, m) {
  if (!m || !lavouraHa) return { bom: 0, med: 0, soja: 0, milho: 0, trigo: 0 }
  const fr = k => (m[k] ? m[k].area / m.verao : 0)
  const bom = lavouraHa * (fr('soja') * m.soja.bom + fr('milho') * m.milho.bom + fr('trigo') * m.trigo.bom + (m.milho2 ? fr('milho2') * m.milho2.bom : 0))
  const safrinha = m.milho2 ? lavouraHa * fr('milho2') * m.milho2.med : 0
  const soja = lavouraHa * fr('soja') * m.soja.med, milho = lavouraHa * fr('milho') * m.milho.med + safrinha, trigo = lavouraHa * fr('trigo') * m.trigo.med
  return { bom, med: soja + milho + trigo, soja, milho, trigo, ...(m.milho2 ? { safrinha } : {}) }
}
const arred = v => Math.round(v)

// ---------------------------------------------------------------------------------------------
// Motor
// ---------------------------------------------------------------------------------------------
// Base em um ou vários arquivos (um por região): dataDir com imoveis*.ndjson.gz, ou dataFile único.
// No servidor a carga é assíncrona e em partes (o app segue respondendo); nos testes, síncrona. O mesmo código
// roda nos dois modos porque as etapas são geradores que param de tempos em tempos (yield).
const gunzipAsync = promisify(zlib.gunzip)
const rodarSync = gen => { let r; while (!(r = gen.next()).done); return r.value }
const pausa = () => new Promise(resolve => setImmediate(resolve))
async function rodarAsync(gen) { let r; while (!(r = gen.next()).done) await pausa(); return r.value }
// percorre a base descompactada: 1ª linha = cabeçalho; depois "props TAB geometria". A geometria fica como fatia
// do próprio buffer (sem cópia e fora do heap do V8), convertida em texto só quando vai para o navegador.
function* lerBuffer(buf, acc) {
  let ini = 0, n = 0, primeira = true
  while (ini < buf.length) {
    let fim = buf.indexOf(10, ini); if (fim < 0) fim = buf.length
    if (primeira) { acc.cabs.push(JSON.parse(buf.toString('utf8', ini, fim))); primeira = false }
    else {
      const tab = buf.indexOf(9, ini)
      if (tab > ini && tab < fim) {
        const r = JSON.parse(buf.toString('utf8', ini, tab))
        acc.geom.set(r.id, buf.subarray(tab + 1, fim))
        acc.imoveis.push(r)
      }
    }
    ini = fim + 1
    if (++n % 5000 === 0) yield
  }
}
// cabeçalhos de várias regiões viram um só
export function juntarCabecalhos(cabs) {
  if (cabs.length === 1) return cabs[0]
  const c = { v: 1, geradoEm: cabs.map(x => x.geradoEm || '').sort().pop(), regiao: '', fontes: [], municipios: {}, mercado: {}, contagem: {}, camadas: null, regioes: [] }
  for (const x of cabs) {
    Object.assign(c.municipios, x.municipios); Object.assign(c.mercado, x.mercado)
    for (const [k, v] of Object.entries(x.contagem || {})) c.contagem[k] = (c.contagem[k] || 0) + v
    for (const f of x.fontes || []) if (!/^Gerado por/.test(f) && !c.fontes.includes(f)) c.fontes.push(f)
    c.camadas ||= x.camadas || null
    c.regioes.push(x.regiao)
  }
  const n = Object.keys(c.municipios).length
  c.regiao = Object.keys(c.municipios).every(k => k.startsWith('43')) ? `Rio Grande do Sul: ${n} municípios em ${cabs.length} regiões` : `${n} municípios em ${cabs.length} regiões`
  return c
}

// uf: estado da base (embargos ao vivo do IBAMA e textos; padrão RS); arquivoBrasil: PAM nacional (padrão
// <dataDir>/brasil); ufsExtras: estados com base em outros motores (carga por estado, server/geo-estados.js)
export function createGeoIntel({ dataFile, dataDir, store, domainError, aquecer = false, malhasDir = dataDir ? path.join(dataDir, '..', 'malhas') : null, fetchImpl = fetch, clienteIA = null, motorIA = null, prazoOrdemIAms = 45000, trabalhoDivisao = null, uf: ufBase = null, arquivoBrasil = null, ufsExtras = null, embargosAoCarregar = false, outroEstado = null, localizarUF = null }) {
  // dados da ficha calculados antes (scripts/geo-municipios.mjs), embarcados ao lado da base
  const lerPre = nome => { try { return dataDir ? JSON.parse(fs.readFileSync(path.join(dataDir, `municipios-${nome}.json`), 'utf8')) : null } catch { return null } }
  const pre = { relevo: lerPre('relevo')?.itens || null, credito: lerPre('credito'), estrutura: lerPre('estrutura') }
  // armazéns de empresas e cooperativas (CONAB), para a camada do mapa (scripts/geo-estrutura.mjs)
  const armazensPontos = (() => { try { return dataDir ? fs.readFileSync(path.join(dataDir, 'armazens-rs.json'), 'utf8') : null } catch { return null } })()
  const estruturaDe = cod => pre.estrutura?.itens?.[cod] || null
  // conhecimento municipal do Brasil inteiro (IBGE PAM, data/geo/brasil): não depende da base de imóveis
  let brasil
  const brasilDe = () => (brasil === undefined ? (brasil = arquivoBrasil || dataDir ? carregarBrasil(arquivoBrasil || path.join(dataDir, 'brasil', 'pam-municipios.json.gz')) : null) : brasil)
  const ufsComBase = b => [...new Set([...Object.keys(b?.cab?.municipios || {}).map(c => ufDoCodigo(c)?.sigla).filter(Boolean), ...(ufsExtras?.() || [])])]
  const fontes = createFontesMunicipio({ fetchImpl, domainError, pre })
  // nomes ligados às áreas, de cadastros públicos (scripts/geo-nomes.mjs): responsáveis por embargos do IBAMA,
  // produtores com armazém próprio (CONAB) e empresas do agro (CNPJ da Receita)
  const lerJson = nome => { try { return dataDir ? JSON.parse(fs.readFileSync(path.join(dataDir, nome), 'utf8')) : null } catch { return null } }
  const responsaveis = lerJson('embargos-responsaveis.json')
  const armazensPF = lerJson('produtores-armazem.json')
  const armazensEmp = (() => { try { return armazensPontos ? JSON.parse(armazensPontos).pontos : [] } catch { return [] } })()
  const empresas = createEmpresas({ arquivo: dataDir ? path.join(dataDir, 'empresas-rs.json.gz') : null, tokens: tokensNome, comparar: compararNome, casar: casarPalavra, nomeMunicipio: c => base?.cab.municipios[c] || c })
  // Outorgas de uso de água (ANA, scripts/geo-nomes.mjs --outorgas): ponto, finalidade, vazão, validade, empreendimento
  // e responsável. Grade de ~5 km para achar as que caem dentro de cada imóvel.
  // o SNIRH entrega parte dos textos com a acentuação quebrada ("CanguÃ§u"): conserta na carga
  const outorgasArq = lerJson('outorgas-rs.json'), outorgas = (outorgasArq?.pontos || []).map(o => o.map(consertarMojibake)), gradeOut = new Map()
  outorgas.forEach((o, i) => { const k = `${Math.floor(o[1] / 0.05)}|${Math.floor(o[0] / 0.05)}`; if (!gradeOut.has(k)) gradeOut.set(k, []); gradeOut.get(k).push(i) })
  const outorgaObj = o => ({ ponto: [o[1], o[0]], origem: o[2], finalidade: o[3], interferencia: o[4], vazaoMaxima: o[5], volumeAnualM3: o[6], valida: Boolean(o[7]), validaAte: o[8], empreendimento: o[9], responsavel: o[10], corpoHidrico: o[11], orgao: o[12], codigoIbge: o[13] })
  function outorgasNaCaixa([w, s, e, n]) {
    const out = []
    for (let x = Math.floor(w / 0.05); x <= Math.floor(e / 0.05); x++) for (let y = Math.floor(s / 0.05); y <= Math.floor(n / 0.05); y++)
      for (const i of gradeOut.get(`${x}|${y}`) || []) { const o = outorgas[i]; if (o[1] >= w && o[1] <= e && o[0] >= s && o[0] <= n) out.push(o) }
    return out
  }
  function outorgasNoImovel(r) {
    const cand = outorgasNaCaixa(r.b); if (!cand.length) return []
    const g = JSON.parse(base.geom.get(r.id))
    return cand.filter(o => contemPonto(g, [o[1], o[0]]))
  }
  // Crédito rural por imóvel (Banco Central, microdados do SICOR, scripts/geo-sicor.mjs): operações pelo código do CAR
  // e os polígonos das glebas financiadas. Carregados na primeira consulta.
  const normCar = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  let credito = null, glebas = null
  function creditoBase() {
    if (credito !== null) return credito
    try {
      const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dataDir, 'credito-imoveis.json.gz'))).toString('utf8'))
      const porOp = new Map(); for (const [car, ops] of Object.entries(d.porCar)) for (const o of ops) porOp.set(o[7], { o, car })
      credito = { ...d, porOp }
    } catch { credito = false }
    return credito
  }
  const hojeIso = () => new Date().toISOString().slice(0, 10)
  function operacaoObj(o, c = creditoBase()) {
    const emp = c.empreendimentos[o[3]] || [], banco = c.bancos[o[2]] || []
    return { emissao: o[0], vencimento: o[1], banco: banco[0] || o[2], segmento: banco[1] || '', finalidade: emp[0] || '', atividade: emp[1] || '', modalidade: emp[2] || '', produto: emp[3] || '', programa: c.programas[o[4]] || '', valor: o[5], areaHa: o[6], ativa: o[1] >= hojeIso(), operacao: o[7] }
  }
  // resumo do crédito de um CAR: total, ativas (vencimento à frente), bancos, produtos e a lista
  function creditoDoCar(car) {
    const c = creditoBase(); if (!c || !car) return null
    const ops = c.porCar[normCar(car)] || []
    if (!ops.length) return { operacoes: 0, anos: c.anos, fonte: c.fonte }
    const lista = ops.map(o => operacaoObj(o, c)), ativas = lista.filter(x => x.ativa)
    const somar = l => l.reduce((s, x) => s + (x.valor || 0), 0)
    return {
      operacoes: lista.length, valorTotal: somar(lista), desde: lista[lista.length - 1].emissao, ultima: lista[0].emissao,
      ativas: ativas.length, valorAtivo: somar(ativas), maiorAreaAtivaHa: Math.max(0, ...ativas.map(x => x.areaHa || 0)), vencimentoFinal: ativas.map(x => x.vencimento).sort().pop() || '',
      bancos: [...new Set(lista.map(x => x.banco))].slice(0, 6), produtos: [...new Set(lista.map(x => x.produto).filter(Boolean))].slice(0, 8),
      lista: lista.slice(0, 15), anos: c.anos, fonte: c.fonte
    }
  }
  function glebasBase() {
    if (glebas !== null) return glebas
    try {
      // um ou vários arquivos (credito-glebas*.ndjson.gz), cada um abaixo do limite de 100 MB do GitHub
      const arqs = fs.readdirSync(dataDir).filter(n => /^credito-glebas.*\.ndjson\.gz$/.test(n)).sort()
      if (!arqs.length) throw new Error('sem glebas')
      const itens = [], grade = new Map()
      for (const arq of arqs) {
        const buf = zlib.gunzipSync(fs.readFileSync(path.join(dataDir, arq)))
        let ini = 0
        while (ini < buf.length) {
          let fim = buf.indexOf(10, ini); if (fim < 0) fim = buf.length
          const tab = buf.indexOf(9, ini)
          if (tab > ini && tab < fim) {
            const { k, b } = JSON.parse(buf.toString('utf8', ini, tab)), i = itens.push({ k, b, g: buf.subarray(tab + 1, fim) }) - 1
            for (let x = Math.floor(b[0] / 0.05); x <= Math.floor(b[2] / 0.05); x++) for (let y = Math.floor(b[1] / 0.05); y <= Math.floor(b[3] / 0.05); y++) { const kk = `${x}|${y}`; if (!grade.has(kk)) grade.set(kk, []); grade.get(kk).push(i) }
          }
          ini = fim + 1
        }
      }
      glebas = { itens, grade }
    } catch { glebas = false }
    return glebas
  }
  // Cobertura e uso da terra do MapBiomas (scripts/geo-mapbiomas.mjs): hectares de cada classe (mata nativa, campo,
  // soja, arroz, outras lavouras, perenes, pastagem, silvicultura, mosaico, água…) dentro de cada imóvel e município,
  // e o raster de 30 m para recortar o imóvel na exportação (mata e lavoura separadas no Google Earth).
  let mapbiomas = null
  const rasterMB = dataDir ? createRasterMB(dataDir) : null
  // Arquivo: 1ª linha = cabeçalho em JSON (com os municípios); depois "id TAB ha,ha,…" por imóvel. Vai para uma tabela
  // numérica (Float32Array, ~38 MB para o RS) e cada imóvel guarda só a linha dele (r.mb).
  // lê a tabela (gerador: na carga da base ela entra antes da calibração do potencial, em partes)
  function* lerMapbiomas(porId) {
    const arq = dataDir ? path.join(dataDir, 'mapbiomas-imoveis.tsv.gz') : null
    if (!arq || !fs.existsSync(arq)) return false
    const buf = zlib.gunzipSync(fs.readFileSync(arq)), n = CLASSES_MB.length
    let fim = buf.indexOf(10); if (fim < 0) fim = buf.length
    const meta = JSON.parse(buf.toString('utf8', 0, fim))
    let total = 1; for (let i = fim + 1; i < buf.length; i++) if (buf[i] === 10) total++
    const tab = new Float32Array(total * n)
    let ini = fim + 1, linha = 0, k2 = 0
    while (ini < buf.length) {
      let f = buf.indexOf(10, ini); if (f < 0) f = buf.length
      const t = buf.indexOf(9, ini)
      if (t > ini && t < f) {
        const r = porId.get(buf.toString('utf8', ini, t))
        if (r) { const v = buf.toString('latin1', t + 1, f).split(','); for (let k = 0; k < n; k++) tab[linha * n + k] = Number(v[k]) || 0; r.mb = linha++ }
      }
      ini = f + 1
      if (++k2 % 50000 === 0) yield
    }
    return { ...meta, tab, n, imoveis: linha }
  }
  function mapbiomasBase() {
    if (mapbiomas !== null) return mapbiomas
    try { mapbiomas = rodarSync(lerMapbiomas(carregar().porId)) } catch { mapbiomas = false }
    return mapbiomas
  }
  const IDX_MB = Object.fromEntries(CLASSES_MB.map((c, i) => [c.id, i]))
  const LAVOURA_MB = ['soja', 'arroz', 'temporaria', 'perene'].map(k => IDX_MB[k])
  // hectares por classe do imóvel ajustados à área oficial dele (como no recorte da exportação: pixels de 30 m não
  // fecham a borda), ou null
  const haIm = r => {
    const m = mapbiomasBase(); if (!m || r.mb === undefined) return null
    const v = m.tab.subarray(r.mb * m.n, r.mb * m.n + m.n), s = v.reduce((a, x) => a + x, 0), f = s > 0 && r.a > 0 ? r.a / s : 1
    return Array.from(v, x => Math.round(x * f * 100) / 100)
  }
  const mataMB = v => (v ? v[IDX_MB.mata] || 0 : 0), lavouraMB = v => (v ? LAVOURA_MB.reduce((s, i) => s + (v[i] || 0), 0) : 0)
  function coberturaDe(ha) {
    const m = mapbiomasBase(), x = m && resumoCobertura(ha)
    return x ? { ...x, ano: m.ano, fonte: m.fonte } : null
  }
  const coberturaMun = cod => { const m = mapbiomasBase(); return m ? coberturaDe(m.municipios?.[cod]) : null }
  // --- relevo (Copernicus DEM, scripts/geo-relevo.mjs) e solos (IBGE, scripts/geo-solos.mjs) por imóvel ---------------
  // Tabelas "id TAB valores" (1ª linha: cabeçalho JSON): cada imóvel guarda a linha dele (r[campo]) e os números ficam
  // numa Float32Array; carregadas na primeira consulta.
  function tabelaPorImovel(arquivo, campo, largura, ler) {
    try {
      const buf = zlib.gunzipSync(fs.readFileSync(path.join(dataDir, arquivo))), b = carregar()
      let fim = buf.indexOf(10); if (fim < 0) fim = buf.length
      const meta = JSON.parse(buf.toString('utf8', 0, fim))
      let total = 1; for (let i = fim + 1; i < buf.length; i++) if (buf[i] === 10) total++
      const tab = new Float32Array(total * largura)
      let ini = fim + 1, linha = 0
      while (ini < buf.length) {
        let f = buf.indexOf(10, ini); if (f < 0) f = buf.length
        const t = buf.indexOf(9, ini)
        if (t > ini && t < f) { const r = b.porId.get(buf.toString('utf8', ini, t)); if (r) { ler(buf.toString('latin1', t + 1, f), tab, linha * largura); r[campo] = linha++ } }
        ini = f + 1
      }
      return { ...meta, tab, largura, imoveis: linha }
    } catch { return false }
  }
  let relevo = null, solos = null
  const relevoBase = () => (relevo ??= tabelaPorImovel('relevo-imoveis.tsv.gz', 'rv', 10, (s, tab, o) => s.split(',').forEach((v, k) => { tab[o + k] = Number(v) || 0 })))
  const solosBase = () => (solos ??= tabelaPorImovel('solos-imoveis.tsv.gz', 'so', 10, (s, tab, o) => s.split(',').slice(0, 5).forEach((p, k) => { const [i, ha] = p.split(':'); tab[o + 2 * k] = Number(i) || 0; tab[o + 2 * k + 1] = Number(ha) || 0 })))
  const FAIXAS_DECL = ['0–3%', '3–8%', '8–12%', '12–20%', '20–45%', '45%+']
  const titulo = s => String(s || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase())
  // v = [ha por faixa ×6, altitude média, mínima, máxima, declividade média]; mecanizável = até 12%
  function relevoVetor(v, areaHa = 0) {
    const s = v[0] + v[1] + v[2] + v[3] + v[4] + v[5]; if (!(s > 0)) return null
    const f = areaHa > 0 ? areaHa / s : 1, r1 = x => Math.round(x * 10) / 10
    return { altitudeMedia: Math.round(v[6]), altitudeMin: Math.round(v[7]), altitudeMax: Math.round(v[8]), declividadeMedia: r1(v[9]),
      classes: FAIXAS_DECL.map((faixa, i) => ({ faixa, ha: r1(v[i] * f), pct: r1(v[i] / s * 100) })),
      mecanizavelHa: r1((v[0] + v[1] + v[2]) * f), mecanizavelPct: r1((v[0] + v[1] + v[2]) / s * 100), planoPct: r1((v[0] + v[1]) / s * 100) }
  }
  const relevoDe = r => { const m = relevoBase(); if (!m || r.rv === undefined) return null; const x = relevoVetor(m.tab.subarray(r.rv * 10, r.rv * 10 + 10), r.a); return x && { ...x, fonte: m.fonte } }
  const relevoMun = cod => { const m = relevoBase(), v = m && m.municipios?.[cod]; const x = v && relevoVetor(v); return x ? { ...x, fonte: m.fonte } : null }
  // "pedregosa", "pedregosa e não pedregosa", "epipedregosa" contam; "não pedregosa" e vazio, não
  const temSim = (t, palavra) => new RegExp(palavra).test(t || '') && !new RegExp(`^não ${palavra}$`).test(t)
  function solosLista(pares, areaHa = 0) {
    const m = solosBase(); if (!m || !pares.length) return null
    const s = pares.reduce((a, p) => a + p[1], 0); if (!(s > 0)) return null
    const f = areaHa > 0 ? areaHa / s : 1
    return pares.map(([i, ha]) => { const l = m.legendas[i - 1] || {}; return { cod: l.cod || '', nome: l.nome || 'Sem legenda', ordem: titulo(l.ordem), subordem: titulo(l.subordem), textura: l.textura || '', relevo: l.relevo || '', pedregosa: temSim(l.pedregosidade ?? (l.pedregosa ? 'pedregosa' : ''), 'pedregosa'), rochosa: temSim(l.rochosidade ?? (l.rochosa ? 'rochosa' : ''), 'rochosa'), pedregosidade: l.pedregosidade || '', rochosidade: l.rochosidade || '', ha: Math.round(ha * f * 10) / 10, pct: Math.round(ha / s * 1000) / 10 } })
  }
  const solosDe = r => { const m = solosBase(); if (!m || r.so === undefined) return null; const pares = []; for (let k = 0; k < 5; k++) { const i = m.tab[r.so * 10 + 2 * k], ha = m.tab[r.so * 10 + 2 * k + 1]; if (i && ha) pares.push([i, ha]) } return solosLista(pares, r.a) }
  const solosMun = cod => { const m = solosBase(), p = m && m.municipios?.[cod]; return p ? solosLista(p.slice(0, 8)) : null }
  // resumo para o cartão e as listas
  const relevoCurto = r => { const x = relevoDe(r); return x ? { mecanizavelPct: x.mecanizavelPct, declividadeMedia: x.declividadeMedia, altitudeMin: x.altitudeMin, altitudeMax: x.altitudeMax } : null }
  const soloCurto = r => { const l = solosDe(r); return l?.length ? { cod: l[0].cod, nome: l[0].nome, pct: l[0].pct, outros: l.slice(1, 3).map(x => `${x.nome} ${Math.round(x.pct)}%`) } : null }
  // --- histórico do MapBiomas (scripts/geo-mapbiomas-historico.mjs) ------------------------------------------------
  // Uso agropecuário em 2008 (área rural consolidada, Lei 12.651/2012) e vegetação nativa aberta depois de 2008 e de
  // 2020 (data de corte do EUDR), pela comparação dos mapas anuais. Linha: agro2008, lavoura2008, nativa2008,
  // mataConv2008, nativaConv2008, mataConv2020, nativaConv2020, nativaPastagem2008, total (ha de pixels; vazio = sem
  // o mapa daquele ano). É indício para conferir, não laudo.
  let historico = null
  const historicoBase = () => (historico ??= tabelaPorImovel('mapbiomas-historico.tsv.gz', 'hi', 9, (s, tab, o) => s.split(',').forEach((v, k) => { tab[o + k] = v === '' ? NaN : Number(v) || 0 })))
  // alerta: mata convertida ≥ 2 ha e ≥ 2% do imóvel; abertura de nativa para lavoura/silvicultura ≥ 5 ha e ≥ 5%
  const LIMITE_HIST = { mataHa: 2, mataPct: 2, aberturaHa: 5, aberturaPct: 5 }
  function historicoVetor(v, areaHa, m) {
    const t = v[8]; if (!(t > 0)) return null
    const f = areaHa > 0 ? areaHa / t : 1, ha = x => (Number.isFinite(x) ? Math.round(x * f * 10) / 10 : null), pct = x => (Number.isFinite(x) ? Math.round(x / t * 1000) / 10 : null)
    const passa = (x, lha, lpct) => Number.isFinite(x) && x * f >= lha && x / t * 100 >= lpct
    const corte = Number.isFinite(v[5]) ? m.anos?.corte || 2020 : null
    return {
      anos: { base: m.anos?.base || 2008, corte, atual: m.anos?.atual || null }, fonte: m.fonte,
      agro2008Ha: ha(v[0]), agro2008Pct: pct(v[0]), lavoura2008Ha: ha(v[1]), nativa2008Ha: ha(v[2]),
      mataConvertida2008Ha: ha(v[3]), abertura2008Ha: ha(v[4]), nativaParaPastagem2008Ha: ha(v[7]),
      ...(corte ? { mataConvertida2020Ha: ha(v[5]), abertura2020Ha: ha(v[6]) } : {}),
      alerta: {
        mata2008: passa(v[3], LIMITE_HIST.mataHa, LIMITE_HIST.mataPct), abertura2008: passa(v[4], LIMITE_HIST.aberturaHa, LIMITE_HIST.aberturaPct),
        ...(corte ? { mata2020: passa(v[5], LIMITE_HIST.mataHa, LIMITE_HIST.mataPct), abertura2020: passa(v[6], LIMITE_HIST.aberturaHa, LIMITE_HIST.aberturaPct) } : {})
      }
    }
  }
  const historicoDe = r => { const m = historicoBase(); return m && r.hi !== undefined ? historicoVetor(m.tab.subarray(r.hi * 9, r.hi * 9 + 9), r.a, m) : null }
  const historicoMun = cod => { const m = historicoBase(), v = m && m.municipios?.[cod]; if (!v) return null; const h = historicoVetor(v.map(x => x ?? NaN), 0, m); if (h) delete h.alerta; return h }   // o limite de alerta é por imóvel
  const comAlertaHist = h => Boolean(h && Object.values(h.alerta).some(Boolean))
  // resumo para o cartão e as listas
  const historicoCurto = r => {
    const h = historicoDe(r); if (!h) return null
    return { agro2008Pct: h.agro2008Pct, abertura2008Ha: h.abertura2008Ha, mataConvertida2008Ha: h.mataConvertida2008Ha, ...(h.anos.corte ? { abertura2020Ha: h.abertura2020Ha, mataConvertida2020Ha: h.mataConvertida2020Ha } : {}), alerta: comAlertaHist(h) }
  }
  // resumo por grupo para o cartão e as listas (só o que tem área)
  function coberturaCurta(r) {
    const v = haIm(r); if (!v) return null
    const g = {}; CLASSES_MB.forEach((c, i) => { if (v[i]) g[c.grupo] = Math.round(((g[c.grupo] || 0) + v[i]) * 10) / 10 })
    return { ano: mapbiomas.ano, ...g, ...(v[IDX_MB.soja] ? { soja: v[IDX_MB.soja] } : {}), ...(v[IDX_MB.arroz] ? { arroz: v[IDX_MB.arroz] } : {}) }
  }
  // limite do município (malha do IBGE embarcada em data/malhas): área, centro e amostras de relevo
  async function geometriaMunicipio(cod) {
    const uf = ufDoCodigo(cod)?.sigla
    if (!uf || !malhasDir || !fs.existsSync(path.join(malhasDir, `${uf}.json`))) return null   // sem a malha embarcada (testes): a ficha sai sem a área do município
    const malha = await municipalityMesh(uf, { bundledDir: malhasDir, fetchImpl })
    return malha.features.find(f => f.properties.code === cod)?.geometry || null
  }
  // Ficha de um município fora da base de imóveis: o que vale para o Brasil inteiro (área oficial, potencial de grãos
  // do IBGE com a safrinha, culturas principais). Hectares do CAR, porte, socioambiental e produtores ficam para
  // quando a base de imóveis do estado for carregada.
  async function fichaNacional(x) {
    const g = await geometriaMunicipio(x.codigoIbge).catch(() => null)
    const br = brasilDe(), uf = ufDoCodigo(x.codigoIbge)
    return {
      codigoIbge: x.codigoIbge, municipio: x.municipio, uf: uf?.sigla || null, ufNome: uf?.nome || null, foraDaBase: true,
      aviso: `A base de imóveis (CAR e SIGEF) de ${uf?.nome || 'este estado'} ainda não foi carregada no Geomap. A ficha traz o que vale para o Brasil todo: área oficial, potencial de grãos do IBGE, culturas, chuva, relevo e embargos.`,
      territorio: { areaMunicipioHa: g ? Math.round(areaHa(g)) : null, lavouraVeraoIbgeHa: x.veraoHa },
      potencial: { anoRecente: x.anoRecente, veraoHa: x.veraoHa, segundaSafraHa: x.segundaSafraHa, invernoHa: x.invernoHa, mediaT: x.mediaT, anoBomT: x.anoBomT, secaT: x.secaT, tHaMedia: x.tHaMedia, culturas: x.culturas, principais: x.principais, fonte: br?.fonte, referencia: br?.referencia },
      producaoAnoBomT: x.anoBomT, producaoMediaT: x.mediaT, estrutura: estruturaDe(x.codigoIbge), fontesEstrutura: pre.estrutura?.fontes || null,
      empresas: null, produtoresBase: null
    }
  }
  let base = null, carregando = null
  const CELULA = 0.05   // grade de ~5 km para busca por janela do mapa
  const arquivos = () => (dataDir
    ? (fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter(n => /^imoveis.*\.ndjson\.gz$/.test(n)).sort().map(n => path.join(dataDir, n)) : [])
    : (dataFile && fs.existsSync(dataFile) ? [dataFile] : []))
  const semBase = () => domainError('Base geo não encontrada. Gere com scripts/geo-build.mjs.', 503)

  function carregar() {   // síncrona: testes e scripts
    if (base) return base
    const lista = arquivos(); if (!lista.length) throw semBase()
    const t0 = Date.now(), acc = { cabs: [], imoveis: [], geom: new Map() }
    for (const f of lista) rodarSync(lerBuffer(zlib.gunzipSync(fs.readFileSync(f)), acc))
    return (base = rodarSync(montar(acc, t0)))
  }
  function carregarAsync() {   // servidor: em partes, sem travar as outras requisições
    if (base) return Promise.resolve(base)
    if (!carregando) {
      carregando = (async () => {
        const lista = arquivos(); if (!lista.length) throw semBase()
        const t0 = Date.now(), acc = { cabs: [], imoveis: [], geom: new Map() }
        for (const f of lista) await rodarAsync(lerBuffer(await gunzipAsync(await fs.promises.readFile(f)), acc))
        const b = await rodarAsync(montar(acc, t0))
        base ||= b
        // motor de estado (carga por estado): confere os embargos do IBAMA daquele estado logo depois de carregar
        if (embargosAoCarregar) setTimeout(() => atualizarEmbargos().catch(() => {}), 1000)
        return base
      })()
      carregando.catch(() => { carregando = null })
    }
    return carregando
  }
  // no servidor: carrega a base logo depois de subir e, em seguida, monta os produtores da base (empresas incluídas)
  if (aquecer) setTimeout(() => carregarAsync().then(() => setTimeout(() => { try { prospectos(); const t = Date.now(), i = rastros.info(); if (i) console.log(`Rastros de nomes: ${i.total} (Censo 2022, OpenStreetMap, estradas e localidades) em ${Date.now() - t} ms`) } catch (e) { console.error('Produtores da base:', e.message) } setTimeout(atualizarEmbargos, 2000); setTimeout(preCalcular, 15000) }, 500)).catch(e => console.error('Motor geo:', e.message)), 1500)
  // as contas pesadas da primeira consulta (mercado do RS, pivôs por imóvel) ficam prontas antes do primeiro pedido; a
  // worker da divisão do CAR abre junto
  function preCalcular() { const t = Date.now(); try { mercadoRsBase(); pivosPorImovel(); creditoBase(); console.log(`Pré-cálculo (mercado do RS, pivôs por imóvel e crédito) em ${Date.now() - t} ms`) } catch (e) { console.error('Pré-cálculo:', e.message) } divisoes.aquecer() }
  // embargos do IBAMA ao vivo a cada 12 h (a primeira vez, logo depois da base e dos produtores da base)
  if (aquecer) setInterval(() => atualizarEmbargos(), 12 * 36e5).unref?.()

  // ---------------------------------------------------------------------------------------------
  // Embargos do IBAMA ao vivo (geo-embargos.js): a camada pública diária só traz os ativos. Cruza com os imóveis e
  // atualiza a triagem; o que veio no build fica guardado (emBase) para as próximas atualizações.
  // ---------------------------------------------------------------------------------------------
  let embargosVivo = { estado: 'aguardando', consultadoEm: null }, atualizandoEmbargos = null
  let encerrado = false   // o estado saiu da memória (geo-estados.js): a conta de fundo para e o motor pode ser recolhido
  // folga de verdade entre as fatias da conta: com setImmediate, o download da base de outro estado recebia um pedaço por
  // fatia e levava 75 s em vez de 4 s
  const folga = () => new Promise(resolve => setTimeout(resolve, 20))
  function atualizarEmbargos() {
    if (encerrado) return Promise.resolve(embargosVivo)
    if (atualizandoEmbargos) return atualizandoEmbargos
    atualizandoEmbargos = (async () => {
      const t0 = Date.now()
      try {
        const b = await carregarAsync()
        const lista = await baixarEmbargos(fetchImpl, { uf: ufBase || 'RS' })
        const cruzados = encerrado ? null : await cruzarEmbargos(lista, { geom: b.geom, grade: b.grade, celula: CELULA }, { pausa: folga, parar: () => encerrado })
        if (!cruzados) return embargosVivo
        const { porImovel, candidatos, maiorTrechoMs } = cruzados
        const ativos = new Set(lista.map(e => chaveTad(e.numero))), data = hojeIso()
        if (!b.emBase) { b.emBase = new Map(); for (const r of b.imoveis) if (r.sa?.em?.length) b.emBase.set(r.id, r.sa.em) }
        const tadsBase = new Set(), ativosBase = new Set()
        for (const em of b.emBase.values()) for (const e of em) if (e[0] === 'IBAMA') { tadsBase.add(chaveTad(e[1])); if (!/^(s|sim|desembargad)/i.test(String(e[5] || '').trim())) ativosBase.add(chaveTad(e[1])) }
        const ids = new Set([...b.emBase.keys(), ...porImovel.keys(), ...(b.emVivoIds || [])])
        let mudaram = 0, n = 0
        for (const id of ids) {
          if (++n % 2000 === 0) await pausa()
          const r = b.porId.get(id); if (!r) continue
          const em = juntarEmbargos(b.emBase.get(id), porImovel.get(id), { ativos, data })
          const antes = r.risco?.nivel || 'ok'
          if (em.length) r.sa = { ...(r.sa || {}), em }
          else if (r.sa) { const { em: _, ...resto } = r.sa; r.sa = Object.keys(resto).length ? resto : undefined }
          r.risco = r.sa || /suspens/i.test(r.st || '') ? classificar(r.sa, r.st) : undefined
          if ((r.risco?.nivel || 'ok') !== antes) mudaram++
        }
        b.emVivoIds = [...porImovel.keys()]
        b.panorama = null; b.fichas = null; b.eudrArea = null   // números que dependem da triagem são refeitos na próxima consulta
        const novos = embargosNovos(ativos, tadsBase, porImovel)
        embargosVivo = { estado: 'ok', consultadoEm: new Date().toISOString(), fonte: 'IBAMA, áreas embargadas ativas (camada pública do PAMGIA, atualizada todo dia)', ativosRS: lista.length + (lista.semLocal || 0), semLocal: lista.semLocal || 0,
          imoveisAtingidos: porImovel.size, novosNaBase: novos, sairamDaLista: [...ativosBase].filter(k => !ativos.has(k)).length, imoveisQueMudaramDeNivel: mudaram, candidatos, maiorTrechoMs, ms: Date.now() - t0 }
        console.log(`Embargos do IBAMA ao vivo: ${embargosVivo.ativosRS} ativos em ${ufBase || 'RS'}, ${porImovel.size} imóveis atingidos, ${novos} embargos novos e ${embargosVivo.sairamDaLista} fora da lista desde a base, ${mudaram} imóveis mudaram de nível, em ${embargosVivo.ms} ms`)
      } catch (e) {
        embargosVivo = { ...embargosVivo, estado: 'erro', erro: e.message, tentativaEm: new Date().toISOString() }
        console.error('Embargos do IBAMA ao vivo:', e.message)
      } finally { atualizandoEmbargos = null }
      return embargosVivo
    })()
    return atualizandoEmbargos
  }

  function* montar(acc, t0) {
    const cab = juntarCabecalhos(acc.cabs), imoveis = acc.imoveis, geom = acc.geom
    const mercado = Object.fromEntries(Object.entries(cab.mercado || {}).map(([nome, c]) => [nome, mercadoMunicipio(c)]))
    const mercadoPorCodigo = Object.fromEntries(Object.entries(cab.municipios).map(([cod, nome]) => [cod, mercado[nome]]))
    // qualidade (geo-qualidade.js): nome legível, sem o "- Parte 1" no CAR e sem nome que não identifica ("Sem
    // denominação", "Gleba A"); CAR com o mesmo polígono de outro passa a contar como o principal (não soma duas vezes)
    let k = 0
    for (const r of imoveis) {
      if (r.nome) { const h = nomeHumano(r.nome, { tirarSufixo: r.f === 'CAR' }); if (h) r.nome = h; else delete r.nome }
      if (++k % 20000 === 0) yield
    }
    const repetidos = marcarRepetidos(imoveis, geom)
    yield
    // lavoura de grão que o satélite vê em cada imóvel (MapBiomas): soja, lavouras temporárias e metade do mosaico de
    // usos, ajustados à área oficial. Mata, campo, pastagem, silvicultura, água, área urbana, arroz e perene: zero.
    const porId = new Map(imoveis.map(r => [r.id, r]))
    try { mapbiomas = yield* lerMapbiomas(porId) } catch { mapbiomas = false }
    const iS = IDX_MB.soja, iT = IDX_MB.temporaria, iM = IDX_MB.mosaico
    const lavouraSat = mapbiomas ? r => {
      if (r.mb === undefined) return null
      const o = r.mb * mapbiomas.n, v = mapbiomas.tab; let s = 0; for (let k = 0; k < mapbiomas.n; k++) s += v[o + k]
      return s > 0 ? (v[o + iS] + v[o + iT] + 0.5 * v[o + iM]) * (r.a > 0 ? r.a / s : 1) : null
    } : null
    calibrar(imoveis, mercadoPorCodigo, { lavouraSat })
    yield
    const porMat = new Map(), grade = new Map(), freq = new Map(), porToken = new Map()   // porToken: palavra → registros (índice da busca por nome)
    let cont = 0
    for (const r of imoveis) {
      if (++cont % 10000 === 0) yield
      r.municipio = cab.municipios[r.mun] || ''
      r.mats = normMats(r.mat)
      for (const m of r.mats) { if (!porMat.has(m)) porMat.set(m, []); porMat.get(m).push(r) }
      r.tok = tokensNome(r.nome)
      for (const w of new Set(r.tok)) { freq.set(w, (freq.get(w) || 0) + 1); let l = porToken.get(w); if (!l) porToken.set(w, (l = [])); l.push(r) }   // em quantos registros cada palavra aparece
      if (r.sa || /suspens/i.test(r.st || '')) r.risco = classificar(r.sa, r.st)   // triagem socioambiental (só quem tem algo)
      const [w, s, e, n] = r.b
      for (let x = Math.floor(w / CELULA); x <= Math.floor(e / CELULA); x++)
        for (let y = Math.floor(s / CELULA); y <= Math.floor(n / CELULA); y++) {
          const k = `${x}|${y}`; if (!grade.has(k)) grade.set(k, []); grade.get(k).push(r)
        }
    }
    // som de cada palavra → palavras (acha "Vagner" em "Wagner", "Elena" em "Helena", que mudam a inicial)
    const porSom = new Map()
    for (const w of porToken.keys()) { const s = somNome(w); if (s.length < 3) continue; let l = porSom.get(s); if (!l) porSom.set(s, (l = [])); l.push(w) }
    // parcelas de cada CAR (para expandir vínculos e mostrar)
    for (const r of imoveis) if (r.lk && porId.has(r.lk)) (r.gem ? (porId.get(r.lk).rep ||= []) : (porId.get(r.lk).parcelas ||= [])).push(r.id)
    const moduloHa = modulosPorMunicipio(imoveis)   // tamanho do módulo fiscal (ha) em cada município
    const b = { cab, mercado, mercadoPorCodigo, imoveis, porId, porMat, grade, freq, porToken, porSom, geom, moduloHa, repetidos, carregadoEm: new Date().toISOString(), ms: Date.now() - t0 }
    console.log(`Motor geo: ${imoveis.length} imóveis de ${acc.cabs.length} arquivo(s) carregados em ${b.ms} ms (${repetidos} CAR repetidos)`)
    return b
  }

  const codigoDe = (b, municipio) => {
    if (!municipio) return ''
    if (/^\d{7}$/.test(municipio)) return municipio
    const s = slugNome(municipio)
    return Object.entries(b.cab.municipios).find(([, nome]) => slugNome(nome) === s)?.[0] || '__nenhum__'
  }
  // Resumo enviado ao navegador (sem geometria). `vinc` = produtores vinculados.
  function resumo(r, vinc) {
    const b = base
    const car = r.dup ? b.porId.get(r.lk) : null
    return {
      id: r.id, fonte: r.f, nome: r.nome || '', matricula: r.mat || '', cns: r.cns || '', municipio: r.municipio, codigoIbge: r.mun,
      areaHa: r.a, areaConsolidadaHa: r.ac || 0, lavouraHa: Math.round(r.lav * 100) / 100, fator: Math.round(r.fator * 1000) / 1000,
      potencialT: { anoBom: arred(r.pot.bom), media: arred(r.pot.med), soja: arred(r.pot.soja), milho: arred(r.pot.milho), trigo: arred(r.pot.trigo), ...(r.pot.safrinha ? { safrinha: arred(r.pot.safrinha) } : {}) },
      car: r.car || (car ? car.car : ''), parcela: r.parcela || '', codigoIncra: r.incra || '', situacao: r.st || '', modulosFiscais: r.mf || null, tipo: r.tp || '',
      dentroDoCar: r.dup && !r.gem ? r.lk : '', repeteCar: r.gem ? r.lk : '', repetidoEm: r.rep || [], dataCadastro: r.f === 'CAR' ? r.dc || '' : '', parcelas: r.parcelas || [], ponto: r.c, bbox: r.b,
      produtores: vinc ? (vinc.get(r.id) || []) : [],
      socioambiental: r.risco || null, ...(semTriagem() ? { semTriagem: true } : {}), moduloFiscalHa: b.moduloHa[r.mun] || null, porte: porte(modulosDe(r)),
      cobertura: coberturaCurta(r), relevo: relevoCurto(r), solo: soloCurto(r), historico: historicoCurto(r)
    }
  }
  // estado carregado sem as camadas socioambientais (só o RS tem hoje): sem alerta ali não quer dizer livre
  const semTriagem = () => Boolean(ufBase && ufBase !== 'RS' && base && !base.cab.camadas)
  // módulos fiscais do imóvel: o do CAR; para parcela SIGEF, a área ÷ módulo do município
  const modulosDe = r => (r.mf > 0 ? r.mf : base.moduloHa[r.mun] ? (r.a || 0) / base.moduloHa[r.mun] : 0)
  const feature = (r, vinc) => `{"type":"Feature","id":${JSON.stringify(r.id)},"properties":${JSON.stringify(resumo(r, vinc))},"geometry":${base.geom.get(r.id)}}`

  async function vinculos() { return store.all('geo_links') }
  // quem está vinculado a cada imóvel; vincular o CAR vincula também as parcelas dele (o inverso não: a parcela é só uma parte)
  async function mapaVinculos() {
    const m = new Map()
    for (const l of await vinculos()) {
      for (const id of [l.imovelId, ...(base.porId.get(l.imovelId)?.parcelas || [])]) {
        if (!m.has(id)) m.set(id, []); if (!m.get(id).includes(l.producerId)) m.get(id).push(l.producerId)
      }
    }
    return m
  }
  // imóveis que contam no potencial: a parcela SIGEF sai quando o CAR dela também está vinculado (senão conta a parte dela)
  const contaveis = ids => { const s = new Set(ids.filter(id => base.porId.has(id))); return [...s].filter(id => { const r = base.porId.get(id); return !(r.dup && s.has(r.lk)) }) }

  function buscarMatricula(numero, municipio) {
    const b = carregar(), cod = codigoDe(b, municipio), nums = normMats(numero)
    const vistos = new Set(), out = []
    for (const n of nums) for (const r of b.porMat.get(n) || []) if ((!cod || r.mun === cod) && !vistos.has(r.id)) { vistos.add(r.id); out.push(r) }
    return { numeros: nums, itens: out.sort((x, y) => (x.dup - y.dup) || (x.f === 'CAR' ? -1 : 1) - (y.f === 'CAR' ? -1 : 1) || y.a - x.a) }
  }
  // Busca pelo nome em toda a base. O município (do cadastro ou escolhido) só ordena: o produtor pode ter terra no
  // vizinho. Com `estrito`, filtra. Relação com o registro:
  //   nome      todas as palavras, iguais         parecido  todas, alguma com grafia parecida
  //   parcial   o primeiro nome e parte do resto  sobrenome sem o primeiro nome (parente, ou a área da família);
  //   só o último sobrenome casando (igual) entra quando ele é raro na base (até SOBRENOME_RARO registros): o do
  //   meio ("de Souza") e os comuns ("Machado") trazem gente de outras famílias. Uma palavra só ("Família Seibt"
  //   vira "seibt") é tratada como sobrenome quando é comum, para entrar no limite.
  function buscarNome(texto, municipio, minimo = 0.66, { estrito = false, fazenda = ehFazenda(texto) } = {}) {
    const b = carregar(), cod = codigoDe(b, municipio), q = tokensNome(texto)
    if (!q.length) return { tokens: q, itens: [], municipio: cod }
    const ultimo = q[q.length - 1], ultimoRaro = (b.freq.get(ultimo) || 0) <= SOBRENOME_RARO
    const achados = []
    // candidatos: só os registros com alguma palavra que casa com uma palavra buscada (mesma inicial, então dá para
    // filtrar o vocabulário antes de comparar); evita percorrer a base inteira a cada busca
    const candidatos = new Set()
    for (const w of q) {
      for (const [x, lista] of b.porToken) if (x[0] === w[0] && casarPalavra(w, x)) for (const r of lista) candidatos.add(r)
      if (w.length >= 4) for (const x of b.porSom?.get(somNome(w)) || []) if (x.length >= 4) for (const r of b.porToken.get(x)) candidatos.add(r)
    }
    for (const r of candidatos) {
      if (estrito && cod && r.mun !== cod) continue
      if (!r.tok.length) continue
      const c = compararNome(q, r.tok)
      // pelo menos uma palavra igual: só grafia parecida ("Backes" ≈ "Backer") costuma ser outra família
      if (!c.s || !c.casou.some(v => v === 1)) continue
      const n = c.casou.filter(Boolean).length, primeiro = c.casou[0] > 0
      let relacao = null
      if (n === q.length) relacao = q.length === 1 && !ultimoRaro && !fazenda ? 'sobrenome' : c.aproximado ? 'parecido' : 'nome'
      else if (c.s >= minimo && n >= 2) relacao = primeiro ? 'parcial' : 'sobrenome'
      else if (q.length >= 2 && !primeiro && ultimoRaro && r.tok.includes(ultimo)) relacao = 'sobrenome'
      if (relacao) achados.push({ r, s: c.s, relacao, noMunicipio: !cod || r.mun === cod })
    }
    // parcela SIGEF cujo CAR também apareceu: mostra só o CAR (a parcela vai junto)
    const ids = new Set(achados.map(a => a.r.id))
    const itens = achados.filter(a => !(a.r.dup && ids.has(a.r.lk)))
      .sort((x, y) => ORDEM_REL[x.relacao] - ORDEM_REL[y.relacao] || (y.noMunicipio - x.noMunicipio) || y.s - x.s || (y.r.lav || y.r.a) - (x.r.lav || x.r.a))
    // sobrenome comum ("Machado", "Batista") pode trazer centenas: fica com os primeiros
    let nSob = 0
    const limitados = itens.filter(a => a.relacao !== 'sobrenome' || ++nSob <= 80)
    return { tokens: q, itens: limitados.slice(0, 300), municipio: cod, sobrenomeCortado: nSob > 80 ? nSob : 0 }
  }

  // Imóveis no ponto (o que contém o ponto) e perto dele (até `raioKm`, pelo ponto interno), para o ponto do cadastro.
  function buscarPonto(lng, lat, raioKm = 1.5) {
    const b = carregar()
    const dLat = raioKm / 111, dLng = raioKm / (111 * Math.cos(lat * Math.PI / 180))
    const { itens } = naJanela([lng - dLng, lat - dLat, lng + dLng, lat + dLat], 5000)
    const km = r => { const dx = (r.c[0] - lng) * 111 * Math.cos(lat * Math.PI / 180), dy = (r.c[1] - lat) * 111; return Math.hypot(dx, dy) }
    const dentro = [], perto = []
    for (const r of itens) {
      const contem = r.b[0] <= lng && lng <= r.b[2] && r.b[1] <= lat && lat <= r.b[3] && contemPonto(JSON.parse(b.geom.get(r.id)), [lng, lat])
      if (contem) dentro.push({ r, km: 0 })
      else { const d = km(r); if (d <= raioKm) perto.push({ r, km: d }) }
    }
    const idsDentro = new Set(dentro.map(x => x.r.id))
    return {
      dentro: dentro.sort((x, y) => (x.r.dup - y.r.dup) || y.r.a - x.r.a),
      perto: perto.filter(x => !(x.r.dup && idsDentro.has(x.r.lk))).sort((x, y) => x.km - y.km).slice(0, 15)
    }
  }

  // --- busca por nome em tudo que deixa rastro ---------------------------------------------------------------------
  const rastros = createRastros({ dataDir, tokensNome, compararNome, casarPalavra, somNome })
  const FONTES_PROSP = { conab: 'armazém (CONAB)', cnpj: 'empresa ou sócio (CNPJ)', outorga: 'outorga de água (ANA)' }
  // Junta as pistas de um nome (de fazenda, sobrenome ou nome) e devolve os imóveis com o motivo de cada um:
  //   SIGEF           o nome está no registro da parcela
  //   Censo 2022      um estabelecimento rural com o nome cai dentro do imóvel (IBGE, CNEFE)
  //   OpenStreetMap   uma fazenda com o nome cai dentro do imóvel
  //   Produtores da base  pessoa ou empresa com o nome ligada ao imóvel por armazém, CNPJ ou outorga
  //   Matrícula lida  o nome é de um proprietário numa matrícula lida no Geomap
  // Rastros que não caem em imóvel (e estradas/localidades com o nome) voltam como pontos. O município só ordena.
  async function buscarTudo(texto, municipio, { minimo = 0.66, estrito = false } = {}) {
    const b = carregar(), base = buscarNome(texto, municipio, minimo, { estrito }), cod = base.municipio, codOk = cod && cod !== '__nenhum__' ? cod : ''
    const q = base.tokens, porImovel = new Map(), pontos = []
    if (!q.length) return { ...base, itens: [], pontos }
    const pegar = (r, relacao, s, motivo) => {
      if (!r || (estrito && codOk && r.mun !== codOk)) return
      let x = porImovel.get(r.id)
      if (!x) porImovel.set(r.id, (x = { r, relacao, s, noMunicipio: !codOk || r.mun === codOk, motivos: [] }))
      else if (ORDEM_REL[relacao] < ORDEM_REL[x.relacao] || (relacao === x.relacao && s > x.s)) Object.assign(x, { relacao, s })
      if (motivo && x.motivos.length < 6 && !x.motivos.some(m => m.fonte === motivo.fonte && m.texto === motivo.texto)) x.motivos.push(motivo)
    }
    const ponto = (p) => { if (pontos.length < 80 && !(estrito && codOk && p.codigoIbge !== codOk)) pontos.push({ ...p, municipio: b.cab.municipios[p.codigoIbge] || '' }) }
    // 1) nome no registro do imóvel
    for (const a of base.itens) pegar(a.r, a.relacao, a.s, { fonte: a.r.f === 'CAR' ? 'CAR' : 'SIGEF', texto: `nome da ${a.r.f === 'CAR' ? 'área' : 'parcela'}: “${a.r.nome}”` })
    // 2) Censo 2022 e OpenStreetMap (ponto dentro do imóvel); estradas e localidades viram pontos
    for (const t of rastros.buscar(texto, { cod: codOk, fazenda: ehFazenda(texto) }).itens) {
      const motivo = { fonte: t.fonte, texto: `“${t.nome}”${t.detalhe ? ` · ${t.detalhe}` : ''}` }
      const rs = t.tipo === 'v' || t.tipo === 'l' ? [] : t.imoveis.map(id => b.porId.get(id)).filter(Boolean)
      if (rs.length) for (const r of rs) pegar(r, t.relacao, t.s, motivo)
      else ponto({ tipo: t.tipo, fonte: t.fonte, nome: t.nome, detalhe: t.detalhe, codigoIbge: t.mun, ponto: t.ponto, relacao: t.relacao, imoveisPerto: t.imoveis.length })
    }
    // 3) produtores da base com fonte além do SIGEF (armazém, CNPJ, outorga): as áreas ligadas a eles
    const pros = prospectos(); pros.tok ||= pros.lista.map(p => tokensNome(p.nome))
    pros.lista.forEach((p, k) => {
      const extra = Object.entries(FONTES_PROSP).filter(([f]) => p.fontes[f] > 0).map(([, rot]) => rot); if (!extra.length) return
      const c = compararNome(q, pros.tok[k]); if (!c.s || !c.casou.some(v => v === 1)) return
      const n = c.casou.filter(Boolean).length, relacao = n === q.length ? (q.length === 1 ? 'sobrenome' : c.aproximado ? 'parecido' : 'nome') : (c.s >= minimo && n >= 2 && c.casou[0] > 0 ? 'parcial' : null)
      if (!relacao) return
      const motivo = { fonte: 'Produtores da base', texto: `${p.nome} · ${extra.join(', ')}` }
      if (p.areas.length) for (const id of p.areas.slice(0, 8)) pegar(b.porId.get(id), relacao, c.s, motivo)
      else if (p.ponto) ponto({ tipo: 'p', fonte: 'Produtores da base', nome: p.nome, detalhe: extra.join(', '), codigoIbge: p.mun, ponto: p.ponto, relacao, produtorBase: p.id })
    })
    // 4) proprietários de matrículas lidas no Geomap
    for (const m of await store.all('matriculas').catch(() => [])) {
      if (m.status !== 'pronto') continue
      for (const dono of m.laudo?.proprietarios || []) {
        const c = compararNome(q, tokensNome(dono.nome)); if (!c.s || c.casou.filter(Boolean).length < q.length || !c.casou.some(v => v === 1)) continue
        const motivo = { fonte: 'Matrícula lida', texto: `proprietário ${dono.nome}${m.laudo?.imovel?.matricula ? ` · matrícula ${m.laudo.imovel.matricula}` : ''}` }
        for (const id of new Set([m.imovelId, ...(m.imoveis || []).map(x => x.id)].filter(Boolean))) pegar(b.porId.get(id), c.aproximado ? 'parecido' : 'nome', c.s, motivo)
      }
    }
    // a parcela SIGEF cujo CAR também veio fica junto do CAR (os motivos dela passam para ele)
    for (const x of porImovel.values()) { const car = x.r.dup && porImovel.get(x.r.lk); if (car) { for (const mo of x.motivos) if (car.motivos.length < 6 && !car.motivos.some(m => m.fonte === mo.fonte && m.texto === mo.texto)) car.motivos.push(mo); x.fora = true } }
    const fontesDe = x => new Set(x.motivos.map(m => m.fonte)).size
    const itens = [...porImovel.values()].filter(x => !x.fora)
      .sort((x, y) => ORDEM_REL[x.relacao] - ORDEM_REL[y.relacao] || fontesDe(y) - fontesDe(x) || (y.noMunicipio - x.noMunicipio) || y.s - x.s || (y.r.lav || y.r.a) - (x.r.lav || x.r.a))
    let nSob = 0
    const limitados = itens.filter(a => a.relacao !== 'sobrenome' || ++nSob <= 80)
    return { tokens: q, itens: limitados.slice(0, 300), pontos, municipio: cod, sobrenomeCortado: nSob > 80 ? nSob : 0 }
  }

  // Sugestões de áreas para um produtor do VAL: pelo nome (região toda, o município dele primeiro) e pelo ponto do
  // cadastro (quando o ponto foi marcado no mapa). Nunca vincula sozinho: o ponto pode estar na sede, num silo ou
  // na área de outro dono, e o nome pode ser de parente.
  async function sugestoes(producer, jaVinculados = new Set()) {
    const fora = x => !jaVinculados.has(x.r.id)
    const nome = (await buscarTudo(producer.name, producer.municipality)).itens.filter(fora)
    const lat = producer.lat === null || producer.lat === '' ? NaN : Number(producer.lat), lng = producer.lng === null || producer.lng === '' ? NaN : Number(producer.lng)
    // ponto aproximado (centro do município) não diz nada sobre a terra
    const temPonto = Number.isFinite(lat) && Number.isFinite(lng) && producer.locationPrecision !== 'municipality'
    const ponto = temPonto ? buscarPonto(lng, lat) : { dentro: [], perto: [] }
    const nomeFortes = nome.filter(x => x.relacao === 'nome' || x.relacao === 'parecido')
    // a melhor pista: nome completo ou parecido; senão o CAR em que o ponto cai (se não for só a sede); senão sobrenome raro
    const carNoPonto = ponto.dentro.find(x => !x.r.dup && fora(x) && (x.r.a || 0) >= 10)
    const melhor = nomeFortes[0] ? { ...nomeFortes[0], motivo: 'nome' } : carNoPonto ? { ...carNoPonto, motivo: 'ponto' } : nome[0] ? { ...nome[0], motivo: 'nome' } : null
    return { nome: nome.slice(0, 40), dentro: ponto.dentro.filter(fora), perto: ponto.perto.filter(fora), temPonto, melhor }
  }
  function naJanela(bbox, limite = 3000) {
    const b = carregar()
    const [w, s, e, n] = bbox
    const vistos = new Set(), out = []
    for (let x = Math.floor(w / CELULA); x <= Math.floor(e / CELULA); x++)
      for (let y = Math.floor(s / CELULA); y <= Math.floor(n / CELULA); y++)
        for (const r of b.grade.get(`${x}|${y}`) || []) {
          if (vistos.has(r.id)) continue; vistos.add(r.id)
          if (r.b[2] < w || r.b[0] > e || r.b[3] < s || r.b[1] > n) continue
          out.push(r)
        }
    out.sort((x, y) => (x.dup - y.dup) || y.a - x.a)
    return { total: out.length, itens: out.slice(0, limite) }
  }
  async function potencialProdutor(producerId) {
    carregar()
    const links = (await vinculos()).filter(l => l.producerId === producerId)
    const ids = contaveis(links.map(l => l.imovelId))
    const soma = { lavouraHa: 0, areaHa: 0, anoBom: 0, media: 0, soja: 0, milho: 0, trigo: 0 }
    for (const id of ids) {
      const r = base.porId.get(id)
      soma.areaHa += r.a || 0; soma.lavouraHa += r.lav; soma.anoBom += r.pot.bom; soma.media += r.pot.med
      soma.soja += r.pot.soja; soma.milho += r.pot.milho; soma.trigo += r.pot.trigo
    }
    for (const k of Object.keys(soma)) soma[k] = k.endsWith('Ha') ? Math.round(soma[k] * 100) / 100 : arred(soma[k])
    const vinc = await mapaVinculos()
    // porte pela soma dos módulos fiscais das áreas; triagem socioambiental pelo pior imóvel
    const modulos = ids.reduce((s, id) => s + modulosDe(base.porId.get(id)), 0)
    const motivos = ids.flatMap(id => { const r = base.porId.get(id); return (r.risco?.motivos || []).map(m => ({ ...m, imovelId: id, imovel: r.nome || r.car || r.parcela || id })) })
      .sort((a, b) => NIVEIS[b.nivel] - NIVEIS[a.nivel])
    const socioambiental = { nivel: piorNivel(ids.map(id => base.porId.get(id).risco?.nivel || 'ok')), motivos, imoveisAnalisados: ids.length, camadas: base.cab.camadas || null }
    return { producerId, vinculos: links.map(l => ({ ...l, imovel: base.porId.has(l.imovelId) ? resumo(base.porId.get(l.imovelId), vinc) : null })), imoveisContados: ids.length, potencial: soma, porte: porte(modulos), socioambiental }
  }

  // Panorama do estado: por município, contagens, área do CAR, lavoura estimada, alertas e potencial do IBGE.
  // Uma passada pela base, guardada junto com ela (os vínculos entram por requisição, porque mudam).
  function panorama() {
    const b = carregar()
    if (b.panorama) return b.panorama
    const m = new Map(Object.entries(b.cab.municipios).map(([cod, nome]) => [cod, { codigoIbge: cod, municipio: nome, car: 0, sigef: 0, areaCarHa: 0, lavouraHa: 0, criticos: 0, atencao: 0 }]))
    for (const r of b.imoveis) {
      const x = m.get(r.mun); if (!x) continue
      if (r.f !== 'CAR') { x.sigef++; continue }
      if (r.gem) continue   // CAR repetido: a terra já está no principal
      x.car++; x.areaCarHa += r.a || 0; x.lavouraHa += r.lav || 0
      if (r.risco?.nivel === 'critico') x.criticos++
      else if (r.risco?.nivel === 'atencao') x.atencao++
    }
    for (const x of m.values()) {
      const mm = b.mercado[x.municipio]
      Object.assign(x, { areaCarHa: Math.round(x.areaCarHa), lavouraHa: Math.round(x.lavouraHa), lavouraVeraoHa: mm ? Math.round(mm.verao) : 0, potencialAnoBomT: mm ? arred(mm.potBom) : 0, potencialMediaT: mm ? arred(mm.potMed) : 0, moduloFiscalHa: b.moduloHa[x.codigoIbge] || null })
    }
    return (b.panorama = [...m.values()])
  }

  // Ficha do município, parte local (sem rede): território em hectares, porte, situação do CAR e o quadro
  // socioambiental somado dos imóveis (embargos, terras indígenas, unidades de conservação, supressão por ano).
  // Áreas socioambientais são as que caem DENTRO de imóveis do CAR: cadastros sobrepostos podem contar duas vezes.
  function fichaMunicipio(cod) {
    const b = carregar(), nome = b.cab.municipios[cod]
    if (!nome) return null
    b.fichas ||= new Map()
    if (b.fichas.has(cod)) return b.fichas.get(cod)
    const r1 = v => Math.round(v * 10) / 10
    const t = { car: 0, carHa: 0, consolidadaHa: 0, lavouraHa: 0, sigef: 0, sigefHa: 0, assentamentos: 0 }
    const situacao = new Map(), portes = {}, em = new Map(), ti = new Map(), uc = new Map(), desm = new Map()
    const comAlgo = { embargo: 0, ti: 0, uc: 0, supressao: 0, critico: 0, atencao: 0 }
    for (const r of b.imoveis) {
      if (r.mun !== cod) continue
      if (r.f !== 'CAR') { t.sigef++; t.sigefHa += r.a || 0; continue }
      if (r.gem) { t.carRepetidos = (t.carRepetidos || 0) + 1; continue }   // mesmo polígono de outro CAR: não soma
      t.car++; t.carHa += r.a || 0; t.consolidadaHa += r.ac || 0; t.lavouraHa += r.lav || 0
      if (r.tp === 'AST') t.assentamentos++
      situacao.set(r.st || 'Sem informação', (situacao.get(r.st || 'Sem informação') || 0) + 1)
      const c = porte(modulosDe(r))?.classe || 'sem'
      portes[c] ||= { imoveis: 0, areaHa: 0 }; portes[c].imoveis++; portes[c].areaHa += r.a || 0
      if (r.risco?.nivel === 'critico') comAlgo.critico++; else if (r.risco?.nivel === 'atencao') comAlgo.atencao++
      const sa = r.sa; if (!sa) continue
      if (sa.em) comAlgo.embargo++
      for (const [orgao, numero, data, ha, st, des] of sa.em || []) {
        const k = `${orgao}|${numero}`, x = em.get(k) || { orgao, numero, data, situacao: st || '', desembargado: /^(s|sim|desembargad)/i.test(String(des || '').trim()), haNosImoveis: 0, imoveis: 0 }
        x.haNosImoveis += ha; x.imoveis++; em.set(k, x)
      }
      if (sa.ti) comAlgo.ti++
      for (const [n, ha, fase] of sa.ti || []) { const x = ti.get(n) || { nome: n, fase, ha: 0, imoveis: 0 }; x.ha += ha; x.imoveis++; ti.set(n, x) }
      if (sa.uc) comAlgo.uc++
      for (const [n, ha, grupo, esfera, cat] of sa.uc || []) { const x = uc.get(n) || { nome: n, grupo, esfera, categoria: cat, ha: 0, imoveis: 0 }; x.ha += ha; x.imoveis++; uc.set(n, x) }
      if (sa.d) comAlgo.supressao++
      for (const [ano, ha] of sa.d || []) { const x = desm.get(ano) || { ano, ha: 0, imoveis: 0 }; x.ha += ha; x.imoveis++; desm.set(ano, x) }
    }
    for (const v of Object.values(portes)) v.areaHa = Math.round(v.areaHa)
    const embargos = [...em.values()].map(x => ({ ...x, haNosImoveis: r1(x.haNosImoveis) })).sort((x, y) => x.desembargado - y.desembargado || String(y.data).localeCompare(String(x.data)))
    const supressao = [...desm.values()].map(x => ({ ...x, ha: r1(x.ha) })).sort((x, y) => y.ano - x.ano)
    const somaHa = (lista, f = x => x.ha) => r1(lista.reduce((s, x) => s + f(x), 0))
    const f = {
      codigoIbge: cod, municipio: nome, moduloFiscalHa: b.moduloHa[cod] || null,
      territorio: { imoveisCar: t.car, carRepetidos: t.carRepetidos || 0, areaCarHa: Math.round(t.carHa), areaConsolidadaHa: Math.round(t.consolidadaHa), lavouraEstimadaHa: Math.round(t.lavouraHa),
        parcelasSigef: t.sigef, areaSigefHa: Math.round(t.sigefHa), assentamentos: t.assentamentos, lavouraVeraoIbgeHa: Math.round(b.mercado[nome]?.verao || 0) },
      portes,
      situacaoCar: [...situacao].map(([situacao, imoveis]) => ({ situacao, imoveis })).sort((x, y) => y.imoveis - x.imoveis),
      socioambiental: {
        imoveisCritico: comAlgo.critico, imoveisAtencao: comAlgo.atencao,
        embargos: { imoveis: comAlgo.embargo, ativos: embargos.filter(x => !x.desembargado).length, desembargados: embargos.filter(x => x.desembargado).length, haNosImoveis: somaHa(embargos, x => x.haNosImoveis), lista: embargos.slice(0, 30) },
        terrasIndigenas: { imoveis: comAlgo.ti, lista: [...ti.values()].map(x => ({ ...x, ha: r1(x.ha) })).sort((x, y) => y.ha - x.ha) },
        unidadesConservacao: { imoveis: comAlgo.uc, lista: [...uc.values()].map(x => ({ ...x, ha: r1(x.ha) })).sort((x, y) => y.ha - x.ha) },
        supressao: { imoveis: comAlgo.supressao, depoisDe2020Ha: somaHa(supressao.filter(x => x.ano >= 2021)), de2009a2020Ha: somaHa(supressao.filter(x => x.ano >= 2009 && x.ano <= 2020)), porAno: supressao }
      },
      cobertura: coberturaMun(cod), relevo: relevoMun(cod), solos: solosMun(cod), historico: historicoMun(cod),
      camadas: b.cab.camadas || null
    }
    b.fichas.set(cod, f)
    return f
  }

  // ---------------------------------------------------------------------------------------------
  // Produtores da base (camada de prospecção) e nomes ligados a cada área
  // ---------------------------------------------------------------------------------------------
  function prospectos() {
    const b = carregar()
    if (b.prospectos) return b.prospectos
    const t0 = Date.now(), emp = empresas.carregar()
    // primeiros nomes: os que mais abrem nome de sócio pessoa no CNPJ do agro no RS
    const cont = new Map(), soma = n => { const w = slugNome(n).split(' ')[0]; if (w) cont.set(w, (cont.get(w) || 0) + 1) }
    if (emp) for (const lista of Object.values(emp.socios)) for (const s of lista) if (s[1] === 'F') soma(s[0])
    const primeiros = primeirosNomes([...cont].filter(([, n]) => n >= 3).map(([w]) => w))
    // o armazém de pessoa física da CONAB (sem nome) vai para o produtor da área onde fica
    b.prospectos = montarProspectos({ imoveis: b.imoveis, armazensPF: armazensPF?.pontos || [], outorgasPts: outorgas, localizar: (lng, lat) => buscarPonto(lng, lat, 0.05).dentro.map(x => x.r), empresas: emp?.itens || [], tokens: tokensNome, primeiros })
    b.prospectos.primeiros = primeiros
    console.log(`Produtores da base: ${b.prospectos.lista.length} (${b.prospectos.lista.filter(p => p.ponto).length} com pin) em ${Date.now() - t0} ms`)
    return b.prospectos
  }
  // quem já é do VAL: área vinculada a um produtor, ou o mesmo nome no mesmo município
  async function clientes() {
    const b = carregar(), vinc = await mapaVinculos(), produtores = await store.all('producers')
    const porMun = new Map(), nomes = new Map()
    for (const p of produtores) {
      nomes.set(p.id, p.name)
      const t = tokensNome(p.name); if (t.length < 2) continue
      const cod = codigoDe(b, p.municipality); if (!porMun.has(cod)) porMun.set(cod, []); porMun.get(cod).push({ id: p.id, t })
    }
    const clienteDe = x => {
      for (const id of x.areas) { const v = vinc.get(id); if (v?.length) return { id: v[0], nome: nomes.get(v[0]) || '', por: 'área vinculada' } }
      const t = tokensNome(x.nome)
      for (const p of porMun.get(x.mun) || []) if (compararNome(p.t, t).casou.every(v => v === 1)) return { id: p.id, nome: nomes.get(p.id) || '', por: 'mesmo nome no município' }
      return null
    }
    return { vinc, nomes, clienteDe, produtores }
  }
  function resumoProspecto(p, cliente) {
    return {
      id: p.id, nome: p.nome, tipo: p.tipo, municipio: base.cab.municipios[p.mun] || '', codigoIbge: p.mun, ponto: p.ponto,
      areaHa: p.areaHa, lavouraHa: p.lavouraHa, potencialT: p.potT, armazemT: p.armazemT, areas: p.areas.length, fontes: p.fontes, risco: p.risco,
      empresas: p.empresas.map(e => ({ cnpj: formatarCnpj(e.cnpj), id: e.cnpj, razaoSocial: e.razao, capitalSocial: e.capital, grupo: GRUPOS[e.grupo] || '', socio: e.socio || '' })),
      cliente: cliente || null
    }
  }
  const lerFiltrosProspecto = (b, sp) => {
    const num = k => { const v = Number(sp.get(k)); return Number.isFinite(v) && v > 0 ? v : 0 }
    const bb = String(sp.get('bbox') || '').split(',').map(Number)
    return {
      municipios: String(sp.get('municipio') || '').split(',').map(s => s.trim()).filter(Boolean).map(m => codigoDe(b, m)),
      bbox: bb.length === 4 && bb.every(Number.isFinite) ? bb : null, tipo: ['pessoa', 'empresa'].includes(sp.get('tipo')) ? sp.get('tipo') : '',
      areaMin: num('areaMin'), potMin: num('potMin'), fonte: ['sigef', 'conab', 'cnpj', 'outorga'].includes(sp.get('fonte')) ? sp.get('fonte') : '',
      naoClientes: sp.get('naoClientes') === '1', soClientes: sp.get('soClientes') === '1', semCritico: sp.get('semCritico') === '1', comPonto: sp.get('comPonto') === '1',
      nome: String(sp.get('nome') || '').slice(0, 80), ordenar: String(sp.get('ordenar') || '')
    }
  }
  // distância em km entre [lng, lat] e lat/lng
  const kmEntre = (c, lat, lng) => { const dx = (c[0] - lng) * 111.32 * Math.cos(lat * Math.PI / 180), dy = (c[1] - lat) * 110.57; return Math.hypot(dx, dy) }
  function maisPerto(pontos, c, filtro = () => true) {
    let melhor = null
    for (const p of pontos) { if (!filtro(p)) continue; const d = kmEntre(c, p[0], p[1]); if (!melhor || d < melhor.km) melhor = { km: d, p } }
    return melhor
  }
  // Mais sobre um imóvel: nomes ligados à área em cadastros públicos, valor estimado da terra e armazéns perto
  async function detalheImovel(id, ctx = null) {
    const b = carregar(), r = b.porId.get(id); if (!r) return null
    const { vinc, nomes: nomesVal, clienteDe } = ctx || await clientes()
    const pros = prospectos()
    const rel = [r, ...(r.parcelas || []).map(x => b.porId.get(x)), r.lk ? b.porId.get(r.lk) : null].filter(Boolean)
    const nomes = [], vistos = new Set()
    const add = n => { const k = `${slugNome(n.nome)}|${n.fonte}`; if (n.nome && !vistos.has(k)) { vistos.add(k); nomes.push(n) } }
    for (const id2 of vinc.get(r.id) || []) add({ nome: nomesVal.get(id2) || '', fonte: 'VAL', detalhe: 'produtor do VAL com esta área vinculada', producerId: id2 })
    for (const x of rel) {
      if (x.f !== 'CAR' && x.nome) {
        const n = nomeProdutor(x.nome, pros.primeiros)
        add({ nome: n?.nome || x.nome, fonte: 'SIGEF', detalhe: `${x.id === r.id ? 'nome da parcela' : 'parcela SIGEF ligada a este imóvel'}: “${x.nome}”`, pessoa: Boolean(n), imovelId: x.id })
      }
      for (const em of x.sa?.em || []) {
        const resp = responsaveis?.itens?.[`${em[0]}|${em[1]}`]
        if (resp) add({ nome: resp.nome, fonte: 'IBAMA', detalhe: `responsável pelo embargo ${em[1]}${resp.data ? ` de ${resp.data.split('-').reverse().join('/')}` : ''}${resp.imovel ? ` (imóvel “${resp.imovel}”)` : ''}`, pessoa: resp.pessoa === 'pessoa', cnpj: resp.cnpj ? formatarCnpj(resp.cnpj) : '' })
      }
    }
    // outorgas de água dentro do imóvel (para parcela SIGEF, dentro do CAR que a contém): o responsável é mais um nome
    const carRec = r.f === 'CAR' ? r : (r.lk ? b.porId.get(r.lk) : null) || r
    const outs = outorgasNoImovel(carRec)
    for (const o of outs) if (o[10]) add({ nome: o[10], fonte: 'ANA', detalhe: `responsável pela outorga de água (${(o[3] || 'uso').toLowerCase()}${o[9] && o[9] !== o[10] ? `, “${o[9]}”` : ''}${o[7] ? '' : ', vencida'})`, pessoa: !/\b(ltda|s\.?\/?a|eireli|cooperativa|associa|prefeitura|companhia|cia|industria|comercio)\b/i.test(o[10]) })
    const cred = creditoDoCar(carRec.car || r.car)
    // empresas do município com o mesmo nome (razão social ou sócio)
    const comEmpresa = []
    for (const n of nomes.filter(n => n.fonte !== 'VAL').slice(0, 6)) for (const e of empresas.comNome(n.nome, r.mun, 3)) if (!comEmpresa.some(x => x.id === e.id)) comEmpresa.push({ ...e, porNome: n.nome })
    const lead = pros.porArea.get(r.id) || rel.map(x => pros.porArea.get(x.id)).find(Boolean) || null
    const vtn = estruturaDe(r.mun)?.vtn
    const valorTerra = vtn?.lavouraBoa ? { reais: Math.round((r.lav || 0) * vtn.lavouraBoa + Math.max(0, (r.a || 0) - (r.lav || 0)) * (vtn.silviculturaOuPastagemNatural || vtn.preservacao || 0)), ano: vtn.ano, lavouraBoaHa: vtn.lavouraBoa, campoHa: vtn.silviculturaOuPastagemNatural || null, informadoPor: vtn.informadoPor } : null
    const [lng, lat] = r.c
    const armEmp = maisPerto(armazensEmp, r.c), armCoop = maisPerto(armazensEmp, r.c, p => p[4] === 'coop')
    const arm = m => m && { km: Math.round(m.km * 10) / 10, nome: m.p[5] || '', capacidadeT: m.p[2], dono: m.p[4] || 'produtor', ponto: [m.p[1], m.p[0]] }
    return {
      id: r.id, nomes, empresas: comEmpresa.slice(0, 6), produtorDaBase: lead ? resumoProspecto(lead, clienteDe(lead)) : null,
      valorTerra, armazemMaisPerto: arm(armEmp), cooperativaMaisPerto: arm(armCoop),
      credito: cred, outorgas: outs.slice(0, 12).map(outorgaObj), carDoCredito: carRec.car || r.car || '', cobertura: coberturaDe(haIm(r)), relevo: relevoDe(r), solos: solosDe(r), historico: historicoDe(r),
      fontes: { embargos: responsaveis?.fonte || null, empresas: empresas.info()?.fonte || null, terra: pre.estrutura?.fontes?.vtn || null, credito: cred?.fonte || null, outorgas: outorgasArq?.fonte || null, cobertura: mapbiomasBase()?.fonte || null, relevo: relevoBase()?.fonte || null, solos: solosBase()?.fonte || null, historico: historicoBase()?.fonte || null },
      aviso: 'O CAR não publica o nome do dono. Os nomes aqui são pistas de cadastros públicos ligados à área: confirme com o produtor ou a matrícula.',
      lat, lng
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Arquivos prontos de um imóvel (Google Earth, GIS, GPS) com uso do solo e memorial descritivo
  // ---------------------------------------------------------------------------------------------
  // Uso do solo pelo PRODES do INPE (Mata Atlântica e Pampa): área convertida até 2000 + desmatamento anual + resíduo =
  // aberta; hidrografia = água; o resto do imóvel = vegetação nativa remanescente. Consulta por janela, guardada.
  const usoCache = new Map()
  const INPE_WFS = 'https://terrabrasilis.dpi.inpe.br/geoserver/ows'
  // uso do solo do MapBiomas dentro de um desenho (imóvel ou matrícula), no formato do memorial; null sem pixels
  function usoMBdoDesenho(geom, areaHa = null) {
    const u = usoMapBiomas(geom, rasterMB, { areaHa }), info = rasterMB.info()
    if (!u) return null
    const tot = u.classes.reduce((s, c) => s + c.areaHa, 0)
    const grupos = Object.entries(resumoCobertura(CLASSES_MB.map(c => u.classes.find(x => x.id === c.id)?.areaHa || 0))?.grupos || {}).filter(([, ha]) => ha > 0)
      .map(([id, ha]) => ({ id, rotulo: GRUPOS_MB[id] || id, areaHa: ha, pct: tot ? Math.round(ha / tot * 1000) / 10 : 0 })).sort((a, b) => b.areaHa - a.areaHa)
    return { ...u, titulo: `MapBiomas ${info.ano}`, fonte: `${info.fonte}; pixels de ${u.celulaM} m recortados pelo perímetro, área ajustada à do imóvel`, grupos, parcial: false }
  }
  // MapBiomas (raster embarcado, 30 m): mata nativa, campo, soja, arroz, outras lavouras, perenes, pastagem,
  // silvicultura, mosaico e água separados. Sem o raster (ou com fonte=inpe), cai no PRODES do INPE.
  async function usoSoloDoImovel(r, fonte = '') {
    if (fonte !== 'inpe' && rasterMB?.disponivel()) {
      const k = `mb|${r.id}`
      if (usoCache.has(k)) return usoCache.get(k)
      const out = usoMBdoDesenho(JSON.parse(base.geom.get(r.id)), r.a || null)
      if (usoCache.size > 300) usoCache.delete(usoCache.keys().next().value)
      usoCache.set(k, out)
      return out
    }
    if (usoCache.has(r.id)) return usoCache.get(r.id)
    const [w, s, e, n] = r.b, m = 0.002, bbox = [w - m, s - m, e + m, n + m].map(v => v.toFixed(5)).join(',')
    const pedir = async camada => {
      const url = `${INPE_WFS}?service=WFS&version=1.1.0&request=GetFeature&typeName=${camada}&outputFormat=application/json&srsName=EPSG:4326&bbox=${bbox},EPSG:4326&maxFeatures=3000`
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(90000) }); if (!res.ok) throw new Error(`INPE HTTP ${res.status}`)
      return (await res.json()).features || []
    }
    const biomas = ['prodes-mata-atlantica-nb', 'prodes-pampa-nb']
    const antro = biomas.flatMap(b => ['accumulated_deforestation_2000', 'yearly_deforestation', 'residual'].map(c => `${b}:${c}`)), aguaC = biomas.map(b => `${b}:hydrography`)
    const resp = await Promise.allSettled([...antro, ...aguaC].map(pedir))
    if (resp.every(x => x.status === 'rejected')) throw domainError(`Uso do solo indisponível agora (INPE): ${resp[0].reason?.message || 'sem resposta'}`, 502)
    const feats = i => (resp[i].status === 'fulfilled' ? resp[i].value : [])
    const fAntro = antro.flatMap((_, i) => feats(i)), fAgua = aguaC.flatMap((_, i) => feats(antro.length + i))
    const ano = Math.max(2000, ...fAntro.map(f => Number(f.properties?.year) || 0))
    const u = usoDoSolo(JSON.parse(base.geom.get(r.id)), { antropizada: fAntro.map(f => f.geometry).filter(Boolean), agua: fAgua.map(f => f.geometry).filter(Boolean) }, { areaHa: r.a || null })
    const out = u ? { ...u, fonte: `INPE, PRODES Mata Atlântica e Pampa (área convertida até ${ano} e hidrografia); vegetação nativa = o resto do imóvel; grade de ${u.celulaM} m`, parcial: resp.some(x => x.status === 'rejected') } : null
    if (usoCache.size > 300) usoCache.delete(usoCache.keys().next().value)
    usoCache.set(r.id, out)
    return out
  }
  // Confrontante de cada lado: o imóvel (CAR ou parcela SIGEF) logo do lado de fora do meio do lado
  function confrontantesDe(r, per) {
    if (per.vertices > 400) return null
    const proprios = new Set([r.id, r.lk, ...(r.parcelas || []), ...(r.rep || [])].filter(Boolean))
    // o vizinho como dado (o texto sai em geo-exportar.js, no estilo do memorial); CAR repetido vira o principal
    const nome = x => { const y = x.gem ? base.porId.get(x.lk) || x : x; return { f: y.f, id: y.id, nome: y.nome || '', car: y.car || '', mat: y.mat || '', mats: y.mats || [] } }
    return per.glebas.map(g => g.lados.map((l, i) => {
      const a = g.vertices[i], b = g.vertices[(i + 1) % g.vertices.length]
      const az = l.az * Math.PI / 180, mlat = (a.lat + b.lat) / 2, mlng = (a.lng + b.lng) / 2
      // lado de fora: à esquerda de quem percorre o perímetro em sentido horário
      const dx = -Math.cos(az) * 5, dy = Math.sin(az) * 5
      const lng = mlng + dx / (111320 * Math.cos(mlat * Math.PI / 180)), lat = mlat + dy / 110540
      const achados = buscarPonto(lng, lat, 0.01).dentro.map(x => x.r).filter(x => !proprios.has(x.id) && !proprios.has(x.lk))
      const x = achados.find(y => y.f === 'SIGEF' && y.nome) || achados.find(y => y.f === 'CAR' && !y.gem) || achados[0]
      return x ? nome(x) : null
    }))
  }
  const FORMATOS = {
    kmz: ['application/vnd.google-earth.kmz', 'kmz'], kml: ['application/vnd.google-earth.kml+xml; charset=utf-8', 'kml'], geojson: ['application/geo+json; charset=utf-8', 'geojson'],
    shp: ['application/zip', 'shp.zip'], gpx: ['application/gpx+xml; charset=utf-8', 'gpx'], csv: ['text/csv; charset=utf-8', 'vertices.csv'], txt: ['text/plain; charset=utf-8', 'memorial.txt'], html: ['text/html; charset=utf-8', 'memorial.html']
  }
  const slugArq = s => slugNome(s).replace(/ /g, '-').slice(0, 60) || 'imovel'
  // onde fica: região do município (pela caixa do limite do IBGE) e a localidade e a estrada com nome mais perto
  async function localDoImovel(r) {
    const out = {}
    try {
      const g = await geometriaMunicipio(r.mun)
      if (g) {
        let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
        for (const p of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) for (const [x, y] of p[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y }
        const dx = (r.c[0] - (w + e) / 2) / ((e - w) / 2 || 1), dy = (r.c[1] - (s + n) / 2) / ((n - s) / 2 || 1)
        out.regiao = Math.hypot(dx, dy) < 0.35 ? 'centro' : direcao(Math.atan2(dx, dy) * 180 / Math.PI)
      }
    } catch { /* sem a malha: fica sem a região */ }
    const loc = rastros.perto(r.c[0], r.c[1], { tipo: 'l', raioKm: 8 })
    if (loc && loc.km >= 0.3) out.localidade = { nome: nomeHumano(loc.nome) || loc.nome, km: loc.km, azimute: loc.azimute }
    const raioImovel = Math.max(1.5, Math.sqrt((r.a || 0) / 100) / 2 + 0.5)   // metade do lado de um quadrado com a área + 500 m
    const est = rastros.perto(r.c[0], r.c[1], { tipo: 'v', raioKm: raioImovel })
    if (est) out.estrada = { nome: nomeHumano(est.nome) || est.nome, km: est.km }
    return out
  }
  async function exportar(id, sp) {
    const b = carregar(), r = b.porId.get(id); if (!r) throw domainError('Imóvel não encontrado.', 404)
    const original = JSON.parse(b.geom.get(r.id))
    // polígono com defeito no registro (bordas que se cruzam, ponta dobrada): sai corrigido, com o aviso no memorial
    const conserto = repararPoligono(original), geom = conserto.geometria || original
    const saida = ['norte', 'sul', 'leste', 'oeste'].includes(sp.get('saida')) ? sp.get('saida') : 'norte'
    const pi = String(sp.get('inicio') || '').split(',').map(Number), inicio = pi.length === 2 && pi.every(Number.isFinite) && Math.abs(pi[0]) <= 90 ? [pi[1], pi[0]] : null
    // SIGEF: cada vértice é um marco do levantamento, fica todo; CAR (desenhado pelo possuidor): tira os alinhados (< 0,5 m)
    const per = perimetro(geom, { saida, inicio, tolerancia: r.f === 'SIGEF' ? 0 : 0.5 }); if (!per?.glebas.length) throw domainError('Perímetro inválido para exportar.', 422)
    const estilo = sp.get('estilo') === 'tecnico' ? 'tecnico' : 'simples'
    let uso = null, usoErro = ''
    if (sp.get('uso') !== '0') { try { uso = await usoSoloDoImovel(r, sp.get('uso') === 'inpe' ? 'inpe' : '') } catch (e) { usoErro = e.message } }
    const conf = sp.get('confrontantes') === '0' ? null : confrontantesDe(r, per)
    const carDe = r.f === 'CAR' ? r.car : (r.lk ? b.porId.get(r.lk)?.car : '')
    const carRel = r.f === 'CAR' ? r : (r.lk ? b.porId.get(r.lk) : null)
    const notas = []
    if (conserto.corrigido) notas.push(`O desenho do registro tinha ${conserto.texto}. Este memorial e os arquivos usam o polígono corrigido automaticamente${conserto.partes > 1 ? `, em ${conserto.partes} partes` : ''}${conserto.removidoHa >= 0.01 ? `; ${conserto.removidoHa.toLocaleString('pt-BR')} ha de laços ou lascas do desenho ficaram de fora` : ''}. Confira com o produtor.`)
    if (r.gem) notas.push(`Este CAR repete o mesmo polígono do CAR ${b.porId.get(r.lk)?.car || r.lk}, cadastrado depois: o antigo costuma ser um cadastro que não foi cancelado.`)
    if (r.rep?.length) notas.push(`O mesmo polígono também está ${r.rep.length === 1 ? 'no CAR' : 'nos CAR'} ${r.rep.map(x => b.porId.get(x)?.car || x).join(', ')}, cadastrado${r.rep.length === 1 ? '' : 's'} antes deste: provável cadastro antigo sem cancelar.`)
    const im = { titulo: r.nome || (r.f === 'CAR' ? `CAR ${r.car}` : `Parcela SIGEF ${r.parcela || r.id}`), nome: r.nome || '', fonte: r.f, municipio: r.municipio, matricula: r.mat || '', matriculas: r.mats || [], cns: r.cns || '', car: carDe || '', parcela: r.parcela || '', codigoIncra: r.incra || '', usoSolo: uso,
      situacaoCar: carRel?.st || '', dataCadastro: carRel?.dc || '', situacaoSigef: r.f === 'SIGEF' ? r.st || '' : '', local: estilo === 'simples' ? await localDoImovel(r) : null, notas }
    const opts = { saida, inicio, confrontantes: conf }
    const texto = estilo === 'tecnico' ? memorialTecnico(im, per, opts) : memorial(im, per, opts)
    return { r, im, per, geom, uso, usoErro, texto, conf, inicio, estilo, opts, conserto, nomeArq: slugArq(im.titulo) }
  }
  async function enviarExportacao(response, id, sp) {
    const formato = FORMATOS[sp.get('formato')] ? sp.get('formato') : sp.get('formato') === 'resumo' ? 'resumo' : 'kmz'
    const x = await exportar(id, sp)
    if (formato === 'resumo') {
      const v0 = x.per.glebas[0].vertices[0]
      return { titulo: x.im.titulo, fonte: x.im.fonte, municipio: x.im.municipio, areaHa: Math.round(x.per.areaHa * 10000) / 10000, perimetroM: Math.round(x.per.perimetroM * 100) / 100, vertices: x.per.vertices, glebas: x.per.glebas.length, fuso: `${x.per.fuso}S`,
        saida: { vertice: v0.nome, lat: v0.lat, lng: v0.lng }, uso: x.uso ? { classes: x.uso.classes.map(({ geom, ...c }) => c), grupos: x.uso.grupos || null, titulo: x.uso.titulo || 'INPE, PRODES', fonte: x.uso.fonte, parcial: x.uso.parcial } : null, usoErro: x.usoErro, confrontantes: Boolean(x.conf), estilo: x.estilo, correcao: x.conserto.corrigido ? { texto: x.conserto.texto, partes: x.conserto.partes, removidoHa: x.conserto.removidoHa } : null, memorial: x.texto.split('\n').slice(0, 14).join('\n') }
    }
    const [tipo, ext] = FORMATOS[formato]
    let corpo
    if (formato === 'kml') corpo = kml(x.im, x.per, x.geom, { uso: x.uso, memorialTxt: x.texto, inicio: x.inicio })
    else if (formato === 'kmz') corpo = zip([{ nome: 'doc.kml', dados: kml(x.im, x.per, x.geom, { uso: x.uso, memorialTxt: x.texto, inicio: x.inicio }) }, { nome: 'memorial-descritivo.txt', dados: x.texto }])
    else if (formato === 'geojson') corpo = geojson(x.im, x.per, x.geom, { uso: x.uso })
    else if (formato === 'shp') corpo = shapefileZip(x.im, x.per, x.geom, { uso: x.uso })
    else if (formato === 'gpx') corpo = gpx(x.im, x.per)
    else if (formato === 'csv') corpo = csvVertices(x.per, x.conf)
    else if (formato === 'txt') corpo = `﻿${x.texto.replace(/\n/g, '\r\n')}`
    else corpo = x.estilo === 'tecnico' ? memorialHtml(x.im, x.per, x.texto, { estilo: 'tecnico' }) : memorialHtml(x.im, x.per, memorialSimples(x.im, x.per, x.opts))
    const nome = `${x.nomeArq}.${ext}`
    response.writeHead(200, { 'Content-Type': tipo, 'Content-Disposition': `${formato === 'html' ? 'inline' : 'attachment'}; filename="${nome}"; filename*=UTF-8''${encodeURIComponent(nome)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    response.end(corpo)
    return null
  }

  // ---------------------------------------------------------------------------------------------
  // Dossiê EUDR: áreas do produtor (vínculos, sem contar duas vezes a parcela SIGEF dentro do CAR vinculado) ou uma
  // lista de áreas; para cada uma, o polígono no formato do TRACES e o parecer pelos requisitos do art. 3º.
  // ---------------------------------------------------------------------------------------------
  async function dossieEudr(sp) {
    const b = carregar()
    const producerId = String(sp.get('producerId') || '').trim()
    const pedidos = String(sp.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean)
    if (pedidos.length > 300) throw domainError('Até 300 áreas por dossiê.', 422)
    let produtor = null, ids = []
    if (producerId) {
      produtor = await store.get('producers', producerId); if (!produtor) throw domainError('Produtor não encontrado.', 404)
      if (!pedidos.length) ids = contaveis((await vinculos()).filter(l => l.producerId === producerId).map(l => l.imovelId))
    }
    if (pedidos.length) { ids = contaveis(pedidos); if (!ids.length) throw domainError('Área não encontrada na base.', 404) }
    if (!ids.length) throw domainError(producerId ? 'O produtor ainda não tem áreas vinculadas: vincule as áreas no mapa para montar o dossiê.' : 'Informe o produtor ou as áreas.', 422)
    const areas = ids.map(id => {
      const r = b.porId.get(id), carRel = r.f === 'CAR' ? r : (r.lk ? b.porId.get(r.lk) : null)
      const g = geometriaEudr(JSON.parse(b.geom.get(id)))
      const p = parecerEudr({ fonte: r.f, situacaoCar: carRel?.st ?? null, temCar: Boolean(carRel), sa: r.sa, historico: historicoDe(r), geometria: g, semCamadas: semTriagem() })
      const titulo = r.nome || (r.f === 'CAR' ? `CAR ${r.car}` : `Parcela SIGEF ${r.parcela || r.id}`)
      const lugar = `${r.nome ? `${r.nome} · ` : ''}${carRel?.car ? `CAR ${carRel.car}` : `SIGEF ${r.parcela || r.id}`} · ${r.municipio}/RS`
      return { id, fonte: r.f, titulo, lugar, car: carRel?.car || '', situacaoCar: carRel?.st || '', parcela: r.parcela || '', matricula: r.mat || '', municipio: r.municipio, codigoIbge: r.mun,
        areaHa: r.a, areaArquivoHa: g.areaHa, vertices: g.vertices, nivel: p.nivel, criterios: p.criterios, ponto: r.c, bbox: r.b, geometria: g.geometria }
    }).sort((x, y) => NIVEIS_EUDR[y.nivel] - NIVEIS_EUDR[x.nivel] || y.areaHa - x.areaHa)
    // o arquivo leva, por padrão, as áreas sem bloqueio; com incluir=todas, todas as que têm polígono
    const todas = sp.get('incluir') === 'todas'
    const noArquivo = areas.filter(a => a.geometria && (todas || a.nivel !== 'bloqueio'))
    const nomeArquivo = sp.get('nome') === '0' ? '' : produtor?.name || ''
    const arquivo = geojsonTraces(noArquivo, { produtor: nomeArquivo })
    const conta = n => areas.filter(a => a.nivel === n).length
    const soma = (lista, f) => Math.round(lista.reduce((s, a) => s + (f(a) || 0), 0) * 100) / 100
    return {
      arquivo, nomeArq: `eudr-${slugArq(produtor?.name || (areas.length === 1 ? areas[0].titulo : `${areas.length} areas`))}-${new Date().toISOString().slice(0, 10)}.geojson`,
      resumo: {
        geradoEm: new Date().toISOString(), referencia: EUDR,
        produtor: produtor ? { id: produtor.id, nome: produtor.name, municipio: produtor.municipality || '', uf: produtor.uf || '' } : null,
        totais: { areas: areas.length, ok: conta('ok'), conferir: conta('conferir'), bloqueio: conta('bloqueio'), areaHa: soma(areas, a => a.areaHa), areaLivreHa: soma(areas.filter(a => a.nivel !== 'bloqueio'), a => a.areaHa) },
        arquivo: { incluir: todas ? 'todas' : 'sem-bloqueio', areas: noArquivo.length, areaHa: soma(noArquivo, a => a.areaArquivoHa), bytes: Buffer.byteLength(arquivo), acimaDoLimite: Buffer.byteLength(arquivo) > EUDR.limiteBytes, comNome: Boolean(nomeArquivo) },
        fontes: { imoveis: b.cab.fontes, base: b.cab.geradoEm, camadas: b.cab.camadas || null, historico: historicoBase()?.fonte || null, embargos: embargosVivo.estado === 'ok' ? { consultadoEm: embargosVivo.consultadoEm, fonte: embargosVivo.fonte } : null },
        areas
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Painel da carteira: cada produtor do VAL numa linha, com as áreas vinculadas (sem contar duas vezes a parcela
  // SIGEF dentro do CAR vinculado), potencial, triagem socioambiental, parecer EUDR por área, alertas do MapBiomas,
  // crédito rural em aberto e as pendências. O parecer EUDR de cada área fica guardado com a base (só depende dela).
  // ---------------------------------------------------------------------------------------------
  function eudrDaArea(r) {
    const b = base
    b.eudrArea ||= new Map()
    if (b.eudrArea.has(r.id)) return b.eudrArea.get(r.id)
    const carRel = r.f === 'CAR' ? r : (r.lk ? b.porId.get(r.lk) : null)
    let g
    try { g = geometriaEudr(JSON.parse(b.geom.get(r.id))) } catch { g = { geometria: null, invalida: 'polígono ilegível', avisos: [] } }
    const p = parecerEudr({ fonte: r.f, situacaoCar: carRel?.st ?? null, temCar: Boolean(carRel), sa: r.sa, historico: historicoDe(r), geometria: g, semCamadas: semTriagem() })
    const motivo = p.nivel === 'ok' ? null : p.criterios.flatMap(c => c.itens).find(i => i.status === p.nivel)
    const x = { nivel: p.nivel, motivo: motivo?.texto || '', carRel }
    b.eudrArea.set(r.id, x)
    return x
  }
  const CAR_PROBLEMA = /cancel|suspens|pendente/i
  const pendenciaMax = x => Math.max(-1, ...x.pendencias.map(p => NIVEIS_PENDENCIA[p.nivel]))
  async function painelCarteira() {
    const b = carregar()
    const [produtores, links] = await Promise.all([store.all('producers'), vinculos()])
    const porProdutor = new Map()
    for (const l of links) { if (!porProdutor.has(l.producerId)) porProdutor.set(l.producerId, []); porProdutor.get(l.producerId).push(l.imovelId) }
    const c = creditoBase(), hoje = hojeIso()
    const itens = produtores.map(p => {
      const ids = contaveis(porProdutor.get(p.id) || []), rs = ids.map(id => b.porId.get(id))
      const soma = f => rs.reduce((s, r) => s + (f(r) || 0), 0)
      const eu = rs.map(r => ({ r, ...eudrDaArea(r) }))
      const contaEu = n => eu.filter(x => x.nivel === n).length
      const piorEu = eu.find(x => x.nivel === 'bloqueio') || eu.find(x => x.nivel === 'conferir')
      const eudr = { areas: rs.length, ok: contaEu('ok'), conferir: contaEu('conferir'), bloqueio: contaEu('bloqueio'), areaLivreHa: Math.round(eu.filter(x => x.nivel !== 'bloqueio').reduce((s, x) => s + (x.r.a || 0), 0) * 100) / 100, motivo: piorEu?.motivo || '' }
      eudr.nivel = nivelEudrProdutor(eudr)
      const nivelSa = piorNivel(rs.map(r => r.risco?.nivel || 'ok'))
      const motivoSa = nivelSa === 'ok' ? '' : rs.flatMap(r => r.risco?.motivos || []).find(m => m.nivel === nivelSa)?.texto || ''
      // crédito em aberto, uma vez por operação (duas parcelas do mesmo CAR, ou dois CARs da mesma operação, não somam duas vezes)
      const cars = new Set(eu.map(x => x.carRel?.car).filter(Boolean).map(normCar))
      const ops = c ? [...new Map([...cars].flatMap(k => (c.porCar[k] || []).filter(o => o[1] >= hoje)).map(o => [o[7], o])).values()] : []
      const credito = ops.length ? { operacoes: ops.length, valor: Math.round(ops.reduce((s, o) => s + (o[5] || 0), 0)), bancos: [...new Set(ops.map(o => c.bancos[o[2]]?.[0] || o[2]))].slice(0, 4), venceAte: ops.map(o => o[1]).sort().pop() } : null
      const x = {
        id: p.id, nome: p.name, municipio: p.municipality || '', uf: p.uf || '', relacionamento: p.relationship || '', consultor: p.consultant || '',
        culturas: p.cultures || [], areaDeclaradaHa: p.areaHa ?? null, volumeDeclaradoT: p.estimatedVolumeT ?? null, unidade: p.volumeUnit || 't',
        areas: rs.length, areaHa: Math.round(soma(r => r.a) * 100) / 100, lavouraHa: Math.round(soma(r => r.lav) * 100) / 100,
        potencial: { anoBom: arred(soma(r => r.pot.bom)), media: arred(soma(r => r.pot.med)) },
        porte: rs.length ? porte(rs.reduce((s, r) => s + modulosDe(r), 0)) : null,
        municipiosAreas: [...new Set(rs.map(r => r.municipio))],
        socioambiental: { nivel: nivelSa, motivo: motivoSa },
        eudr,
        historico: { areasComAlerta: rs.filter(r => comAlertaHist(historicoDe(r))).length },
        carProblema: eu.filter(x => CAR_PROBLEMA.test(x.carRel?.st || '')).length,
        credito,
        pontos: eu.filter(x => x.r.c).map(x => ({ id: x.r.id, ponto: x.r.c, nivel: x.nivel, titulo: x.r.nome || (x.r.f === 'CAR' ? `CAR ${x.r.car}` : `Parcela SIGEF ${x.r.parcela || x.r.id}`), areaHa: x.r.a }))
      }
      x.pendencias = pendenciasProdutor(x)
      return x
    }).sort((x, y) => pendenciaMax(y) - pendenciaMax(x) || (y.potencial.media - x.potencial.media) || String(x.nome).localeCompare(String(y.nome), 'pt-BR'))
    return {
      geradoEm: new Date().toISOString(), referencia: { eudr: { corte: EUDR.corte, aplicacao: EUDR.aplicacao }, coberturaDeclarada: COBERTURA_DECLARADA },
      base: { regiao: b.cab.regiao, geradoEm: b.cab.geradoEm, fontes: b.cab.fontes, camadas: b.cab.camadas || null, historico: historicoBase()?.fonte || null, credito: c ? c.fonte : null, embargos: embargosVivo.estado === 'ok' ? { consultadoEm: embargosVivo.consultadoEm } : null },
      totais: resumirCarteira(itens), itens
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Raio de captação: o que cai num raio a partir de um ponto (um armazém, uma unidade, um ponto do mapa). Grão dos
  // imóveis com o centro no raio (lavoura e potencial calibrados pelo IBGE, sem contar duas vezes a parcela dentro do CAR
  // nem o CAR repetido), a fatia já vinculada a produtores do VAL, a armazenagem da CONAB no raio, faixas de distância,
  // municípios e as maiores áreas ainda sem cliente.
  // ---------------------------------------------------------------------------------------------
  let armazensLista = null
  const armazensTodos = () => {
    if (armazensLista === null) { try { armazensLista = armazensPontos ? JSON.parse(armazensPontos).pontos : [] } catch { armazensLista = [] } }
    return armazensLista
  }
  const ROT_DONO = { coop: 'Cooperativa', priv: 'Empresa', ofic: 'Oficial' }
  const passoFaixa = km => (km <= 15 ? 5 : km <= 40 ? 10 : 20)
  async function raioCaptacao(lng, lat, km) {
    const b = carregar(), vinc = await mapaVinculos()
    const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57, dLng = km / kx, dLat = km / ky
    const dist = (x, y) => Math.hypot((x - lng) * kx, (y - lat) * ky)
    const passo = passoFaixa(km), faixas = []
    for (let a = 0; a < km; a += passo) faixas.push({ deKm: a, ateKm: Math.min(km, a + passo), imoveis: 0, lavouraHa: 0, potencialT: 0, valPotencialT: 0, armazemT: 0, armazens: 0 })
    const faixa = d => faixas[Math.min(faixas.length - 1, Math.floor(d / passo))]
    // imóveis pelo centro, na grade de ~5 km
    const vistos = new Set(), dentro = []
    for (let x = Math.floor((lng - dLng) / CELULA); x <= Math.floor((lng + dLng) / CELULA); x++)
      for (let y = Math.floor((lat - dLat) / CELULA); y <= Math.floor((lat + dLat) / CELULA); y++)
        for (const r of b.grade.get(`${x}|${y}`) || []) {
          if (vistos.has(r.id)) continue; vistos.add(r.id)
          if (r.dup || !r.c) continue   // parcela dentro de CAR e CAR repetido já estão no imóvel principal
          const d = dist(r.c[0], r.c[1]); if (d <= km) dentro.push({ r, d })
        }
    const r1 = v => Math.round(v * 10) / 10
    const t = { car: 0, sigefSemCar: 0, areaHa: 0, lavouraHa: 0, potencial: { anoBom: 0, media: 0, soja: 0, milho: 0, trigo: 0 }, mapeado: { lavouraHa: 0, sojaHa: 0, arrozHa: 0, mataHa: 0, ano: mapbiomas?.ano || null }, portes: {}, alertas: { critico: 0, atencao: 0 } }
    const val = { imoveis: 0, lavouraHa: 0, potencialT: 0, produtores: new Map() }, porMun = new Map()
    for (const { r, d } of dentro) {
      if (r.f === 'CAR') t.car++; else t.sigefSemCar++
      t.areaHa += r.a || 0; t.lavouraHa += r.lav || 0
      for (const k of Object.keys(t.potencial)) t.potencial[k] += (k === 'anoBom' ? r.pot.bom : k === 'media' ? r.pot.med : r.pot[k]) || 0
      const v = haIm(r)
      if (v) { t.mapeado.lavouraHa += lavouraMB(v); t.mapeado.sojaHa += v[IDX_MB.soja] || 0; t.mapeado.arrozHa += v[IDX_MB.arroz] || 0; t.mapeado.mataHa += mataMB(v) }
      const pc = porte(modulosDe(r))?.classe || 'sem'; t.portes[pc] = (t.portes[pc] || 0) + 1
      if (r.risco?.nivel === 'critico') t.alertas.critico++; else if (r.risco?.nivel === 'atencao') t.alertas.atencao++
      const f = faixa(d); f.imoveis++; f.lavouraHa += r.lav || 0; f.potencialT += r.pot.med || 0
      const ps = vinc.get(r.id)
      const m = porMun.get(r.mun) || { codigoIbge: r.mun, municipio: r.municipio, imoveis: 0, potencialT: 0, valPotencialT: 0 }
      m.imoveis++; m.potencialT += r.pot.med || 0
      if (ps?.length) {
        val.imoveis++; val.lavouraHa += r.lav || 0; val.potencialT += r.pot.med || 0; f.valPotencialT += r.pot.med || 0; m.valPotencialT += r.pot.med || 0
        for (const p of ps) { const x = val.produtores.get(p) || { id: p, potencialT: 0, areas: 0, km: d }; x.potencialT += r.pot.med || 0; x.areas++; x.km = Math.min(x.km, d); val.produtores.set(p, x) }
      }
      porMun.set(r.mun, m)
    }
    // armazéns da CONAB no raio (unidades de pessoa física não vêm com ponto: ficam só nos totais do município)
    const arm = { unidades: 0, capacidadeT: 0, granelT: 0, porDono: { coop: 0, priv: 0, ofic: 0 } }, porEmpresa = new Map()
    for (const [la, ln, cap, esp, dono, nome] of armazensTodos()) {
      const d = dist(ln, la); if (d > km) continue
      arm.unidades++; arm.capacidadeT += cap; if (esp === 'g') arm.granelT += cap; arm.porDono[dono] = (arm.porDono[dono] || 0) + cap
      const f = faixa(d); f.armazemT += cap; f.armazens++
      const k = slugNome(nome), e = porEmpresa.get(k) || { nome: nomeHumano(nome) || nome, dono: ROT_DONO[dono] || 'Empresa', unidades: 0, capacidadeT: 0, km: d, ponto: [ln, la] }
      e.unidades++; e.capacidadeT += cap; if (d < e.km) { e.km = d; e.ponto = [ln, la] }
      porEmpresa.set(k, e)
    }
    // produtores do VAL com pino no raio (mesmo sem área vinculada)
    const produtores = await store.all('producers'), nomes = new Map(produtores.map(p => [p.id, p.name]))
    const comPino = produtores.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng) && dist(p.lng, p.lat) <= km)
    const semCliente = dentro.filter(x => !vinc.get(x.r.id)?.length).sort((a, c) => (c.r.pot.med || 0) - (a.r.pot.med || 0))
    const pot = t.potencial.media
    // produtores com pino no raio: os da base (nome de área SIGEF, armazém, CNPJ, outorga) e os clientes do VAL
    const prod = await produtoresNoRaio({ centros: [{ nome: 'centro', ponto: [lng, lat] }], km, limite: 40 })
    const arred1 = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v) : v]))
    return {
      centro: { lat, lng }, km, passoKm: passo, geradoEm: new Date().toISOString(),
      base: { regiao: b.cab.regiao, geradoEm: b.cab.geradoEm, fontes: b.cab.fontes, armazens: armazensPontos ? JSON.parse(armazensPontos).fonte : null },
      imoveis: { car: t.car, sigefSemCar: t.sigefSemCar, areaHa: Math.round(t.areaHa), lavouraHa: Math.round(t.lavouraHa), portes: t.portes, alertas: t.alertas },
      potencialT: arred1(t.potencial), mapeado: { ...arred1(t.mapeado), ano: t.mapeado.ano },
      val: { imoveis: val.imoveis, lavouraHa: Math.round(val.lavouraHa), potencialT: Math.round(val.potencialT), fatiaPct: pot > 0 ? r1(val.potencialT / pot * 100) : 0, produtoresComArea: val.produtores.size, produtoresComPino: comPino.length,
        produtores: [...val.produtores.values()].sort((a, c) => c.potencialT - a.potencialT).slice(0, 30).map(x => ({ ...x, nome: nomes.get(x.id) || x.id, potencialT: Math.round(x.potencialT), km: r1(x.km) })) },
      armazens: { ...arred1(arm), porDono: arred1(arm.porDono), coberturaPct: pot > 0 ? Math.round(arm.capacidadeT / pot * 100) : null,
        empresas: [...porEmpresa.values()].sort((a, c) => c.capacidadeT - a.capacidadeT).slice(0, 15).map(e => ({ ...e, capacidadeT: Math.round(e.capacidadeT), km: r1(e.km) })) },
      faixas: faixas.map(arred1),
      produtores: { total: prod.total, potencialT: prod.potencialT, naoClientes: prod.naoClientes, potencialNaoClientesT: prod.potencialNaoClientesT,
        itens: prod.itens.map(x => ({ id: x.id, nome: x.nome, tipo: x.tipo, municipio: x.municipio, km: x.km, rumo: x.rumo, areaHa: x.areaHa, potencialT: x.potencialT, cliente: x.cliente?.nome || null, ponto: x.ponto, fontes: x.fontes })),
        clientesVal: prod.clientesVal.slice(0, 60).map(({ centro, ...x }) => x) },
      municipios: [...porMun.values()].sort((a, c) => c.potencialT - a.potencialT).slice(0, 20).map(m => ({ ...m, potencialT: Math.round(m.potencialT), valPotencialT: Math.round(m.valPotencialT) })),
      oportunidades: { total: semCliente.length, potencialT: Math.round(semCliente.reduce((s, x) => s + (x.r.pot.med || 0), 0)),
        itens: semCliente.slice(0, 30).map(({ r, d }) => ({ id: r.id, fonte: r.f, nome: r.nome || '', municipio: r.municipio, areaHa: r1(r.a || 0), lavouraHa: r1(r.lav || 0), potencialT: Math.round(r.pot.bom || 0), km: r1(d), porte: porte(modulosDe(r))?.rotulo || '', risco: r.risco?.nivel || 'ok', car: r.car || '', ponto: r.c })) }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Lugares de referência e produtores num raio. Centro: unidade cadastrada no Geomap (do VAL ou de concorrente),
  // armazém da CONAB pelo nome do armazenador (todas as unidades da empresa), município, imóvel ou ponto.
  // ---------------------------------------------------------------------------------------------
  const TIPOS_UNIDADE = { val: 'Unidade do VAL', concorrente: 'Concorrente' }
  // marcas das cooperativas cuja razão social na CONAB é outra (o nome da marca não aparece no armazém)
  const MARCAS_ARMAZEM = [
    [/^coopatrigo$/, /triticola regional sao luizense/], [/^cotricampo$/, /triticola mista campo novo/], [/^cotrisoja$/, /triticola taperense/],
    [/^cotrirosa$/, /triticola santa rosa/], [/^cotriba$/, /agricola mista general osorio/],
    [/^coopermil$/, /mista sao luiz/], [/^(?:c ?vale|cvale)$/, /^c vale\b/], [/^(?:tres|3) ?tentos$/, /^tres tentos\b/]
  ]
  const GENERICO_ARMAZEM = /^(coop|cooper|cooperativa|agro|agricola|armazem|armazens|silo|silos|cereais|graos|comercio)/
  const NUM_EXTENSO = { 1: 'um', 2: 'dois', 3: 'tres', 4: 'quatro', 5: 'cinco', 6: 'seis', 7: 'sete', 8: 'oito', 9: 'nove', 10: 'dez' }
  const nomeDeBusca = s => slugNome(s).replace(/\b(\d{1,2})\b/g, (m, d) => NUM_EXTENSO[d] || m)
  // palavras que dizem o que é o lugar, não qual é ("unidade da Cotrijal em Não-Me-Toque")
  const PALAVRAS_LUGAR_REF = new Set(['unidade', 'unidades', 'armazem', 'armazens', 'silo', 'silos', 'filial', 'filiais', 'matriz', 'deposito', 'concorrente', 'concorrentes', 'recebimento', 'posto', 'loja', 'planta', 'nossa', 'nosso'])
  const tokensLugar = s => tokensNome(s).filter(t => !PALAVRAS_LUGAR_REF.has(t))
  let armTok = null
  const armazensComNome = () => (armTok ||= armazensTodos().map((a, i) => ({ i, a, t: tokensNome(a[5]), chave: slugNome(a[5]), nome: nomeHumano(a[5]) || a[5] })))
  const lugarDeArmazem = x => ({ id: `a:${x.i}`, tipo: 'armazem', rotulo: `Armazém · ${ROT_DONO[x.a[4]] || 'Empresa'}`, nome: x.nome, empresa: x.chave, municipio: base.cab.municipios[x.a[6]] || '', ponto: [x.a[1], x.a[0]], capacidadeT: x.a[2], especie: x.a[3] === 'g' ? 'granel' : x.a[3] === 'c' ? 'convencional' : '' })
  const lugarDeUnidade = u => ({ id: `u:${u.id}`, tipo: u.tipo, rotulo: TIPOS_UNIDADE[u.tipo] || 'Unidade', nome: u.nome, municipio: u.municipio || '', ponto: [u.lng, u.lat], obs: u.obs || '' })
  async function centroDoMunicipio(cod) {
    try { const g = await geometriaMunicipio(cod); if (g) return pontoCentral(g) } catch { /* sem malha */ }
    const rs = base.imoveis.filter(r => r.mun === cod && r.c)
    return rs.length ? [rs.reduce((s, r) => s + r.c[0], 0) / rs.length, rs.reduce((s, r) => s + r.c[1], 0) / rs.length] : null
  }
  // procura o lugar pelo nome: unidades cadastradas primeiro, depois armazéns da CONAB; o município filtra (ou é o lugar)
  async function buscarLugares({ nome = '', municipio = '', tipo = '' } = {}, limite = 30) {
    // marca comercial (Coopatrigo, Cotrisoja…), sigla com ponto ("C.Vale", "cvale") e número ("3 Tentos")
    const nomeB = nomeDeBusca(nome), marca = MARCAS_ARMAZEM.find(([k]) => k.test(nomeB))?.[1] || null, compacto = nomeB.replace(/\s+/g, '')
    nome = nomeB
    const b = carregar(), q = tokensLugar(nome), cod = municipio ? codigoDe(b, municipio) : ''
    if (!q.length && !b.cab.municipios[cod]) throw domainError('Diga o nome da unidade, do concorrente ou o município.', 422)
    const casa = t => { if (!q.length) return 1; const c = compararNome(q, t); return c.casou.every(v => v > 0) ? c.s : 0 }
    const out = []
    if (tipo !== 'armazem') for (const u of await store.all('unidades')) {
      if (tipo && tipo !== u.tipo) continue
      const s = casa(tokensNome(`${u.nome} ${u.municipio || ''}`)); if (!s) continue
      const mesmoMun = cod && codigoDe(b, u.municipio) === cod
      if (cod && !mesmoMun && !q.length) continue
      out.push({ ...lugarDeUnidade(u), s: s + 1 + (mesmoMun ? 0.5 : 0) })
    }
    if (q.length && (!tipo || tipo === 'armazem' || tipo === 'concorrente')) for (const x of armazensComNome()) {
      if (cod && x.a[6] !== cod) continue
      let s = casa(x.t)
      if (marca && marca.test(x.chave)) s = Math.max(s, 1)
      else if (compacto.length >= 5 && !GENERICO_ARMAZEM.test(nomeB) && x.chave.replace(/\s+/g, '').startsWith(compacto)) s = Math.max(s, 0.95)
      if (s >= 0.66) out.push({ ...lugarDeArmazem(x), s })
    }
    // o próprio município ("num raio de 30 km de Ijuí")
    // o próprio município: o nome inteiro (com ou sem acento) é o município → ele vence os armazéns que só o citam no nome
    // ("Cotrisa Sto Ângelo"); unidade cadastrada com o nome continua na frente
    const codNome = q.length ? [nome, q.join(' ')].map(x => codigoDe(b, x)).find(c => b.cab.municipios[c]) || '' : cod
    if (b.cab.municipios[codNome] && (!tipo || tipo === 'municipio')) { const c = await centroDoMunicipio(codNome); if (c) out.push({ id: `m:${codNome}`, tipo: 'municipio', rotulo: 'Município (centro)', nome: b.cab.municipios[codNome], municipio: b.cab.municipios[codNome], ponto: c, s: q.length ? 1.5 : 0.5 }) }
    out.sort((a, c) => c.s - a.s || (c.capacidadeT || 0) - (a.capacidadeT || 0))
    return out.slice(0, limite).map(({ s, ...x }) => x)
  }
  // centros do raio a partir do pedido: ponto, lugar (melhor achado) ou todas as unidades da empresa achada
  async function centrosDoPedido({ lugar = '', municipio = '', lat, lng, todas_as_unidades = null }) {
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { centros: [{ id: '', tipo: 'ponto', rotulo: 'Ponto', nome: 'Ponto escolhido', municipio: '', ponto: [lng, lat] }], alternativas: [] }
    const achados = await buscarLugares({ nome: lugar || municipio, municipio: lugar ? municipio : '' })
    if (!achados.length) throw domainError(`Não achei "${lugar || municipio}" entre as unidades cadastradas, os armazéns da CONAB e os municípios. Cadastre a unidade no mapa (clique direito → Marcar unidade aqui) ou informe o município.`, 404)
    const melhor = achados[0]
    // empresa com várias unidades (armazéns da CONAB) e sem município: o raio vale em volta de todas, a não ser que peçam uma
    const daEmpresa = melhor.tipo === 'armazem' ? achados.filter(x => x.tipo === 'armazem' && x.empresa === melhor.empresa) : [melhor]
    const todas = todas_as_unidades ?? (melhor.tipo === 'armazem' && !municipio)
    const centros = todas ? daEmpresa.slice(0, 25) : [melhor]
    // coordenada da CONAB fora do próprio município (acontece: o ponto cai na cidade vizinha): avisa
    for (const c of centros) {
      if (c.tipo !== 'armazem' || !c.municipio) continue
      const cod = codigoDe(carregar(), c.municipio)
      try { const g = await geometriaMunicipio(cod); if (g && !contemPonto(g, c.ponto)) c.alerta = `a coordenada da CONAB para esta unidade fica fora de ${c.municipio}` } catch { /* sem malha */ }
    }
    // alternativas sem repetir a mesma unidade (a CONAB lista um registro por armazém no mesmo endereço)
    const vistos = new Set(centros.map(c => `${c.nome}|${c.municipio}|${c.ponto.join(',')}`))
    const alternativas = achados.filter(x => { const k = `${x.nome}|${x.municipio}|${x.ponto.join(',')}`; if (vistos.has(k)) return false; vistos.add(k); return true }).slice(0, 8)
    return { centros, alternativas, unidadesDaEmpresa: daEmpresa.length }
  }
  // produtores da base com pino e clientes do VAL (pino ou área vinculada) a até `km` de algum centro
  async function produtoresNoRaio({ centros, km = 30, tipo = '', soNaoClientes = false, potMin = 0, areaMin = 0, ordenar = 'potencial', limite = 40 }) {
    const b = carregar(), ctx = await clientes(), P = prospectos()
    const perto = pt => {
      let d = Infinity, ci = -1
      centros.forEach((c, i) => { const kx = 111.32 * Math.cos(c.ponto[1] * Math.PI / 180), x = Math.hypot((pt[0] - c.ponto[0]) * kx, (pt[1] - c.ponto[1]) * 110.57); if (x < d) { d = x; ci = i } })
      const c = centros[ci], az = c ? (Math.atan2((pt[0] - c.ponto[0]) * 111.32 * Math.cos(c.ponto[1] * Math.PI / 180), (pt[1] - c.ponto[1]) * 110.57) * 180 / Math.PI + 360) % 360 : 0
      return { d, ci, rumo: direcao(az) }
    }
    const achados = []
    for (const p of P.lista) {
      if (!p.ponto || (tipo && p.tipo !== tipo) || (potMin && (p.potT || 0) < potMin) || (areaMin && (p.areaHa || 0) < areaMin)) continue
      const x = perto(p.ponto); if (x.d > km) continue
      const cliente = ctx.clienteDe(p); if (soNaoClientes && cliente) continue
      achados.push({ p, ...x, cliente })
    }
    achados.sort(ordenar === 'distancia' ? (a, c) => a.d - c.d : (a, c) => (c.p.potT || 0) - (a.p.potT || 0) || a.d - c.d)
    // clientes do VAL: pino do cadastro ou o centro da primeira área vinculada
    const areaDe = new Map(); for (const l of await vinculos()) if (!areaDe.has(l.producerId)) { const r = b.porId.get(l.imovelId); if (r?.c) areaDe.set(l.producerId, r.c) }
    const val = []
    for (const p of await store.all('producers')) {
      const pt = Number.isFinite(p.lat) && Number.isFinite(p.lng) ? [p.lng, p.lat] : areaDe.get(p.id); if (!pt) continue
      const x = perto(pt); if (x.d <= km) val.push({ id: p.id, nome: p.name, municipio: p.municipality || '', relacionamento: p.relationship || '', ponto: pt, km: Math.round(x.d * 10) / 10, rumo: x.rumo, centro: centros[x.ci]?.nome || '' })
    }
    val.sort((a, c) => a.km - c.km)
    const soma = l => Math.round(l.reduce((s, x) => s + (x.p.potT || 0), 0))
    return {
      total: achados.length, potencialT: soma(achados), naoClientes: achados.filter(x => !x.cliente).length, potencialNaoClientesT: soma(achados.filter(x => !x.cliente)),
      itens: achados.slice(0, limite).map(x => ({ ...resumoProspecto(x.p, x.cliente), km: Math.round(x.d * 10) / 10, rumo: x.rumo, centro: centros[x.ci]?.nome || '' })),
      clientesVal: val
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Ficha do produtor: o que a base sabe de um produtor (da base, p:ID, ou cliente do VAL, v:ID) — quem é, as áreas com
  // CAR, parcela, matrículas e coordenadas, potencial e porte, socioambiental e EUDR por área, crédito rural, armazém,
  // outorgas, empresas, e onde ele fica perto das unidades cadastradas, dos armazéns da CONAB e dos clientes do VAL.
  // Só o nome que já é público nos cadastros: nada de CPF, telefone, e-mail ou endereço.
  // ---------------------------------------------------------------------------------------------
  // crédito rural dos CARs das áreas (a parcela SIGEF vale pelo CAR que a contém)
  function creditoDasAreas(ids) {
    const b = carregar()
    const c = creditoBase(); if (!c) return null
    const cars = [...new Set(ids.map(a => { const r = b.porId.get(a); return r?.f === 'CAR' ? r.car : (r?.lk ? b.porId.get(r.lk)?.car : '') }).filter(Boolean).map(normCar))]
    // a mesma operação aparece em cada CAR que ela financia: conta uma vez
    const unicas = new Map(); for (const k of cars) for (const o of c.porCar[k] || []) unicas.set(o[7], o)
    if (!unicas.size) return null
    const lista = [...unicas.values()].map(o => operacaoObj(o, c)), ativas = lista.filter(x => x.ativa), somar = l => l.reduce((s, x) => s + (x.valor || 0), 0)
    return { operacoes: lista.length, ativas: ativas.length, valorAtivo: somar(ativas), valorTotal: somar(lista), desde: lista.map(x => x.emissao).sort()[0] || '',
      bancos: [...new Set(lista.map(x => x.banco))].slice(0, 6), produtos: [...new Set(lista.map(x => x.produto).filter(Boolean))].slice(0, 8), vencimentoFinal: ativas.map(x => x.vencimento).sort().pop() || '', fonte: c.fonte || '',
      bancosAtivos: [...new Set(ativas.map(x => x.banco))].slice(0, 8),
      proximas: [...ativas].sort((x, y) => String(x.vencimento).localeCompare(String(y.vencimento))).slice(0, 8).map(x => ({ vencimento: x.vencimento, finalidade: x.finalidade, produto: x.produto, programa: x.programa, valor: x.valor, banco: x.banco })) }
  }
  // pivôs ativos dentro das áreas (centro do pivô no imóvel): quantos, hectares e os novos (MapBiomas, depois da ANA)
  function pivosDasAreas(ids) {
    const PV = pivosBase(); if (!PV) return null
    const m = pivosPorImovel(), idx = [...new Set(ids.flatMap(id => m.get(id) || []))].map(i => PV.pivos[i]).filter(pv => (pv[5] || 0) >= PV.ativoDesde)
    return idx.length ? { n: idx.length, ha: Math.round(idx.reduce((s, pv) => s + pv[2], 0)), novos: idx.filter(pv => pv[7] === 'mb').length } : null
  }
  // distância e rumo de um ponto [lng, lat] até outro ("a unidade fica a 12 km a nordeste do produtor")
  const rumoKm = (de, para) => { const dx = (para[0] - de[0]) * 111.32 * Math.cos(de[1] * Math.PI / 180), dy = (para[1] - de[1]) * 110.57; return { km: Math.round(Math.hypot(dx, dy) * 10) / 10, rumo: direcao((Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360) } }
  async function fichaProdutor({ p: pid = '', v: vid = '' } = {}) {
    const b = carregar(), ctx = await clientes(), P = prospectos(), links = await vinculos()
    let pros = null, cliente = null, crm = null, ids = [], ponto = null, nome = '', codMun = '', areasPelaBase = false
    if (pid) {
      pros = P.porId.get(String(pid)); if (!pros) throw domainError('Produtor da base não encontrado.', 404)
      cliente = ctx.clienteDe(pros); ids = contaveis(pros.areas); ponto = pros.ponto; nome = pros.nome; codMun = pros.mun
    } else if (vid) {
      const pr = ctx.produtores.find(x => x.id === String(vid)); if (!pr) throw domainError('Cliente do VAL não encontrado.', 404)
      cliente = { id: pr.id, nome: pr.name, por: 'carteira' }; nome = pr.name; codMun = codigoDe(b, pr.municipality)
      ids = contaveis(links.filter(l => l.producerId === pr.id).map(l => l.imovelId))
      // o mesmo produtor na camada da base (armazém, outorgas, empresas): o que a base já liga a este cliente
      pros = [...(P.porMun.get(codMun) || []), ...ids.map(id => P.porArea.get(id)).filter(Boolean)].find(x => ctx.clienteDe(x)?.id === pr.id) || null
      // cliente sem área vinculada: as áreas do mesmo nome na base entram, marcadas como ainda não vinculadas
      if (!ids.length && pros?.areas?.length) { ids = contaveis(pros.areas); areasPelaBase = true }
      ponto = Number.isFinite(pr.lat) && Number.isFinite(pr.lng) ? [pr.lng, pr.lat] : (ids.map(id => b.porId.get(id)?.c).find(Boolean) || pros?.ponto || null)
      const inter = (await store.all('interactions')).filter(x => x.producerId === pr.id).map(x => String(x.occurredAt || x.createdAt || '')).sort()
      crm = { relacionamento: pr.relationship || '', consultor: pr.consultant || '', areaDeclaradaHa: pr.areaHa ?? null, volumeEstimadoT: pr.estimatedVolumeT ?? null, interacoes: inter.length, ultimaInteracao: inter.pop()?.slice(0, 10) || '' }
    } else throw domainError('Diga qual produtor (p ou v).', 422)
    const rs = ids.map(id => b.porId.get(id)).filter(Boolean).sort((x, y) => (y.a || 0) - (x.a || 0)).slice(0, 300)
    const soma = f => rs.reduce((s, r) => s + (f(r) || 0), 0), r1 = v => Math.round(v * 10) / 10
    const areas = rs.map(r => {
      const eu = eudrDaArea(r), so = soloCurto(r), rv = relevoCurto(r), carRel = r.f === 'CAR' ? r : (r.lk ? b.porId.get(r.lk) : null)
      return { id: r.id, ...linhaDeArea(r, {}), situacaoCar: carRel?.st || '', potencialT: Math.round(r.pot?.med || 0), porte: porte(modulosDe(r))?.rotulo || '',
        risco: r.risco?.nivel || 'ok', riscoMotivo: r.risco?.motivos?.[0]?.texto || '', eudr: eu.nivel, eudrMotivo: eu.motivo || '',
        solo: so ? `${so.nome} (${Math.round(so.pct)}%)` : '', mecanizavelPct: rv ? rv.mecanizavelPct : null, creditoAtivo: creditoCurto(r).creditoAtivo || null }
    })
    const motivos = rs.flatMap(r => (r.risco?.motivos || []).map(m => ({ nivel: m.nivel, texto: m.texto, imovel: r.nome || r.car || r.parcela || r.id }))).sort((x, y) => NIVEIS[y.nivel] - NIVEIS[x.nivel])
    const contaEu = n => areas.filter(a => a.eudr === n).length
    const modulos = rs.reduce((s, r) => s + modulosDe(r), 0)
    // em volta dele: unidades cadastradas, armazéns da CONAB e clientes do VAL mais perto
    let perto = null
    if (ponto) {
      const unidades = (await store.all('unidades')).filter(u => Number.isFinite(u.lat) && Number.isFinite(u.lng)).map(u => ({ id: `u:${u.id}`, nome: u.nome, tipo: TIPOS_UNIDADE[u.tipo] || 'Unidade', municipio: u.municipio || '', ...rumoKm(ponto, [u.lng, u.lat]) })).sort((x, y) => x.km - y.km).slice(0, 4)
      const arm = armazensTodos().map((a, i) => ({ i, ...rumoKm(ponto, [a[1], a[0]]) })).sort((x, y) => x.km - y.km).slice(0, 5).map(x => { const a = armazensTodos()[x.i]; return { nome: nomeHumano(a[5]) || a[5], dono: ROT_DONO[a[4]] || 'Empresa', municipio: b.cab.municipios[a[6]] || '', capacidadeT: Math.round(a[2] || 0), km: x.km, rumo: x.rumo } })
      const areaDe = new Map(); for (const l of links) if (!areaDe.has(l.producerId)) { const r = b.porId.get(l.imovelId); if (r?.c) areaDe.set(l.producerId, r.c) }
      const vizinhos = ctx.produtores.filter(x => x.id !== cliente?.id).map(x => { const pt = Number.isFinite(x.lat) && Number.isFinite(x.lng) ? [x.lng, x.lat] : areaDe.get(x.id); return pt ? { id: x.id, nome: x.name, municipio: x.municipality || '', ...rumoKm(ponto, pt) } : null })
        .filter(x => x && x.km <= 30).sort((x, y) => x.km - y.km).slice(0, 5)
      perto = { unidades, armazens: arm, clientesVal: vizinhos }
    }
    const lat = ponto ? Math.round(ponto[1] * 1e6) / 1e6 : null, lng = ponto ? Math.round(ponto[0] * 1e6) / 1e6 : null
    return {
      geradoEm: new Date().toISOString(), origem: pid ? 'base' : 'val', id: String(pid || vid), produtorDaBase: pros?.id || null,
      nome, tipo: pros?.tipo || 'pessoa', municipio: b.cab.municipios[codMun] || '', codigoIbge: b.cab.municipios[codMun] ? codMun : '',
      ponto: ponto ? { lat, lng, mapa: linkMapa(lat, lng) } : null, cliente, crm, fontes: pros?.fontes || null,
      numeros: { areas: rs.length, areaHa: Math.round(soma(r => r.a) * 100) / 100, lavouraHa: r1(soma(r => r.lav)), modulosFiscais: r1(modulos), porte: porte(modulos)?.rotulo || '',
        potencialT: { anoBom: Math.round(soma(r => r.pot?.bom)), media: Math.round(soma(r => r.pot?.med)), soja: Math.round(soma(r => r.pot?.soja)), milho: Math.round(soma(r => r.pot?.milho)), trigo: Math.round(soma(r => r.pot?.trigo)) },
        armazemT: pros?.armazemT || 0, matriculas: [...new Set(areas.flatMap(a => a.matriculas ? a.matriculas.split(', ') : []))].length },
      socioambiental: { nivel: piorNivel(rs.map(r => r.risco?.nivel || 'ok')), motivos: motivos.slice(0, 8) },
      eudr: { areas: areas.length, ok: contaEu('ok'), conferir: contaEu('conferir'), bloqueio: contaEu('bloqueio'), areaLivreHa: Math.round(areas.filter(a => a.eudr !== 'bloqueio').reduce((s, a) => s + (a.areaHa || 0), 0) * 100) / 100 },
      credito: creditoDasAreas(rs.map(r => r.id)),
      pivos: pivosDasAreas(rs.map(r => r.id)),
      armazensProprios: (pros?.armazens || []).map(([la, ln, t]) => ({ lat: la, lng: ln, capacidadeT: Math.round(t || 0) })),
      // outorgas: pontos de captação vizinhos (até ~100 m) com a mesma finalidade e situação viram uma linha com a contagem
      outorgas: (pros?.outorgas || []).reduce((lista, [la, ln, finalidade, vazao, valida]) => {
        const fin = String(finalidade || '').split('/')[0].trim()
        const x = lista.find(o => o.finalidade === fin && o.valida === Boolean(valida) && rumoKm([o.lng, o.lat], [ln, la]).km <= 0.15)
        if (x) x.pontos++; else lista.push({ lat: la, lng: ln, finalidade: fin, vazaoMaxima: vazao ?? null, valida: Boolean(valida), pontos: 1 })
        return lista
      }, []),
      empresas: (pros?.empresas || []).map(e => ({ cnpj: formatarCnpj(e.cnpj), razaoSocial: e.razao, capitalSocial: e.capital || 0, grupo: GRUPOS[e.grupo] || '', socio: e.socio || '' })),
      perto, areas, areasPelaBase
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Vencimentos de crédito rural: operações do SICOR que vencem numa janela (custeio de soja vencendo = produtor que vai
  // vender grão ou renegociar), juntadas por quem tem a área: cliente do VAL (área vinculada), produtor da base (nome
  // na área) ou o imóvel sem nome. O SICOR não identifica o tomador: a ligação é pelo CAR da operação.
  // Escopo: municipios | centro (lugar/municipio ou lat,lng) + km | carteira (só os clientes do VAL).
  // ---------------------------------------------------------------------------------------------
  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
  const isoValida = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s))
  const maisDias = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 864e5).toISOString().slice(0, 10)
  async function vencimentosCredito(f = {}) {
    const b = carregar(), c = creditoBase()
    if (!c) throw domainError('Base de crédito rural (SICOR) não carregada.', 503)
    const hoje = hojeIso(), de = isoValida(f.de) ? f.de : hoje
    let ate = isoValida(f.ate) ? f.ate : maisDias(de, 90); if (ate < de) ate = de; if (ate > maisDias(de, 1100)) ate = maisDias(de, 1100)
    const finalidade = slugNome(f.finalidade || ''), produto = slugNome(f.produto || '')
    const ctx = await clientes(), P = prospectos(), links = await vinculos()
    // 1) imóveis do CAR no escopo
    let centro = null, km = 0, escopo = '', cods = null
    const rs = []
    if (f.carteira) {
      // carteira: as áreas vinculadas aos clientes e as dos produtores da base que a carteira já reconhece pelo nome
      escopo = 'carteira do VAL'
      const ids = new Set(), add = id => { const r = b.porId.get(id); if (!r) return; const car = r.f === 'CAR' ? r : r.lk ? b.porId.get(r.lk) : null; if (car && !car.gem && !ids.has(car.id)) { ids.add(car.id); rs.push(car) } }
      for (const l of links) add(l.imovelId)
      for (const p of P.lista) if (p.areas.length && ctx.clienteDe(p)) for (const a of p.areas) add(a)
    } else if (f.lugar || (f.lat !== undefined && f.lat !== '' && Number.isFinite(Number(f.lat)))) {
      km = Math.min(100, Math.max(1, Number(f.km) || 30))
      const { centros } = await centrosDoPedido({ lugar: f.lugar || '', municipio: f.municipio || '', lat: Number(f.lat), lng: Number(f.lng), todas_as_unidades: false })
      centro = { ...centros[0], ...(f.nome && centros[0].tipo === 'ponto' ? { nome: String(f.nome).slice(0, 80) } : {}) }
      escopo = `${km} km de ${centro.nome}`
      const [x0, y0] = centro.ponto, dLng = km / (111.32 * Math.cos(y0 * Math.PI / 180)), dLat = km / 110.57
      for (const r of b.imoveis) if (r.f === 'CAR' && !r.gem && r.c && Math.abs(r.c[0] - x0) <= dLng && Math.abs(r.c[1] - y0) <= dLat && kmReta(centro.ponto, r.c) <= km) rs.push(r)
    } else {
      const lista = Array.isArray(f.municipios) ? f.municipios : String(f.municipios || f.municipio || '').split(',').map(s => s.trim()).filter(Boolean)
      cods = new Set(lista.map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Diga o município, o raio (unidade e km) ou "meus clientes".', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
      for (const r of b.imoveis) if (r.f === 'CAR' && !r.gem && cods.has(r.mun)) rs.push(r)
    }
    // 2) operações na janela. A mesma operação aparece em todos os CARs que ela financia: conta uma vez só. E os CARs
    //    que dividem uma operação são do mesmo tomador: ficam juntos, com o dono conhecido de um deles (se houver só um)
    const passa = o => {
      if (o[1] < de || o[1] > ate) return false
      if (!finalidade && !produto) return true
      const emp = c.empreendimentos[o[3]] || []
      return (!finalidade || slugNome(emp[0]).startsWith(finalidade)) && (!produto || slugNome(emp[3]).includes(produto) || slugNome(emp[1]).includes(produto))
    }
    const doCar = new Map(), carsDaOp = new Map()
    for (const r of rs) {
      const ops = (c.porCar[normCar(r.car)] || []).filter(passa); if (!ops.length) continue
      doCar.set(r.id, ops)
      for (const o of ops) { if (!carsDaOp.has(o[7])) carsDaOp.set(o[7], []); carsDaOp.get(o[7]).push(r.id) }
    }
    const pai = new Map([...doCar.keys()].map(id => [id, id]))
    const raiz = x => { while (pai.get(x) !== x) { pai.set(x, pai.get(pai.get(x))); x = pai.get(x) } return x }
    for (const l of carsDaOp.values()) for (let i = 1; i < l.length; i++) { const a = raiz(l[0]), z = raiz(l[i]); if (a !== z) pai.set(z, a) }
    const comps = new Map(); for (const id of doCar.keys()) { const k = raiz(id); if (!comps.has(k)) comps.set(k, []); comps.get(k).push(b.porId.get(id)) }
    // dono conhecido de um CAR: cliente do VAL (o CAR ou uma parcela dele vinculada) ou produtor da base (nome na área)
    const donoDe = r => {
      const vId = [r.id, ...(r.parcelas || [])].map(id => ctx.vinc.get(id)?.[0]).find(Boolean)
      if (vId) { const pv = ctx.produtores.find(x => x.id === vId); return { chave: `v:${vId}`, ref: 'v', id: vId, nome: pv?.name || ctx.nomes.get(vId) || vId, tipo: 'cliente', municipio: pv?.municipality || r.municipio, cliente: pv?.name || 'sim', ponto: pv && Number.isFinite(pv.lat) && Number.isFinite(pv.lng) ? [pv.lng, pv.lat] : r.c } }
      const pr = [r.id, ...(r.parcelas || [])].map(id => P.porArea.get(id)).find(Boolean)
      if (pr) { const cl = ctx.clienteDe(pr); return { chave: `p:${pr.id}`, ref: 'p', id: pr.id, nome: pr.nome, tipo: pr.tipo, municipio: b.cab.municipios[pr.mun] || r.municipio, cliente: cl ? (cl.nome || 'sim') : '', clienteId: cl?.id || '', ponto: pr.ponto || r.c } }
      return null
    }
    const semDono = (r, comp) => { const r0 = comp.find(x => x.nome) || r; return { chave: `i:${r0.id}`, ref: 'i', id: r0.id, nome: r0.nome || 'Imóvel sem nome no CAR', tipo: 'imovel', municipio: r0.municipio, cliente: '', ponto: r0.c } }
    const grupos = new Map()
    const juntar = (dono, lista, ligados = 0) => {
      const g = grupos.get(dono.chave) || { ...dono, ops: new Map(), areas: [], ligadosPeloCredito: 0 }
      for (const r of lista) {
        for (const o of doCar.get(r.id)) if (!g.ops.has(o[7])) g.ops.set(o[7], { o, car: r.car, imovelId: r.id })
        g.areas.push({ id: r.id, car: r.car, nome: r.nome || '', areaHa: Math.round((r.a || 0) * 10) / 10 })
      }
      g.ligadosPeloCredito += ligados
      grupos.set(dono.chave, g)
    }
    for (const comp of comps.values()) {
      const ds = comp.map(r => ({ r, d: donoDe(r) })), conhecidos = new Map(ds.filter(x => x.d).map(x => [x.d.chave, x.d]))
      if (conhecidos.size === 1) juntar([...conhecidos.values()][0], comp, ds.filter(x => !x.d).length)   // imóveis sem nome do mesmo contrato vão para o dono
      else if (!conhecidos.size) juntar(semDono(comp[0], comp), comp)   // o mesmo tomador, sem nome: um item só
      else for (const x of ds) juntar(x.d || semDono(x.r, [x.r]), [x.r])   // donos diferentes no mesmo contrato: cada CAR com o seu
    }
    for (const [k, g] of grupos) if ((f.nc && g.cliente) || ((f.soClientes || f.carteira) && !g.cliente)) grupos.delete(k)
    // 3) resumo por dono; meses, produtos e totais pelas operações únicas
    const unicas = new Map()
    const itens = [...grupos.values()].map(g => {
      const ops = [...g.ops.values()].map(x => ({ ...operacaoObj(x.o, c), car: x.car, imovelId: x.imovelId })).sort((x, y) => x.vencimento.localeCompare(y.vencimento))
      for (const o of ops) unicas.set(o.operacao, o)
      const valor = ops.reduce((s, o) => s + (o.valor || 0), 0)
      const pos = centro && g.ponto ? rumoKm(centro.ponto, g.ponto) : null
      const { ops: _o, chave: _c, ...dono } = g
      return { ...dono, operacoes: ops.length, valor: Math.round(valor), primeiroVencimento: ops[0].vencimento, ultimoVencimento: ops.at(-1).vencimento,
        produtos: [...new Set(ops.map(o => `${o.finalidade.toLowerCase()} ${(o.produto || o.atividade || '').toLowerCase()}`.trim()))].slice(0, 5), bancos: [...new Set(ops.map(o => o.banco))].slice(0, 4),
        ...(pos ? { km: pos.km, rumo: pos.rumo } : {}), lista: ops.slice(0, 200) }
    })
    const porMes = new Map(), porProduto = new Map()
    for (const o of unicas.values()) {
      const m = o.vencimento.slice(0, 7), pm = porMes.get(m) || { mes: m, operacoes: 0, valor: 0 }; pm.operacoes++; pm.valor += o.valor || 0; porMes.set(m, pm)
      const k = `${o.finalidade}|${o.produto || o.atividade}`, pp = porProduto.get(k) || { finalidade: o.finalidade, produto: o.produto || o.atividade, operacoes: 0, valor: 0 }; pp.operacoes++; pp.valor += o.valor || 0; porProduto.set(k, pp)
    }
    itens.sort(f.ordenar === 'data' ? (x, y) => x.primeiroVencimento.localeCompare(y.primeiroVencimento) || y.valor - x.valor : (x, y) => y.valor - x.valor)
    const valorUnico = Math.round([...unicas.values()].reduce((s, o) => s + (o.valor || 0), 0))
    return {
      de, ate, escopo, centro: centro ? { id: centro.id, nome: centro.nome, tipo: centro.rotulo, municipio: centro.municipio || '', lat: centro.ponto[1], lng: centro.ponto[0], ...(centro.alerta ? { alerta: centro.alerta } : {}) } : null, km,
      filtros: { finalidade: f.finalidade || '', produto: f.produto || '', soNaoClientes: Boolean(f.nc), soClientes: Boolean(f.soClientes || f.carteira) },
      total: { donos: itens.length, produtores: itens.filter(x => x.ref !== 'i').length, imoveisSemNome: itens.filter(x => x.ref === 'i').length, clientes: itens.filter(x => x.cliente).length, operacoes: unicas.size, valor: valorUnico, imoveisLigadosPeloCredito: itens.reduce((s, x) => s + (x.ligadosPeloCredito || 0), 0) },
      porMes: [...porMes.values()].sort((x, y) => x.mes.localeCompare(y.mes)).map(m => ({ ...m, rotulo: `${MESES[Number(m.mes.slice(5)) - 1]}/${m.mes.slice(2, 4)}`, valor: Math.round(m.valor) })),
      porProduto: [...porProduto.values()].sort((x, y) => y.valor - x.valor).slice(0, 8).map(p => ({ ...p, valor: Math.round(p.valor) })),
      itens, fonte: c.fonte
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Pivôs centrais de irrigação (ANA e Embrapa, por satélite: scripts/geo-pivos.mjs). Para cada pivô: o imóvel do CAR
  // onde fica o centro, quem é pela base (cliente do VAL pela área vinculada, produtor da base pelo nome na área) e a
  // outorga de irrigação mais perto (até 1,5 km). Escopo: municipios | lugar ou lat/lng + km | bbox (camada do mapa).
  // ---------------------------------------------------------------------------------------------
  let pivosDados = null
  function pivosBase() {
    if (pivosDados !== null) return pivosDados
    try {
      const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dataDir, 'pivos-rs.json.gz'))).toString('utf8'))
      const grade = new Map()
      d.pivos.forEach((p, i) => { const k = `${Math.floor(p[0] / 0.1)}|${Math.floor(p[1] / 0.1)}`; if (!grade.has(k)) grade.set(k, []); grade.get(k).push(i) })
      // ativo = aparece no levantamento da ANA mais recente (2022) ou depois (MapBiomas); base antiga: só o último levantamento
      const ativoDesde = d.ativoDesde || d.ultimoLevantamento
      const mb = d.mapbiomas || null
      const fonteCurta = mb ? `ANA e Embrapa (1985 a ${d.levantamentoHistorico || 2019}), ANA e INPE (${d.levantamentoAna}) e MapBiomas (${mb.ano})` : `ANA e Embrapa, levantamentos por satélite até ${d.ultimoLevantamento}`
      const ativoTxt = ativoDesde < d.ultimoLevantamento ? `ativos, vistos em ${ativoDesde} ou ${d.ultimoLevantamento}` : `no levantamento de ${d.ultimoLevantamento}`
      pivosDados = { ...d, grade, ativoDesde, fonteCurta, ativoTxt }
    } catch { pivosDados = false }
    return pivosDados
  }
  function pivosNaCaixa([w, s, e, n]) {
    const d = pivosBase(); if (!d) return []
    const out = []
    for (let x = Math.floor(w / 0.1); x <= Math.floor(e / 0.1); x++) for (let y = Math.floor(s / 0.1); y <= Math.floor(n / 0.1); y++)
      for (const i of d.grade.get(`${x}|${y}`) || []) { const p = d.pivos[i]; if (p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n) out.push(i) }
    return out
  }
  const anelPivo = p => { const a = []; for (let k = 0; k + 1 < p[6].length; k += 2) a.push([p[6][k], p[6][k + 1]]); return a }
  const FONTE_PIVO = { ana22: 'ANA e INPE 2022', ana: 'ANA e Embrapa (até 2019)', mb: 'MapBiomas' }
  // o que a base diz de cada pivô além da área: fonte do desenho, safra de 2022, se o MapBiomas confirma, se é novo.
  // O mapa de 30 m do MapBiomas pega só parte dos pivôs do RS: confirmar vale, não confirmar não quer dizer parado.
  const infoPivo = (d, p) => {
    const mb = d.mapbiomas, fr = p[9] ?? null, novo = p[7] === 'mb'
    return { ativo: (p[5] || 0) >= d.ativoDesde, fonte: p[7] === 'mb' && mb ? `MapBiomas ${mb.ano}` : FONTE_PIVO[p[7]] || FONTE_PIVO.ana, novo,
      safra: p[8] ? String(d.safras?.[p[8]] || '').toLowerCase() : '', vistoMapbiomas: mb && fr != null && fr >= (d.limiarMapbiomas || 0.3) ? true : null, fracaoMapbiomas: fr }
  }
  async function pivosNaArea(f = {}) {
    const b = carregar(), d = pivosBase()
    if (!d) throw domainError('A base de pivôs ainda não foi gerada neste servidor (scripts/geo-pivos.mjs).', 503)
    const ctx = await clientes(), P = prospectos()
    let idx = [], escopo = '', centro = null, km = 0, cods = null
    if (f.todos === true || f.todos === '1') { idx = d.pivos.map((_, i) => i); escopo = 'Rio Grande do Sul' }
    else if (Array.isArray(f.bbox) && f.bbox.length === 4) { idx = pivosNaCaixa(f.bbox); escopo = 'área do mapa' }
    else if (f.lugar || (f.lat !== undefined && f.lat !== '' && Number.isFinite(Number(f.lat)))) {
      km = Math.min(100, Math.max(1, Number(f.km) || 30))
      const { centros } = await centrosDoPedido({ lugar: f.lugar || '', municipio: f.municipio || '', lat: Number(f.lat), lng: Number(f.lng), todas_as_unidades: false })
      centro = { ...centros[0], ...(f.nome && centros[0].tipo === 'ponto' ? { nome: String(f.nome).slice(0, 80) } : {}) }
      escopo = `${km} km de ${centro.nome}`
      const [x0, y0] = centro.ponto, dLng = km / (111.32 * Math.cos(y0 * Math.PI / 180)), dLat = km / 110.57
      idx = pivosNaCaixa([x0 - dLng, y0 - dLat, x0 + dLng, y0 + dLat]).filter(i => kmReta(centro.ponto, d.pivos[i]) <= km)
    } else {
      const lista = Array.isArray(f.municipios) ? f.municipios : String(f.municipios || f.municipio || '').split(',').map(s => s.trim()).filter(Boolean)
      cods = new Set(lista.map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Diga os municípios ("entre São Luiz Gonzaga e São Miguel das Missões"), um raio ("a 30 km de Cruz Alta") ou aproxime o mapa.', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
      d.pivos.forEach((p, i) => { if (cods.has(p[3])) idx.push(i) })
    }
    const r2 = v => Math.round(v * 100) / 100
    // potencial produtivo irrigado: área × produtividade de ano bom do município (IBGE), soja no verão e trigo no
    // inverno; com água garantida o ano bom vira o normal. O ganho da irrigação é a diferença para o ano médio.
    const potencialPivo = (ha, cod) => {
      const m = b.mercado[b.cab.municipios[cod]] || {}, s = m.soja || {}, t = m.trigo || {}, mi = m.milho || {}
      const sojaT = ha * (s.bom || 0), trigoT = ha * (t.bom || 0)
      return { sojaT: Math.round(sojaT), trigoT: Math.round(trigoT), totalT: Math.round(sojaT + trigoT), milhoT: Math.round(ha * (mi.bom || 0)),
        ganhoIrrigacaoT: Math.round(ha * (Math.max(0, (s.bom || 0) - (s.med || 0)) + Math.max(0, (t.bom || 0) - (t.med || 0)))), tHaSoja: Math.round((s.bom || 0) * 100) / 100, tHaTrigo: Math.round((t.bom || 0) * 100) / 100 }
    }
    const comDono = !f.leve
    const itens = idx.map(i => {
      const p = d.pivos[i], pt = [p[0], p[1]]
      const rs = comDono ? buscarPonto(p[0], p[1], 0.05).dentro.map(x => x.r) : []
      const car = rs.find(r => r.f === 'CAR' && !r.gem) || rs.find(r => r.f === 'CAR') || null, sig = rs.find(r => r.f !== 'CAR') || null, area = car || sig
      let dono = null
      if (area) {
        const ids = [area.id, ...(area.parcelas || []), ...(sig && sig !== area ? [sig.id] : [])]
        const vId = ids.map(id => ctx.vinc.get(id)?.[0]).find(Boolean)
        if (vId) { const pv = ctx.produtores.find(x => x.id === vId); dono = { ref: 'v', id: vId, nome: pv?.name || ctx.nomes.get(vId) || vId, cliente: pv?.name || 'sim' } }
        else { const pr = ids.map(id => P.porArea.get(id)).find(Boolean); if (pr) { const cl = ctx.clienteDe(pr); dono = { ref: 'p', id: pr.id, nome: pr.nome, tipo: pr.tipo, cliente: cl ? (cl.nome || 'sim') : '' } } }
      }
      // outorga de irrigação mais perto do centro do pivô (a captação costuma ficar na beira do rio ou do açude)
      const dLat = 1.5 / 110.57, dLng = 1.5 / (111.32 * Math.cos(p[1] * Math.PI / 180))
      let outorga = null
      if (comDono) for (const o of outorgasNaCaixa([p[0] - dLng, p[1] - dLat, p[0] + dLng, p[1] + dLat])) {
        if (!/irriga/i.test(o[3] || '')) continue
        const k = kmReta(pt, [o[1], o[0]]); if (k <= 1.5 && (!outorga || k < outorga.km)) outorga = { km: r2(k), valida: Boolean(o[7]), validaAte: o[8] || '', origem: o[2] || '' }
      }
      const pos = centro ? rumoKm(centro.ponto, pt) : null
      return { id: `pv:${i}`, lng: p[0], lat: p[1], ha: p[2], codigoIbge: p[3], municipio: b.cab.municipios[p[3]] || '', primeiroAno: p[4], ultimoAno: p[5], ...infoPivo(d, p),
        imovel: area ? { id: area.id, fonte: area.f, nome: area.nome || '', car: area.f === 'CAR' ? area.car : (area.lk ? b.porId.get(area.lk)?.car : '') || '', areaHa: r2(area.a || 0), matriculas: (area.mats?.length ? area.mats : area.mat ? [area.mat] : []).join(', ') } : null,
        dono, outorga, potencial: potencialPivo(p[2], p[3]), ...(pos ? { km: pos.km, rumo: pos.rumo } : {}), mapa: linkMapa(p[1], p[0]), anel: anelPivo(p) }
    }).sort((x, y) => y.ha - x.ha)
    const soma = l => r2(l.reduce((s, x) => s + x.ha, 0)), somaPot = (l, k) => l.reduce((s, x) => s + (x.potencial[k] || 0), 0)
    const porMun = new Map(); for (const x of itens) { const m = porMun.get(x.codigoIbge) || { codigoIbge: x.codigoIbge, municipio: x.municipio, pivos: 0, ha: 0, ativos: 0, novos: 0, potencialT: 0, ganhoIrrigacaoT: 0, lavouraVeraoHa: Math.round(b.mercado[x.municipio]?.verao || 0) }; m.pivos++; m.ha += x.ha; if (x.ativo) m.ativos++; if (x.novo) m.novos++; m.potencialT += x.potencial.totalT; m.ganhoIrrigacaoT += x.potencial.ganhoIrrigacaoT; porMun.set(x.codigoIbge, m) }
    // municípios pedidos sem nenhum pivô também aparecem (zero é resposta)
    if (cods) for (const cd of cods) if (!porMun.has(cd)) porMun.set(cd, { codigoIbge: cd, municipio: b.cab.municipios[cd], pivos: 0, ha: 0, ativos: 0, novos: 0, potencialT: 0, ganhoIrrigacaoT: 0, lavouraVeraoHa: Math.round(b.mercado[b.cab.municipios[cd]]?.verao || 0) })
    const porAno = new Map(); for (const x of itens) { const a = x.primeiroAno || 0; const v = porAno.get(a) || { ano: a, pivos: 0, ha: 0 }; v.pivos++; v.ha += x.ha; porAno.set(a, v) }
    const donos = new Map(); for (const x of itens) if (x.dono) { const k = `${x.dono.ref}:${x.dono.id}`; const g = donos.get(k) || { ...x.dono, pivos: 0, ha: 0, municipios: new Set() }; g.pivos++; g.ha += x.ha; g.municipios.add(x.municipio); donos.set(k, g) }
    return {
      escopo, km, centro: centro ? { id: centro.id, nome: centro.nome, tipo: centro.rotulo, municipio: centro.municipio || '', lat: centro.ponto[1], lng: centro.ponto[0] } : null,
      total: { pivos: itens.length, ha: soma(itens), ativos: itens.filter(x => x.ativo).length, haAtivos: soma(itens.filter(x => x.ativo)), novos: itens.filter(x => x.novo).length, haNovos: soma(itens.filter(x => x.novo)),
        vistosMapbiomas: itens.filter(x => x.vistoMapbiomas).length, comDono: itens.filter(x => x.dono).length, clientes: itens.filter(x => x.dono?.cliente).length,
        outorgaValida: itens.filter(x => x.outorga?.valida).length, outorgaVencida: itens.filter(x => x.outorga && !x.outorga.valida).length, semOutorga: itens.filter(x => !x.outorga).length,
        potencialT: somaPot(itens, 'totalT'), sojaT: somaPot(itens, 'sojaT'), trigoT: somaPot(itens, 'trigoT'), milhoT: somaPot(itens, 'milhoT'), ganhoIrrigacaoT: somaPot(itens, 'ganhoIrrigacaoT') },
      porMunicipio: [...porMun.values()].map(m => ({ ...m, ha: r2(m.ha), irrigadoPct: m.lavouraVeraoHa ? Math.round(m.ha / m.lavouraVeraoHa * 1000) / 10 : null })).sort((x, y) => y.ha - x.ha),
      porAno: [...porAno.values()].sort((x, y) => x.ano - y.ano).map(a => ({ ...a, ha: r2(a.ha) })),
      donos: [...donos.values()].map(g => ({ ...g, ha: r2(g.ha), municipios: [...g.municipios] })).sort((x, y) => y.ha - x.ha),
      itens, ultimoLevantamento: d.ultimoLevantamento, ativoDesde: d.ativoDesde, levantamentoAna: d.levantamentoAna || d.ultimoLevantamento, mapbiomasAno: d.mapbiomas?.ano || null,
      fonte: d.fonte, fonteCurta: d.fonteCurta, ativoTxt: d.ativoTxt
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Origem do grão de uma empresa (ou de uma unidade): modelo de gravidade (Huff). Cada imóvel com lavoura tende a
  // entregar nos armazéns maiores e mais perto: a chance de ir para o armazém j é capacidade_j ÷ distância² sobre a soma
  // de todos os armazéns da CONAB a até `alcance` km dele. O que a empresa recebe é, imóvel a imóvel, o potencial na
  // safra média × a chance dela. É estimativa para orientar a prospecção: não é dado de entrega.
  // ---------------------------------------------------------------------------------------------
  const ORIGEM_ALCANCE = 60, ORIGEM_DMIN = 3
  let gradeArmazens = null
  const armazensNaCaixa = ([w, s, e, n]) => {
    if (!gradeArmazens) { gradeArmazens = new Map(); armazensTodos().forEach((a, i) => { const k = `${Math.floor(a[1] / 0.1)}|${Math.floor(a[0] / 0.1)}`; if (!gradeArmazens.has(k)) gradeArmazens.set(k, []); gradeArmazens.get(k).push(i) }) }
    const out = []
    for (let x = Math.floor(w / 0.1); x <= Math.floor(e / 0.1); x++) for (let y = Math.floor(s / 0.1); y <= Math.floor(n / 0.1); y++) for (const i of gradeArmazens.get(`${x}|${y}`) || []) out.push(i)
    return out
  }
  async function origemDoGrao(pd = {}) {
    const b = carregar(), A = armazensTodos(), ctx = await clientes(), P = prospectos()
    const alcance = Math.min(100, Math.max(15, Number(pd.km) || ORIGEM_ALCANCE))
    const { centros, alternativas } = await centrosDoPedido({ lugar: pd.lugar || '', municipio: pd.municipio || '', todas_as_unidades: true })
    const c0 = centros[0]
    if (c0.tipo !== 'armazem') throw domainError(`A origem do grão sai dos armazéns da CONAB, e "${c0.nome}" não é um armazém com capacidade cadastrada. Diga o nome da empresa como está no armazém (ex.: "Cotrijal", "Viera Agrocereais").`, 422)
    // as unidades: todas as da empresa; com município, só as dele
    const C = armazensComNome()
    const nossas = pd.municipio ? centros.filter(c => /^a:\d+$/.test(c.id)).map(c => Number(c.id.slice(2))) : C.filter(x => x.chave === c0.empresa).map(x => x.i)
    const doGrupo = new Set(nossas), chave = i => C[i].chave
    // imóveis a até `alcance` km de alguma unidade
    const pts = nossas.map(i => [A[i][1], A[i][0]])
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), dLat = alcance / 110.57, dLng = alcance / (111.32 * Math.cos(ys[0] * Math.PI / 180))
    const caixa = [Math.min(...xs) - dLng, Math.min(...ys) - dLat, Math.max(...xs) + dLng, Math.max(...ys) + dLat]
    // a unidade mais perto e a chance de cada armazém saem por célula de ~2 km (~4 km para empresa com muitas
    // unidades): o centro da célula vale para os imóveis dela, erro pequeno numa conta de até `alcance` km com
    // distância mínima de 3 km; os concorrentes somam por célula no fim
    const CEL = nossas.length > 10 ? 0.04 : 0.02, celulas = new Map(), unidCel = new Map()
    const unidadeDaCelula = (gx, gy) => {
      const k = `${gx}|${gy}`; let u = unidCel.get(k)
      if (!u) { const pc = [(gx + 0.5) * CEL, (gy + 0.5) * CEL]; let dm = Infinity; u = { k: 0 }; pts.forEach((p, k2) => { const d = kmReta(p, pc); if (d < dm) { dm = d; u = { k: k2 } } }); unidCel.set(k, u) }
      return u
    }
    const imoveis = []
    for (const r of b.imoveis) {
      if (r.dup || !r.c || !(r.pot?.med > 0)) continue
      if (r.c[0] < caixa[0] || r.c[0] > caixa[2] || r.c[1] < caixa[1] || r.c[1] > caixa[3]) continue
      const u = unidadeDaCelula(Math.floor(r.c[0] / CEL), Math.floor(r.c[1] / CEL)), dmin = kmReta(pts[u.k], r.c)
      if (dmin <= alcance) imoveis.push({ r, dmin, perto: nossas[u.k] })
    }
    const celula = r => {
      const gx = Math.floor(r.c[0] / CEL), gy = Math.floor(r.c[1] / CEL), k = `${gx}|${gy}`
      let c = celulas.get(k)
      if (!c) {
        const pc = [(gx + 0.5) * CEL, (gy + 0.5) * CEL], m = alcance / 110.57, mx = alcance / (111.32 * Math.cos(pc[1] * Math.PI / 180))
        let soma = 0; const pesos = []
        for (const j of armazensNaCaixa([pc[0] - mx, pc[1] - m, pc[0] + mx, pc[1] + m])) { const a = A[j], d = kmReta(pc, [a[1], a[0]]); if (d > alcance) continue; const w = (a[2] || 0) / Math.max(ORIGEM_DMIN, d) ** 2; if (w > 0) { soma += w; pesos.push([j, w]) } }
        const nossasP = soma ? pesos.filter(([j]) => doGrupo.has(j)).map(([j, w]) => [j, w / soma]) : []
        c = { pesos: soma ? pesos.map(([j, w]) => [j, w / soma]) : [], nossas: nossasP, pNossa: nossasP.reduce((s, x) => s + x[1], 0), pot: 0 }
        celulas.set(k, c)
      }
      return c
    }
    const porUnidade = new Map(nossas.map(i => [i, 0])), porMun = new Map(), porConc = new Map(), linhas = []
    const passoF = alcance <= 30 ? 5 : 10, faixas = []; for (let a = 0; a < alcance; a += passoF) faixas.push({ deKm: a, ateKm: Math.min(alcance, a + passoF), t: 0, potencialT: 0 })
    let total = 0, totalBom = 0, mercado = 0
    for (const { r, dmin, perto } of imoveis) {
      const c = celula(r); if (!c.pesos.length) continue
      c.pot += r.pot.med
      const pNossa = c.pNossa
      for (const [j, pj] of c.nossas) porUnidade.set(j, porUnidade.get(j) + pj * r.pot.med)
      const t = pNossa * r.pot.med
      mercado += r.pot.med; total += t; totalBom += pNossa * (r.pot.bom || 0)
      const m = porMun.get(r.mun) || { codigoIbge: r.mun, municipio: r.municipio, t: 0, potencialT: 0, imoveis: 0 }; m.t += t; m.potencialT += r.pot.med; m.imoveis++; porMun.set(r.mun, m)
      const f = faixas[Math.min(faixas.length - 1, Math.floor(dmin / passoF))]; f.t += t; f.potencialT += r.pot.med
      if (t > 0) linhas.push({ r, t, p: pNossa, dmin, perto })
    }
    for (const c of celulas.values()) if (c.pot) for (const [j, pj] of c.pesos) if (!doGrupo.has(j)) { const k = chave(j), x = porConc.get(k) || { nome: C[j].nome, dono: ROT_DONO[A[j][4]] || 'Empresa', t: 0, unidades: new Set() }; x.t += pj * c.pot; x.unidades.add(j); porConc.set(k, x) }
    // distância que concentra metade e 80% do grão estimado
    const porDist = [...linhas].sort((x, y) => x.dmin - y.dmin); let acum = 0, km50 = 0, km80 = 0
    for (const l of porDist) { acum += l.t; if (!km50 && acum >= total * 0.5) km50 = l.dmin; if (!km80 && acum >= total * 0.8) { km80 = l.dmin; break } }
    // quem entrega: os imóveis agrupados pelo dono (cliente do VAL, produtor da base ou o imóvel sem nome)
    const grupos = new Map()
    for (const l of linhas) {
      const r = l.r, ids = [r.id, ...(r.parcelas || [])]
      const vId = ids.map(id => ctx.vinc.get(id)?.[0]).find(Boolean), pr = !vId ? ids.map(id => P.porArea.get(id)).find(Boolean) : null
      const k = vId ? `v:${vId}` : pr ? `p:${pr.id}` : `i:${r.id}`
      const g = grupos.get(k) || (vId ? { ref: 'v', id: vId, nome: ctx.nomes.get(vId) || vId, cliente: ctx.nomes.get(vId) || 'sim', ponto: r.c } : pr ? { ref: 'p', id: pr.id, nome: pr.nome, cliente: ctx.clienteDe(pr)?.nome || '', ponto: pr.ponto || r.c } : { ref: 'i', id: r.id, nome: r.nome || 'Imóvel sem nome no CAR', cliente: '', ponto: r.c })
      g.t = (g.t || 0) + l.t; g.potencialT = (g.potencialT || 0) + r.pot.med; g.imoveis = (g.imoveis || 0) + 1; g.municipio ||= r.municipio
      g.areaHa = (g.areaHa || 0) + (r.a || 0); (g.ids ||= []).push(r.id)
      if (g.km == null || l.dmin < g.km) { g.km = l.dmin; g.unidade = C[l.perto].nome + (A[l.perto][6] ? ` (${b.cab.municipios[A[l.perto][6]] || ''})` : '') }
      grupos.set(k, g)
    }
    const r0 = v => Math.round(v), r1 = v => Math.round(v * 10) / 10
    const cap = nossas.reduce((s, i) => s + (A[i][2] || 0), 0)
    // os 300 que mais entregam: crédito rural vencendo nos próximos 6 meses (operação contada uma vez) e a unidade do
    // VAL cadastrada mais perto, para o plano de ação
    const cred = creditoBase(), hoje = hojeIso(), seisMeses = maisDias(hoje, 183)
    const nossasVal = (await store.all('unidades')).filter(u => u.tipo === 'val' && Number.isFinite(u.lat) && Number.isFinite(u.lng))
    const quem = [...grupos.values()].sort((x, y) => y.t - x.t).slice(0, 300).map(g => {
      let credito = null
      if (cred) {
        const ops = new Map()
        for (const id of g.ids) { const r = b.porId.get(id), car = r?.f === 'CAR' ? r.car : r?.lk ? b.porId.get(r.lk)?.car : ''; for (const o of (car && cred.porCar[normCar(car)]) || []) if (o[1] >= hoje && o[1] <= seisMeses) ops.set(o[7], o) }
        if (ops.size) { const l = [...ops.values()]; credito = { operacoes: l.length, valor: r0(l.reduce((s, o) => s + (o[5] || 0), 0)), primeiroVencimento: l.map(o => o[1]).sort()[0] } }
      }
      const nv = g.ponto && nossasVal.length ? nossasVal.map(u => ({ u, ...rumoKm(g.ponto, [u.lng, u.lat]) })).sort((x, y) => x.km - y.km)[0] : null
      const { ids: _i, ...resto } = g
      return { ...resto, t: r0(g.t), potencialT: r0(g.potencialT), areaHa: r0(g.areaHa || 0), chancePct: g.potencialT ? Math.round(g.t / g.potencialT * 100) : 0, km: r1(g.km), credito,
        ...(nv ? { nossaUnidade: nv.u.nome, kmNossaUnidade: nv.km } : {}), imovelPrincipal: g.ids[0] }
    })
    return {
      empresa: c0.nome, dono: c0.rotulo, alcanceKm: alcance, alternativas: (alternativas || []).filter(a => a.empresa !== c0.empresa).slice(0, 4).map(a => ({ nome: a.nome, municipio: a.municipio || '' })),
      unidades: nossas.map(i => ({ id: `a:${i}`, nome: C[i].nome, municipio: b.cab.municipios[A[i][6]] || '', lat: A[i][0], lng: A[i][1], capacidadeT: r0(A[i][2] || 0), recebeT: r0(porUnidade.get(i) || 0) })).sort((x, y) => y.capacidadeT - x.capacidadeT),
      capacidadeT: r0(cap), estimativaT: r0(total), estimativaAnoBomT: r0(totalBom), giro: cap ? Math.round(total / cap * 100) / 100 : null, mercadoT: r0(mercado), fatiaPct: mercado ? r1(total / mercado * 100) : 0, km50: r1(km50), km80: r1(km80),
      porMunicipio: [...porMun.values()].map(m => ({ ...m, t: r0(m.t), potencialT: r0(m.potencialT), fatiaPct: m.potencialT ? r1(m.t / m.potencialT * 100) : 0 })).filter(m => m.t >= 1).sort((x, y) => y.t - x.t),
      porFaixa: faixas.map(f => ({ ...f, t: r0(f.t), potencialT: r0(f.potencialT), pct: total ? Math.round(f.t / total * 100) : 0 })),
      concorrentes: [...porConc.values()].map(x => ({ nome: x.nome, dono: x.dono, unidades: x.unidades.size, capacidadeT: r0([...x.unidades].reduce((s, j) => s + (A[j][2] || 0), 0)), t: r0(x.t), pct: mercado ? r1(x.t / mercado * 100) : 0 })).sort((x, y) => y.t - x.t).slice(0, 12),
      quem, clientesVal: quem.filter(x => x.cliente), totalImoveis: linhas.length, nossasUnidades: nossasVal.length,
      modelo: { alcanceKm: alcance, distanciaMinimaKm: ORIGEM_DMIN, expoente: 2, potencial: 'safra média (IBGE) da lavoura de cada imóvel' }
    }
  }

  // Para onde vai o grão de uma região (município ou raio): o mesmo modelo de gravidade, para todos os armazéns da
  // CONAB a até 60 km de cada imóvel. A fatia de cada empresa é o grão da safra média que tende a ir para ela; a
  // concentração (soma dos quadrados das fatias, o HHI) diz se o mercado é disputado ou dominado.
  async function destinoDoGrao(f = {}) {
    const b = carregar(), A = armazensTodos(), C = armazensComNome(), alcance = ORIGEM_ALCANCE
    let centro = null, km = 0, cods = null, escopo = ''
    if (f.lugar) {
      km = Math.min(100, Math.max(1, Number(f.km) || 30))
      const { centros } = await centrosDoPedido({ lugar: f.lugar, municipio: f.municipio || '', todas_as_unidades: false })
      centro = centros[0]; escopo = `${km} km de ${centro.nome}`
    } else {
      const lista = Array.isArray(f.municipios) ? f.municipios : String(f.municipios || f.municipio || '').split(',').map(s => s.trim()).filter(Boolean)
      cods = new Set(lista.map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Diga o município ("quem domina o grão em São Luiz Gonzaga") ou o raio ("a 30 km da nossa unidade").', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
    }
    const dentro = r => (centro ? kmReta(centro.ponto, r.c) <= km : cods.has(r.mun))
    const CEL = 0.02, celulas = new Map()
    const celula = r => {
      const gx = Math.floor(r.c[0] / CEL), gy = Math.floor(r.c[1] / CEL), k = `${gx}|${gy}`
      let c = celulas.get(k)
      if (!c) {
        const pc = [(gx + 0.5) * CEL, (gy + 0.5) * CEL], m = alcance / 110.57, mx = alcance / (111.32 * Math.cos(pc[1] * Math.PI / 180))
        let soma = 0; const pesos = []
        for (const j of armazensNaCaixa([pc[0] - mx, pc[1] - m, pc[0] + mx, pc[1] + m])) { const a = A[j], d = kmReta(pc, [a[1], a[0]]); if (d > alcance) continue; const w = (a[2] || 0) / Math.max(ORIGEM_DMIN, d) ** 2; if (w > 0) { soma += w; pesos.push([j, w]) } }
        c = { pesos: soma ? pesos.map(([j, w]) => [j, w / soma]) : [], pot: 0, porMun: new Map() }
        celulas.set(k, c)
      }
      return c
    }
    let total = 0, semArmazem = 0
    for (const r of b.imoveis) {
      if (r.dup || !r.c || !(r.pot?.med > 0) || !dentro(r)) continue
      const c = celula(r)
      total += r.pot.med
      if (!c.pesos.length) { semArmazem += r.pot.med; continue }
      c.pot += r.pot.med; c.porMun.set(r.mun, (c.porMun.get(r.mun) || 0) + r.pot.med)
    }
    // soma por empresa (e por município da origem)
    const porEmp = new Map(), munEmp = new Map(), totMun = new Map()
    for (const c of celulas.values()) {
      if (!c.pot) continue
      for (const [mun, t] of c.porMun) totMun.set(mun, (totMun.get(mun) || 0) + t)
      for (const [j, pj] of c.pesos) {
        const k = C[j].chave, e = porEmp.get(k) || { empresa: k, nome: C[j].nome, dono: ROT_DONO[A[j][4]] || 'Empresa', t: 0, unidades: new Map() }
        e.t += pj * c.pot; e.unidades.set(j, (e.unidades.get(j) || 0) + pj * c.pot); porEmp.set(k, e)
        for (const [mun, t] of c.porMun) { const km2 = `${mun}|${k}`; munEmp.set(km2, (munEmp.get(km2) || 0) + pj * t) }
      }
    }
    const r0 = v => Math.round(v), r1 = v => Math.round(v * 10) / 10
    const empresas = [...porEmp.values()].map(e => {
      const us = [...e.unidades.entries()].sort((x, y) => y[1] - x[1])
      return { empresa: e.empresa, nome: e.nome, dono: e.dono, t: r0(e.t), pct: total ? r1(e.t / total * 100) : 0, unidades: us.length, capacidadeT: r0(us.reduce((s, [j]) => s + (A[j][2] || 0), 0)),
        principais: us.slice(0, 5).map(([j, t]) => ({ id: `a:${j}`, nome: C[j].nome, municipio: b.cab.municipios[A[j][6]] || '', capacidadeT: r0(A[j][2] || 0), t: r0(t), lat: A[j][0], lng: A[j][1] })) }
    }).filter(e => e.t >= 1).sort((x, y) => y.t - x.t)
    const hhi = Math.round(empresas.reduce((s, e) => s + e.pct * e.pct, 0))
    const top3 = r1(empresas.slice(0, 3).reduce((s, e) => s + e.pct, 0))
    const porMunicipio = [...totMun.entries()].map(([mun, t]) => {
      const lista = empresas.map(e => ({ nome: e.nome, t: munEmp.get(`${mun}|${e.empresa}`) || 0 })).filter(x => x.t > 0).sort((x, y) => y.t - x.t)
      return { codigoIbge: mun, municipio: b.cab.municipios[mun] || '', t: r0(t), lider: lista[0] ? { nome: lista[0].nome, pct: r1(lista[0].t / t * 100) } : null, top: lista.slice(0, 5).map(x => ({ nome: x.nome, pct: r1(x.t / t * 100), t: r0(x.t) })) }
    }).sort((x, y) => y.t - x.t)
    // a empresa pedida ("qual a fatia da C.Vale em São Luiz Gonzaga"): posição e fatia dela
    let destaque = null
    if (f.empresa) {
      const achados = await buscarLugares({ nome: f.empresa }, 50).catch(() => [])
      const ch = achados.find(x => x.empresa)?.empresa
      const i = ch ? empresas.findIndex(e => e.empresa === ch) : -1
      destaque = ch ? { busca: f.empresa, nome: achados.find(x => x.empresa)?.nome || f.empresa, posicao: i >= 0 ? i + 1 : null, ...(i >= 0 ? { t: empresas[i].t, pct: empresas[i].pct, unidades: empresas[i].unidades } : { t: 0, pct: 0 }) } : { busca: f.empresa, naoAchada: true }
    }
    return { escopo, km, centro: centro ? { id: centro.id, nome: centro.nome, lat: centro.ponto[1], lng: centro.ponto[0] } : null,
      totalT: r0(total), semArmazemT: r0(semArmazem), hhi, concentracao: hhi >= 2500 ? 'alta' : hhi >= 1500 ? 'moderada' : 'baixa', top3Pct: top3,
      empresas, porMunicipio, destaque, modelo: { alcanceKm: alcance, distanciaMinimaKm: ORIGEM_DMIN, potencial: 'safra média' } }
  }

  // Mercado do RS: o mesmo modelo de gravidade para todos os imóveis do estado, somado por município e por empresa.
  // Conta uma vez por base carregada (células de ~2 km, ~65 mil com lavoura): quem lidera cada município, a
  // concentração, e a fatia de qualquer empresa em cada município (o mapa "onde a C.Vale é forte").
  let mercadoRsCache = null
  function mercadoRsBase() {
    const b = carregar(), A = armazensTodos()
    if (mercadoRsCache?.base === b && mercadoRsCache.armazens === A) return mercadoRsCache
    const C = armazensComNome(), alcance = ORIGEM_ALCANCE, CEL = 0.02, t0 = Date.now()
    const celulas = new Map()
    for (const r of b.imoveis) {
      if (r.dup || !r.c || !(r.pot?.med > 0)) continue
      const gx = Math.floor(r.c[0] / CEL), gy = Math.floor(r.c[1] / CEL), k = gx * 100000 + gy
      let c = celulas.get(k); if (!c) { c = { gx, gy, porMun: new Map() }; celulas.set(k, c) }
      c.porMun.set(r.mun, (c.porMun.get(r.mun) || 0) + r.pot.med)
    }
    const munEmp = new Map(), totMun = new Map(), semArm = new Map(), info = new Map(), empT = new Map()
    for (const c of celulas.values()) {
      const pc = [(c.gx + 0.5) * CEL, (c.gy + 0.5) * CEL], m = alcance / 110.57, mx = alcance / (111.32 * Math.cos(pc[1] * Math.PI / 180))
      let soma = 0; const porChave = new Map()
      for (const j of armazensNaCaixa([pc[0] - mx, pc[1] - m, pc[0] + mx, pc[1] + m])) {
        const a = A[j], d = kmReta(pc, [a[1], a[0]]); if (d > alcance) continue
        const w = (a[2] || 0) / Math.max(ORIGEM_DMIN, d) ** 2; if (!(w > 0)) continue
        soma += w; const ch = C[j].chave; porChave.set(ch, (porChave.get(ch) || 0) + w)
        if (!info.has(ch)) info.set(ch, { nome: C[j].nome, dono: ROT_DONO[a[4]] || 'Empresa', unidades: new Set() })
        info.get(ch).unidades.add(j)
      }
      for (const [mun, t] of c.porMun) {
        totMun.set(mun, (totMun.get(mun) || 0) + t)
        if (!soma) { semArm.set(mun, (semArm.get(mun) || 0) + t); continue }
        let me = munEmp.get(mun); if (!me) munEmp.set(mun, me = new Map())
        for (const [ch, w] of porChave) { const v = w / soma * t; me.set(ch, (me.get(ch) || 0) + v); empT.set(ch, (empT.get(ch) || 0) + v) }
      }
    }
    // cada município: as empresas pela fatia, o líder e o HHI
    const r1 = v => Math.round(v * 10) / 10
    const municipios = new Map()
    for (const [mun, t] of totMun) {
      const l = [...(munEmp.get(mun) || new Map())].sort((x, y) => y[1] - x[1])
      const comArm = t - (semArm.get(mun) || 0)
      municipios.set(mun, { t, semArmazemT: semArm.get(mun) || 0, ranking: l, hhi: comArm > 0 ? Math.round(l.reduce((s, [, v]) => s + (v / comArm * 100) ** 2, 0)) : 0 })
    }
    const lidera = new Map(); for (const x of municipios.values()) if (x.ranking[0]) lidera.set(x.ranking[0][0], (lidera.get(x.ranking[0][0]) || 0) + 1)
    const totalRS = [...totMun.values()].reduce((s, v) => s + v, 0)
    const empresasRs = [...empT].map(([ch, t]) => ({ empresa: ch, nome: info.get(ch).nome, dono: info.get(ch).dono, t, pct: totalRS ? r1(t / totalRS * 100) : 0, municipiosLider: lidera.get(ch) || 0, unidades: info.get(ch).unidades.size,
      capacidadeT: Math.round([...info.get(ch).unidades].reduce((s, j) => s + (A[j][2] || 0), 0)) }))
      .sort((x, y) => y.municipiosLider - x.municipiosLider || y.t - x.t)
    mercadoRsCache = { base: b, armazens: A, municipios, empresasRs, totalRS, ms: Date.now() - t0, geradoEm: new Date().toISOString() }
    console.log(`Mercado do RS: ${municipios.size} municípios, ${empresasRs.length} empresas, ${celulas.size} células em ${mercadoRsCache.ms} ms`)
    return mercadoRsCache
  }
  // a empresa pedida pelo nome (sigla, marca ou parte do nome), como nas outras consultas de armazém
  async function chaveDaEmpresa(nome) {
    if (!nome) return null
    const achados = await buscarLugares({ nome }, 50).catch(() => [])
    const a = achados.find(x => x.empresa)
    return a ? { chave: a.empresa, nome: a.nome } : null
  }
  async function mercadoRS(f = {}) {
    const b = carregar(), M = mercadoRsBase(), r0 = v => Math.round(v), r1 = v => Math.round(v * 10) / 10
    const pctDe = (v, t) => (t > 0 ? r1(v / t * 100) : 0)
    let foco = null
    if (f.empresa) {
      const e = await chaveDaEmpresa(String(f.empresa))
      foco = e ? { busca: String(f.empresa), ...e } : { busca: String(f.empresa), naoAchada: true }
    }
    const nomeDe = ch => M.empresasRs.find(e => e.empresa === ch)?.nome || ch
    const itens = [...M.municipios].map(([cod, x]) => {
      const com = x.t - x.semArmazemT
      const top = x.ranking.slice(0, 3).map(([ch, v]) => ({ empresa: ch, nome: nomeDe(ch), pct: pctDe(v, x.t), t: r0(v) }))
      const it = { codigoIbge: cod, municipio: b.cab.municipios[cod] || cod, t: r0(x.t), semArmazemT: r0(x.semArmazemT), lider: top[0] || null, segundo: top[1] || null, top, hhi: x.hhi,
        concentracao: x.hhi >= 2500 ? 'alta' : x.hhi >= 1500 ? 'moderada' : 'baixa', comArmazemPct: pctDe(com, x.t) }
      if (foco?.chave) { const i = x.ranking.findIndex(([ch]) => ch === foco.chave); it.foco = i >= 0 ? { pct: pctDe(x.ranking[i][1], x.t), t: r0(x.ranking[i][1]), posicao: i + 1 } : { pct: 0, t: 0, posicao: null } }
      return it
    }).sort((x, y) => y.t - x.t)
    if (foco?.chave) {
      const e = M.empresasRs.find(x => x.empresa === foco.chave)
      const com = itens.filter(x => x.foco?.t > 0)
      Object.assign(foco, e ? { t: r0(e.t), pct: e.pct, unidades: e.unidades, capacidadeT: e.capacidadeT, municipiosLider: e.municipiosLider, posicaoRS: M.empresasRs.slice().sort((x, y) => y.t - x.t).findIndex(x => x.empresa === foco.chave) + 1 } : { t: 0, pct: 0, unidades: 0, municipiosLider: 0 },
        { municipios: com.length,
          fortes: com.filter(x => x.t >= 5000).sort((x, y) => y.foco.pct - x.foco.pct).slice(0, 12).map(x => ({ codigoIbge: x.codigoIbge, municipio: x.municipio, pct: x.foco.pct, t: x.foco.t, posicao: x.foco.posicao, lider: x.lider?.empresa === foco.chave ? null : x.lider })),
          maiores: com.slice().sort((x, y) => y.foco.t - x.foco.t).slice(0, 12).map(x => ({ codigoIbge: x.codigoIbge, municipio: x.municipio, pct: x.foco.pct, t: x.foco.t, posicao: x.foco.posicao })),
          // onde ela já recebe algum grão mas outra empresa leva muito mais: a disputa mais perto de casa
          disputa: com.filter(x => x.foco.posicao > 1 && x.foco.pct >= 3 && x.t >= 20000).sort((x, y) => (y.lider.t - y.foco.t) - (x.lider.t - x.foco.t)).slice(0, 10)
            .map(x => ({ codigoIbge: x.codigoIbge, municipio: x.municipio, pct: x.foco.pct, posicao: x.foco.posicao, lider: x.lider })) })
    }
    const lideres = M.empresasRs.filter(e => e.municipiosLider > 0).map(e => ({ empresa: e.empresa, nome: e.nome, dono: e.dono, municipiosLider: e.municipiosLider, t: r0(e.t), pct: e.pct, unidades: e.unidades, capacidadeT: e.capacidadeT }))
    const maiores = M.empresasRs.slice().sort((x, y) => y.t - x.t).slice(0, 15).map(e => ({ empresa: e.empresa, nome: e.nome, dono: e.dono, t: r0(e.t), pct: e.pct, municipiosLider: e.municipiosLider, unidades: e.unidades, capacidadeT: e.capacidadeT }))
    return { totalT: r0(M.totalRS), municipios: itens.length, lideres, maiores, itens, foco, geradoEm: M.geradoEm,
      modelo: { alcanceKm: ORIGEM_ALCANCE, distanciaMinimaKm: ORIGEM_DMIN, potencial: 'safra média', fonte: 'armazéns da CONAB (SICARM) e potencial dos imóveis pela lavoura do satélite e o IBGE' } }
  }

  // ---------------------------------------------------------------------------------------------
  // Radar de oportunidades: os produtores da base de uma região (municípios, ou um raio em volta de uma unidade, de um
  // armazém ou de todas as unidades de uma empresa), sem os clientes do VAL, com uma nota de 0 a 100 que soma sinais
  // da base, cada um com o motivo por extenso:
  //   potencial (safra média) · crédito rural vencendo (vai precisar vender grão) · pivô novo ou irrigação · grão
  //   disputado (nenhuma empresa domina o imóvel; com empresa, o grão que hoje vai para as outras) · distância
  // Alerta socioambiental crítico tira pontos (e o motivo avisa). É triagem para a visita, não promessa de compra.
  // ---------------------------------------------------------------------------------------------
  const RADAR_DIAS = 120, RADAR_POT_MIN = 200

  // ---------------------------------------------------------------------------------------------
  // De quando é cada base: a fonte, a data em que foi baixada (ou o período dos dados) e o tamanho. Lê o cabeçalho dos
  // arquivos (os .tsv.gz grandes só até a 1ª linha) e o que já está carregado; refaz quando a base muda.
  // ---------------------------------------------------------------------------------------------
  let fontesCache = null
  function cabecalhoDoArquivo(nome) {
    try {
      const buf = fs.readFileSync(path.join(dataDir, nome))
      if (!nome.endsWith('.gz')) return JSON.parse(buf.toString('utf8'))
      const txt = zlib.gunzipSync(buf.subarray(0, 1 << 20), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8')
      const fim = txt.indexOf('\n')
      return JSON.parse(fim > 0 ? txt.slice(0, fim) : txt)
    } catch { return null }
  }
  function fontesDosDados() {
    const b = carregar()
    if (fontesCache?.base === b && fontesCache.embargos === embargosVivo.consultadoEm) return fontesCache.itens
    const itens = [], dia = s => (s ? String(s).slice(0, 10) : ''), num = v => Number(v || 0).toLocaleString('pt-BR')
    const add = (base, fonte, data, referencia = '', detalhe = '') => itens.push({ base, fonte, data: dia(data), referencia, detalhe })
    const ct = b.cab.contagem || {}
    add('Imóveis rurais (CAR e SIGEF)', 'SICAR (GeoServer público) e INCRA (Geoportal)', b.cab.geradoEm, 'cadastros vigentes no dia', `${num(ct.car)} CARs e ${num(ct.sigef)} parcelas SIGEF`)
    if (b.cab.camadas) add('Alertas socioambientais', 'INPE (PRODES, terras indígenas, unidades de conservação), ICMBio e IBAMA', b.cab.camadas.geradoEm, 'desmatamento desde 2009', `${num(ct.comAlertaSocioambiental)} imóveis com alerta`)
    if (embargosVivo.estado === 'ok') add('Embargos do IBAMA (ao vivo)', 'IBAMA, camada pública do PAMGIA', embargosVivo.consultadoEm, 'consultado na carga do servidor', `${num(embargosVivo.ativosRS)} embargos ativos no RS`)
    const merc = (b.cab.fontes || []).find(f => /^Mercado/.test(f)), safras = merc && (merc.match(/\b20\d\d\s*[–-]\s*20\d\d\b/) || [])[0]
    if (merc) add('Potencial e produtividade', 'IBGE, Produção Agrícola Municipal (e custeio do SICOR)', b.cab.geradoEm, safras ? `safras ${safras}` : '', 'safra média e ano bom por município')
    const mb = cabecalhoDoArquivo('mapbiomas-imoveis.tsv.gz'); if (mb) add('Cobertura e uso da terra', `MapBiomas, Coleção ${mb.colecao || ''}`.trim(), mb.geradoEm, mb.ano ? `mapa de ${mb.ano}` : '', 'lavoura, mata e pastagem por imóvel')
    const hi = cabecalhoDoArquivo('mapbiomas-historico.tsv.gz'); if (hi?.anos) add('Histórico do uso da terra', `MapBiomas, Coleção ${hi.colecao || ''}`.trim(), hi.geradoEm || mb?.geradoEm, `${hi.anos.base}, ${hi.anos.corte} e ${hi.anos.atual}`, 'antes e depois do marco de 2008 e do corte do EUDR')
    const pv = pivosBase(); if (pv) add('Pivôs centrais', (pv.fontes || [pv.fonte]).map(s => String(s).replace(/ \(.*?\)$/, '')).join('; '), pv.geradoEm, `até ${pv.ultimoLevantamento}`, `${num(pv.pivos.length)} pivôs`)
    const cr = creditoBase(); if (cr) add('Crédito rural por imóvel', 'Banco Central, microdados do SICOR', cr.geradoEm, cr.anos ? `emissões de ${cr.anos[0]} a ${cr.anos[cr.anos.length - 1]}` : '', `${num(Object.keys(cr.porCar || {}).length)} CARs com operação`)
    if (pre.credito) add('Crédito rural por município', 'Banco Central, Matriz de Dados do Crédito Rural', pre.credito.geradoEm, pre.credito.dadosAte ? `até ${pre.credito.dadosAte.split('-').reverse().join('/')}` : '', 'custeio por cultura')
    let arm = null; try { arm = armazensPontos ? JSON.parse(armazensPontos) : null } catch { arm = null }
    if (arm) add('Armazéns', 'CONAB, cadastro de unidades armazenadoras (SICARM)', (String(arm.fonte).match(/(\d{4}-\d{2}-\d{2})/) || [])[1] || '', 'cadastro vigente', `${num(arm.pontos?.length)} unidades de empresas e cooperativas com ponto`)
    const emp = empresas.info(); if (emp) add('Empresas do agro (CNPJ)', 'Receita Federal, dados abertos do CNPJ', emp.geradoEm, emp.edicao ? `edição ${emp.edicao.split('-').reverse().join('/')}` : '', `${num(emp.total)} estabelecimentos ativos no RS`)
    if (responsaveis) add('Responsáveis por embargos', 'IBAMA, dados abertos (termos de embargo)', responsaveis.geradoEm, '', 'nome; CNPJ só de empresa')
    if (outorgasArq) add('Outorgas de água', 'ANA, dados abertos do SNIRH', outorgasArq.geradoEm, 'outorgas estaduais e federais', `${num(outorgas.length)} outorgas no RS`)
    const ra = cabecalhoDoArquivo('rastros-nomes.tsv.gz'); if (ra) add('Nomes ligados a lugares', 'IBGE, CNEFE do Censo 2022, e OpenStreetMap', ra.geradoEm, 'Censo 2022', 'fazendas, sobrenomes, estradas e localidades')
    const re = cabecalhoDoArquivo('relevo-imoveis.tsv.gz'); if (re) add('Relevo por imóvel', String(re.fonte || 'Copernicus DEM').split(';')[0], re.geradoEm || '', 'modelo de 30 m', 'declividade e altitude')
    const so = cabecalhoDoArquivo('solos-imoveis.tsv.gz'); if (so) add('Solos por imóvel', String(so.fonte || 'IBGE'), so.geradoEm || '', so.versao ? `versão ${so.versao}` : '', 'mapa de solos 1:250.000')
    const est = pre.estrutura?.fontes
    if (est) for (const [k, rot] of [['censo', 'Censo Agropecuário'], ['pecuaria', 'Pecuária'], ['vtn', 'Valor da terra nua'], ['logistica', 'Logística']]) if (est[k]) add(rot, String(est[k]).replace(/\s*\(.*$/, ''), pre.estrutura.geradoEm, (String(est[k]).match(/\b(?:19|20)\d\d\b/g) || []).join(' e '), 'por município')
    fontesCache = { base: b, embargos: embargosVivo.consultadoEm, itens }
    return itens
  }
  // pivôs por imóvel (o centro do pivô dentro do CAR/parcela): calculado uma vez por base
  function pivosPorImovel() {
    const d = pivosBase(); if (!d) return new Map()
    if (d.porImovel && d.porImovelBase === carregar()) return d.porImovel
    const m = new Map()
    d.pivos.forEach((p, i) => { for (const x of buscarPonto(p[0], p[1], 0.05).dentro) { const l = m.get(x.r.id) || []; l.push(i); m.set(x.r.id, l) } })
    d.porImovel = m; d.porImovelBase = carregar()
    return m
  }
  // chance de cada empresa receber o grão de um ponto (modelo de gravidade), por célula de ~2 km
  const chancesCache = new Map()
  function chancesNoPonto(pt) {
    const A = armazensTodos(), C = armazensComNome(), CEL = 0.02, gx = Math.floor(pt[0] / CEL), gy = Math.floor(pt[1] / CEL), k = `${gx}|${gy}`
    if (chancesCache.has(k)) return chancesCache.get(k)
    const pc = [(gx + 0.5) * CEL, (gy + 0.5) * CEL], m = ORIGEM_ALCANCE / 110.57, mx = ORIGEM_ALCANCE / (111.32 * Math.cos(pc[1] * Math.PI / 180))
    let soma = 0; const por = new Map()
    for (const j of armazensNaCaixa([pc[0] - mx, pc[1] - m, pc[0] + mx, pc[1] + m])) {
      const a = A[j], dd = kmReta(pc, [a[1], a[0]]); if (dd > ORIGEM_ALCANCE) continue
      const w = (a[2] || 0) / Math.max(ORIGEM_DMIN, dd) ** 2; if (!(w > 0)) continue
      soma += w; por.set(C[j].chave, (por.get(C[j].chave) || 0) + w)
    }
    const l = soma ? [...por].map(([ch, w]) => [ch, w / soma]).sort((x, y) => y[1] - x[1]) : []
    if (chancesCache.size > 200000) chancesCache.clear()
    chancesCache.set(k, l)
    return l
  }
  async function radarOportunidades(f = {}) {
    const b = carregar(), ctx = await clientes(), P = prospectos(), C = armazensComNome()
    const limite = Math.min(300, Math.max(1, Number(f.limite) || 40)), potMin = Math.max(0, Number(f.potMin) || RADAR_POT_MIN)
    let centros = null, km = 0, cods = null, escopo = '', foco = null
    if (f.lugar) {
      km = Math.min(100, Math.max(5, Number(f.km) || 30))
      const r = await centrosDoPedido({ lugar: f.lugar, municipio: f.municipio || '' })
      centros = r.centros
      escopo = centros.length > 1 ? `${km} km das ${centros.length} unidades de ${centros[0].nome}` : `${km} km de ${centros[0].nome}${centros[0].municipio ? ` (${centros[0].municipio})` : ''}`
      if (centros[0].tipo === 'armazem' && centros[0].empresa) foco = { chave: centros[0].empresa, nome: centros[0].nome }
    } else {
      const lista = Array.isArray(f.municipios) ? f.municipios : String(f.municipios || f.municipio || '').split(',').map(s => s.trim()).filter(Boolean)
      cods = new Set(lista.map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Diga a região: os municípios ("radar de oportunidades em São Luiz Gonzaga") ou um raio ("oportunidades a 40 km da C.Vale de Júlio de Castilhos").', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
    }
    if (f.empresa && !foco) { const e = await chaveDaEmpresa(String(f.empresa)); if (e) foco = e }
    const pertoDe = pt => { let d = Infinity, ci = -1; for (let i = 0; i < (centros || []).length; i++) { const x = kmReta(centros[i].ponto, pt); if (x < d) { d = x; ci = i } } return { d, ci } }
    // candidatos: produtores da base com pino e potencial, na região, que ainda não são clientes
    const cand = []; let clientesFora = 0
    for (const p of P.lista) {
      if (!p.ponto || !((p.potT || 0) >= potMin)) continue
      let x = null
      if (centros) { x = pertoDe(p.ponto); if (x.d > km) continue } else if (!cods.has(p.mun)) continue
      if (ctx.clienteDe(p)) { clientesFora++; continue }
      cand.push({ p, x })
    }
    const pots = cand.map(c => c.p.potT).sort((a, c) => a - c), ref = Math.max(500, pots[Math.floor(pots.length * 0.9)] || 0)
    const cred = creditoBase(), hoje = hojeIso(), ate = maisDias(hoje, RADAR_DIAS), pivMap = pivosPorImovel(), PV = pivosBase()
    const nomeEmp = ch => C.find(x => x.chave === ch)?.nome || ch
    const tC = v => (v >= 1000 ? `${String(Math.round(v / 100) / 10).replace('.', ',')} mil t` : `${Math.round(v)} t`)
    const rC = v => (v >= 1e6 ? `R$ ${String(Math.round(v / 1e5) / 10).replace('.', ',')} mi` : `R$ ${Math.round(v / 1000)} mil`)
    const itens = cand.map(({ p, x }) => {
      const motivos = [], pontos = {}
      pontos.potencial = 35 * Math.min(1, Math.sqrt(p.potT / ref)); motivos.push(`~${tC(p.potT)} na safra média`)
      // crédito rural nos CARs dele vencendo nos próximos meses (operação contada uma vez)
      let credito = null
      if (cred) {
        const ops = new Map()
        for (const id of p.areas) { const r = b.porId.get(id), car = r?.f === 'CAR' ? r.car : r?.lk ? b.porId.get(r.lk)?.car : ''; for (const o of (car && cred.porCar[normCar(car)]) || []) if (o[1] >= hoje && o[1] <= ate) ops.set(o[7], o) }
        if (ops.size) {
          const l = [...ops.values()].sort((a, c) => (a[1] < c[1] ? -1 : 1)), valor = l.reduce((s, o) => s + (o[5] || 0), 0), o0 = operacaoObj(l[0], cred)
          credito = { valor: Math.round(valor), operacoes: l.length, vencimento: l[0][1], produto: o0.produto || o0.finalidade || '' }
          pontos.credito = valor >= 300000 ? 20 : valor >= 100000 ? 14 : 8
          motivos.push(`crédito de ${rC(valor)} vence a partir de ${l[0][1].split('-').reverse().join('/')}${credito.produto ? ` (${String(credito.produto).toLowerCase()})` : ''}`)
        }
      }
      // pivôs nas áreas dele: novo desde o levantamento da ANA (MapBiomas) ou irrigado
      let pivos = null
      if (PV) {
        const idx = [...new Set(p.areas.flatMap(id => pivMap.get(id) || []))].map(i => PV.pivos[i]).filter(pv => (pv[5] || 0) >= PV.ativoDesde)
        if (idx.length) {
          const novos = idx.filter(pv => pv[7] === 'mb')   // apareceu no MapBiomas depois do levantamento da ANA
          pivos = { n: idx.length, ha: Math.round(idx.reduce((s, pv) => s + pv[2], 0)), novos: novos.length }
          pontos.pivo = novos.length ? 15 : 8
          motivos.push(novos.length ? `${novos.length === 1 ? 'pivô novo' : `${novos.length} pivôs novos`} desde 2022 (investindo em irrigação)` : `irrigado: ${pivos.n === 1 ? '1 pivô' : `${pivos.n} pivôs`}, ${pivos.ha} ha`)
        }
      }
      // grão disputado no ponto dele
      const ch = chancesNoPonto(p.ponto), lider = ch[0] ? { empresa: ch[0][0], nome: nomeEmp(ch[0][0]), pct: Math.round(ch[0][1] * 1000) / 10 } : null
      let fatiaFoco = null
      if (foco) {
        fatiaFoco = Math.round((ch.find(([k]) => k === foco.chave)?.[1] || 0) * 1000) / 10
        pontos.disputa = 15 * (1 - fatiaFoco / 100)
        const outra = ch.find(([k]) => k !== foco.chave)
        if (fatiaFoco < 50) motivos.push(`~${Math.round(100 - fatiaFoco)}% do grão dele tende a ir para outras empresas${outra ? ` (${nomeEmp(outra[0])} ${Math.round(outra[1] * 100)}%)` : ''}`)
      } else if (lider) {
        pontos.disputa = 15 * (1 - lider.pct / 100)
        if (lider.pct < 35) motivos.push(`grão disputado: a empresa mais forte perto (${lider.nome}) leva só ${String(lider.pct).replace('.', ',')}%`)
      }
      // distância até o centro do pedido (raio) ou a unidade da empresa em foco mais perto
      let distKm = null, distRef = ''
      if (centros) { distKm = Math.round(x.d * 10) / 10; distRef = centros[x.ci]?.nome || ''; pontos.distancia = 10 * Math.max(0, 1 - x.d / km) }
      if (distKm != null && distKm <= km / 3) motivos.push(`a ${String(distKm).replace('.', ',')} km de ${distRef}`)
      if (p.risco === 'critico') { pontos.risco = -25; motivos.push('alerta socioambiental crítico (EUDR): confira antes de comprar') }
      const max = 35 + (cred ? 20 : 0) + (PV ? 15 : 0) + 15 + (centros ? 10 : 0)
      const nota = Math.max(0, Math.min(100, Math.round(Object.values(pontos).reduce((s, v) => s + v, 0) / max * 100)))
      return { ref: 'p', id: p.id, nome: p.nome, tipo: p.tipo, municipio: b.cab.municipios[p.mun] || '', codigoIbge: p.mun, ponto: p.ponto, potencialT: Math.round(p.potT), areaHa: Math.round(p.areaHa || 0), armazemT: p.armazemT || 0,
        nota, motivos, credito, pivos, lider, fatiaFoco, km: distKm, centro: distRef, risco: p.risco, pontos: Object.fromEntries(Object.entries(pontos).map(([k, v]) => [k, Math.round(v * 10) / 10])) }
    }).sort((x, y) => y.nota - x.nota || y.potencialT - x.potencialT)
    const top = itens.slice(0, limite)
    // roteiro com os 8 primeiros: sai do centro do pedido, da unidade da empresa em foco ou da nossa unidade mais perto
    const nossas = (await store.all('unidades')).filter(u => u.tipo === 'val' && Number.isFinite(u.lat) && Number.isFinite(u.lng))
    const semana = top.filter(x => x.ponto && x.risco !== 'critico').slice(0, 8)
    let saida = centros ? { lat: centros[0].ponto[1], lng: centros[0].ponto[0], nome: centros[0].nome } : null
    if (!saida && semana[0] && nossas.length) { const u = nossas.map(u => ({ u, d: kmReta(semana[0].ponto, [u.lng, u.lat]) })).sort((a, c) => a.d - c.d)[0]; if (u.d <= 100) saida = { lat: u.u.lat, lng: u.u.lng, nome: u.u.nome } }
    if (!saida && semana[0]) saida = { lat: semana[0].ponto[1], lng: semana[0].ponto[0], nome: `região de ${semana[0].municipio}` }
    const qs = saida && semana.length ? new URLSearchParams({ formato: 'pdf', tipo: 'roteiro', lat: String(saida.lat), lng: String(saida.lng), nome: saida.nome, km: '100', ids: semana.map(x => `p:${x.id}`).join(','), criterio: `radar de oportunidades (${escopo})` }) : null
    const soma = (l, k) => Math.round(l.reduce((s, x) => s + (x[k] || 0), 0))
    return {
      escopo, km, centro: centros ? { nome: centros[0].nome, municipio: centros.length === 1 ? centros[0].municipio || '' : '', lat: centros[0].ponto[1], lng: centros[0].ponto[0], unidades: centros.length, ids: centros.map(c => c.id).filter(Boolean) } : null, foco,
      total: { candidatos: itens.length, clientesFora, potencialT: soma(itens, 'potencialT'), comCredito: itens.filter(x => x.credito).length, creditoValor: Math.round(itens.reduce((s, x) => s + (x.credito?.valor || 0), 0)),
        comPivo: itens.filter(x => x.pivos).length, comPivoNovo: itens.filter(x => x.pivos?.novos).length, criticos: itens.filter(x => x.risco === 'critico').length, potencialTopT: soma(top, 'potencialT') },
      itens: top, roteiroUrl: qs ? `/api/geo/val/arquivo?${qs.toString()}` : '',
      modelo: { potencialMinT: potMin, creditoDias: RADAR_DIAS, pesos: { potencial: 35, credito: 20, pivo: 15, disputa: 15, distancia: centros ? 10 : 0, alertaCritico: -25 } }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Carteira em risco: os clientes do VAL (com pino ou área vinculada) mais expostos a levar o grão para um concorrente,
  // com uma nota de risco de 0 a 100 e o motivo de cada ponto:
  //   concorrente forte no ponto dele (modelo de gravidade; com empresa de referência, o grão que tende a ir para as
  //   outras) · tempo sem contato (interações do VAL) · sem intenção de venda aberta · crédito rural vencendo (vai
  //   vender grão) · unidade de concorrente bem mais perto que a nossa (unidades do VAL cadastradas ou da empresa)
  // O grão em jogo é o potencial × risco. Cada cliente sai com a ação sugerida. É triagem para a equipe, não previsão.
  // ---------------------------------------------------------------------------------------------
  const RISCO_DIAS_CREDITO = 120, RISCO_CAP_CONC = 3000
  async function carteiraEmRisco(f = {}) {
    const b = carregar(), A = armazensTodos(), C = armazensComNome()
    const [produtores, links, inter, intencoes, unidades] = await Promise.all([store.all('producers'), vinculos(), store.all('interactions'), store.all('intents'), store.all('unidades')])
    const limite = Math.min(300, Math.max(1, Number(f.limite) || 40))
    let centros = null, km = 0, cods = null, escopo = 'toda a carteira', foco = null
    if (f.lugar) {
      km = Math.min(150, Math.max(5, Number(f.km) || 50))
      const r = await centrosDoPedido({ lugar: f.lugar, municipio: f.municipio || '' })
      centros = r.centros
      escopo = centros.length > 1 ? `${km} km das ${centros.length} unidades de ${centros[0].nome}` : `${km} km de ${centros[0].nome}${centros[0].municipio ? ` (${centros[0].municipio})` : ''}`
      if (centros[0].tipo === 'armazem' && centros[0].empresa) foco = { chave: centros[0].empresa, nome: centros[0].nome }
    } else if (f.municipios || f.municipio) {
      const lista = Array.isArray(f.municipios) ? f.municipios : String(f.municipios || f.municipio || '').split(',').map(s => s.trim()).filter(Boolean)
      cods = new Set(lista.map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Não achei esse município no RS.', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
    }
    if (f.empresa && !foco) { const e = await chaveDaEmpresa(String(f.empresa)); if (e) foco = e; else foco = { naoAchada: true, busca: String(f.empresa) } }
    const focoOk = foco && !foco.naoAchada ? foco : null
    // nossas unidades: as do VAL cadastradas no mapa e, com empresa de referência, os armazéns dela
    const nossas = [...unidades.filter(u => u.tipo === 'val' && Number.isFinite(u.lat) && Number.isFinite(u.lng)).map(u => ({ nome: u.nome, ponto: [u.lng, u.lat] })),
      ...(focoOk ? C.filter(x => x.chave === focoOk.chave).map(x => ({ nome: `${x.nome}${A[x.i][6] ? ` (${b.cab.municipios[A[x.i][6]] || ''})` : ''}`, ponto: [A[x.i][1], A[x.i][0]] })) : [])]
    const porProdutor = new Map(); for (const l of links) { if (!porProdutor.has(l.producerId)) porProdutor.set(l.producerId, []); porProdutor.get(l.producerId).push(l.imovelId) }
    const ultimo = new Map(); for (const x of inter) { const d = String(x.occurredAt || x.createdAt || '').slice(0, 10); if (d && (!ultimo.has(x.producerId) || d > ultimo.get(x.producerId))) ultimo.set(x.producerId, d) }
    const ativa = new Set(intencoes.filter(x => !['closed', 'cancelled'].includes(x.status)).map(x => x.producerId))
    const cred = creditoBase(), hoje = hojeIso(), ateCred = maisDias(hoje, RISCO_DIAS_CREDITO)
    const nomeEmp = ch => C.find(x => x.chave === ch)?.nome || ch
    const tC = v => (v >= 1000 ? `${String(Math.round(v / 100) / 10).replace('.', ',')} mil t` : `${Math.round(v)} t`)
    const rC = v => (v >= 1e6 ? `R$ ${String(Math.round(v / 1e5) / 10).replace('.', ',')} mi` : `R$ ${Math.round(v / 1000)} mil`)
    const diasDesde = d => Math.max(0, Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 864e5))
    let semLocal = 0
    const itens = []
    for (const p of produtores) {
      if (p.uf && p.uf !== 'RS') continue
      const ids = contaveis(porProdutor.get(p.id) || []), rs = ids.map(id => b.porId.get(id)).filter(Boolean)
      const ponto = Number.isFinite(p.lat) && Number.isFinite(p.lng) ? [p.lng, p.lat] : rs.find(r => r.c)?.c || null
      if (!ponto) { semLocal++; continue }
      let x = null
      if (centros) { let d = Infinity; for (const c of centros) d = Math.min(d, kmReta(c.ponto, ponto)); if (d > km) continue; x = d }
      else if (cods) { const cod = codigoDe(b, p.municipality || ''); if (!cods.has(cod) && !rs.some(r => cods.has(r.mun))) continue }
      // potencial das áreas vinculadas; sem área, o volume declarado no cadastro (estimatedVolumeT já vem em toneladas)
      const potT = rs.reduce((s, r) => s + (r.pot?.med || 0), 0) || Number(p.estimatedVolumeT) || 0
      const motivos = [], pontos = {}, acoes = []
      // concorrência no ponto dele
      const ch = chancesNoPonto(ponto)
      let concorrente = null, fatiaFoco = null
      if (focoOk) {
        fatiaFoco = Math.round((ch.find(([k]) => k === focoOk.chave)?.[1] || 0) * 1000) / 10
        const outra = ch.find(([k]) => k !== focoOk.chave); if (outra) concorrente = { nome: nomeEmp(outra[0]), pct: Math.round(outra[1] * 1000) / 10 }
        pontos.concorrencia = 30 * (1 - fatiaFoco / 100)
        if (fatiaFoco < 50) motivos.push(`~${Math.round(100 - fatiaFoco)}% do grão dele tende a ir para outras empresas${concorrente ? ` (${concorrente.nome} ${String(concorrente.pct).replace('.', ',')}%)` : ''}`)
      } else if (ch[0]) {
        concorrente = { nome: nomeEmp(ch[0][0]), pct: Math.round(ch[0][1] * 1000) / 10 }
        pontos.concorrencia = 30 * ch[0][1]
        if (ch[0][1] >= 0.3) motivos.push(`${concorrente.nome} leva ${String(concorrente.pct).replace('.', ',')}% do grão no ponto dele`)
      }
      // contato
      // último contato: a interação mais recente ou o "último contato" do cadastro, o que for mais novo
      const doCad = p.lastContactAt ? String(p.lastContactAt).slice(0, 10) : '', ult = [ultimo.get(p.id) || '', doCad].sort().pop() || null, dias = ult ? diasDesde(ult) : null
      pontos.contato = dias == null ? 25 : 25 * Math.min(1, dias / 180)
      if (dias == null) { motivos.push('nenhum contato registrado no VAL'); acoes.push('visitar: nenhum contato registrado') }
      else if (dias >= 60) { motivos.push(`sem contato há ${dias} dias`); acoes.push(`visitar: último contato em ${ult.split('-').reverse().join('/')}`) }
      // intenção de venda aberta
      const temIntencao = ativa.has(p.id)
      if (!temIntencao) { pontos.intencao = 10; motivos.push('sem intenção de venda aberta'); if (!acoes.length) acoes.push('abrir a intenção de venda da próxima safra') }
      // crédito rural vencendo nos CARs dele
      let credito = null
      if (cred && rs.length) {
        const ops = new Map()
        for (const r of rs) { const car = r.f === 'CAR' ? r.car : r.lk ? b.porId.get(r.lk)?.car : ''; for (const o of (car && cred.porCar[normCar(car)]) || []) if (o[1] >= hoje && o[1] <= ateCred) ops.set(o[7], o) }
        if (ops.size) {
          const l = [...ops.values()].sort((a, c) => (a[1] < c[1] ? -1 : 1)), valor = l.reduce((s, o) => s + (o[5] || 0), 0)
          credito = { valor: Math.round(valor), operacoes: l.length, vencimento: l[0][1] }
          pontos.credito = 15; motivos.push(`crédito de ${rC(valor)} vence a partir de ${l[0][1].split('-').reverse().join('/')} (vai vender grão)`)
          acoes.push(`oferecer compra ou troca antes de ${l[0][1].split('-').reverse().join('/')}`)
        }
      }
      // unidade de concorrente bem mais perto que a nossa
      let nossa = null, maisPerto = null
      if (nossas.length) {
        nossa = nossas.map(u => ({ nome: u.nome, km: Math.round(kmReta(ponto, u.ponto) * 10) / 10 })).sort((a, c) => a.km - c.km)[0]
        const mx = 60 / 110.57, mxl = 60 / (111.32 * Math.cos(ponto[1] * Math.PI / 180))
        for (const j of armazensNaCaixa([ponto[0] - mxl, ponto[1] - mx, ponto[0] + mxl, ponto[1] + mx])) {
          const a = A[j]; if ((a[2] || 0) < RISCO_CAP_CONC || (focoOk && C[j].chave === focoOk.chave)) continue
          const d = kmReta(ponto, [a[1], a[0]]); if (!maisPerto || d < maisPerto.km) maisPerto = { nome: C[j].nome, km: Math.round(d * 10) / 10, municipio: b.cab.municipios[a[6]] || '' }
        }
        if (maisPerto && maisPerto.km + 5 < nossa.km) {
          pontos.distancia = 20 * Math.min(1, (nossa.km - maisPerto.km) / 30)
          motivos.push(`${maisPerto.nome} fica a ${String(maisPerto.km).replace('.', ',')} km; a nossa unidade mais perto, a ${String(nossa.km).replace('.', ',')} km`)
          acoes.push(`reforçar a condição comercial: a ${maisPerto.nome} está mais perto`)
        }
      }
      const max = 30 + 25 + 10 + (cred ? 15 : 0) + (nossas.length ? 20 : 0)
      const risco = Math.max(0, Math.min(100, Math.round(Object.values(pontos).reduce((s, v) => s + v, 0) / max * 100)))
      itens.push({ ref: 'v', id: p.id, nome: p.name, municipio: p.municipality || b.cab.municipios[rs[0]?.mun] || '', consultor: p.consultant || '', relacionamento: p.relationship || '', ponto,
        potencialT: Math.round(potT), areas: rs.length, risco, emJogoT: Math.round(potT * risco / 100), motivos, acao: acoes[0] || 'manter o contato', ultimoContato: ult, diasSemContato: dias, intencaoAberta: temIntencao,
        credito, concorrente, fatiaFoco, nossaUnidade: nossa, concorrenteMaisPerto: maisPerto, km: x != null ? Math.round(x * 10) / 10 : null, pontos: Object.fromEntries(Object.entries(pontos).map(([k, v]) => [k, Math.round(v * 10) / 10])) })
    }
    itens.sort((x, y) => y.emJogoT - x.emJogoT || y.risco - x.risco)
    const top = itens.slice(0, limite), soma = (l, k) => Math.round(l.reduce((s, x) => s + (x[k] || 0), 0))
    // roteiro com os 8 de mais grão em jogo
    const semana = top.filter(x => x.risco >= 40).slice(0, 8)
    const saida = centros ? { lat: centros[0].ponto[1], lng: centros[0].ponto[0], nome: centros[0].nome } : semana[0] && nossas.length ? (() => { const u = nossas.map(u => ({ u, d: kmReta(semana[0].ponto, u.ponto) })).sort((a, c) => a.d - c.d)[0]; return u.d <= 100 ? { lat: u.u.ponto[1], lng: u.u.ponto[0], nome: u.u.nome } : null })() : null
    const s0 = saida || (semana[0] ? { lat: semana[0].ponto[1], lng: semana[0].ponto[0], nome: `região de ${semana[0].municipio || semana[0].nome}` } : null)
    const qs = s0 && semana.length ? new URLSearchParams({ formato: 'pdf', tipo: 'roteiro', lat: String(s0.lat), lng: String(s0.lng), nome: s0.nome, km: '100', ids: semana.map(x => `v:${x.id}`).join(','), criterio: `carteira em risco (${escopo})` }) : null
    return {
      escopo, km, centro: centros ? { nome: centros[0].nome, municipio: centros.length === 1 ? centros[0].municipio || '' : '', lat: centros[0].ponto[1], lng: centros[0].ponto[0], unidades: centros.length, ids: centros.map(c => c.id).filter(Boolean) } : null,
      foco, nossasUnidades: nossas.length,
      total: { clientes: itens.length, semLocal, potencialT: soma(itens, 'potencialT'), emJogoT: soma(itens, 'emJogoT'), altoRisco: itens.filter(x => x.risco >= 60).length,
        semContato90: itens.filter(x => x.diasSemContato == null || x.diasSemContato >= 90).length, semIntencao: itens.filter(x => !x.intencaoAberta).length, comCredito: itens.filter(x => x.credito).length,
        concorrenteMaisPerto: itens.filter(x => x.pontos.distancia).length },
      itens: top, roteiroUrl: qs ? `/api/geo/val/arquivo?${qs.toString()}` : '',
      modelo: { pesos: { concorrencia: 30, contato: 25, intencao: 10, credito: cred ? 15 : 0, distancia: nossas.length ? 20 : 0 }, creditoDias: RISCO_DIAS_CREDITO, contatoDiasMax: 180, capacidadeMinimaConcorrenteT: RISCO_CAP_CONC }
    }
  }

  // Plano de ação para atender os produtores da área de um concorrente: quem defender, quem conquistar, o que fazer,
  // quando (o crédito rural vencendo adianta a visita) e as metas. Prioridade A: nossos clientes na área dele;
  // B: grão dividido (chance do concorrente abaixo de 25%: numa região com muitos armazéns, ninguém passa muito disso)
  // e muito potencial; C: dividido, menor; D: um quarto ou mais do grão tende a ir para ele.
  const PRIORIDADES = {
    A: { titulo: 'Defender', descricao: 'clientes do VAL na área do concorrente' },
    B: { titulo: 'Conquistar primeiro', descricao: 'grão dividido entre armazéns e potencial alto (1.000 t ou mais na safra média)' },
    C: { titulo: 'Conquistar aos poucos', descricao: 'grão dividido, potencial menor' },
    D: { titulo: 'Relacionamento de longo prazo', descricao: 'um quarto ou mais do grão tende a ir para o concorrente' }
  }
  function planoDeAcao(o) {
    const itens = o.quem.filter(q => q.t >= 30).map(q => {
      const dividido = q.chancePct < 25, perto = q.km <= 10
      const prioridade = q.cliente ? 'A' : dividido && q.potencialT >= 1000 ? 'B' : dividido ? 'C' : 'D'
      const acao = { A: 'Visita de relacionamento; rever condições de recebimento, frete e armazenagem antes da colheita.',
        B: 'Visita comercial com proposta de recebimento e frete; mostrar a unidade mais perto.',
        C: 'Contato do consultor e oferta de insumos ou recebimento de parte da safra.',
        D: perto ? 'Fica perto da unidade do concorrente: relacionamento, assistência técnica e insumos.' : 'Abordar com diferencial (preço, frete, prazo de pagamento).' }[prioridade]
      const quando = q.credito?.primeiroVencimento ? `antes de ${dataBr(q.credito.primeiroVencimento)} (vence o custeio)` : { A: 'nas próximas 2 semanas', B: 'nas próximas 4 semanas', C: 'neste trimestre', D: 'no próximo semestre' }[prioridade]
      return { ...q, prioridade, acao, quando }
    }).sort((x, y) => x.prioridade.localeCompare(y.prioridade) || (y.credito ? 1 : 0) - (x.credito ? 1 : 0) || y.t - x.t)
    const resumo = Object.entries(PRIORIDADES).map(([k, p]) => { const l = itens.filter(x => x.prioridade === k); return { prioridade: k, ...p, produtores: l.length, t: l.reduce((s, x) => s + x.t, 0), potencialT: l.reduce((s, x) => s + x.potencialT, 0), comCreditoVencendo: l.filter(x => x.credito).length } })
    const contestavel = resumo.filter(r => r.prioridade === 'B' || r.prioridade === 'C').reduce((s, r) => s + r.t, 0)
    const metas = [
      ...(resumo[0].produtores ? [`Manter ${resumo[0].produtores === 1 ? 'o cliente' : `os ${resumo[0].produtores} clientes`} do VAL da área (${Math.round(resumo[0].t).toLocaleString('pt-BR')} t que hoje tendem a ir para o concorrente).`] : []),
      `Trazer 10% do grão disputado (prioridades B e C): ${Math.round(contestavel * 0.1).toLocaleString('pt-BR')} t por safra média.`,
      `Visitar as prioridades A e B em até 4 semanas, começando por quem tem crédito vencendo.`
    ]
    return { prioridades: resumo, metas, itens }
  }

  // ---------------------------------------------------------------------------------------------
  // Roteiro de visitas: os produtores do raio escolhidos pelos filtros (os de maior potencial, ou os clientes do VAL
  // mais perto) na ordem mais curta a partir da unidade, ida e volta, com km e tempo estimados e os links de navegação.
  // Pedido: lugar/municipio ou lat/lng, km, paradas (até 20), quem=base|clientes, nc, tp, potMin, areaMin, volta=0,
  // minVisita (minutos por visita).
  // ---------------------------------------------------------------------------------------------
  async function roteiroVisitas(pd = {}) {
    const km = Math.min(100, Math.max(1, Number(pd.km) || 30)), n = Math.min(20, Math.max(1, Math.round(Number(pd.paradas) || 10)))
    const voltar = !(pd.volta === '0' || pd.volta === false), minVisita = Math.min(240, Math.max(10, Number(pd.minVisita) || 40))
    const soClientes = pd.quem === 'clientes', nc = pd.nc === '1' || pd.nc === true
    const { centros, alternativas } = await centrosDoPedido({ lugar: pd.lugar || '', municipio: pd.municipio || '', lat: Number(pd.lat), lng: Number(pd.lng), todas_as_unidades: false })
    // ponto vindo do raio de captação: o nome do lugar que o usuário abriu vai para o título
    const c = { ...centros[0], ...(pd.nome && centros[0].tipo === 'ponto' ? { nome: String(pd.nome).slice(0, 80) } : {}) }
    const r = pd.ids ? { itens: [], clientesVal: [], total: 0 } : await produtoresNoRaio({ centros: [c], km, tipo: pd.tp || '', soNaoClientes: nc, potMin: Number(pd.potMin) || 0, areaMin: Number(pd.areaMin) || 0, ordenar: 'potencial', limite: soClientes ? 0 : n })
    // com credito=1: as paradas são quem tem mais crédito rural vencendo na janela (de/ate, finalidade, produto)
    const porCredito = pd.credito === '1' || pd.credito === true
    const cred = porCredito ? await vencimentosCredito({ lat: c.ponto[1], lng: c.ponto[0], nome: c.nome, km, de: pd.de, ate: pd.ate, finalidade: pd.finalidade || '', produto: pd.produto || '', nc, soClientes }) : null
    // ids=p:…,v:…,i:… (vindos do plano de ação): as paradas são exatamente esses produtores ou imóveis
    const porIds = pd.ids ? String(pd.ids).split(',').map(s => s.trim()).filter(Boolean).slice(0, 20) : null
    const escolhidosIds = porIds ? await (async () => {
      const b = carregar(), P = prospectos(), ctx = await clientes(), links = await vinculos()
      return porIds.map(ref => {
        const tp = ref.slice(0, 1), id = ref.slice(2)
        if (tp === 'p') { const pr = P.porId.get(id); const cl = pr && ctx.clienteDe(pr); return pr?.ponto ? { ref: 'p', id, nome: pr.nome, tipo: pr.tipo, municipio: b.cab.municipios[pr.mun] || '', ponto: pr.ponto, cliente: cl ? (cl.nome || 'sim') : '' } : null }
        if (tp === 'v') { const pv = ctx.produtores.find(x => x.id === id); if (!pv) return null; const pt = Number.isFinite(pv.lat) && Number.isFinite(pv.lng) ? [pv.lng, pv.lat] : links.filter(l => l.producerId === id).map(l => b.porId.get(l.imovelId)?.c).find(Boolean); return pt ? { ref: 'v', id, nome: pv.name, tipo: 'cliente', municipio: pv.municipality || '', ponto: pt, cliente: 'sim' } : null }
        if (tp === 'i') { const r = b.porId.get(id); return r?.c ? { ref: 'i', id, nome: r.nome || 'Imóvel sem nome no CAR', tipo: 'imovel', municipio: r.municipio, ponto: r.c, cliente: '' } : null }
        return null
      }).filter(Boolean)
    })() : null
    const escolhidos = escolhidosIds ? escolhidosIds
      : cred
      ? cred.itens.filter(x => x.ponto).slice(0, n).map(x => ({ ref: x.ref, id: x.id, nome: x.nome, tipo: x.tipo, municipio: x.municipio, ponto: x.ponto, cliente: x.cliente, creditoVencendo: x.valor, vence: x.primeiroVencimento, produtosCredito: x.produtos }))
      : soClientes
        ? r.clientesVal.slice(0, n).map(x => ({ ref: 'v', id: x.id, nome: x.nome, tipo: 'cliente', municipio: x.municipio, ponto: x.ponto, cliente: 'sim', relacionamento: x.relacionamento || '' }))
        : r.itens.filter(x => x.ponto).slice(0, n).map(x => ({ ref: 'p', id: x.id, nome: x.nome, tipo: x.tipo, municipio: x.municipio, ponto: x.ponto, areaHa: x.areaHa, potencialT: Math.round(x.potencialT || 0), cliente: x.cliente ? (x.cliente.nome || 'sim') : '' }))
    const ordem = ordenarParadas(c.ponto, escolhidos.map(x => x.ponto), { voltar }), ord = ordem.map(i => escolhidos[i])
    const m = medirRota(c.ponto, ord.map(x => x.ponto), { voltar, minutosPorVisita: minVisita })
    const r1 = v => Math.round(v * 10) / 10, r6 = v => Math.round(v * 1e6) / 1e6
    let relogio = 0
    const paradas = ord.map((x, i) => {
      relogio += m.trechos[i].kmTrecho / VELOCIDADE_KMH * 60
      const chegadaMin = Math.round(relogio); relogio += minVisita
      const lat = r6(x.ponto[1]), lng = r6(x.ponto[0])
      return { ordem: i + 1, ...x, lat, lng, kmDaSaida: r1(kmReta(c.ponto, x.ponto)), kmTrecho: r1(m.trechos[i].kmTrecho), kmAcumulado: r1(m.trechos[i].kmAcumulado), chegadaMin, chegada: horasTxt(chegadaMin), mapa: linkMapa(lat, lng) }
    })
    const fmtN = v => Math.round(v).toLocaleString('pt-BR')
    const criterio = escolhidosIds ? `os ${paradas.length} produtores escolhidos${pd.criterio ? ` (${String(pd.criterio).slice(0, 120)})` : ''}`
      : cred ? `os ${paradas.length} com mais crédito rural vencendo de ${dataBr(cred.de)} a ${dataBr(cred.ate)}${pd.finalidade || pd.produto ? ` (${[pd.finalidade, pd.produto].filter(Boolean).join(' de ')})` : ''}, a até ${km} km${nc ? ', que ainda não são clientes' : soClientes ? ', só clientes do VAL' : ''}`
      : soClientes ? `os ${paradas.length} clientes do VAL mais perto, a até ${km} km`
      : `os ${paradas.length} de maior potencial a até ${km} km${nc ? ' que ainda não são clientes' : ''}${pd.tp === 'empresa' ? ', só empresas' : pd.tp === 'pessoa' ? ', só pessoas' : ''}${Number(pd.areaMin) ? `, acima de ${fmtN(pd.areaMin)} ha` : ''}${Number(pd.potMin) ? `, acima de ${fmtN(pd.potMin)} t` : ''}`
    return {
      inicio: { id: c.id, nome: c.nome, tipo: c.rotulo, municipio: c.municipio || '', lat: r6(c.ponto[1]), lng: r6(c.ponto[0]), ...(c.alerta ? { alerta: c.alerta } : {}) },
      alternativas: (alternativas || []).slice(0, 4).map(a => ({ nome: a.nome, municipio: a.municipio || '' })),
      km, criterio, soClientes, porCredito, voltar, minutosPorVisita: minVisita, candidatos: escolhidosIds ? escolhidosIds.length : cred ? cred.itens.length : soClientes ? r.clientesVal.length : r.total, paradas,
      ...(cred ? { creditoVencendo: paradas.reduce((s, x) => s + (x.creditoVencendo || 0), 0) } : {}),
      voltaKm: r1(m.voltaKm), totalKm: r1(m.totalKm), minutosEstrada: Math.round(m.minutosEstrada), minutosVisitas: Math.round(m.minutosVisitas), minutosTotal: Math.round(m.minutosTotal),
      potencialT: paradas.reduce((s, x) => s + (x.potencialT || 0), 0),
      links: linksGoogleMaps(c.ponto, ord.map(x => x.ponto), { voltar, nomeInicio: 'Saída' }), fatorEstrada: FATOR_ESTRADA, velocidadeKmh: VELOCIDADE_KMH
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Lista de produtores com as áreas, matrículas e coordenadas: o arquivo que a VAL gera (Excel, CSV ou PDF).
  // Pedido (o mesmo da resposta da VAL): tipo raio | municipio | nome | matricula, com lugar, municipio, km e filtros.
  // ---------------------------------------------------------------------------------------------
  const COLUNAS_LISTA = [
    { titulo: 'Produtor', chave: 'produtor', largura: 34 }, { titulo: 'Tipo', chave: 'tipo', largura: 9 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 16 },
    { titulo: 'Distância (km)', chave: 'km', tipo: 'numero', largura: 12 }, { titulo: 'Rumo', chave: 'rumo', largura: 10 },
    { titulo: 'Imóvel', chave: 'imovel', largura: 32 }, { titulo: 'Fonte', chave: 'fonte', largura: 8 }, { titulo: 'Código do CAR', chave: 'car', largura: 44 },
    { titulo: 'Parcela SIGEF', chave: 'parcela', largura: 38 }, { titulo: 'Matrícula(s)', chave: 'matriculas', largura: 20 }, { titulo: 'Cartório (CNS)', chave: 'cns', largura: 12 },
    { titulo: 'Município', chave: 'municipio', largura: 20 }, { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 11 }, { titulo: 'Lavoura est. (ha)', chave: 'lavouraHa', tipo: 'numero', largura: 13 },
    { titulo: 'Potencial do produtor, safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 16 }, { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 },
    { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }
  ]
  const linkMapa = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`
  function linhaDeArea(r, base) {
    const b = carregar(), car = r.f === 'CAR' ? r.car : (r.lk ? b.porId.get(r.lk)?.car : '') || ''
    const lat = r.c ? Math.round(r.c[1] * 1e6) / 1e6 : null, lng = r.c ? Math.round(r.c[0] * 1e6) / 1e6 : null
    return { ...base, imovel: r.nome || (r.f === 'CAR' ? `CAR ${r.car}` : `Parcela SIGEF ${r.parcela || r.id}`), fonte: r.f, car, parcela: r.parcela || '', matriculas: (r.mats?.length ? r.mats : r.mat ? [r.mat] : []).join(', '),
      cns: r.cns || '', municipio: r.municipio, areaHa: Math.round((r.a || 0) * 100) / 100, lavouraHa: Math.round((r.lav || 0) * 10) / 10, lat, lng, mapa: lat != null ? linkMapa(lat, lng) : '' }
  }
  async function listaParaArquivo(pd) {
    const b = carregar(), ctx = await clientes(), linhas = [], max = 4000
    let titulo = '', subtitulo = '', resumo = ''
    const prodLinhas = (p, extra = {}) => {
      const base = { produtor: p.nome, tipo: p.tipo === 'empresa' ? 'empresa' : 'pessoa', cliente: p.cliente ? `sim (${p.cliente.nome || p.cliente})` : '', potencialT: Math.round(p.potencialT || 0), ...extra }
      const areas = (prospectos().porId.get(p.id)?.areas || []).map(id => b.porId.get(id)).filter(Boolean)
      if (!areas.length) { const lat = p.ponto ? Math.round(p.ponto[1] * 1e6) / 1e6 : null, lng = p.ponto ? Math.round(p.ponto[0] * 1e6) / 1e6 : null; linhas.push({ ...base, imovel: '(sem área no CAR/SIGEF)', municipio: p.municipio, lat, lng, mapa: lat != null ? linkMapa(lat, lng) : '' }); return }
      for (const r of areas) linhas.push(linhaDeArea(r, base))
    }
    const valLinhas = async (lista, extra = x => ({})) => {
      const links = await vinculos()
      for (const c of lista) {
        const base = { produtor: c.nome, tipo: 'cliente', cliente: 'sim', ...extra(c) }, ids = contaveis(links.filter(l => l.producerId === c.id).map(l => l.imovelId))
        if (!ids.length) { const pt = c.ponto; linhas.push({ ...base, imovel: '(sem área vinculada)', municipio: c.municipio, lat: pt ? pt[1] : null, lng: pt ? pt[0] : null, mapa: pt ? linkMapa(pt[1], pt[0]) : '' }); continue }
        for (const id of ids) linhas.push(linhaDeArea(b.porId.get(id), base))
      }
    }
    if (pd.tipo === 'raio') {
      const km = Math.min(100, Math.max(1, Number(pd.km) || 30))
      const { centros, unidadesDaEmpresa } = await centrosDoPedido({ lugar: pd.lugar || '', municipio: pd.municipio || '', lat: Number(pd.lat), lng: Number(pd.lng), todas_as_unidades: pd.todas === '1' ? true : pd.todas === '0' ? false : null })
      const r = await produtoresNoRaio({ centros, km, tipo: pd.tp || '', soNaoClientes: pd.nc === '1', potMin: Number(pd.potMin) || 0, areaMin: Number(pd.areaMin) || 0, ordenar: pd.ord === 'distancia' ? 'distancia' : 'potencial', limite: 1000 })
      for (const p of r.itens) prodLinhas(p, { km: p.km, rumo: p.rumo })
      await valLinhas(r.clientesVal, c => ({ km: c.km, rumo: c.rumo }))
      titulo = `Produtores a ${km} km de ${centros.length > 1 ? `${centros[0].nome} (${centros.length} unidades)` : centros[0].nome}`
      subtitulo = centros.length > 1 ? `Centro do raio: as ${centros.length} unidades com armazém na CONAB${unidadesDaEmpresa > centros.length ? ` (de ${unidadesDaEmpresa})` : ''}` : `${centros[0].rotulo}${centros[0].municipio ? ` · ${centros[0].municipio}` : ''}`
      resumo = `${r.total} produtores da base com pino somam ${Math.round(r.potencialT).toLocaleString('pt-BR')} t na safra média; ${r.naoClientes} ainda não são clientes. ${r.clientesVal.length} clientes do VAL no raio.`
    } else if (pd.tipo === 'municipio') {
      const cod = codigoDe(b, pd.municipio || ''); if (!b.cab.municipios[cod]) throw domainError('Município fora da base.', 404)
      const lista = filtrarProspectos(prospectos().lista, { municipios: [cod], tipo: pd.tp || '', areaMin: Number(pd.areaMin) || 0, potMin: Number(pd.potMin) || 0, naoClientes: pd.nc === '1', ordenar: 'potencial' }, { clienteDe: ctx.clienteDe })
      for (const x of lista.slice(0, 1000)) prodLinhas(resumoProspecto(x.p, x.cliente))
      const clientesMun = ctx.produtores.filter(p => codigoDe(b, p.municipality) === cod).map(p => ({ id: p.id, nome: p.name, municipio: p.municipality, ponto: Number.isFinite(p.lat) && Number.isFinite(p.lng) ? [p.lng, p.lat] : null }))
      if (pd.nc !== '1') await valLinhas(clientesMun)
      titulo = `Produtores em ${b.cab.municipios[cod]}${pd.nc === '1' ? ' que ainda não são clientes' : ''}`
      resumo = `${lista.length} produtores da base${pd.nc === '1' ? ' sem vínculo com o VAL' : ''} e ${pd.nc === '1' ? 0 : clientesMun.length} clientes do VAL no município.`
    } else if (pd.tipo === 'nome' || pd.tipo === 'matricula') {
      const achados = pd.tipo === 'nome' ? (await buscarTudo(pd.nome || '', pd.municipio || '')).itens.slice(0, 300).map(x => x.r) : buscarMatricula(pd.numero || '', pd.municipio || '').itens.slice(0, 300)
      for (const r of achados) { const ps = ctx.vinc.get(r.id) || []; linhas.push(linhaDeArea(r, { produtor: r.nome || '', tipo: r.f === 'SIGEF' ? 'parcela' : 'imóvel', cliente: ps.length ? `sim (${ps.map(id => ctx.nomes.get(id) || id).join(', ')})` : '' })) }
      titulo = pd.tipo === 'nome' ? `Áreas ligadas a “${pd.nome}”` : `Matrícula ${pd.numero}${pd.municipio ? ` em ${pd.municipio}` : ''}`
      resumo = `${achados.length} ${achados.length === 1 ? 'área' : 'áreas'} na base.`
    } else throw domainError('Pedido de arquivo inválido.', 422)
    return { titulo, subtitulo, resumo, colunas: COLUNAS_LISTA, linhas: linhas.slice(0, max), cortada: linhas.length > max }
  }
  // a ficha do produtor em blocos: os mesmos para o PDF (destaques, quadros e a tabela das áreas) e para o Excel
  // (aba Ficha com item e valor, aba Áreas com uma linha por imóvel)
  const NIVEL_TXT = { critico: 'crítico', atencao: 'atenção', ok: 'sem alerta' }, EUDR_TXT = { ok: 'livre', conferir: 'conferir', bloqueio: 'bloqueio' }
  const nBr = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d })
  const realBr = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })
  const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
  const pertoTxt = x => `${nBr(x.km, 1)} km a ${x.rumo}`
  function fichaEmBlocos(f) {
    const n = f.numeros, pt = n.potencialT, socio = f.socioambiental, eu = f.eudr, c = f.credito
    const fontes = f.fontes ? Object.entries(f.fontes).filter(([, k]) => k > 0).map(([k, q]) => ({ sigef: `SIGEF (${q} ${q === 1 ? 'parcela' : 'parcelas'})`, conab: 'armazém na CONAB', cnpj: 'CNPJ do agro', outorga: 'outorga de água (ANA)' }[k])).join(', ') : ''
    const secoes = []
    secoes.push({ titulo: 'Quem é', pares: [
      ['Tipo', f.tipo === 'empresa' ? 'Empresa' : 'Pessoa'], ['Município', f.municipio || '—'],
      ['Cliente do VAL', f.cliente ? (f.origem === 'val' ? 'sim (da carteira)' : `sim: ${f.cliente.nome} (${f.cliente.por})`) : 'ainda não'],
      ...(fontes ? [['Achado em', fontes]] : []),
      ...(f.ponto ? [['Localização', `${f.ponto.lat.toFixed(5)}, ${f.ponto.lng.toFixed(5)}`]] : []),
      ...(f.crm ? [['Relacionamento', f.crm.relacionamento || '—'], ...(f.crm.consultor ? [['Consultor', f.crm.consultor]] : []), ['Interações registradas', f.crm.interacoes ? `${f.crm.interacoes} (última em ${dataBr(f.crm.ultimaInteracao)})` : 'nenhuma']] : [])
    ] })
    secoes.push({ titulo: 'Terra e potencial', pares: [
      ...(f.areasPelaBase ? [['Origem das áreas', 'mesmo nome na base de produtores do município (ainda não vinculadas ao cliente: confira e vincule)']] : []),
      ['Áreas na base', `${n.areas}${n.matriculas ? ` (${n.matriculas} ${n.matriculas === 1 ? 'matrícula' : 'matrículas'})` : ''}`], ['Área somada', `${nBr(n.areaHa, 1)} ha`], ['Lavoura estimada', `${nBr(n.lavouraHa)} ha`],
      ...(n.porte ? [['Porte', `${n.porte} (${nBr(n.modulosFiscais, 1)} módulos fiscais)`]] : []),
      ['Potencial na safra média', `${nBr(pt.media)} t`], ['Em ano bom', `${nBr(pt.anoBom)} t`],
      ...(pt.soja || pt.milho || pt.trigo ? [['Soja · milho · trigo', `${nBr(pt.soja)} · ${nBr(pt.milho)} · ${nBr(pt.trigo)} t`]] : []),
      ...(n.armazemT ? [['Armazém próprio (CONAB)', `${nBr(n.armazemT)} t de capacidade`]] : [])
    ] })
    secoes.push({ titulo: 'Socioambiental e EUDR', tom: socio.nivel === 'critico' || eu.bloqueio ? 'alerta' : '', pares: [
      ['Triagem socioambiental', NIVEL_TXT[socio.nivel] || socio.nivel],
      ...(eu.areas ? [['EUDR por área', `${eu.ok} livre(s), ${eu.conferir} a conferir, ${eu.bloqueio} com bloqueio`], ['Área livre para EUDR', `${nBr(eu.areaLivreHa, 1)} ha`]] : [])
    ], itens: socio.motivos.slice(0, 5).map(m => `${NIVEL_TXT[m.nivel] || m.nivel}: ${m.texto} (${m.imovel})`) })
    secoes.push(c ? { titulo: 'Crédito rural (Banco Central)', pares: [
      ['Operações nos CARs', `${c.operacoes}${c.desde ? ` desde ${dataBr(c.desde)}` : ''}`], ['Em aberto', c.ativas ? `${c.ativas} · ${realBr(c.valorAtivo)}${c.vencimentoFinal ? ` até ${dataBr(c.vencimentoFinal)}` : ''}` : 'nada em aberto'],
      ...(c.bancos.length ? [['Bancos', c.bancos.join(', ')]] : []), ...(c.produtos.length ? [['Produtos', c.produtos.join(', ')]] : [])
    ] } : { titulo: 'Crédito rural (Banco Central)', itens: [n.areas ? 'Nenhuma operação do SICOR nos CARs das áreas dele.' : 'Sem área no CAR para cruzar com o SICOR.'] })
    if (f.empresas.length) secoes.push({ titulo: 'Empresas (CNPJ)', itens: f.empresas.map(e => `${e.razaoSocial} · CNPJ ${e.cnpj}${e.grupo ? ` · ${e.grupo}` : ''}${e.capitalSocial ? ` · capital ${realBr(e.capitalSocial)}` : ''}${e.socio ? ` · sócio ${e.socio}` : ''}`) })
    if (f.outorgas.length) secoes.push({ titulo: 'Outorgas de água (ANA)', itens: f.outorgas.map(o => `${o.finalidade || 'uso'} · ${o.valida ? 'válida' : 'vencida'}${o.pontos > 1 ? ` · ${o.pontos} pontos de captação` : ''} · ${o.lat.toFixed(5)}, ${o.lng.toFixed(5)}`) })
    if (f.perto) secoes.push({ titulo: 'Perto dele', itens: [
      ...f.perto.unidades.map(u => `${u.tipo}: ${u.nome} · ${pertoTxt(u)}`),
      ...f.perto.armazens.slice(0, 3).map(a => `Armazém ${a.dono.toLowerCase()}: ${a.nome}${a.municipio ? ` (${a.municipio})` : ''} · ${nBr(a.capacidadeT)} t · ${pertoTxt(a)}`),
      ...(f.perto.clientesVal.length ? [`Clientes do VAL a até 30 km: ${f.perto.clientesVal.slice(0, 4).map(x => `${x.nome} (${nBr(x.km, 1)} km)`).join(', ')}`] : ['Nenhum cliente do VAL a até 30 km.'])
    ] })
    const kpis = [['Área', `${nBr(n.areaHa)} ha`], ['Lavoura est.', `${nBr(n.lavouraHa)} ha`], ['Potencial (safra média)', `${nBr(pt.media)} t`], ['Áreas · matrículas', `${n.areas} · ${n.matriculas}`],
      ['Socioambiental', NIVEL_TXT[socio.nivel] || socio.nivel], ['EUDR', eu.areas ? (eu.bloqueio ? `${eu.bloqueio} com bloqueio` : eu.conferir ? `${eu.conferir} a conferir` : 'livre') : '—']]
    const colunas = [
      { titulo: 'Imóvel', chave: 'imovel', largura: 30 }, { titulo: 'Fonte', chave: 'fonte', largura: 7 }, { titulo: 'Código do CAR', chave: 'car', largura: 44 }, { titulo: 'Situação do CAR', chave: 'situacaoCar', largura: 14 },
      { titulo: 'Parcela SIGEF', chave: 'parcela', largura: 38 }, { titulo: 'Matrícula(s)', chave: 'matriculas', largura: 18 }, { titulo: 'Cartório (CNS)', chave: 'cns', largura: 12 }, { titulo: 'Município', chave: 'municipio', largura: 18 },
      { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 10 }, { titulo: 'Lavoura est. (ha)', chave: 'lavouraHa', tipo: 'numero', largura: 12 }, { titulo: 'Potencial safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 12 },
      { titulo: 'Porte', chave: 'porte', largura: 14 }, { titulo: 'Socioambiental', chave: 'riscoTxt', largura: 13 }, { titulo: 'Motivo', chave: 'riscoMotivo', largura: 40 }, { titulo: 'EUDR', chave: 'eudrTxt', largura: 10 }, { titulo: 'Motivo EUDR', chave: 'eudrMotivo', largura: 40 },
      { titulo: 'Solo principal', chave: 'solo', largura: 28 }, { titulo: 'Mecanizável (%)', chave: 'mecanizavelPct', tipo: 'numero', largura: 11 }, { titulo: 'Crédito ativo (R$)', chave: 'creditoAtivoR', tipo: 'numero', largura: 14 },
      { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }]
    const linhas = f.areas.map(a => ({ ...a, imovel: a.imovel === `CAR ${a.car}` ? 'Sem nome (CAR)' : /^Parcela SIGEF /.test(a.imovel) && a.imovel === `Parcela SIGEF ${a.parcela || a.id}` ? 'Sem nome (SIGEF)' : a.imovel, riscoTxt: NIVEL_TXT[a.risco] || a.risco, eudrTxt: EUDR_TXT[a.eudr] || a.eudr, creditoAtivoR: a.creditoAtivo ? Math.round(a.creditoAtivo.valor) : null }))
    const resumo = `${f.nome}${f.municipio ? `, de ${f.municipio}` : ''}: ${n.areas ? `${n.areas} ${n.areas === 1 ? 'área' : 'áreas'} com ${nBr(n.areaHa)} ha e ~${nBr(pt.media)} t de potencial na safra média` : 'sem área ligada na base'}${f.cliente ? '; já é cliente do VAL' : '; ainda não é cliente do VAL'}.`
    return { titulo: `Ficha do produtor: ${f.nome}`, subtitulo: `${f.tipo === 'empresa' ? 'Empresa' : 'Pessoa'}${f.municipio ? ` · ${f.municipio}` : ''}${f.origem === 'val' ? ' · cliente do VAL' : ' · produtor da base'}`, resumo, kpis, secoes, colunas, linhas }
  }
  async function enviarFicha(response, pd, formato) {
    const f = await fichaProdutor({ p: pd.p || '', v: pd.v || '' }), x = fichaEmBlocos(f)
    const notas = ['O nome vem de cadastros públicos (parcela do SIGEF, armazém da CONAB, CNPJ do agro, outorga de água ou a carteira do VAL): o CAR não publica o proprietário. Confirme pela matrícula ou com o próprio produtor.',
      'Potencial estimado pela lavoura de cada imóvel e pela produtividade do IBGE no município. Coordenadas no centro do imóvel. Triagem socioambiental e EUDR são automáticas: servem para priorizar a conferência, não substituem o laudo.']
    const nomeArq = `val-ficha-${slugArq(f.nome)}-${new Date().toISOString().slice(0, 10)}`
    if (formato === 'pdf') {
      const cols = [{ titulo: 'Imóvel', chave: 'imovel' }, { titulo: 'Fonte', chave: 'fonte', classe: 'nw' }, { titulo: 'Código do CAR', chave: 'car', classe: 'cod' }, { titulo: 'Matrícula(s)', chave: 'matriculas' }, { titulo: 'CNS', chave: 'cns', classe: 'nw' },
        { titulo: 'Município', chave: 'municipio' }, { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero' }, { titulo: 'Potencial (t)', chave: 'potencialT', tipo: 'numero' }, { titulo: 'Socioamb.', chave: 'riscoTxt', classe: 'nw' }, { titulo: 'EUDR', chave: 'eudrTxt', classe: 'nw' },
        { titulo: 'Latitude, longitude', chave: 'latlng', classe: 'cod nw' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return response.end(paginaPdf({ titulo: x.titulo, subtitulo: x.subtitulo, resumo: x.resumo, kpis: x.kpis, secoes: x.secoes, tituloTabela: x.linhas.length ? `Áreas (${x.linhas.length})` : '', colunas: x.linhas.length ? cols : [],
        linhas: x.linhas.map(a => ({ ...a, latlng: a.lat != null ? `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}` : '' })), notas }))
    }
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: x.colunas, linhas: x.linhas })
    else {
      const parLinhas = [{ secao: true, item: x.titulo, valor: x.subtitulo }, { item: 'Resumo', valor: x.resumo }]
      for (const s of x.secoes) { parLinhas.push({ secao: true, item: s.titulo, valor: '' }); for (const [item, valor] of s.pares || []) parLinhas.push({ item, valor }); for (const i of s.itens || []) parLinhas.push({ item: '', valor: i }) }
      parLinhas.push({ secao: true, item: 'Notas', valor: '' }, ...notas.map(t => ({ item: '', valor: t })))
      corpo = planilhaXlsx({ abas: [{ titulo: 'Ficha', colunas: [{ titulo: 'Item', chave: 'item', largura: 30 }, { titulo: 'Valor', chave: 'valor', largura: 110 }], linhas: parLinhas }, { titulo: 'Áreas', colunas: x.colunas, linhas: x.linhas }] })
    }
    response.writeHead(200, { 'Content-Type': formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${nomeArq}.${formato}"; filename*=UTF-8''${encodeURIComponent(`${nomeArq}.${formato}`)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    return response.end(corpo)
  }
  // roteiro de visitas em arquivo: Excel (abas Roteiro e Navegação), CSV e página para imprimir (com coluna de anotações)
  async function enviarRoteiro(response, pd, formato) {
    const r = await roteiroVisitas(pd), ini = r.inicio
    const titulo = `Roteiro de visitas: ${ini.nome}`, subtitulo = `Saída: ${ini.tipo}${ini.municipio ? ` em ${ini.municipio}` : ''} · ${r.criterio}`
    const resumo = `${r.paradas.length} paradas, cerca de ${Math.round(r.totalKm)} km de estrada${r.voltar ? ' com a volta' : ' (só ida)'}: ${horasTxt(r.minutosEstrada)} de direção e ${horasTxt(r.minutosVisitas)} de visitas (${r.minutosPorVisita} min cada), ${horasTxt(r.minutosTotal)} no total.`
    const notas = [`Distâncias estimadas: linha reta × ${String(r.fatorEstrada).replace('.', ',')} (desvio típico das estradas do interior) a ${r.velocidadeKmh} km/h. A ordem minimiza a distância; o Google Maps traça a rota real em cada link de navegação.`,
      'Nomes são pistas de cadastros públicos (SIGEF, CONAB, CNPJ, outorga): confirme com o produtor. O ponto de cada parada é o pino do produtor (parcela, armazém ou captação de água).']
    const nomeArq = `val-roteiro-${slugArq(ini.nome)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = [{ ordem: 0, nome: `Saída: ${ini.nome}`, municipio: ini.municipio, lat: ini.lat, lng: ini.lng, mapa: linkMapa(ini.lat, ini.lng), chegada: '0 min' },
      ...r.paradas.map(x => ({ ...x, tipoTxt: x.tipo === 'empresa' ? 'empresa' : x.tipo === 'cliente' ? 'cliente' : x.tipo === 'imovel' ? 'imóvel' : 'pessoa', credTxt: x.creditoVencendo ? realBr(x.creditoVencendo) : '', venceTxt: x.vence ? dataBr(x.vence) : '' })),
      ...(r.voltar && r.paradas.length ? [{ ordem: '', nome: 'Volta à saída', kmTrecho: r.voltaKm, kmAcumulado: r.totalKm, chegada: horasTxt(r.minutosTotal) }] : [])]
    if (formato === 'pdf') {
      const cols = [{ titulo: '#', chave: 'ordem', classe: 'nw' }, { titulo: 'Produtor', chave: 'nome' }, { titulo: 'Cliente do VAL', chave: 'cliente' }, { titulo: 'Município', chave: 'municipio' },
        { titulo: 'Trecho (km)', chave: 'kmTrecho', tipo: 'numero' }, { titulo: 'Acumulado (km)', chave: 'kmAcumulado', tipo: 'numero' }, { titulo: 'Chegada', chave: 'chegada', classe: 'nw' },
        { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero' }, ...(r.porCredito ? [{ titulo: 'Crédito vencendo', chave: 'credTxt', classe: 'nw' }, { titulo: 'Vence', chave: 'venceTxt', classe: 'nw' }] : [{ titulo: 'Potencial (t)', chave: 'potencialT', tipo: 'numero' }]), { titulo: 'Latitude, longitude', chave: 'latlng', classe: 'cod nw' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }, { titulo: 'Anotações da visita', chave: 'anot', classe: 'anot' }]
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Paradas', r.paradas.length], ['Estrada (estimada)', `${Math.round(r.totalKm)} km`], ['Direção', horasTxt(r.minutosEstrada)], ['Visitas', horasTxt(r.minutosVisitas)], ['Dia inteiro', horasTxt(r.minutosTotal)], ...(r.creditoVencendo ? [['Crédito vencendo', realBr(r.creditoVencendo)]] : r.potencialT ? [['Potencial visitado', `${Math.round(r.potencialT).toLocaleString('pt-BR')} t`]] : [])],
        secoes: [{ titulo: 'Navegação no Google Maps', itens: ['Abra no celular: cada link leva até 3 paradas no caminho.'], links: r.links.map(l => ({ rotulo: l.rotulo, url: l.url })) },
          ...(ini.alerta ? [{ titulo: 'Atenção', tom: 'alerta', itens: [ini.alerta] }] : [])],
        tituloTabela: 'Paradas na ordem', colunas: cols, linhas: linhas.map(x => ({ ...x, latlng: x.lat != null ? `${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}` : '', novo: x.ordem === 0 })), notas }))
    }
    const colunas = [{ titulo: 'Ordem', chave: 'ordem', tipo: 'numero', largura: 7 }, { titulo: 'Produtor', chave: 'nome', largura: 34 }, { titulo: 'Tipo', chave: 'tipoTxt', largura: 9 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 18 },
      { titulo: 'Município', chave: 'municipio', largura: 20 }, { titulo: 'Km do trecho', chave: 'kmTrecho', tipo: 'numero', largura: 11 }, { titulo: 'Km acumulado', chave: 'kmAcumulado', tipo: 'numero', largura: 12 },
      { titulo: 'Chegada (desde a saída)', chave: 'chegada', largura: 14 }, { titulo: 'Distância da saída (km, reta)', chave: 'kmDaSaida', tipo: 'numero', largura: 14 }, { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 10 },
      { titulo: 'Potencial safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 12 }, ...(r.porCredito ? [{ titulo: 'Crédito vencendo (R$)', chave: 'creditoVencendo', tipo: 'numero', largura: 15 }, { titulo: 'Primeiro vencimento', chave: 'venceTxt', largura: 13 }] : []), { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 },
      { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }, { titulo: 'Anotações', chave: 'anot', largura: 40 }]
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas, linhas })
    else {
      const nav = [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Navegação no Google Maps (até 3 paradas por link, abre no celular)', valor: '' },
        ...r.links.map(l => ({ item: l.rotulo, valor: l.url })), { secao: true, item: 'Notas', valor: '' }, ...notas.map(t => ({ item: '', valor: t }))]
      corpo = planilhaXlsx({ abas: [{ titulo: 'Roteiro', colunas, linhas }, { titulo: 'Navegação', colunas: [{ titulo: 'Item', chave: 'item', largura: 34 }, { titulo: 'Valor', chave: 'valor', largura: 120 }], linhas: nav }] })
    }
    response.writeHead(200, { 'Content-Type': formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${nomeArq}.${formato}"; filename*=UTF-8''${encodeURIComponent(`${nomeArq}.${formato}`)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    return response.end(corpo)
  }
  // pedido de vencimentos vindo da URL (tela, arquivo): os mesmos nomes que a VAL usa
  const pedidoCredito = pd => ({ de: pd.de, ate: pd.ate, km: pd.km, lugar: pd.lugar || '', municipio: pd.municipio || '', lat: pd.lat, lng: pd.lng, nome: pd.nome || '', carteira: pd.carteira === '1',
    nc: pd.nc === '1', soClientes: pd.cli === '1', finalidade: pd.finalidade || '', produto: pd.produto || '', ordenar: pd.ord === 'data' ? 'data' : 'valor' })
  const ROT_DONO_CRED = { v: 'cliente do VAL', p: 'produtor da base', i: 'imóvel sem nome' }
  // vencimentos de crédito em arquivo: Excel (Resumo, Produtores, Operações), CSV dos produtores e página para PDF
  async function enviarCredito(response, pd, formato) {
    const d = await vencimentosCredito(pedidoCredito(pd)), t = d.total
    const filtroTxt = [d.filtros.finalidade, d.filtros.produto].filter(Boolean).join(' de ') || 'todas as finalidades'
    const titulo = `Crédito rural vencendo: ${d.escopo}`, subtitulo = `De ${dataBr(d.de)} a ${dataBr(d.ate)} · ${filtroTxt}${d.filtros.soNaoClientes ? ' · só quem ainda não é cliente' : d.filtros.soClientes ? ' · só clientes do VAL' : ''}`
    const resumo = `${t.produtores} produtores e ${t.imoveisSemNome} imóveis sem nome no CAR têm ${t.operacoes} operações vencendo na janela, somando ${realBr(t.valor)}${t.clientes ? `; ${t.clientes} já são clientes do VAL` : ''}.`
    const notas = [`${d.fonte}. O SICOR não identifica o tomador: a ligação com o produtor é pelo CAR do imóvel financiado (cliente do VAL pela área vinculada; produtor da base pelo nome na área). Confirme com o produtor.`,
      'Vencimento é a data final da operação no Banco Central; renegociação ou pagamento antecipado não aparecem. Valor é o contratado.', 'A operação que financia vários imóveis aparece em cada CAR, mas conta uma vez; os imóveis do mesmo contrato são do mesmo tomador e ficam juntos (um imóvel sem nome vai para o produtor conhecido do mesmo contrato).']
    const nomeArq = `val-credito-vencendo-${slugArq(d.escopo)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.itens.map(x => ({ ...x, nAreas: x.areas.length, donoTxt: ROT_DONO_CRED[x.ref], cars: [...new Set(x.areas.map(a => a.car))].join(', '), produtosTxt: x.produtos.join(', '), bancosTxt: x.bancos.join(', '),
      prim: dataBr(x.primeiroVencimento), ult: dataBr(x.ultimoVencimento), lat: x.ponto ? Math.round(x.ponto[1] * 1e6) / 1e6 : null, lng: x.ponto ? Math.round(x.ponto[0] * 1e6) / 1e6 : null, mapa: x.ponto ? linkMapa(x.ponto[1], x.ponto[0]) : '' }))
    if (formato === 'pdf') {
      const cols = [{ titulo: 'Produtor', chave: 'nome' }, { titulo: 'Quem é', chave: 'donoTxt', classe: 'nw' }, { titulo: 'Cliente do VAL', chave: 'cliente' }, { titulo: 'Município', chave: 'municipio' },
        ...(d.centro ? [{ titulo: 'Distância', chave: 'dist', classe: 'nw' }] : []), { titulo: 'Operações', chave: 'operacoes', tipo: 'numero' }, { titulo: 'Valor', chave: 'valorTxt', classe: 'nw' },
        { titulo: 'Vence (1º)', chave: 'prim', classe: 'nw' }, { titulo: 'Produtos', chave: 'produtosTxt' }, { titulo: 'Bancos', chave: 'bancosTxt' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Produtores', t.produtores], ['Imóveis sem nome', t.imoveisSemNome], ['Operações', t.operacoes], ['Valor vencendo', realBr(t.valor)], ['Já clientes', t.clientes]],
        secoes: [{ titulo: 'Por mês de vencimento', pares: d.porMes.map(m => [m.rotulo, `${realBr(m.valor)} (${m.operacoes})`]) }, { titulo: 'Por finalidade e produto', pares: d.porProduto.map(p => [`${p.finalidade} ${String(p.produto || '').toLowerCase()}`.trim(), `${realBr(p.valor)} (${p.operacoes})`]) },
          ...(d.centro?.alerta ? [{ titulo: 'Atenção', tom: 'alerta', itens: [d.centro.alerta] }] : [])],
        tituloTabela: `Quem tem crédito vencendo (${linhas.length})`, colunas: cols, linhas: linhas.slice(0, 1500).map(x => ({ ...x, valorTxt: realBr(x.valor), dist: x.km != null ? `${String(x.km).replace('.', ',')} km` : '' })), notas }))
    }
    const colunas = [{ titulo: 'Produtor', chave: 'nome', largura: 34 }, { titulo: 'Quem é', chave: 'donoTxt', largura: 16 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 18 }, { titulo: 'Município', chave: 'municipio', largura: 20 },
      { titulo: 'Distância (km)', chave: 'km', tipo: 'numero', largura: 11 }, { titulo: 'Rumo', chave: 'rumo', largura: 10 }, { titulo: 'Operações', chave: 'operacoes', tipo: 'numero', largura: 10 }, { titulo: 'Valor vencendo (R$)', chave: 'valor', tipo: 'numero', largura: 16 }, { titulo: 'Imóveis (CAR)', chave: 'nAreas', tipo: 'numero', largura: 10 }, { titulo: 'Ligados pelo contrato', chave: 'ligadosPeloCredito', tipo: 'numero', largura: 12 },
      { titulo: 'Primeiro vencimento', chave: 'prim', largura: 13 }, { titulo: 'Último vencimento', chave: 'ult', largura: 13 }, { titulo: 'Produtos', chave: 'produtosTxt', largura: 36 }, { titulo: 'Bancos', chave: 'bancosTxt', largura: 30 },
      { titulo: 'CAR', chave: 'cars', largura: 46 }, { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }]
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas, linhas })
    else {
      const ops = linhas.flatMap(x => x.lista.map(o => ({ nome: x.nome, car: o.car, emissao: dataBr(o.emissao), vencimento: dataBr(o.vencimento), finalidade: o.finalidade, atividade: o.atividade, produto: o.produto, modalidade: o.modalidade, programa: o.programa, banco: o.banco, valor: Math.round(o.valor || 0), areaHa: o.areaHa || null }))).slice(0, 20000)
      const res = [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Por mês de vencimento', valor: '' }, ...d.porMes.map(m => ({ item: m.rotulo, valor: `${realBr(m.valor)} em ${m.operacoes} operações` })),
        { secao: true, item: 'Por finalidade e produto', valor: '' }, ...d.porProduto.map(p => ({ item: `${p.finalidade} ${String(p.produto || '').toLowerCase()}`.trim(), valor: `${realBr(p.valor)} em ${p.operacoes} operações` })), { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))]
      corpo = planilhaXlsx({ abas: [{ titulo: 'Resumo', colunas: [{ titulo: 'Item', chave: 'item', largura: 30 }, { titulo: 'Valor', chave: 'valor', largura: 110 }], linhas: res }, { titulo: 'Produtores', colunas, linhas },
        { titulo: 'Operações', colunas: [{ titulo: 'Produtor', chave: 'nome', largura: 34 }, { titulo: 'CAR', chave: 'car', largura: 46 }, { titulo: 'Emissão', chave: 'emissao', largura: 11 }, { titulo: 'Vencimento', chave: 'vencimento', largura: 11 },
          { titulo: 'Finalidade', chave: 'finalidade', largura: 14 }, { titulo: 'Atividade', chave: 'atividade', largura: 12 }, { titulo: 'Produto', chave: 'produto', largura: 30 }, { titulo: 'Modalidade', chave: 'modalidade', largura: 22 }, { titulo: 'Programa', chave: 'programa', largura: 22 },
          { titulo: 'Banco', chave: 'banco', largura: 30 }, { titulo: 'Valor (R$)', chave: 'valor', tipo: 'numero', largura: 14 }, { titulo: 'Área financiada (ha)', chave: 'areaHa', tipo: 'numero', largura: 12 }], linhas: ops }] })
    }
    response.writeHead(200, { 'Content-Type': formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${nomeArq}.${formato}"; filename*=UTF-8''${encodeURIComponent(`${nomeArq}.${formato}`)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    return response.end(corpo)
  }
  const cabecalhoArquivo = (response, formato, nomeArq) => response.writeHead(200, formato === 'pdf' ? { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
    : { 'Content-Type': formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${nomeArq}.${formato}"; filename*=UTF-8''${encodeURIComponent(`${nomeArq}.${formato}`)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  const COLS_PAR = [{ titulo: 'Item', chave: 'item', largura: 34 }, { titulo: 'Valor', chave: 'valor', largura: 110 }]
  const tBr = v => `${Math.round(v || 0).toLocaleString('pt-BR')} t`, haBr = v => `${(Math.round((v || 0) * 10) / 10).toLocaleString('pt-BR')} ha`
  const OUTORGA_TXT = o => (o ? `${o.valida ? 'válida' : 'vencida'} (a ${String(o.km).replace('.', ',')} km)` : 'sem outorga a até 1,5 km')

  // pivôs centrais em arquivo: Excel (Resumo, Municípios, Pivôs, Donos), CSV dos pivôs e página para PDF
  async function enviarPivos(response, pd, formato) {
    const d = await pivosNaArea({ municipios: pd.municipio || '', lugar: pd.lugar || '', km: pd.km, lat: pd.lat, lng: pd.lng, nome: pd.nome || '', todos: pd.todos === '1' }), t = d.total
    const titulo = `Pivôs centrais: ${d.escopo}`, subtitulo = `${d.fonteCurta} · potencial irrigado = área × produtividade de ano bom do município (soja no verão e trigo no inverno)`
    const resumo = `${t.pivos} pivôs com ${haBr(t.ha)} irrigados (${t.ativos} ${d.ativoTxt}${d.mapbiomasAno ? `; ${t.novos} novos desde ${d.levantamentoAna}, achados no MapBiomas ${d.mapbiomasAno}` : ''}); potencial de ${tBr(t.potencialT)} por ano (${tBr(t.sojaT)} de soja e ${tBr(t.trigoT)} de trigo), ${tBr(t.ganhoIrrigacaoT)} a mais que no ano médio graças à irrigação. ${t.comDono} pivôs em imóvel com dono conhecido na base; ${t.outorgaValida} com outorga de irrigação válida perto.`
    const notas = [d.fonte + '.', ...(d.mapbiomasAno ? [`Pivô novo: mancha de pivô do MapBiomas ${d.mapbiomasAno} fora dos pivôs da ANA, com ao menos 8 ha; o contorno é o do satélite de 30 m (aproximado). "Confirmado pelo MapBiomas": ao menos 30% do desenho marcado como pivô no mapa de ${d.mapbiomasAno}. O mapa de 30 m pega só parte dos pivôs do RS: em branco não quer dizer pivô parado.`] : []),
      'O pivô que não aparece nos levantamentos recentes pode ter sido desativado ou estar fora de uso na data da imagem. O dono é pista da base (área vinculada ao cliente do VAL ou nome na parcela): confirme no campo.',
      'Outorga: a captação de irrigação (ANA/SEMA) mais perto do centro do pivô, a até 1,5 km.']
    const nomeArq = `val-pivos-${slugArq(d.escopo)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.itens.map(x => ({ municipio: x.municipio, ha: x.ha, primeiroAno: x.primeiroAno, ultimoAno: x.ultimoAno, ativoTxt: x.ativo ? 'sim' : 'não', fonte: x.fonte, safra: x.safra, vistoTxt: x.vistoMapbiomas ? 'sim' : '', sojaT: x.potencial.sojaT, trigoT: x.potencial.trigoT, totalT: x.potencial.totalT, milhoT: x.potencial.milhoT, ganhoT: x.potencial.ganhoIrrigacaoT,
      car: x.imovel?.car || '', imovel: x.imovel?.nome || (x.imovel ? 'sem nome' : ''), matriculas: x.imovel?.matriculas || '', dono: x.dono?.nome || '', quem: x.dono ? ROT_DONO_CRED[x.dono.ref] : '', cliente: x.dono?.cliente || '', outorga: OUTORGA_TXT(x.outorga),
      km: x.km ?? null, lat: x.lat, lng: x.lng, mapa: x.mapa, latlng: `${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}` }))
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const cols = [{ titulo: 'Município', chave: 'municipio' }, { titulo: 'Área (ha)', chave: 'ha', tipo: 'numero' }, { titulo: 'Desde', chave: 'primeiroAno', classe: 'nw' }, { titulo: 'Ativo', chave: 'ativoTxt', classe: 'nw' }, ...(d.mapbiomasAno ? [{ titulo: `MapBiomas ${d.mapbiomasAno}`, chave: 'vistoTxt', classe: 'nw' }] : []),
        { titulo: 'Potencial (t/ano)', chave: 'totalT', tipo: 'numero' }, { titulo: 'Imóvel', chave: 'imovel' }, { titulo: 'Dono (pista)', chave: 'dono' }, { titulo: 'Cliente do VAL', chave: 'cliente' }, { titulo: 'Outorga', chave: 'outorga' }, { titulo: 'Latitude, longitude', chave: 'latlng', classe: 'cod nw' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Pivôs', t.pivos], ['Hectares irrigados', haBr(t.ha)], ['Ativos', t.ativos], ...(d.mapbiomasAno ? [[`Novos desde ${d.levantamentoAna}`, t.novos]] : []), ['Potencial por ano', tBr(t.potencialT)], ['Ganho da irrigação', tBr(t.ganhoIrrigacaoT)], ['Outorga válida perto', t.outorgaValida]],
        secoes: [{ titulo: 'Por município', pares: d.porMunicipio.slice(0, 14).map(m => [m.municipio, `${m.pivos} pivôs · ${haBr(m.ha)} · ${tBr(m.potencialT)}${m.irrigadoPct != null ? ` · ${String(m.irrigadoPct).replace('.', ',')}% da lavoura de verão` : ''}`]) },
          { titulo: 'Quando foram instalados (primeiro levantamento)', pares: d.porAno.filter(a => a.ano).map(a => [String(a.ano), `${a.pivos} pivôs · ${haBr(a.ha)}`]) },
          ...(d.donos.length ? [{ titulo: 'Quem tem mais pivôs (pista da base)', itens: d.donos.slice(0, 10).map(g => `${g.nome}: ${g.pivos} pivôs, ${haBr(g.ha)}${g.cliente ? ' · cliente do VAL' : ''}`) }] : [])],
        tituloTabela: `Pivôs (${linhas.length})`, colunas: cols, linhas: linhas.slice(0, 1500), notas }))
    }
    const colunas = [{ titulo: 'Município', chave: 'municipio', largura: 20 }, { titulo: 'Área (ha)', chave: 'ha', tipo: 'numero', largura: 10 }, { titulo: 'Primeiro levantamento', chave: 'primeiroAno', tipo: 'numero', largura: 12 }, { titulo: 'Último levantamento', chave: 'ultimoAno', tipo: 'numero', largura: 12 },
      { titulo: `Ativo (visto em ${d.ativoDesde} ou depois)`, chave: 'ativoTxt', largura: 12 }, ...(d.mapbiomasAno ? [{ titulo: `Confirmado pelo MapBiomas ${d.mapbiomasAno}`, chave: 'vistoTxt', largura: 14 }] : []),
      { titulo: 'Fonte do desenho', chave: 'fonte', largura: 20 }, { titulo: `Safra em ${d.levantamentoAna} (ANA)`, chave: 'safra', largura: 18 }, { titulo: 'Soja ano bom (t)', chave: 'sojaT', tipo: 'numero', largura: 12 }, { titulo: 'Trigo ano bom (t)', chave: 'trigoT', tipo: 'numero', largura: 12 }, { titulo: 'Potencial por ano (t)', chave: 'totalT', tipo: 'numero', largura: 13 },
      { titulo: 'Milho no verão (t, alternativa)', chave: 'milhoT', tipo: 'numero', largura: 14 }, { titulo: 'Ganho da irrigação (t)', chave: 'ganhoT', tipo: 'numero', largura: 13 }, { titulo: 'CAR do imóvel', chave: 'car', largura: 44 }, { titulo: 'Imóvel', chave: 'imovel', largura: 28 }, { titulo: 'Matrícula(s)', chave: 'matriculas', largura: 16 },
      { titulo: 'Dono (pista)', chave: 'dono', largura: 30 }, { titulo: 'Quem é', chave: 'quem', largura: 16 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 18 }, { titulo: 'Outorga de irrigação', chave: 'outorga', largura: 26 },
      ...(d.centro ? [{ titulo: 'Distância (km)', chave: 'km', tipo: 'numero', largura: 11 }] : []), { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }]
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas, linhas })
    else {
      const res = [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Quando foram instalados', valor: '' }, ...d.porAno.filter(a => a.ano).map(a => ({ item: String(a.ano), valor: `${a.pivos} pivôs, ${haBr(a.ha)}` })), { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))]
      corpo = planilhaXlsx({ abas: [{ titulo: 'Resumo', colunas: COLS_PAR, linhas: res },
        { titulo: 'Municípios', colunas: [{ titulo: 'Município', chave: 'municipio', largura: 24 }, { titulo: 'Pivôs', chave: 'pivos', tipo: 'numero', largura: 8 }, { titulo: 'Ativos', chave: 'ativos', tipo: 'numero', largura: 9 }, ...(d.mapbiomasAno ? [{ titulo: `Novos desde ${d.levantamentoAna}`, chave: 'novos', tipo: 'numero', largura: 10 }] : []), { titulo: 'Área irrigada (ha)', chave: 'ha', tipo: 'numero', largura: 14 },
          { titulo: 'Lavoura de verão IBGE (ha)', chave: 'lavouraVeraoHa', tipo: 'numero', largura: 14 }, { titulo: 'Irrigado (% da lavoura de verão)', chave: 'irrigadoPct', tipo: 'numero', largura: 14 }, { titulo: 'Potencial irrigado por ano (t)', chave: 'potencialT', tipo: 'numero', largura: 16 }, { titulo: 'Ganho da irrigação (t)', chave: 'ganhoIrrigacaoT', tipo: 'numero', largura: 14 }], linhas: d.porMunicipio },
        { titulo: 'Pivôs', colunas, linhas },
        { titulo: 'Donos', colunas: [{ titulo: 'Dono (pista)', chave: 'nome', largura: 34 }, { titulo: 'Quem é', chave: 'quem', largura: 16 }, { titulo: 'Pivôs', chave: 'pivos', tipo: 'numero', largura: 8 }, { titulo: 'Área (ha)', chave: 'ha', tipo: 'numero', largura: 10 }, { titulo: 'Municípios', chave: 'munTxt', largura: 30 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 18 }],
          linhas: d.donos.map(g => ({ ...g, quem: ROT_DONO_CRED[g.ref], munTxt: g.municipios.join(', ') })) }] })
    }
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }

  // análise de concorrente: unidades, de onde vem o grão, quem disputa a região, produtores perto das unidades e o
  // plano de ação para atendimento (com o roteiro da primeira semana). PDF de relatório e Excel com as tabelas.
  async function analiseConcorrente(pd) {
    const o = await origemDoGrao(pd), plano = planoDeAcao(o)
    // roteiro da primeira semana: as 8 primeiras do plano (A, B e C), saindo da unidade do VAL mais perto da maior
    // unidade do concorrente, ou da região dela
    const principal = o.unidades[0], nossas = (await store.all('unidades')).filter(u => u.tipo === 'val' && Number.isFinite(u.lat))
    const saida = nossas.map(u => ({ u, km: kmReta([principal.lng, principal.lat], [u.lng, u.lat]) })).sort((x, y) => x.km - y.km)[0]
    const semana = plano.itens.filter(x => x.prioridade !== 'D' && x.ponto).slice(0, 8)
    const qs = new URLSearchParams({ formato: 'pdf', tipo: 'roteiro', ...(saida && saida.km <= 100 ? { lat: String(saida.u.lat), lng: String(saida.u.lng), nome: saida.u.nome } : { lat: String(principal.lat), lng: String(principal.lng), nome: `região de ${principal.nome}${principal.municipio ? ` (${principal.municipio})` : ''}` }),
      km: '100', ids: semana.map(x => `${x.ref}:${x.id}`).join(','), criterio: `plano de ação contra ${o.empresa}` })
    return { o, plano, roteiroUrl: semana.length ? `/api/geo/val/arquivo?${qs.toString()}` : '' }
  }
  async function enviarConcorrente(response, pd, formato) {
    const { o, plano, roteiroUrl } = await analiseConcorrente(pd)
    const titulo = `Análise de concorrente: ${o.empresa}`, subtitulo = `${o.unidades.length} ${o.unidades.length === 1 ? 'unidade' : 'unidades'} com ${tBr(o.capacidadeT)} de capacidade (CONAB) · região de até ${o.alcanceKm} km`
    const resumo = `Pelo modelo de gravidade, ${o.empresa} recebe perto de ${tBr(o.estimativaT)} por safra média (${tBr(o.estimativaAnoBomT)} em ano bom), ${String(o.giro ?? '—').replace('.', ',')} vez a capacidade. Metade do grão vem de até ${String(o.km50).replace('.', ',')} km das unidades e 80% de até ${String(o.km80).replace('.', ',')} km; a empresa fica com ${String(o.fatiaPct).replace('.', ',')}% do grão da região. ${o.clientesVal.length ? (o.clientesVal.length === 1 ? '1 cliente do VAL está na área dela.' : `${o.clientesVal.length} clientes do VAL estão na área dela.`) : 'Nenhum cliente do VAL aparece na área dela.'}`
    const notas = ['Modelo de gravidade (Huff): cada imóvel tende a entregar nos armazéns maiores e mais perto, na proporção capacidade ÷ distância² entre todos os armazéns da CONAB a até ' + o.alcanceKm + ' km dele. É estimativa para orientar a prospecção, não dado de entrega. Potencial: safra média (IBGE) da lavoura de cada imóvel.',
      'Nomes de produtores são pistas de cadastros públicos (SIGEF, CONAB, CNPJ, outorga): confirme com o produtor. Crédito vencendo: operações do SICOR nos CARs dele nos próximos 6 meses.']
    const nomeArq = `val-concorrente-${slugArq(o.empresa)}-${new Date().toISOString().slice(0, 10)}`
    const linhaPlano = x => ({ ...x, quemTxt: ROT_DONO_CRED[x.ref], credTxt: x.credito ? `${realBr(x.credito.valor)} até ${dataBr(x.credito.primeiroVencimento)}` : '', lat: x.ponto ? Math.round(x.ponto[1] * 1e6) / 1e6 : null, lng: x.ponto ? Math.round(x.ponto[0] * 1e6) / 1e6 : null, mapa: x.ponto ? linkMapa(x.ponto[1], x.ponto[0]) : '' })
    const itens = plano.itens.map(linhaPlano)
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const cols = [{ titulo: 'Prior.', chave: 'prioridade', classe: 'nw' }, { titulo: 'Produtor', chave: 'nome' }, { titulo: 'Município', chave: 'municipio' }, { titulo: 'Potencial (t)', chave: 'potencialT', tipo: 'numero' }, { titulo: 'Vai p/ concorrente (t)', chave: 't', tipo: 'numero' },
        { titulo: 'Chance', chave: 'chanceTxt', classe: 'nw' }, { titulo: 'Km da unidade dele', chave: 'km', tipo: 'numero' }, ...(o.nossasUnidades ? [{ titulo: 'Km da nossa', chave: 'kmNossaUnidade', tipo: 'numero' }] : []), { titulo: 'Crédito vencendo', chave: 'credTxt' }, { titulo: 'Ação', chave: 'acao' }, { titulo: 'Quando', chave: 'quando' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Unidades', o.unidades.length], ['Capacidade', tBr(o.capacidadeT)], ['Grão por safra média', tBr(o.estimativaT)], ['Metade do grão até', `${String(o.km50).replace('.', ',')} km`], ['Fatia da região', `${String(o.fatiaPct).replace('.', ',')}%`], ['Clientes do VAL na área', o.clientesVal.length]],
        secoes: [
          { titulo: 'Unidades', itens: o.unidades.map(u => `${u.municipio || u.nome}: ${tBr(u.capacidadeT)} de capacidade, ~${tBr(u.recebeT)} por safra`) },
          { titulo: 'De onde vem o grão (por município)', pares: o.porMunicipio.slice(0, 10).map(m => [m.municipio, `${tBr(m.t)} · ${String(m.fatiaPct).replace('.', ',')}% do grão do município na região`]) },
          { titulo: 'Por distância das unidades', pares: o.porFaixa.filter(f => f.t).map(f => [`${f.deKm}–${f.ateKm} km`, `${f.pct}% · ${tBr(f.t)}`]) },
          { titulo: 'Quem disputa a mesma região', itens: o.concorrentes.slice(0, 8).map(c => `${c.nome} (${c.dono.toLowerCase()}, ${c.unidades} un.): ${String(c.pct).replace('.', ',')}% · ${tBr(c.t)}`) },
          { titulo: 'Plano de ação: prioridades', pares: plano.prioridades.map(p => [`${p.prioridade}. ${p.titulo}`, `${p.produtores} ${p.produtores === 1 ? 'produtor' : 'produtores'} · ${tBr(p.t)} para o concorrente${p.comCreditoVencendo ? ` · ${p.comCreditoVencendo} com crédito vencendo` : ''}`]) },
          { titulo: 'Metas', itens: plano.metas, ...(roteiroUrl ? { links: [{ rotulo: 'Roteiro da primeira semana (PDF)', url: roteiroUrl }] } : {}) }
        ],
        tituloTabela: `Plano de ação para atendimento (${Math.min(itens.length, 150)} de ${itens.length})`, colunas: cols, linhas: itens.slice(0, 150).map(x => ({ ...x, chanceTxt: `${x.chancePct}%` })), notas }))
    }
    const colPlano = [{ titulo: 'Prioridade', chave: 'prioridade', largura: 9 }, { titulo: 'Produtor', chave: 'nome', largura: 34 }, { titulo: 'Quem é', chave: 'quemTxt', largura: 16 }, { titulo: 'Cliente do VAL', chave: 'cliente', largura: 18 }, { titulo: 'Município', chave: 'municipio', largura: 20 },
      { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 10 }, { titulo: 'Potencial safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 14 }, { titulo: 'Estimativa para o concorrente (t)', chave: 't', tipo: 'numero', largura: 16 }, { titulo: 'Chance do concorrente (%)', chave: 'chancePct', tipo: 'numero', largura: 12 },
      { titulo: 'Unidade dele mais perto', chave: 'unidade', largura: 30 }, { titulo: 'Km da unidade dele', chave: 'km', tipo: 'numero', largura: 11 }, { titulo: 'Unidade do VAL mais perto', chave: 'nossaUnidade', largura: 24 }, { titulo: 'Km da nossa', chave: 'kmNossaUnidade', tipo: 'numero', largura: 11 },
      { titulo: 'Crédito vencendo (6 meses)', chave: 'credTxt', largura: 24 }, { titulo: 'Ação', chave: 'acao', largura: 60 }, { titulo: 'Quando', chave: 'quando', largura: 30 }, { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }]
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: colPlano, linhas: itens })
    else {
      const res = [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Plano de ação', valor: '' }, ...plano.prioridades.map(p => ({ item: `${p.prioridade}. ${p.titulo}`, valor: `${p.descricao}: ${p.produtores} produtores, ${tBr(p.t)} para o concorrente` })),
        { secao: true, item: 'Metas', valor: '' }, ...plano.metas.map(m => ({ item: '', valor: m })), { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))]
      corpo = planilhaXlsx({ abas: [{ titulo: 'Resumo', colunas: COLS_PAR, linhas: res },
        { titulo: 'Plano de ação', colunas: colPlano, linhas: itens },
        { titulo: 'Unidades', colunas: [{ titulo: 'Unidade', chave: 'nome', largura: 34 }, { titulo: 'Município', chave: 'municipio', largura: 20 }, { titulo: 'Capacidade (t)', chave: 'capacidadeT', tipo: 'numero', largura: 13 }, { titulo: 'Grão estimado por safra média (t)', chave: 'recebeT', tipo: 'numero', largura: 16 }, { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }], linhas: o.unidades },
        { titulo: 'Municípios', colunas: [{ titulo: 'Município', chave: 'municipio', largura: 24 }, { titulo: 'Grão para o concorrente (t)', chave: 't', tipo: 'numero', largura: 15 }, { titulo: 'Potencial do município na região (t)', chave: 'potencialT', tipo: 'numero', largura: 17 }, { titulo: 'Fatia do concorrente (%)', chave: 'fatiaPct', tipo: 'numero', largura: 12 }, { titulo: 'Imóveis', chave: 'imoveis', tipo: 'numero', largura: 9 }], linhas: o.porMunicipio },
        { titulo: 'Concorrência', colunas: [{ titulo: 'Empresa', chave: 'nome', largura: 40 }, { titulo: 'Tipo', chave: 'dono', largura: 12 }, { titulo: 'Unidades na região', chave: 'unidades', tipo: 'numero', largura: 10 }, { titulo: 'Capacidade (t)', chave: 'capacidadeT', tipo: 'numero', largura: 13 }, { titulo: 'Grão estimado (t)', chave: 't', tipo: 'numero', largura: 13 }, { titulo: 'Fatia (%)', chave: 'pct', tipo: 'numero', largura: 9 }], linhas: o.concorrentes }] })
    }
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // unidades de uma ou mais empresas (nome=cvale|coopatrigo|3 tentos): só as da empresa achada para cada nome
  async function unidadesDasEmpresas(nomes, municipio = '') {
    const grupos = []
    for (const n of nomes.slice(0, 6)) {
      let l
      try { l = (await buscarLugares({ nome: n, municipio }, 400)).filter(x => x.tipo !== 'municipio') } catch { continue }
      if (!l.length) continue
      const emp = l[0].empresa, itens = emp ? l.filter(x => x.empresa === emp) : l.filter(x => !x.empresa)
      if (grupos.some(g => g.empresa && g.empresa === emp)) continue
      grupos.push({ busca: n, empresa: emp || '', nome: itens[0].nome, rotulo: itens[0].rotulo, unidades: itens.length, capacidadeT: Math.round(itens.reduce((s, x) => s + (x.capacidadeT || 0), 0)), municipios: [...new Set(itens.map(x => x.municipio).filter(Boolean))], itens })
    }
    return grupos
  }
  async function enviarUnidades(response, pd, formato) {
    const grupos = await unidadesDasEmpresas(String(pd.nome || '').split('|').map(s => s.trim()).filter(Boolean), pd.municipio || '')
    if (!grupos.length) throw domainError('Não achei essas empresas entre os armazéns da CONAB e as unidades cadastradas.', 404)
    const titulo = `Unidades: ${grupos.map(g => g.nome).join(', ')}`, r6 = v => Math.round(v * 1e6) / 1e6
    const linhas = grupos.flatMap(g => g.itens.map((x, i) => ({ empresa: g.nome, unidade: i + 1, tipo: x.rotulo, especie: x.especie || '', municipio: x.municipio, capacidadeT: x.capacidadeT ? Math.round(x.capacidadeT) : null,
      lat: r6(x.ponto[1]), lng: r6(x.ponto[0]), latlng: `${x.ponto[1].toFixed(5)}, ${x.ponto[0].toFixed(5)}`, mapa: linkMapa(x.ponto[1], x.ponto[0]), novo: i === 0 })))
    const notas = ['Armazéns da CONAB (Cadastro Nacional de Unidades Armazenadoras), pelo nome do armazenador, e as unidades cadastradas no Geomap. A coordenada é a da CONAB: às vezes cai na cidade vizinha.']
    const nomeArq = `val-unidades-${slugArq(grupos.map(g => g.busca).join('-'))}-${new Date().toISOString().slice(0, 10)}`
    const colunas = [{ titulo: 'Empresa', chave: 'empresa', largura: 40 }, { titulo: 'Unidade', chave: 'unidade', tipo: 'numero', largura: 8 }, { titulo: 'Tipo', chave: 'tipo', largura: 22 }, { titulo: 'Armazenagem', chave: 'especie', largura: 13 }, { titulo: 'Município', chave: 'municipio', largura: 22 },
      { titulo: 'Capacidade (t)', chave: 'capacidadeT', tipo: 'numero', largura: 13 }, { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 12 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 12 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 44 }]
    if (formato === 'pdf') {
      const cols = [{ titulo: 'Empresa', chave: 'empresa' }, { titulo: '#', chave: 'unidade', classe: 'nw' }, { titulo: 'Armazenagem', chave: 'especie', classe: 'nw' }, { titulo: 'Município', chave: 'municipio' }, { titulo: 'Capacidade (t)', chave: 'capacidadeT', tipo: 'numero' }, { titulo: 'Latitude, longitude', chave: 'latlng', classe: 'cod nw' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      cabecalhoArquivo(response, 'pdf')
      return response.end(paginaPdf({ titulo, subtitulo: `${linhas.length} unidades · ${tBr(grupos.reduce((s, g) => s + g.capacidadeT, 0))} de capacidade`,
        kpis: grupos.map(g => [g.nome, `${g.unidades} un. · ${tBr(g.capacidadeT)}`]),
        secoes: grupos.map(g => ({ titulo: g.nome, itens: [`${g.unidades} unidades em ${g.municipios.length} municípios: ${g.municipios.slice(0, 18).join(', ')}${g.municipios.length > 18 ? '…' : ''}`] })),
        tituloTabela: 'Unidades', colunas: cols, linhas: linhas.map((x, i, l) => ({ ...x, empresa: i === 0 || l[i - 1].empresa !== x.empresa ? x.empresa : '' })), notas }))
    }
    const corpo = formato === 'csv' ? planilhaCsv({ colunas, linhas }) : planilhaXlsx({ titulo: 'Unidades', colunas, linhas })
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // fatia de mercado em arquivo: Excel (Empresas, Municípios) e página para PDF
  async function enviarMercado(response, pd, formato) {
    const d = await destinoDoGrao({ municipios: pd.municipio || '', lugar: pd.lugar || '', km: pd.km, empresa: pd.empresa || '' })
    const titulo = `Para onde vai o grão: ${d.escopo}`, subtitulo = `Fatia de cada empresa no grão da safra média (${tBr(d.totalT)}), pelo modelo de gravidade sobre os armazéns da CONAB a até ${d.modelo.alcanceKm} km`
    const pct = v => `${String(v).replace('.', ',')}%`
    const resumo = `${d.empresas[0] ? `${d.empresas[0].nome} lidera com ${pct(d.empresas[0].pct)}; as 3 maiores ficam com ${pct(d.top3Pct)}. ` : ''}Concentração ${d.concentracao} (HHI ${d.hhi}).${d.destaque && !d.destaque.naoAchada ? ` ${d.destaque.nome}: ${d.destaque.posicao ? `${d.destaque.posicao}ª, com ${pct(d.destaque.pct)}` : 'sem armazém que alcance a região'}.` : ''}${d.semArmazemT ? ` ${tBr(d.semArmazemT)} ficam sem armazém da CONAB a até ${d.modelo.alcanceKm} km.` : ''}`
    const notas = ['Modelo de gravidade (Huff): cada imóvel tende a entregar nos armazéns maiores e mais perto, na proporção capacidade ÷ distância² entre os armazéns da CONAB a até 60 km dele. É estimativa para orientar a estratégia, não dado de entrega; não conta o armazém do próprio produtor.',
      'Concentração pelo HHI (soma dos quadrados das fatias): abaixo de 1.500 é mercado disputado, de 1.500 a 2.500 moderado, acima de 2.500 concentrado.']
    const nomeArq = `val-mercado-${slugArq(d.escopo)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.empresas.map((e, i) => ({ pos: i + 1, nome: e.nome, dono: e.dono, pct: e.pct, t: e.t, unidades: e.unidades, capacidadeT: e.capacidadeT, principais: e.principais.slice(0, 3).map(u => `${u.municipio} (${tBr(u.t)})`).join('; '), novo: d.destaque && !d.destaque.naoAchada && e.nome === d.destaque.nome }))
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const cols = [{ titulo: '#', chave: 'pos', classe: 'nw' }, { titulo: 'Empresa', chave: 'nome' }, { titulo: 'Tipo', chave: 'dono', classe: 'nw' }, { titulo: 'Fatia (%)', chave: 'pct', tipo: 'numero' }, { titulo: 'Grão (t)', chave: 't', tipo: 'numero' }, { titulo: 'Unidades que recebem', chave: 'unidades', tipo: 'numero' }, { titulo: 'Principais unidades', chave: 'principais' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Grão da região', tBr(d.totalT)], ['Líder', d.empresas[0] ? `${d.empresas[0].nome.split(' ').slice(0, 3).join(' ')} · ${pct(d.empresas[0].pct)}` : '—'], ['3 maiores', pct(d.top3Pct)], ['Concentração', `${d.concentracao} (HHI ${d.hhi})`]],
        secoes: d.porMunicipio.length > 1 ? [{ titulo: 'Por município', pares: d.porMunicipio.slice(0, 16).map(m => [m.municipio, m.lider ? `${m.lider.nome} ${pct(m.lider.pct)}` : '—']) }] : [],
        tituloTabela: 'Empresas', colunas: cols, linhas: linhas.slice(0, 60), notas }))
    }
    const colEmp = [{ titulo: 'Posição', chave: 'pos', tipo: 'numero', largura: 8 }, { titulo: 'Empresa', chave: 'nome', largura: 44 }, { titulo: 'Tipo', chave: 'dono', largura: 12 }, { titulo: 'Fatia (%)', chave: 'pct', tipo: 'numero', largura: 9 },
      { titulo: 'Grão da safra média (t)', chave: 't', tipo: 'numero', largura: 14 }, { titulo: 'Unidades que recebem', chave: 'unidades', tipo: 'numero', largura: 11 }, { titulo: 'Capacidade dessas unidades (t)', chave: 'capacidadeT', tipo: 'numero', largura: 15 }, { titulo: 'Principais unidades', chave: 'principais', largura: 60 }]
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: colEmp, linhas })
    else {
      const mun = d.porMunicipio.flatMap(m => m.top.map((x, i) => ({ municipio: i ? '' : m.municipio, total: i ? null : m.t, empresa: x.nome, pct: x.pct, t: x.t })))
      corpo = planilhaXlsx({ abas: [{ titulo: 'Empresas', colunas: colEmp, linhas },
        { titulo: 'Municípios', colunas: [{ titulo: 'Município', chave: 'municipio', largura: 24 }, { titulo: 'Grão do município (t)', chave: 'total', tipo: 'numero', largura: 14 }, { titulo: 'Empresa', chave: 'empresa', largura: 44 }, { titulo: 'Fatia (%)', chave: 'pct', tipo: 'numero', largura: 9 }, { titulo: 'Grão (t)', chave: 't', tipo: 'numero', largura: 12 }], linhas: mun },
        { titulo: 'Resumo', colunas: COLS_PAR, linhas: [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))] }] })
    }
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // mercado do RS em arquivo: os municípios com o líder, o 2º, a concentração e (com empresa) a fatia dela
  async function enviarMercadoRS(response, pd, formato) {
    const d = await mercadoRS({ empresa: pd.empresa || '' }), f = d.foco && !d.foco.naoAchada ? d.foco : null
    const pct = v => `${String(v).replace('.', ',')}%`
    const titulo = f ? `Mercado de grãos do RS: ${f.nome}` : 'Mercado de grãos do RS: quem lidera cada município'
    const subtitulo = `Safra média dos imóveis (${tBr(d.totalT)}) dividida entre os armazéns da CONAB a até ${d.modelo.alcanceKm} km pelo modelo de gravidade`
    const resumo = f ? `${f.nome}: ${f.posicaoRS}ª empresa do RS, ~${tBr(f.t)} da safra média (${pct(f.pct)}), ${f.unidades} unidades, líder em ${f.municipiosLider} municípios e presente em ${f.municipios}.`
      : `${d.lideres.length} empresas lideram ao menos um município. ${d.lideres.slice(0, 3).map(e => `${e.nome}: ${e.municipiosLider} municípios`).join('; ')}.`
    const notas = ['Modelo de gravidade (Huff): cada imóvel tende a entregar nos armazéns maiores e mais perto, na proporção capacidade ÷ distância² entre os armazéns da CONAB a até 60 km dele. É estimativa para orientar a estratégia, não dado de entrega; não conta o armazém do próprio produtor.',
      'Concentração pelo HHI (soma dos quadrados das fatias): abaixo de 1.500 é mercado disputado, de 1.500 a 2.500 moderado, acima de 2.500 concentrado.']
    const nomeArq = `val-mercado-rs${f ? `-${slugArq(f.nome)}` : ''}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.itens.map(x => ({ municipio: x.municipio, t: x.t, lider: x.lider?.nome || '', liderPct: x.lider?.pct ?? null, segundo: x.segundo?.nome || '', segundoPct: x.segundo?.pct ?? null, hhi: x.hhi, concentracao: x.concentracao,
      ...(f ? { focoPct: x.foco?.pct ?? 0, focoT: x.foco?.t ?? 0, focoPos: x.foco?.posicao ?? null } : {}) }))
    const cols = [{ titulo: 'Município', chave: 'municipio', largura: 24 }, { titulo: 'Grão da safra média (t)', chave: 't', tipo: 'numero', largura: 14 },
      ...(f ? [{ titulo: `Fatia ${f.nome.split(' ')[0]} (%)`, chave: 'focoPct', tipo: 'numero', largura: 12 }, { titulo: 'Grão dela (t)', chave: 'focoT', tipo: 'numero', largura: 12 }, { titulo: 'Posição', chave: 'focoPos', tipo: 'numero', largura: 8 }] : []),
      { titulo: 'Líder', chave: 'lider', largura: 40 }, { titulo: 'Fatia do líder (%)', chave: 'liderPct', tipo: 'numero', largura: 10 }, { titulo: '2º', chave: 'segundo', largura: 40 }, { titulo: 'Fatia do 2º (%)', chave: 'segundoPct', tipo: 'numero', largura: 10 },
      { titulo: 'HHI', chave: 'hhi', tipo: 'numero', largura: 8 }, { titulo: 'Concentração', chave: 'concentracao', largura: 12 }]
    if (f) linhas.sort((x, y) => y.focoT - x.focoT)
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: f ? [['Posição no RS', `${f.posicaoRS}ª`], ['Grão da safra média', tBr(f.t)], ['Fatia do RS', pct(f.pct)], ['Lidera', `${f.municipiosLider} municípios`]]
          : [['Grão do RS', tBr(d.totalT)], ['Municípios', d.municipios], ['Empresas líderes', d.lideres.length], ['Maior do RS', d.maiores[0] ? `${d.maiores[0].nome.split(' ').slice(0, 2).join(' ')} · ${pct(d.maiores[0].pct)}` : '—']],
        secoes: f ? [{ titulo: 'Onde é mais forte (fatia)', pares: f.fortes.map(x => [x.municipio, `${pct(x.pct)} · ${x.posicao}ª${x.lider ? ` (líder: ${x.lider.nome})` : ''}`]) },
          { titulo: 'Onde disputa: atrás do líder', pares: f.disputa.map(x => [x.municipio, `${pct(x.pct)} · ${x.posicao}ª; líder ${x.lider.nome} ${pct(x.lider.pct)}`]) }]
          : [{ titulo: 'Quem lidera mais municípios', pares: d.lideres.slice(0, 15).map(e => [e.nome, `${e.municipiosLider} municípios · ${pct(e.pct)} do RS`]) }],
        tituloTabela: 'Municípios', colunas: cols, linhas: linhas.slice(0, 500), notas }))
    }
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: cols, linhas })
    else {
      const colEmp = [{ titulo: 'Empresa', chave: 'nome', largura: 44 }, { titulo: 'Tipo', chave: 'dono', largura: 12 }, { titulo: 'Municípios em que lidera', chave: 'municipiosLider', tipo: 'numero', largura: 12 }, { titulo: 'Grão da safra média (t)', chave: 't', tipo: 'numero', largura: 14 },
        { titulo: 'Fatia do RS (%)', chave: 'pct', tipo: 'numero', largura: 10 }, { titulo: 'Unidades', chave: 'unidades', tipo: 'numero', largura: 9 }, { titulo: 'Capacidade (t)', chave: 'capacidadeT', tipo: 'numero', largura: 13 }]
      corpo = planilhaXlsx({ abas: [{ titulo: 'Municípios', colunas: cols, linhas }, { titulo: 'Empresas líderes', colunas: colEmp, linhas: d.lideres },
        { titulo: 'Resumo', colunas: COLS_PAR, linhas: [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))] }] })
    }
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // radar de oportunidades em arquivo: a lista com a nota, os motivos, o crédito, os pivôs e as coordenadas
  async function enviarRadar(response, pd, formato) {
    const d = await radarOportunidades({ municipios: pd.lugar ? '' : pd.municipio || '', municipio: pd.lugar ? pd.municipio || '' : '', lugar: pd.lugar || '', km: pd.km, empresa: pd.empresa || '', limite: 300 }), t = d.total
    const titulo = `Radar de oportunidades: ${d.escopo}`, subtitulo = `Produtores da base que ainda não são clientes do VAL, pela nota de 0 a 100${d.foco ? ` · referência: ${d.foco.nome}` : ''}`
    const resumo = `${t.candidatos} produtores com pelo menos ${d.modelo.potencialMinT} t na safra média (${t.clientesFora} clientes do VAL ficaram de fora), ${tBr(t.potencialT)} somados. ${t.comCredito} têm crédito rural vencendo nos próximos ${d.modelo.creditoDias} dias (${realBr(t.creditoValor)}), ${t.comPivo} têm pivô (${t.comPivoNovo} com pivô novo desde 2022)${t.criticos ? `, ${t.criticos} têm alerta socioambiental crítico` : ''}.`
    const notas = ['Nota: potencial da safra média (até 35 pontos), crédito rural vencendo (até 20: vai precisar vender grão), pivô novo ou irrigação (até 15), grão disputado pelo modelo de gravidade (até 15: nenhuma empresa domina o imóvel; com empresa de referência, o grão que hoje tende a ir para as outras) e distância ao centro do pedido (até 10, só no raio). Alerta socioambiental crítico tira 25.',
      'Nomes são pistas de cadastros públicos (SIGEF, CONAB, CNPJ, outorga): confirme com o produtor. É triagem para a visita, não promessa de compra.']
    const nomeArq = `val-radar-${slugArq(d.escopo)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.itens.map((x, i) => ({ pos: i + 1, nota: x.nota, nome: x.nome, tipo: x.tipo === 'empresa' ? 'empresa' : 'pessoa', municipio: x.municipio, potencialT: x.potencialT, areaHa: x.areaHa, motivos: x.motivos.join('; '),
      credTxt: x.credito ? `${realBr(x.credito.valor)} a partir de ${dataBr(x.credito.vencimento)}` : '', pivTxt: x.pivos ? `${x.pivos.n} (${x.pivos.ha} ha)${x.pivos.novos ? `, ${x.pivos.novos} novo${x.pivos.novos > 1 ? 's' : ''}` : ''}` : '',
      liderTxt: x.lider ? `${x.lider.nome} ${String(x.lider.pct).replace('.', ',')}%` : '', fatiaFoco: x.fatiaFoco, km: x.km, lat: x.ponto ? Math.round(x.ponto[1] * 1e6) / 1e6 : null, lng: x.ponto ? Math.round(x.ponto[0] * 1e6) / 1e6 : null, mapa: x.ponto ? linkMapa(x.ponto[1], x.ponto[0]) : '' }))
    const cols = [{ titulo: '#', chave: 'pos', tipo: 'numero', largura: 5 }, { titulo: 'Nota', chave: 'nota', tipo: 'numero', largura: 6 }, { titulo: 'Produtor (pista)', chave: 'nome', largura: 34 }, { titulo: 'Tipo', chave: 'tipo', largura: 9 }, { titulo: 'Município', chave: 'municipio', largura: 20 },
      { titulo: 'Potencial safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 13 }, { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 10 }, { titulo: 'Por que visitar', chave: 'motivos', largura: 70 }, { titulo: `Crédito vencendo (${d.modelo.creditoDias} dias)`, chave: 'credTxt', largura: 28 },
      { titulo: 'Pivôs', chave: 'pivTxt', largura: 16 }, { titulo: 'Empresa mais forte perto', chave: 'liderTxt', largura: 34 }, ...(d.foco ? [{ titulo: `Fatia ${d.foco.nome.split(' ')[0]} (%)`, chave: 'fatiaFoco', tipo: 'numero', largura: 10 }] : []),
      ...(d.centro ? [{ titulo: 'Distância (km)', chave: 'km', tipo: 'numero', largura: 10 }] : []), { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 11 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 11 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 40 }]
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const colsPdf = [{ titulo: 'Nota', chave: 'nota', tipo: 'numero' }, { titulo: 'Produtor', chave: 'nome' }, { titulo: 'Município', chave: 'municipio' }, { titulo: 'Potencial (t)', chave: 'potencialT', tipo: 'numero' }, { titulo: 'Por que visitar', chave: 'motivos' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Produtores', t.candidatos], ['Potencial somado', tBr(t.potencialT)], ['Com crédito vencendo', t.comCredito], ['Com pivô', t.comPivo], ['Clientes fora', t.clientesFora]],
        secoes: d.roteiroUrl ? [{ titulo: 'Roteiro', links: [{ rotulo: 'Roteiro com os 8 primeiros (PDF)', url: d.roteiroUrl }] }] : [],
        tituloTabela: `Oportunidades (${linhas.length})`, colunas: colsPdf, linhas: linhas.slice(0, 80), notas }))
    }
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: cols, linhas })
    else corpo = planilhaXlsx({ abas: [{ titulo: 'Oportunidades', colunas: cols, linhas },
      { titulo: 'Resumo', colunas: COLS_PAR, linhas: [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, ...(d.roteiroUrl ? [{ item: 'Roteiro', valor: 'Peça o roteiro com os 8 primeiros na VAL ou no botão da resposta.' }] : []), { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))] }] })
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // carteira em risco em arquivo: cada cliente com o risco, o grão em jogo, os motivos e a ação sugerida
  async function enviarCarteiraRisco(response, pd, formato) {
    const d = await carteiraEmRisco({ municipios: pd.lugar ? '' : pd.municipio || '', municipio: pd.lugar ? pd.municipio || '' : '', lugar: pd.lugar || '', km: pd.km, empresa: pd.empresa || '', limite: 300 }), t = d.total
    const foco = d.foco && !d.foco.naoAchada ? d.foco : null
    const titulo = `Carteira em risco: ${d.escopo}`, subtitulo = `Clientes do VAL pelo grão em jogo (potencial × risco de 0 a 100)${foco ? ` · referência: ${foco.nome}` : ''}`
    const resumo = `${t.clientes} clientes com local (${t.semLocal} sem pino nem área ficaram de fora), ${tBr(t.potencialT)} de potencial e ~${tBr(t.emJogoT)} em jogo. ${t.altoRisco} com risco alto (60+), ${t.semContato90} sem contato há 90 dias ou mais, ${t.semIntencao} sem intenção de venda aberta, ${t.comCredito} com crédito vencendo${d.nossasUnidades ? `, ${t.concorrenteMaisPerto} com unidade de concorrente bem mais perto que a nossa` : ''}.`
    const notas = [`Risco: concorrente forte no ponto do cliente pelo modelo de gravidade (até 30; com empresa de referência, o grão que tende a ir para as outras), tempo sem contato nas interações do VAL (até 25, cheio a partir de 180 dias ou sem registro), sem intenção de venda aberta (10), crédito rural vencendo em ${d.modelo.creditoDias} dias (15) e unidade de concorrente com pelo menos ${d.modelo.capacidadeMinimaConcorrenteT} t mais de 5 km mais perto que a nossa (até 20, só com unidades do VAL cadastradas ou empresa de referência). A nota é a soma dividida pelo máximo possível.`,
      'É triagem para a equipe, não previsão de perda. Registre as visitas no VAL para o risco de contato baixar.']
    const nomeArq = `val-carteira-risco-${slugArq(d.escopo)}-${new Date().toISOString().slice(0, 10)}`
    const linhas = d.itens.map((x, i) => ({ pos: i + 1, risco: x.risco, emJogoT: x.emJogoT, nome: x.nome, municipio: x.municipio, consultor: x.consultor, potencialT: x.potencialT, motivos: x.motivos.join('; '), acao: x.acao,
      ultimo: x.ultimoContato ? dataBr(x.ultimoContato) : 'nunca', intencao: x.intencaoAberta ? 'sim' : 'não', credTxt: x.credito ? `${realBr(x.credito.valor)} a partir de ${dataBr(x.credito.vencimento)}` : '',
      concTxt: x.concorrente ? `${x.concorrente.nome} ${String(x.concorrente.pct).replace('.', ',')}%` : '', fatiaFoco: x.fatiaFoco, nossaTxt: x.nossaUnidade ? `${x.nossaUnidade.nome} (${String(x.nossaUnidade.km).replace('.', ',')} km)` : '',
      pertoTxt: x.concorrenteMaisPerto ? `${x.concorrenteMaisPerto.nome} (${String(x.concorrenteMaisPerto.km).replace('.', ',')} km)` : '', lat: Math.round(x.ponto[1] * 1e6) / 1e6, lng: Math.round(x.ponto[0] * 1e6) / 1e6, mapa: linkMapa(x.ponto[1], x.ponto[0]) }))
    const cols = [{ titulo: '#', chave: 'pos', tipo: 'numero', largura: 5 }, { titulo: 'Risco', chave: 'risco', tipo: 'numero', largura: 7 }, { titulo: 'Grão em jogo (t)', chave: 'emJogoT', tipo: 'numero', largura: 11 }, { titulo: 'Cliente', chave: 'nome', largura: 32 },
      { titulo: 'Município', chave: 'municipio', largura: 18 }, { titulo: 'Consultor', chave: 'consultor', largura: 16 }, { titulo: 'Potencial safra média (t)', chave: 'potencialT', tipo: 'numero', largura: 12 }, { titulo: 'Por que está em risco', chave: 'motivos', largura: 70 },
      { titulo: 'Ação sugerida', chave: 'acao', largura: 42 }, { titulo: 'Último contato', chave: 'ultimo', largura: 12 }, { titulo: 'Intenção aberta', chave: 'intencao', largura: 9 }, { titulo: `Crédito vencendo (${d.modelo.creditoDias} dias)`, chave: 'credTxt', largura: 26 },
      { titulo: 'Concorrente mais forte no ponto', chave: 'concTxt', largura: 34 }, ...(foco ? [{ titulo: `Fatia ${foco.nome.split(' ')[0]} (%)`, chave: 'fatiaFoco', tipo: 'numero', largura: 10 }] : []),
      ...(d.nossasUnidades ? [{ titulo: 'Nossa unidade mais perto', chave: 'nossaTxt', largura: 30 }, { titulo: 'Concorrente mais perto', chave: 'pertoTxt', largura: 30 }] : []),
      { titulo: 'Latitude', chave: 'lat', tipo: 'numero', largura: 11 }, { titulo: 'Longitude', chave: 'lng', tipo: 'numero', largura: 11 }, { titulo: 'Google Maps', chave: 'mapa', tipo: 'link', largura: 40 }]
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const colsPdf = [{ titulo: 'Risco', chave: 'risco', tipo: 'numero' }, { titulo: 'Em jogo (t)', chave: 'emJogoT', tipo: 'numero' }, { titulo: 'Cliente', chave: 'nome' }, { titulo: 'Município', chave: 'municipio' }, { titulo: 'Por que', chave: 'motivos' }, { titulo: 'Ação', chave: 'acao' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Clientes', t.clientes], ['Grão em jogo', tBr(t.emJogoT)], ['Risco alto', t.altoRisco], ['Sem contato 90+ dias', t.semContato90], ['Crédito vencendo', t.comCredito]],
        secoes: d.roteiroUrl ? [{ titulo: 'Roteiro', links: [{ rotulo: 'Roteiro com os 8 de mais grão em jogo (PDF)', url: d.roteiroUrl }] }] : [],
        tituloTabela: `Clientes (${linhas.length})`, colunas: colsPdf, linhas: linhas.slice(0, 80), notas }))
    }
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: cols, linhas })
    else corpo = planilhaXlsx({ abas: [{ titulo: 'Clientes', colunas: cols, linhas },
      { titulo: 'Resumo', colunas: COLS_PAR, linhas: [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))] }] })
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // garantias pelas matrículas lidas: de um produtor (v/p), de uma matrícula ou da carteira toda
  async function enviarGarantias(response, pd, formato) {
    const ltv = pd.ltv || LTV_PADRAO
    const d = pd.matricula ? await garantiasPorMatricula({ numero: pd.matricula, municipio: pd.municipio || '', ltv }) : pd.v || pd.p ? await garantiasDoProdutor({ v: pd.v || '', p: pd.p || '', ltv }) : await garantiasDaCarteira({ ltv })
    const grupos = d.clientes ? d.clientes.map(c => ({ cliente: c.nome, itens: c.itens })) : [{ cliente: d.nome || '', itens: d.itens }]
    const todos = grupos.flatMap(g => g.itens.map(x => ({ ...x, cliente: g.cliente }))), t = d.totais || somarGarantias(todos.map(x => x.garantia))
    const pctLtv = todos[0]?.garantia?.ltv || Number(ltv) || LTV_PADRAO
    const escopo = pd.matricula ? `matrícula ${pd.matricula}${pd.municipio ? ` (${pd.municipio})` : ''}` : d.clientes ? 'carteira do VAL' : d.nome
    const titulo = `Garantias pelas matrículas: ${escopo}`, subtitulo = `Terra nua pelo VTN da Receita × uso do solo do MapBiomas, ônus que pesam e margem até ${pctLtv}% do valor`
    const resumo = todos.length ? `${todos.length} ${todos.length === 1 ? 'matrícula lida' : 'matrículas lidas'}: ${t.apta} apta${t.apta === 1 ? '' : 's'}, ${t.ressalvas} com ressalvas, ${t.inapta} para não aceitar agora. Terra nua estimada em ${realBr(t.valor)}, ônus que pesam ${realBr(t.comprometido)}${t.comprometidoPct != null ? ` (${String(t.comprometidoPct).replace('.', ',')}%)` : ''}${t.vencidoSemBaixa ? `, dos quais ${realBr(t.vencidoSemBaixa)} vencidos sem baixa` : ''}. Margem livre até ${pctLtv}%: ${realBr(t.margem)}${t.margemSeBaixar > t.margem ? ` (${realBr(t.margemSeBaixar)} com as baixas)` : ''}.` : 'Nenhuma matrícula lida para este pedido.'
    const notas = ['O valor é o da terra nua (sem benfeitorias) pelo VTN que o município informa à Receita para o ITR, por aptidão: costuma ficar abaixo do preço de mercado, por isso é base conservadora. Quem não informa (cerca de 60% dos municípios do RS) fica com a média dos até 5 vizinhos que informam, a até 80 km, pesada pela distância. A lavoura é posta no terreno mais plano (boa até 8% de declividade, regular até 20%).',
      'Os ônus valem pelo valor registrado no ato, não pelo saldo devedor de hoje. Vencidos sem baixa provavelmente foram pagos, mas continuam na matrícula até a averbação do cancelamento.',
      'É triagem: a avaliação de verdade é o laudo do avaliador, e o aceite da garantia passa pelo jurídico com a certidão de inteiro teor atualizada.']
    const linhas = todos.map(x => { const g = x.garantia || {}; return {
      cliente: x.cliente, matricula: x.matricula, cartorio: x.cartorio, municipio: x.municipio, donos: x.donos.join('; '), areaHa: g.areaHa || null, valor: g.valor?.reais || null, porHa: g.valor?.porHa || null,
      base: g.valor ? (g.valor.base === 'imovel' ? `uso do imóvel (${g.valor.imovel})` : 'uso médio do município') : 'sem VTN', vtnAno: g.valor?.ano || null,
      vtnOrigem: g.valor ? (g.valor.vizinhos ? `média dos vizinhos: ${g.valor.vizinhos.map(x => `${x.municipio} (${x.km} km)`).join(', ')}` : 'informado pelo município') : '', vigente: g.onus?.somaVigente || 0, vencido: g.onus?.somaVencida || 0,
      pct: g.comprometidoPct, limite: g.limite, margem: g.margem, margemSeBaixar: g.margemSeBaixar, grau: g.proximoGrau ? `${g.proximoGrau}º` : '', veredito: g.rotulo || '',
      pontos: (g.pontos || []).map(p => `${p.nivel === 'bloqueio' ? 'IMPEDE' : 'Ressalva'}: ${p.texto}`).join(' | '), lida: dataBr(x.lidaEm) } })
    const onus = todos.flatMap(x => [...(x.garantia?.onus?.vigentes || []).map(o => ({ o, sit: 'em vigor' })), ...(x.garantia?.onus?.vencidosSemBaixa || []).map(o => ({ o, sit: 'vencido sem baixa' }))]
      .map(({ o, sit }) => ({ cliente: x.cliente, matricula: x.matricula, ato: o.ato, tipo: o.rotulo, credor: o.credor, valor: o.valor, vencimento: o.vencimento ? dataBr(o.vencimento) : '', grau: o.grau, situacao: sit })))
    const nomeArq = `val-garantias-${slugArq(escopo)}-${new Date().toISOString().slice(0, 10)}`
    const cols = [...(d.clientes ? [{ titulo: 'Cliente', chave: 'cliente', largura: 30 }] : []), { titulo: 'Matrícula', chave: 'matricula', largura: 11 }, { titulo: 'Cartório', chave: 'cartorio', largura: 30 }, { titulo: 'Município', chave: 'municipio', largura: 18 },
      { titulo: 'Donos', chave: 'donos', largura: 34 }, { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero', largura: 10 }, { titulo: 'Terra nua estimada (R$)', chave: 'valor', tipo: 'numero', largura: 15 }, { titulo: 'R$/ha', chave: 'porHa', tipo: 'numero', largura: 9 },
      { titulo: 'Base do uso do solo', chave: 'base', largura: 30 }, { titulo: 'VTN (ano)', chave: 'vtnAno', tipo: 'numero', largura: 8 }, { titulo: 'Origem do VTN', chave: 'vtnOrigem', largura: 40 },{ titulo: 'Ônus em vigor (R$)', chave: 'vigente', tipo: 'numero', largura: 14 },
      { titulo: 'Vencidos sem baixa (R$)', chave: 'vencido', tipo: 'numero', largura: 14 }, { titulo: 'Comprometido (%)', chave: 'pct', tipo: 'numero', largura: 11 }, { titulo: `Limite ${pctLtv}% (R$)`, chave: 'limite', tipo: 'numero', largura: 14 },
      { titulo: 'Margem livre (R$)', chave: 'margem', tipo: 'numero', largura: 14 }, { titulo: 'Margem com as baixas (R$)', chave: 'margemSeBaixar', tipo: 'numero', largura: 14 }, { titulo: 'Próxima hipoteca', chave: 'grau', largura: 9 },
      { titulo: 'Parecer', chave: 'veredito', largura: 20 }, { titulo: 'Impedimentos e ressalvas', chave: 'pontos', largura: 90 }, { titulo: 'Lida em', chave: 'lida', largura: 10 }]
    const colsOnus = [...(d.clientes ? [{ titulo: 'Cliente', chave: 'cliente', largura: 30 }] : []), { titulo: 'Matrícula', chave: 'matricula', largura: 11 }, { titulo: 'Ato', chave: 'ato', largura: 10 }, { titulo: 'Ônus', chave: 'tipo', largura: 30 },
      { titulo: 'Credor', chave: 'credor', largura: 30 }, { titulo: 'Valor registrado (R$)', chave: 'valor', tipo: 'numero', largura: 15 }, { titulo: 'Vencimento', chave: 'vencimento', largura: 11 }, { titulo: 'Grau', chave: 'grau', largura: 7 }, { titulo: 'Situação', chave: 'situacao', largura: 16 }]
    if (formato === 'pdf') {
      cabecalhoArquivo(response, 'pdf')
      const colsPdf = [...(d.clientes ? [{ titulo: 'Cliente', chave: 'cliente' }] : []), { titulo: 'Matrícula', chave: 'matricula' }, { titulo: 'Terra nua (R$)', chave: 'valor', tipo: 'numero' }, { titulo: 'Ônus (R$)', chave: 'vigente', tipo: 'numero' },
        { titulo: 'Vencidos (R$)', chave: 'vencido', tipo: 'numero' }, { titulo: 'Margem (R$)', chave: 'margem', tipo: 'numero' }, { titulo: 'Parecer', chave: 'veredito' }, { titulo: 'Impedimentos e ressalvas', chave: 'pontos' }]
      return response.end(paginaPdf({ titulo, subtitulo, resumo,
        kpis: [['Matrículas', todos.length], ['Terra nua', realBr(t.valor)], ['Ônus que pesam', realBr(t.comprometido)], [`Margem até ${pctLtv}%`, realBr(t.margem)], ['Não aceitar agora', t.inapta]],
        tituloTabela: `Matrículas (${linhas.length})`, colunas: colsPdf, linhas: linhas.slice(0, 80), notas }))
    }
    let corpo
    if (formato === 'csv') corpo = planilhaCsv({ colunas: cols, linhas })
    else corpo = planilhaXlsx({ abas: [{ titulo: 'Matrículas', colunas: cols, linhas }, { titulo: 'Ônus', colunas: colsOnus, linhas: onus },
      { titulo: 'Resumo', colunas: COLS_PAR, linhas: [{ secao: true, item: titulo, valor: subtitulo }, { item: 'Resumo', valor: resumo }, { secao: true, item: 'Notas', valor: '' }, ...notas.map(n => ({ item: '', valor: n }))] }] })
    cabecalhoArquivo(response, formato, nomeArq)
    return response.end(corpo)
  }
  // a resposta da VAL (de um agente ou de qualquer pergunta) numa página para imprimir: roda a pergunta de novo, sem a IA
  async function enviarBriefing(response, pd) {
    const q = String(pd.q || '').slice(0, 600).trim()
    if (!q) throw domainError('Falta a pergunta (q).', 422)
    const r = await valLocal.perguntar({ pergunta: q, agente: pd.agente || '' })
    const html = paginaBriefing({ titulo: r.agente ? r.agente.nome : 'Resposta da VAL', pergunta: q, texto: r.resposta, arquivos: r.arquivos.filter(a => a.formato !== 'pdf' || !/tipo=briefing/.test(a.url)), navegacao: r.navegacao })
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(html)
  }
  // tudo o que a equipe registrou para a VAL aprender, em Excel (para quem cuida do Geomap)
  async function enviarAprendizado(response) {
    if (!aprendizado) throw domainError('O aprendizado da VAL precisa do banco do Geomap.', 503)
    const d = await aprendizado.painel({ nomeAgente: NOME_AGENTE }), t = d.totais
    const dt = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : ''), p100 = v => Math.round(v * 1000) / 10
    const item = [{ titulo: 'Item', chave: 'item', largura: 40 }, { titulo: 'Valor', chave: 'valor', largura: 90 }]
    const resumo = [['Respostas avaliadas', t.retornos], ['Ajudaram', t.ajudaram], ['Perguntas ensinadas', t.ensinos], ['Conceitos da equipe', t.verbetes], ['Visitas registradas pela VAL', t.visitas],
      ['Visitas positivas / neutras / negativas', `${t.positivas} / ${t.neutras} / ${t.negativas}`], ['Perguntas não entendidas (abertas)', t.lacunasAbertas],
      ['Pesos', `A VAL só ajusta com ${MIN_CASOS} casos ou mais por assunto/motivo, puxando para a média quando há poucos casos.`],
      ...d.sugestoes.map((x, i) => [`Sugestão ${i + 1}`, x])].map(([a, b]) => ({ item: a, valor: b }))
    const pesoCol = [{ titulo: 'Casos', chave: 'n', tipo: 'numero', largura: 8 }, { titulo: 'Deu certo', chave: 'ok', tipo: 'numero', largura: 10 }, { titulo: 'Taxa (%)', chave: 'taxa', tipo: 'numero', largura: 10 }, { titulo: 'Ajuste', chave: 'ajuste', tipo: 'numero', largura: 9 }]
    const corpo = planilhaXlsx({ abas: [
      { titulo: 'Resumo', colunas: item, linhas: resumo },
      { titulo: 'Pontos de conversa', colunas: [{ titulo: 'Assunto', chave: 'rotulo', largura: 32 }, ...pesoCol], linhas: d.pontos.map(x => ({ ...x, taxa: p100(x.taxa) })) },
      { titulo: 'Perfis da semana', colunas: [{ titulo: 'Motivo', chave: 'rotulo', largura: 34 }, { titulo: 'Origem', chave: 'origem', largura: 18 }, ...pesoCol], linhas: d.motivos.map(x => ({ ...x, origem: x.chave.startsWith('c:') ? 'carteira em risco' : 'radar', taxa: p100(x.taxa) })) },
      { titulo: 'Não entendidas', colunas: [{ titulo: 'Pergunta', chave: 'ex', largura: 70 }, { titulo: 'Vezes', chave: 'vezes', tipo: 'numero', largura: 8 }, { titulo: 'Última', chave: 'ultima', largura: 12 }], linhas: d.lacunas.map(l => ({ ex: l.exemplos?.[0] || l.molde, vezes: l.vezes || 1, ultima: dt(l.ultima) })) },
      { titulo: 'Ensinadas', colunas: [{ titulo: 'Pergunta', chave: 'exemplo', largura: 70 }, { titulo: 'Agente', chave: 'agente', largura: 24 }, { titulo: 'Vezes', chave: 'vezes', tipo: 'numero', largura: 8 }], linhas: d.ensinos.map(e => ({ exemplo: e.exemplo, agente: NOME_AGENTE[e.agente] || e.agente, vezes: e.vezes || 1 })) },
      { titulo: 'Conceitos da equipe', colunas: [{ titulo: 'Termo', chave: 'titulo', largura: 26 }, { titulo: 'Explicação', chave: 'texto', largura: 100 }, { titulo: 'Fonte', chave: 'fonte', largura: 24 }, { titulo: 'Data', chave: 'data', largura: 12 }], linhas: d.verbetes.map(v => ({ ...v, data: dt(v.data) })) },
      { titulo: 'Avaliações', colunas: [{ titulo: 'Data', chave: 'data', largura: 12 }, { titulo: 'Pergunta', chave: 'pergunta', largura: 60 }, { titulo: 'Agente', chave: 'agente', largura: 22 }, { titulo: 'Ajudou', chave: 'util', largura: 8 }, { titulo: 'O que faltou', chave: 'comentario', largura: 60 }, { titulo: 'Agente certo', chave: 'agenteCerto', largura: 22 }],
        linhas: d.retornos.map(r => ({ data: dt(r.data), pergunta: r.pergunta, agente: NOME_AGENTE[r.agente] || '', util: r.util ? 'sim' : 'não', comentario: r.comentario, agenteCerto: NOME_AGENTE[r.agenteCerto] || '' })) },
      { titulo: 'Visitas', colunas: [{ titulo: 'Data', chave: 'data', largura: 12 }, { titulo: 'Produtor', chave: 'nome', largura: 34 }, { titulo: 'Município', chave: 'municipio', largura: 20 }, { titulo: 'Origem', chave: 'origem', largura: 12 }, { titulo: 'Tipo', chave: 'tipoAlvo', largura: 12 }, { titulo: 'Resultado', chave: 'resultado', largura: 11 },
        { titulo: 'Pontos sugeridos', chave: 'sug', largura: 40 }, { titulo: 'Funcionou', chave: 'fun', largura: 40 }, { titulo: 'Motivos', chave: 'mot', largura: 40 }, { titulo: 'No cadastro', chave: 'cad', largura: 11 }, { titulo: 'Anotação', chave: 'nota', largura: 60 }],
        linhas: d.visitas.map(v => ({ ...v, data: dt(v.data), sug: (v.sugeridos || []).map(x => ROTULO_TEMA[x] || x).join(', '), fun: (v.funcionaram || []).map(x => ROTULO_TEMA[x] || x).join(', '), mot: (v.chaves || []).map(x => ROTULO_MOTIVO[x] || x).join(', '), cad: v.interacaoId ? 'sim' : '' })) }
    ] })
    cabecalhoArquivo(response, 'xlsx', `val-aprendizado-${new Date().toISOString().slice(0, 10)}`)
    return response.end(corpo)
  }
  async function enviarArquivoVal(response, sp) {
    const pd = Object.fromEntries(sp), formato = ['xlsx', 'csv', 'pdf'].includes(pd.formato) ? pd.formato : 'xlsx'
    if (pd.tipo === 'briefing') return enviarBriefing(response, pd)
    if (pd.tipo === 'aprendizado') return enviarAprendizado(response)
    if (pd.tipo === 'garantias') return enviarGarantias(response, pd, formato)
    if (pd.tipo === 'mercado') return enviarMercado(response, pd, formato)
    if (pd.tipo === 'mercado-rs') return enviarMercadoRS(response, pd, formato)
    if (pd.tipo === 'radar') return enviarRadar(response, pd, formato)
    if (pd.tipo === 'carteira-risco') return enviarCarteiraRisco(response, pd, formato)
    if (pd.tipo === 'unidades') return enviarUnidades(response, pd, formato)
    if (pd.tipo === 'pivos') return enviarPivos(response, pd, formato)
    if (pd.tipo === 'concorrente') return enviarConcorrente(response, pd, formato)
    if (pd.tipo === 'ficha') return enviarFicha(response, pd, formato)
    if (pd.tipo === 'credito') return enviarCredito(response, pd, formato)
    if (pd.tipo === 'roteiro') return enviarRoteiro(response, pd, formato)
    const l = await listaParaArquivo(pd)
    const notas = ['Nomes de produtores são pistas de cadastros públicos (nome da parcela no SIGEF, armazém da CONAB, CNPJ do agro, outorga de água): o CAR não publica o proprietário. Confirme pela matrícula ou com o próprio produtor.',
      'Coordenadas: centro do imóvel (SIRGAS 2000/WGS 84). Matrículas normalizadas a partir do SIGEF; parcela sem matrícula no registro fica em branco. Potencial em toneladas na safra média, com as secas (estimativa calibrada pelo IBGE).',
      ...(l.cortada ? [`Lista cortada nas primeiras ${l.linhas.length} linhas.`] : [])]
    const nomeArq = `val-${slugArq(l.titulo)}-${new Date().toISOString().slice(0, 10)}`
    if (formato === 'pdf') {
      // no papel: colunas que importam, o produtor só na primeira área dele, distância com rumo, lat/long juntas
      // (o código da parcela SIGEF, longo, fica só no Excel)
      const RUMO = { norte: 'N', nordeste: 'NE', leste: 'L', sudeste: 'SE', sul: 'S', sudoeste: 'SO', oeste: 'O', noroeste: 'NO' }
      const cols = [{ titulo: 'Produtor', chave: 'produtor' }, { titulo: 'Cliente do VAL', chave: 'cliente' }, { titulo: 'Distância', chave: 'dist', classe: 'nw' }, { titulo: 'Imóvel', chave: 'imovel' },
        { titulo: 'Código do CAR', chave: 'car', classe: 'cod' }, { titulo: 'Matrícula(s)', chave: 'matriculas' }, { titulo: 'CNS', chave: 'cns', classe: 'nw' }, { titulo: 'Município', chave: 'municipio' },
        { titulo: 'Área (ha)', chave: 'areaHa', tipo: 'numero' }, { titulo: 'Potencial (t)', chave: 'potencialT', tipo: 'numero' }, { titulo: 'Latitude, longitude', chave: 'latlng', classe: 'cod' }, { titulo: 'Mapa', chave: 'mapa', tipo: 'link' }]
      let ant = null
      const linhasPdf = l.linhas.map(x => { const novo = x.produtor !== ant; ant = x.produtor
        return { ...x, produtor: novo ? x.produtor : '', cliente: novo ? x.cliente : '', dist: novo && x.km != null ? `${x.km.toLocaleString('pt-BR')} km ${RUMO[x.rumo] || ''}`.trim() : '', potencialT: novo ? x.potencialT : '', latlng: x.lat != null ? `${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}` : '', novo } })
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return response.end(paginaPdf({ titulo: l.titulo, subtitulo: l.subtitulo, resumo: l.resumo, colunas: cols, linhas: linhasPdf, notas }))
    }
    const corpo = formato === 'csv' ? planilhaCsv(l) : planilhaXlsx({ titulo: 'Produtores', colunas: l.colunas, linhas: l.linhas })
    response.writeHead(200, { 'Content-Type': formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${nomeArq}.${formato}"; filename*=UTF-8''${encodeURIComponent(`${nomeArq}.${formato}`)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    return response.end(corpo)
  }

  // raio para a IA: centro no ponto ou no meio do município (o ponto dentro do limite do IBGE; sem a malha, a média dos
  // centros dos imóveis); saída enxuta, com os IDs para marcar no mapa
  async function raioIA(e) {
    const b = carregar(), km = Math.min(100, Math.max(2, Number(e.km) || 30))
    let lat = Number(e.lat), lng = Number(e.lng), onde = ''
    if (!(Number.isFinite(lat) && Number.isFinite(lng)) && e.municipio) {
      const cod = codigoDe(b, String(e.municipio)); if (!b.cab.municipios[cod]) throw domainError(`Município fora da base: ${e.municipio}.`, 404)
      onde = b.cab.municipios[cod]
      let c = null
      try { const g = await geometriaMunicipio(cod); if (g) c = pontoCentral(g) } catch { /* sem malha */ }
      if (!c) { const rs = b.imoveis.filter(r => r.mun === cod && r.c); c = [rs.reduce((s, r) => s + r.c[0], 0) / rs.length, rs.reduce((s, r) => s + r.c[1], 0) / rs.length] }
      ;[lng, lat] = c
    }
    if (!(lat >= -34.5 && lat <= -26.5 && lng >= -58.5 && lng <= -48.5)) throw domainError('Informe o município ou um ponto (lat/lng) no RS.', 422)
    const d = await raioCaptacao(lng, lat, km)
    return {
      centro: { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, ...(onde ? { meioDoMunicipio: onde } : {}) }, km,
      imoveisCar: d.imoveis.car, lavouraEstimadaHa: d.imoveis.lavouraHa, potencialAnoBomT: d.potencialT.anoBom, potencialMediaT: d.potencialT.media,
      val: { fatiaDoPotencialPct: d.val.fatiaPct, potencialT: d.val.potencialT, produtoresComArea: d.val.produtoresComArea, produtores: d.val.produtores.slice(0, 8).map(p => ({ id: p.id, nome: p.nome, potencialT: p.potencialT, km: p.km })) },
      armazens: { capacidadeT: d.armazens.capacidadeT, safraQueCabePct: d.armazens.coberturaPct, unidades: d.armazens.unidades, porDonoT: d.armazens.porDono, maiores: d.armazens.empresas.slice(0, 6).map(x => ({ nome: x.nome, tipo: x.dono, capacidadeT: x.capacidadeT, km: x.km })) },
      faixas: d.faixas.map(f => ({ km: `${f.deKm}-${f.ateKm}`, potencialT: f.potencialT, comValPct: f.potencialT ? Math.round(f.valPotencialT / f.potencialT * 100) : 0, armazemT: f.armazemT })),
      maioresSemCliente: d.oportunidades.itens.slice(0, 10).map(x => ({ id: x.id, nome: x.nome, municipio: x.municipio, potencialT: x.potencialT, areaHa: x.areaHa, km: x.km, risco: x.risco })),
      municipios: d.municipios.slice(0, 6).map(m => ({ municipio: m.municipio, potencialT: m.potencialT, comValPct: m.potencialT ? Math.round(m.valPotencialT / m.potencialT * 100) : 0 }))
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Consultas da pesquisa com IA (só leitura). Saída compacta: vai para o modelo como resultado de ferramenta.
  // ---------------------------------------------------------------------------------------------
  const r1 = v => Math.round(v * 10) / 10
  function compacto(r, vinc, nomesVal) {
    const pc = porte(modulosDe(r))
    return {
      id: r.id, fonte: r.f, nome: r.nome || '', municipio: r.municipio, areaHa: r1(r.a || 0), lavouraHa: r1(r.lav || 0), potencialMediaT: arred(r.pot?.med || 0), potencialAnoBomT: arred(r.pot?.bom || 0),
      ...(r.f === 'CAR' ? { situacaoCar: r.st || '', tipo: r.tp || '', ...(r.gem ? { repeteOPoligonoDoCar: base.porId.get(r.lk)?.car || r.lk } : {}) } : { dentroDeCar: r.dup ? r.lk : '' }), ...(r.mat ? { matricula: r.mat } : {}),
      porte: pc ? `${pc.rotulo} (${pc.modulos} MF)` : '', risco: r.risco ? { nivel: r.risco.nivel, motivo: r.risco.motivos?.[0]?.texto || '' } : semTriagem() ? { nivel: 'sem triagem', motivo: 'PRODES, terras indígenas e unidades de conservação ainda não consultados neste estado' } : { nivel: 'ok' },
      produtoresVal: (vinc.get(r.id) || []).map(id => nomesVal.get(id) || id), ...creditoCurto(r), ...coberturaIA(r), ...relevoSoloIA(r), ...historicoIA(r)
    }
  }
  // relevo e solo para a IA
  function relevoSoloIA(r) {
    const rv = relevoCurto(r), so = soloCurto(r)
    return { ...(rv ? { relevo: { mecanizavelAte12Pct: rv.mecanizavelPct, declividadeMediaPct: rv.declividadeMedia, altitudeM: `${rv.altitudeMin}–${rv.altitudeMax}` } } : {}), ...(so ? { soloPrincipal: `${so.cod} ${so.nome} (${Math.round(so.pct)}%)`, ...(so.outros.length ? { outrosSolos: so.outros } : {}) } : {}) }
  }
  // histórico do MapBiomas para a IA (só o que tem valor)
  function historicoIA(r) {
    const h = historicoDe(r); if (!h) return {}
    const o = { usoAgropecuario2008Pct: h.agro2008Pct, nativaAbertaParaLavouraOuSilviculturaDepoisDe2008Ha: h.abertura2008Ha, mataConvertidaDepoisDe2008Ha: h.mataConvertida2008Ha }
    if (h.anos.corte) Object.assign(o, { nativaAbertaDepoisDe2020Ha: h.abertura2020Ha, mataConvertidaDepoisDe2020Ha: h.mataConvertida2020Ha })
    if (comAlertaHist(h)) o.alerta = 'conversão acima do limite: conferir autorização de supressão e CAR'
    return { historicoMapBiomas: o }
  }
  // cobertura do MapBiomas para a IA: hectares por grupo e as culturas que aparecem
  function coberturaIA(r) {
    const v = haIm(r); if (!v) return {}
    const o = { anoMapBiomas: mapbiomas.ano, mataNativaHa: r1(mataMB(v)), lavouraMapeadaHa: r1(lavouraMB(v)) }
    for (const [k, rot] of [['soja', 'sojaHa'], ['arroz', 'arrozHa'], ['temporaria', 'outrasTemporariasHa'], ['perene', 'perenesHa'], ['campo', 'campoNativoHa'], ['pastagem', 'pastagemHa'], ['silvicultura', 'silviculturaHa'], ['mosaico', 'mosaicoHa'], ['agua', 'aguaHa']]) if (v[IDX_MB[k]] >= 0.1) o[rot] = r1(v[IDX_MB[k]])
    return { coberturaMapBiomas: o }
  }
  // crédito rural em aberto do CAR (vencimento à frente), para listas
  function creditoCurto(r) {
    const c = creditoBase(), car = r.f === 'CAR' ? r.car : (r.lk ? base.porId.get(r.lk)?.car : '')
    const ops = c && car ? (c.porCar[normCar(car)] || []).filter(o => o[1] >= hojeIso()) : []
    return ops.length ? { creditoAtivo: { operacoes: ops.length, valor: ops.reduce((s, o) => s + o[5], 0), bancos: [...new Set(ops.map(o => c.bancos[o[2]]?.[0] || o[2]))].slice(0, 3), venceAte: ops.map(o => o[1]).sort().pop() } } : {}
  }
  // imóveis com outorga de água dentro (uma passada pelas outorgas, guardada com a base)
  function comOutorga() {
    const b = carregar()
    if (b.comOutorga) return b.comOutorga
    const s = new Set()
    for (const o of outorgas) for (const x of buscarPonto(o[1], o[0], 0.05).dentro) s.add(x.r.id)
    return (b.comOutorga = s)
  }
  const lerMunicipios = (b, lista) => {
    const pedidos = (Array.isArray(lista) ? lista : lista ? [lista] : []).map(String).filter(Boolean)
    const cods = pedidos.map(m => codigoDe(b, m)), faltam = pedidos.filter((m, i) => !b.cab.municipios[cods[i]])
    return { cods: new Set(cods.filter(c => b.cab.municipios[c])), faltam }
  }
  async function filtrarImoveis(f = {}) {
    const b = carregar(), { vinc, nomes } = await clientes()
    const { cods, faltam } = lerMunicipios(b, f.municipios)
    if (faltam.length && !cods.size) return { erro: `Município fora da base (RS): ${faltam.join(', ')}` }
    const nomeQ = f.nome_contem ? tokensNome(f.nome_contem) : [], sit = f.situacao_car ? slugNome(f.situacao_car) : ''
    const perto = f.perto_de && Number.isFinite(f.perto_de.lat) && Number.isFinite(f.perto_de.lng) ? { ...f.perto_de, raio: Math.min(50, f.perto_de.raio_km || 5) } : null
    const out = []
    const soma = { areaHa: 0, lavouraHa: 0, potencialAnoBomT: 0 }
    const cred = typeof f.com_credito_ativo === 'boolean' || f.banco ? creditoBase() : null
    const bancoQ = f.banco ? slugNome(f.banco) : '', outs = typeof f.com_outorga === 'boolean' ? comOutorga() : null
    const usaMB = Boolean(f.mata_min_ha || f.mata_max_pct !== undefined || f.lavoura_mapeada_min_ha || f.cultura_mapeada || ['mata', 'lavoura_mapeada'].includes(f.ordenar))
    if (usaMB && !mapbiomasBase()) return { erro: 'A cobertura do MapBiomas ainda não foi gerada neste servidor (scripts/geo-mapbiomas.mjs).' }
    const usaRelevo = Boolean(f.mecanizavel_min_pct || f.declividade_media_max), soloQ = f.solo ? slugNome(f.solo) : ''
    const usaHist = Boolean(f.consolidado_2008_min_pct || f.abertura_pos2008_max_ha !== undefined || f.abertura_pos2008_min_ha || typeof f.com_alerta_historico === 'boolean' || f.ordenar === 'abertura')
    if (usaHist && !historicoBase()) return { erro: 'O histórico do MapBiomas ainda não foi gerado neste servidor (scripts/geo-mapbiomas-historico.mjs).' }
    if (usaRelevo && !relevoBase()) return { erro: 'O relevo ainda não foi gerado neste servidor (scripts/geo-relevo.mjs).' }
    if (soloQ && !solosBase()) return { erro: 'Os solos ainda não foram gerados neste servidor (scripts/geo-solos.mjs).' }
    const temMB = Boolean(mapbiomasBase()); if (temMB) Object.assign(soma, { mataNativaMapBiomasHa: 0, lavouraMapBiomasHa: 0 })
    const credAtivo = r => {
      if (!cred) return false
      const ops = (cred.porCar[normCar(r.f === 'CAR' ? r.car : base.porId.get(r.lk)?.car)] || []).filter(o => o[1] >= hojeIso())
      return ops.length > 0 && (!bancoQ || ops.some(o => slugNome(cred.bancos[o[2]]?.[0] || '').includes(bancoQ)))
    }
    for (const r of b.imoveis) {
      if (cods.size && !cods.has(r.mun)) continue
      if (outs && outs.has(r.id) !== f.com_outorga) continue
      if (cred && (f.com_credito_ativo === false ? credAtivo(r) : !credAtivo(r))) continue
      if (f.fonte && f.fonte !== 'todos' && r.f !== f.fonte) continue
      if (r.dup && !f.incluir_parcelas_dentro_de_car) continue
      if (f.area_min_ha && !((r.a || 0) >= f.area_min_ha)) continue
      if (f.area_max_ha && !((r.a || 0) <= f.area_max_ha)) continue
      if (f.lavoura_min_ha && !((r.lav || 0) >= f.lavoura_min_ha)) continue
      if (usaMB) {
        const v = haIm(r), area = v ? v.reduce((s, x) => s + x, 0) : 0
        if (f.mata_min_ha && !(mataMB(v) >= f.mata_min_ha)) continue
        if (f.mata_max_pct !== undefined && !(area > 0 && mataMB(v) / area * 100 <= f.mata_max_pct)) continue
        if (f.lavoura_mapeada_min_ha && !(lavouraMB(v) >= f.lavoura_mapeada_min_ha)) continue
        if (f.cultura_mapeada && !((v?.[IDX_MB[f.cultura_mapeada]] || 0) >= (f.cultura_min_ha || 1))) continue
      }
      if (usaRelevo) {
        const rv = relevoDe(r); if (!rv) continue
        if (f.mecanizavel_min_pct && !(rv.mecanizavelPct >= f.mecanizavel_min_pct)) continue
        if (f.declividade_media_max && !(rv.declividadeMedia <= f.declividade_media_max)) continue
      }
      if (usaHist) {
        const h = historicoDe(r); if (!h) continue
        if (f.consolidado_2008_min_pct && !(h.agro2008Pct >= f.consolidado_2008_min_pct)) continue
        if (f.abertura_pos2008_max_ha !== undefined && !(Math.max(h.abertura2008Ha, h.mataConvertida2008Ha) <= f.abertura_pos2008_max_ha)) continue
        if (f.abertura_pos2008_min_ha && !(h.abertura2008Ha >= f.abertura_pos2008_min_ha)) continue
        if (typeof f.com_alerta_historico === 'boolean' && comAlertaHist(h) !== f.com_alerta_historico) continue
      }
      if (soloQ) { const so = solosDe(r); if (!so?.some(x => x.pct >= 20 && slugNome(`${x.cod} ${x.nome} ${x.ordem}`).includes(soloQ))) continue }
      if (f.porte && porte(modulosDe(r))?.classe !== f.porte) continue
      if (sit && !slugNome(r.st || '').includes(sit)) continue
      if (f.risco) { const n = r.risco?.nivel || 'ok'; if (f.risco === 'sem_critico' ? n === 'critico' : n !== f.risco) continue }
      if (f.vinculado_val === true && !vinc.has(r.id)) continue
      if (f.vinculado_val === false && vinc.has(r.id)) continue
      if (nomeQ.length && !compararNome(nomeQ, r.tok).casou.every(v => v > 0)) continue
      if (perto && kmEntre(r.c, perto.lat, perto.lng) > perto.raio) continue
      out.push(r); soma.areaHa += r.a || 0; soma.lavouraHa += r.lav || 0; soma.potencialAnoBomT += r.pot?.bom || 0
      if (temMB) { const v = haIm(r); soma.mataNativaMapBiomasHa += mataMB(v); soma.lavouraMapBiomasHa += lavouraMB(v) }
    }
    if (temMB) { soma.mataNativaMapBiomasHa = Math.round(soma.mataNativaMapBiomasHa); soma.lavouraMapBiomasHa = Math.round(soma.lavouraMapBiomasHa) }
    const ord = { area: (x, y) => (y.a || 0) - (x.a || 0), potencial: (x, y) => (y.pot?.bom || 0) - (x.pot?.bom || 0), mata: (x, y) => mataMB(haIm(y)) - mataMB(haIm(x)), lavoura_mapeada: (x, y) => lavouraMB(haIm(y)) - lavouraMB(haIm(x)), mecanizavel: (x, y) => (relevoDe(y)?.mecanizavelHa || 0) - (relevoDe(x)?.mecanizavelHa || 0), abertura: (x, y) => (historicoDe(y)?.abertura2008Ha || 0) - (historicoDe(x)?.abertura2008Ha || 0), risco:(x, y) => (NIVEIS[y.risco?.nivel || 'ok'] - NIVEIS[x.risco?.nivel || 'ok']) || (y.a || 0) - (x.a || 0) }[f.ordenar] || ((x, y) => (y.lav || 0) - (x.lav || 0))
    out.sort(ord)
    return { total: out.length, soma: { areaHa: Math.round(soma.areaHa), lavouraHa: Math.round(soma.lavouraHa), potencialAnoBomT: arred(soma.potencialAnoBomT), ...(temMB ? { mataNativaMapBiomasHa: soma.mataNativaMapBiomasHa, lavouraMapBiomasHa: soma.lavouraMapBiomasHa } : {}) }, ...(faltam.length ? { municipiosNaoEncontrados: faltam } : {}),
      itens: out.slice(0, Math.min(50, f.limite || 20)).map(r => compacto(r, vinc, nomes)) }
  }
  async function buscarNomeGeral({ nome, municipio = '', estrito = false }) {
    const b = carregar(), ctx = await clientes(), cod = municipio ? codigoDe(b, municipio) : ''
    const tudo = await buscarTudo(nome, municipio, { estrito: Boolean(estrito && municipio) })
    const imoveis = tudo.itens.slice(0, 15).map(x => ({ ...compacto(x.r, ctx.vinc, ctx.nomes), relacaoComONome: x.relacao, pistas: x.motivos.map(m => `${m.fonte}: ${m.texto}`) }))
    const rastrosSemImovel = tudo.pontos.slice(0, 15).map(p => ({ fonte: p.fonte, nome: p.nome, detalhe: p.detalhe, municipio: p.municipio, lat: p.ponto[1], lng: p.ponto[0], relacaoComONome: p.relacao }))
    const q = tokensNome(nome)
    const val = ctx.produtores.filter(p => { const c = compararNome(q, tokensNome(p.name)); return c.casou.length && c.casou.every(v => v > 0) }).slice(0, 10).map(p => ({ id: p.id, nome: p.name, municipio: p.municipality }))
    const pros = prospectos().lista.filter(p => (!cod || p.mun === cod) && compararNome(q, tokensNome(p.nome)).casou.every(v => v === 1)).slice(0, 15).map(p => resumoProspecto(p, ctx.clienteDe(p)))
    const emp = empresas.buscar({ q: nome, municipios: cod ? [cod] : [], limite: 10 })
    const emb = Object.entries(responsaveis?.itens || {}).filter(([, e]) => (!cod || e.municipio === cod) && compararNome(q, tokensNome(e.nome)).casou.every(v => v === 1)).slice(0, 10)
      .map(([k, e]) => ({ termo: k.split('|')[1], nome: e.nome, municipio: b.cab.municipios[e.municipio] || e.municipio, data: e.data, descricao: e.descricao.slice(0, 200) }))
    return { imoveisComPistaDoNome: imoveis, rastrosSemImovel, produtoresDaBase: pros, empresas: emp ? emp.itens.map(e => ({ ...e, socios: (e.socios || []).slice(0, 8) })) : 'base de empresas não carregada', produtoresVal: val, embargosIbama: emb }
  }
  function mercadoCompacto(nome) {
    const m = base.mercado[nome]; if (!m) return null
    const cu = c => ({ areaHa: Math.round(c.area), tHaAnoBom: Math.round(c.bom * 100) / 100, tHaMedia: Math.round(c.med * 100) / 100 })
    return { soja: cu(m.soja), milho: cu(m.milho), trigo: cu(m.trigo), lavouraVeraoHa: Math.round(m.verao), producaoAnoBomT: arred(m.potBom) }
  }
  // partes da ficha que vêm de fontes nacionais (servem para qualquer município do Brasil)
  async function partesNacionais(cod, partes, out) {
    const g = partes.some(p => p === 'chuva' || p === 'relevo') ? await geometriaMunicipio(cod).catch(() => null) : null
    for (const p of new Set(partes)) {
      try {
        if (p === 'culturas') out.culturas = await fontes.culturas(cod)
        else if (p === 'credito') out.credito = await creditoNacional(cod)
        else if (p === 'embargos') out.embargosIbama = await fontes.embargos(cod)
        else if ((p === 'chuva' || p === 'relevo') && g) out[p] = await fontes[p](cod, g)
      } catch (e) { out[p] = { erro: e.message } }
    }
    return out
  }
  // crédito por município: o arquivo do SICOR ainda é só dos estados com a base; fora deles, vazio com aviso
  async function creditoNacional(cod) {
    const cr = await fontes.credito(cod).catch(e => { if ((e.statusCode || e.status) === 503) return null; throw e })
    if (cr?.safras?.length || (cr && ufDoCodigo(cod)?.sigla === 'RS')) return cr   // RS: lista vazia = sem custeio no período
    return { ...(cr || {}), safras: [], aviso: 'O crédito rural por município (SICOR) ainda só foi carregado para o RS no Geomap.' }
  }
  async function fichaCompleta({ municipio, partes = [] }) {
    const b = carregar(), cod = codigoDe(b, municipio), nome = b.cab.municipios[cod]
    if (!nome) {
      // fora da base de imóveis: a parte nacional (IBGE PAM com a safrinha) e as fontes que valem para o Brasil todo
      const br = brasilDe(), x = br ? acharMunicipio(br, municipio) : null
      if (x?.ambiguo) return { erro: `Há mais de um município com esse nome: ${x.opcoes.map(o => `${o.municipio} - ${o.uf} (${o.codigoIbge})`).join(', ')}. Repita com a UF ou o código IBGE.` }
      if (!x) return { erro: `Município não encontrado: ${municipio}` }
      const uf = ufDoCodigo(x.codigoIbge)
      return partesNacionais(x.codigoIbge, partes, {
        codigoIbge: x.codigoIbge, municipio: x.municipio, uf: uf?.sigla, foraDaBaseDeImoveis: true,
        aviso: `A base de imóveis (CAR/SIGEF), os produtores da base, as empresas e o socioambiental por imóvel de ${uf?.nome || 'este estado'} ainda não foram carregados no Geomap; aqui vai o que vale para o Brasil todo.`,
        potencialIbge: { anoRecente: x.anoRecente, lavouraVeraoHa: x.veraoHa, safrinhaMilho2Ha: x.segundaSafraHa, trigoHa: x.invernoHa, safraMediaT: x.mediaT, anoBomT: x.anoBomT, secaT: x.secaT, graoTHaDeVerao: x.tHaMedia, porCultura: x.culturas, principaisLavouras: x.principais, fonte: br.fonte, referencia: br.referencia }
      })
    }
    const f = fichaMunicipio(cod), sa = f.socioambiental, pros = prospectos().porMun.get(cod) || []
    const out = {
      codigoIbge: cod, municipio: nome, moduloFiscalHa: f.moduloFiscalHa, territorio: f.territorio, portes: f.portes, situacaoCar: f.situacaoCar.slice(0, 6),
      socioambiental: { imoveisCritico: sa.imoveisCritico, imoveisAtencao: sa.imoveisAtencao, embargosAtivos: sa.embargos.ativos, embargosDesembargados: sa.embargos.desembargados, terrasIndigenas: sa.terrasIndigenas.lista.slice(0, 5), unidadesConservacao: sa.unidadesConservacao.lista.slice(0, 5), supressaoDepoisDe2020Ha: sa.supressao.depoisDe2020Ha, supressao2009a2020Ha: sa.supressao.de2009a2020Ha },
      mercadoIbge: mercadoCompacto(nome), estrutura: estruturaDe(cod), empresasDoAgro: empresas.resumoMunicipio(cod),
      produtoresDaBase: { total: pros.length, comPin: pros.filter(p => p.ponto).length, pessoas: pros.filter(p => p.tipo === 'pessoa').length, empresas: pros.filter(p => p.tipo === 'empresa').length },
      ...(f.relevo ? { relevo: { mecanizavelAte12Pct: f.relevo.mecanizavelPct, declividadeMediaPct: f.relevo.declividadeMedia, altitudeMediaM: f.relevo.altitudeMedia, faixas: f.relevo.classes } } : {}),
      ...(f.solos ? { solos: f.solos.map(x => ({ solo: `${x.cod} ${x.nome}`, ordem: x.ordem, textura: x.textura, pct: x.pct })) } : {}),
      ...(f.cobertura ? { coberturaMapBiomas: { ano: f.cobertura.ano, totalHa: f.cobertura.totalHa, grupos: f.cobertura.grupos, classes: f.cobertura.classes.map(c => ({ classe: c.rotulo, areaHa: c.areaHa, pct: c.pct })) } } : {}),
      ...(f.historico ? { historicoMapBiomas: historicoTexto(f.historico, { municipio: true }) } : {})
    }
    return partesNacionais(cod, partes, out)
  }
  // Brasil inteiro para a IA: estados somados e municípios ordenados pelo potencial do IBGE (com a safrinha)
  function rankingBrasilIA({ uf = null, ordem = 'mediaT', limite = 15 } = {}) {
    const br = brasilDe(); if (!br) return { erro: 'Dados municipais do Brasil não carregados neste servidor.' }
    const sigla = uf ? ufPorSigla(uf)?.sigla : null
    if (uf && !sigla) return { erro: `UF inválida: ${uf}` }
    const comBase = ufsComBase(carregar()), k = ['mediaT', 'anoBomT', 'veraoHa', 'segundaSafraHa', 'invernoHa', 'tHaMedia'].includes(ordem) ? ordem : 'mediaT'
    return {
      fonte: br.fonte, referencia: br.referencia, ufsComBaseDeImoveis: comBase,
      metodo: 'Potencial = área do ano mais recente × rendimento médio 2021–2025, com as secas (ano bom = média dos 2 melhores anos; seca = o pior). Grãos: soja, milho de 1ª e de 2ª safra e trigo. A safrinha (milho 2ª safra) e o trigo são colheitas a mais sobre a terra de verão (soja + milho 1ª safra). Valores em toneladas.',
      ...(sigla ? {} : { estados: resumoUFs(br, { ufsComBase: comBase }).sort((a, z) => z[k] - a[k]) }),
      municipios: rankingBrasil(br, { uf: sigla, ordem: k, limite: Math.max(1, Math.min(60, limite)) })
    }
  }
  // métricas por município para ranking (mesmas fontes da ficha e do panorama)
  const METRICAS_MUN = {
    potencial_ano_bom_t: x => x.pan.potencialAnoBomT, lavoura_verao_ibge_ha: x => x.pan.lavouraVeraoHa, lavoura_estimada_car_ha: x => x.pan.lavouraHa, area_car_ha: x => x.pan.areaCarHa,
    imoveis_car: x => x.pan.car, parcelas_sigef: x => x.pan.sigef, imoveis_risco_critico: x => x.pan.criticos, imoveis_atencao: x => x.pan.atencao, imoveis_vinculados_val: x => x.vinc,
    armazem_capacidade_t: x => x.e?.armazens?.capacidadeT ?? null, armazem_sobre_producao_pct: x => (x.e?.armazens?.capacidadeT && x.pan.potencialAnoBomT ? Math.round(x.e.armazens.capacidadeT / x.pan.potencialAnoBomT * 1000) / 10 : null),
    vtn_lavoura_boa_rs_ha: x => x.e?.vtn?.lavouraBoa ?? null, bovinos: x => x.e?.pecuaria?.bovinos ?? null, leite_mil_litros: x => x.e?.pecuaria?.leiteMilLitros ?? null,
    estabelecimentos_censo_agro: x => x.e?.censo?.estab ?? null, tratores: x => x.e?.censo?.tratores ?? null, area_irrigada_ha: x => x.e?.censo?.areaIrrigadaHa ?? null,
    km_porto_rio_grande: x => x.e?.logistica?.kmPortoRioGrande ?? null, km_ferrovia: x => x.e?.logistica?.kmTrilho ?? null,
    empresas_agro: x => x.emp?.total ?? null, produtores_da_base: x => x.pros, custeio_ultima_safra_reais: x => x.custeio,
    // cobertura do MapBiomas no território do município
    mata_nativa_ha: x => mbMun(x, v => v[IDX_MB.mata]), mata_nativa_pct: x => mbMun(x, (v, t) => v[IDX_MB.mata] / t * 100),
    lavoura_mapeada_ha: x => mbMun(x, v => lavouraMB(v)), lavoura_mapeada_pct: x => mbMun(x, (v, t) => lavouraMB(v) / t * 100),
    soja_mapeada_ha: x => mbMun(x, v => v[IDX_MB.soja]), arroz_mapeado_ha: x => mbMun(x, v => v[IDX_MB.arroz]),
    silvicultura_ha: x => mbMun(x, v => v[IDX_MB.silvicultura]), pastagem_plantada_ha: x => mbMun(x, v => v[IDX_MB.pastagem]), campo_nativo_ha: x => mbMun(x, v => v[IDX_MB.campo]),
    // relevo e solos do município
    mecanizavel_pct: x => relevoMun(x.pan.codigoIbge)?.mecanizavelPct ?? null, declividade_media_pct: x => relevoMun(x.pan.codigoIbge)?.declividadeMedia ?? null, altitude_media_m: x => relevoMun(x.pan.codigoIbge)?.altitudeMedia ?? null,
    latossolo_pct: x => { const l = solosMun(x.pan.codigoIbge); return l ? Math.round(l.filter(s => /latossolo/i.test(s.ordem)).reduce((a, s) => a + s.pct, 0) * 10) / 10 : null },
    // histórico do MapBiomas (2008 × hoje; 2020 só com o mapa de 2020 gerado)
    uso_agropecuario_2008_pct: x => historicoMun(x.pan.codigoIbge)?.agro2008Pct ?? null, abertura_nativa_pos2008_ha: x => historicoMun(x.pan.codigoIbge)?.abertura2008Ha ?? null,
    mata_convertida_pos2008_ha: x => historicoMun(x.pan.codigoIbge)?.mataConvertida2008Ha ?? null, nativa_para_pastagem_pos2008_ha: x => historicoMun(x.pan.codigoIbge)?.nativaParaPastagem2008Ha ?? null,
    abertura_nativa_pos2020_ha: x => historicoMun(x.pan.codigoIbge)?.abertura2020Ha ?? null, mata_convertida_pos2020_ha: x => historicoMun(x.pan.codigoIbge)?.mataConvertida2020Ha ?? null
  }
  // histórico em nomes claros para a IA (ficha do município e imóvel)
  const historicoTexto = (h, { municipio = false } = {}) => ({
    usoAgropecuario2008Ha: h.agro2008Ha, usoAgropecuario2008Pct: h.agro2008Pct, lavoura2008Ha: h.lavoura2008Ha, vegetacaoNativa2008Ha: h.nativa2008Ha,
    nativaAbertaParaLavouraOuSilviculturaDepoisDe2008Ha: h.abertura2008Ha, mataConvertidaDepoisDe2008Ha: h.mataConvertida2008Ha, nativaQueHojeApareceComoPastagemOuMosaicoHa: h.nativaParaPastagem2008Ha,
    ...(h.anos.corte ? { nativaAbertaDepoisDe2020Ha: h.abertura2020Ha, mataConvertidaDepoisDe2020Ha: h.mataConvertida2020Ha } : { depoisDe2020: 'mapa de 2020 ainda não gerado: use a supressão do PRODES (socioambiental)' }),
    ...(municipio ? {} : { alertas: Object.entries(h.alerta).filter(([, v]) => v).map(([k]) => k) }), metodo: 'comparação dos mapas anuais do MapBiomas (30 m), com filtro de vizinhança; indício a conferir'
  })
  function mbMun(x, f) {
    const v = mapbiomasBase()?.municipios?.[x.pan.codigoIbge]; if (!v) return null
    const t = v.reduce((s, y) => s + y, 0); return t > 0 ? Math.round(f(v, t) * 10) / 10 : null
  }
  async function rankingMunicipios({ metrica, ordem = 'desc', limite = 15, municipios = [] }) {
    const b = carregar(), f = METRICAS_MUN[metrica]
    if (!f) return { erro: `Métrica desconhecida. Use uma de: ${Object.keys(METRICAS_MUN).join(', ')}` }
    const { cods } = lerMunicipios(b, municipios), vincPorMun = new Map()
    for (const l of await vinculos()) { const r = b.porId.get(l.imovelId); if (r) { if (!vincPorMun.has(r.mun)) vincPorMun.set(r.mun, new Set()); vincPorMun.get(r.mun).add(r.id) } }
    const pros = prospectos(), cred = pre.credito?.itens || {}
    const ultimaSafra = Object.values(cred).flatMap(m => Object.keys(m)).sort().pop()
    const linhas = panorama().filter(p => !cods.size || cods.has(p.codigoIbge)).map(pan => {
      const x = { pan, e: estruturaDe(pan.codigoIbge), vinc: vincPorMun.get(pan.codigoIbge)?.size || 0, pros: pros.porMun.get(pan.codigoIbge)?.length || 0,
        emp: metrica === 'empresas_agro' ? empresas.resumoMunicipio(pan.codigoIbge) : null,
        custeio: metrica === 'custeio_ultima_safra_reais' ? Math.round(Object.values(cred[pan.codigoIbge]?.[ultimaSafra] || {}).reduce((s, v) => s + v[1], 0)) : null }
      return { codigoIbge: pan.codigoIbge, municipio: pan.municipio, valor: f(x), potencialAnoBomT: pan.potencialAnoBomT, lavouraVeraoHa: pan.lavouraVeraoHa }
    }).filter(l => l.valor !== null && l.valor !== undefined)
    linhas.sort((a, c) => (ordem === 'asc' ? a.valor - c.valor : c.valor - a.valor))
    return { metrica, ...(metrica === 'custeio_ultima_safra_reais' ? { safra: ultimaSafra } : {}), municipiosComDado: linhas.length, itens: linhas.slice(0, Math.min(60, limite)) }
  }
  async function buscarEmpresasIA(f = {}) {
    const b = carregar(), { cods } = lerMunicipios(b, f.municipios)
    const r = empresas.buscar({ q: f.nome || '', municipios: [...cods], grupos: f.grupos || [], capitalMin: f.capital_min || 0, cooperativa: typeof f.cooperativa === 'boolean' ? f.cooperativa : null, produz: typeof f.produz === 'boolean' ? f.produz : null, ordenar: f.ordenar || 'capital', limite: Math.min(40, f.limite || 15) })
    if (!r) return { erro: 'A base de empresas (CNPJ) ainda não foi gerada neste servidor.' }
    return { total: r.total, fonte: empresas.info()?.fonte, itens: r.itens.map(e => ({ ...e, socios: (e.socios || []).slice(0, 10) })) }
  }
  async function produtoresBaseIA(f = {}) {
    const b = carregar(), { cods } = lerMunicipios(b, f.municipios), ctx = await clientes()
    const lista = filtrarProspectos(prospectos().lista, { municipios: [...cods], tipo: f.tipo || '', areaMin: f.area_min_ha || 0, potMin: f.potencial_min_t || 0, fonte: f.fonte || '', naoClientes: f.so_nao_clientes === true, soClientes: f.so_clientes === true, semCritico: f.sem_risco_critico === true, nome: f.nome || '', ordenar: f.ordenar || '' }, { clienteDe: ctx.clienteDe })
    return { total: lista.length, comPin: lista.filter(x => x.p.ponto).length, itens: lista.slice(0, Math.min(50, f.limite || 20)).map(x => { const s = resumoProspecto(x.p, x.cliente); delete s.ponto; return s }) }
  }
  async function produtoresValIA(f = {}) {
    const b = carregar(), links = await vinculos(), produtores = await store.all('producers')
    const { cods } = lerMunicipios(b, f.municipios), q = f.nome ? tokensNome(f.nome) : []
    const nAreas = new Map(); for (const l of links) nAreas.set(l.producerId, (nAreas.get(l.producerId) || 0) + 1)
    const lista = produtores.filter(p => (!cods.size || cods.has(codigoDe(b, p.municipality))) && (!q.length || compararNome(q, tokensNome(p.name)).casou.every(v => v > 0)) && (f.sem_area_vinculada !== true || !nAreas.get(p.id)))
    return { total: lista.length, itens: lista.slice(0, Math.min(60, f.limite || 30)).map(p => ({ id: p.id, nome: p.name, municipio: p.municipality, relacionamento: p.relationship || '', consultor: p.consultant || '', areaDeclaradaHa: p.areaHa ?? null, volumeEstimado: p.estimatedVolumeT ?? null, unidade: p.volumeUnit || 't', areasVinculadas: nAreas.get(p.id) || 0 })) }
  }
  async function imovelIA({ id }) {
    const b = carregar(), r = b.porId.get(String(id)); if (!r) return { erro: 'Imóvel não encontrado.' }
    const ctx = await clientes(), d = await detalheImovel(r.id, ctx)
    return { ...compacto(r, ctx.vinc, ctx.nomes), modulosFiscais: r.mf || null, codigoCar: r.car || '', parcelaSigef: r.parcela || '', codigoIncra: r.incra || '', potencialT: { soja: arred(r.pot?.soja || 0), milho: arred(r.pot?.milho || 0), trigo: arred(r.pot?.trigo || 0) },
      motivosSocioambientais: r.risco?.motivos || [], parcelasDentro: (r.parcelas || []).length, nomesLigados: d.nomes, empresasComOMesmoNome: d.empresas, produtorDaBase: d.produtorDaBase, valorTerraEstimado: d.valorTerra, armazemMaisPerto: d.armazemMaisPerto, cooperativaMaisPerto: d.cooperativaMaisPerto,
      creditoRural: d.credito ? { ...d.credito, lista: d.credito.lista?.slice(0, 10) } : 'base de crédito não carregada', outorgasDeAgua: d.outorgas,
      relevo: d.relevo ? { mecanizavelAte12Ha: d.relevo.mecanizavelHa, mecanizavelAte12Pct: d.relevo.mecanizavelPct, declividadeMediaPct: d.relevo.declividadeMedia, altitudeM: `${d.relevo.altitudeMin}–${d.relevo.altitudeMax}`, faixas: d.relevo.classes } : 'relevo não gerado',
      solos: d.solos ? d.solos.map(x => ({ solo: `${x.cod} ${x.nome}`, ordem: x.ordem, textura: x.textura, relevo: x.relevo, pedregosa: x.pedregosa, rochosa: x.rochosa, ha: x.ha, pct: x.pct })) : 'solos não gerados',
      coberturaMapBiomas: d.cobertura ? { ano: d.cobertura.ano, grupos: d.cobertura.grupos, classes: d.cobertura.classes.map(c => ({ classe: c.rotulo, areaHa: c.areaHa, pct: c.pct })) } : 'cobertura do MapBiomas não gerada',
      historicoMapBiomas: d.historico ? historicoTexto(d.historico) : 'histórico do MapBiomas não gerado' }
  }
  // referências citadas na resposta da IA → dados para os chips e pins da tela
  async function referencias({ i = [], m = [], e = [], p = [], v = [], u = [] }) {
    const b = carregar(), vinc = await mapaVinculos(), ctx = p.length ? await clientes() : null, produtores = v.length ? await store.all('producers') : []
    // ponto do cliente do VAL: o do cadastro ou o centro da primeira área vinculada
    const areaDe = new Map(); if (v.length) for (const l of await vinculos()) if (!areaDe.has(l.producerId)) { const r = b.porId.get(l.imovelId); if (r?.c) areaDe.set(l.producerId, r.c) }
    const lugares = u.length ? await lugaresPorId(u) : {}
    return {
      u: lugares,
      i: Object.fromEntries(i.filter(id => b.porId.has(id)).slice(0, 200).map(id => [id, resumo(b.porId.get(id), vinc)])),
      // município da base (RS) ou de qualquer estado (conhecimento municipal do Brasil): a tela troca o panorama de estado
      m: Object.fromEntries(m.map(c => codigoDe(b, c)).map(c => [c, b.cab.municipios[c] ? { codigoIbge: c, municipio: b.cab.municipios[c] } : brasilDe()?.municipios.get(c) ? { codigoIbge: c, municipio: brasilDe().municipios.get(c).municipio, uf: brasilDe().municipios.get(c).uf } : null]).filter(([, x]) => x)),
      e: Object.fromEntries(e.map(c => [c, empresas.porCnpj(c)]).filter(([, x]) => x).map(([c, x]) => [c, { ...x, socios: x.socios.slice(0, 6) }])),
      p: Object.fromEntries(p.map(id => prospectos().porId.get(id)).filter(Boolean).map(x => [x.id, resumoProspecto(x, ctx.clienteDe(x))])),
      v: Object.fromEntries(produtores.filter(x => v.includes(x.id)).map(x => [x.id, { id: x.id, nome: x.name, municipio: x.municipality, lat: x.lat ?? null, lng: x.lng ?? null, ponto: Number.isFinite(x.lat) && Number.isFinite(x.lng) ? [x.lng, x.lat] : areaDe.get(x.id) || null }]))
    }
  }
  // VAL local: responde no servidor, sem modelo de linguagem e sem custo por pergunta. É o padrão; o Claude só entra com
  // VAL_IA_MOTOR=claude (e a chave) ou quando um cliente é injetado (testes)
  // o que a equipe ensina e registra (avaliações, perguntas ensinadas, conceitos, visitas): a VAL e os agentes usam
  const aprendizado = store ? createAprendizado({ store, agentesValidos: AGENTES.map(a => a.id), aoMudarVerbetes: definirVerbetesDaEquipe }) : null
  const valLocal = createValLocal({ aprendizado, consultas: {
    municipios: () => Object.entries(carregar().cab.municipios).map(([cod, nome]) => ({ cod, nome })),
    produtoresRaio: e => produtoresRaioIA(e), raioLugar: e => raioLugarIA(e), produtoresBase: e => produtoresBaseIA(e), produtoresVal: e => produtoresValIA(e),
    lugares: e => lugaresIA(e), matricula: e => matriculaIA(e), buscarNome: e => buscarNomeGeral(e), referencias: e => referencias(e),
    ficha: e => fichaProdutor(e), roteiro: e => roteiroVisitas(e), vencimentos: e => vencimentosCredito(e), pivos: e => pivosNaArea(e), origem: e => origemDoGrao(e), concorrente: e => analiseConcorrente(e), armazensArea: e => armazensDaArea(e),
    unidadesDasEmpresas: e => unidadesDasEmpresas(e.nomes || [], e.municipio || ''), mercado: e => destinoDoGrao(e), mercadoRS: e => mercadoRS(e), radar: e => radarOportunidades(e), fontes: () => fontesDosDados(), carteiraRisco: e => carteiraEmRisco(e),
    imoveis: e => filtrarImoveis(e), painelCarteira: () => painelCarteira(), mercadoNoPonto: e => mercadoNoPonto(e),
    garantias: e => (e.matricula ? garantiasPorMatricula({ numero: e.matricula, municipio: e.municipio || '', ltv: e.ltv }) : e.v || e.p ? garantiasDoProdutor(e) : garantiasDaCarteira(e))
  } })
  // quem tende a receber o grão de um ponto (modelo de gravidade na célula de ~2 km): as 5 maiores empresas
  function mercadoNoPonto({ lat, lng }) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return []
    const C = armazensComNome(), nomes = new Map()
    for (const x of C) if (!nomes.has(x.chave)) nomes.set(x.chave, x.nome)
    return chancesNoPonto([Number(lng), Number(lat)]).slice(0, 5).map(([ch, p]) => ({ chave: ch, nome: nomes.get(ch) || ch, pct: Math.round(p * 1000) / 10 }))
  }
  const motorDaVal = () => (motorIA || (clienteIA ? 'claude' : process.env.VAL_IA_MOTOR === 'claude' ? 'claude' : 'local')) === 'claude' && ia.status().disponivel ? 'claude' : 'local'
  // lugares pelos IDs da IA: u:<cadastro>, a:<armazém da CONAB>, m:<município>
  async function lugaresPorId(ids) {
    const b = carregar(), out = {}, unidades = ids.some(x => x.startsWith('u:')) ? new Map((await store.all('unidades')).map(x => [`u:${x.id}`, x])) : new Map()
    for (const id of ids.slice(0, 40)) {
      if (id.startsWith('u:') && unidades.has(id)) out[id] = lugarDeUnidade(unidades.get(id))
      else if (id.startsWith('a:')) { const x = armazensComNome()[Number(id.slice(2))]; if (x) out[id] = lugarDeArmazem(x) }
      else if (id.startsWith('m:') && b.cab.municipios[id.slice(2)]) { const c = await centroDoMunicipio(id.slice(2)); if (c) out[id] = { id, tipo: 'municipio', rotulo: 'Município', nome: b.cab.municipios[id.slice(2)], municipio: b.cab.municipios[id.slice(2)], ponto: c } }
    }
    return out
  }
  async function produtoresRaioIA(e) {
    const km = Math.min(100, Math.max(1, Number(e.km) || 30))
    const { centros, alternativas, unidadesDaEmpresa } = await centrosDoPedido({ lugar: e.lugar || '', municipio: e.municipio || '', lat: Number(e.lat), lng: Number(e.lng), todas_as_unidades: typeof e.todas_as_unidades === 'boolean' ? e.todas_as_unidades : null })
    const r = await produtoresNoRaio({ centros, km, tipo: e.tipo || '', soNaoClientes: e.so_nao_clientes === true, potMin: e.potencial_min_t || 0, areaMin: e.area_min_ha || 0, ordenar: e.ordenar || 'potencial', limite: Math.min(60, e.limite || 30) })
    const lr = c => ({ id: c.id, nome: c.nome, tipo: c.rotulo, municipio: c.municipio, lat: Math.round(c.ponto[1] * 1e5) / 1e5, lng: Math.round(c.ponto[0] * 1e5) / 1e5, ...(c.capacidadeT ? { capacidadeT: c.capacidadeT } : {}), ...(c.alerta ? { alerta: c.alerta } : {}) })
    return {
      centros: centros.map(lr), ...(unidadesDaEmpresa > 1 ? { unidadesDaEmpresa } : {}), alternativas: alternativas.map(lr), km,
      produtoresDaBase: { total: r.total, potencialT: r.potencialT, naoClientes: r.naoClientes, potencialNaoClientesT: r.potencialNaoClientesT,
        itens: r.itens.map(x => ({ id: x.id, nome: x.nome, tipo: x.tipo, municipio: x.municipio, km: x.km, rumo: x.rumo, ...(centros.length > 1 ? { unidadeMaisPerto: x.centro } : {}), areaHa: x.areaHa, potencialT: x.potencialT, cliente: x.cliente ? x.cliente.nome : null, fontes: x.fontes })) },
      clientesVal: r.clientesVal.slice(0, 40).map(x => ({ id: x.id, nome: x.nome, municipio: x.municipio, km: x.km, rumo: x.rumo, relacionamento: x.relacionamento }))
    }
  }
  async function lugaresIA(e) {
    const l = await buscarLugares({ nome: e.nome || '', municipio: e.municipio || '', tipo: e.tipo || '' }, Math.min(400, Number(e.limite) || 30))
    return { total: l.length, itens: l.map(c => ({ id: c.id, nome: c.nome, tipo: c.rotulo, classe: c.tipo, empresa: c.empresa || '', especie: c.especie || '', municipio: c.municipio, lat: Math.round(c.ponto[1] * 1e5) / 1e5, lng: Math.round(c.ponto[0] * 1e5) / 1e5, ...(c.capacidadeT ? { capacidadeT: c.capacidadeT } : {}), ...(c.obs ? { obs: c.obs } : {}) })) }
  }
  // armazéns (concorrentes) de uma área, sem nome de empresa: todos os da CONAB nos municípios ou no raio, mais as
  // unidades cadastradas no Geomap, juntos por empresa ("onde ficam os concorrentes em São Luiz Gonzaga")
  async function armazensDaArea(f = {}) {
    const b = carregar(), A = armazensTodos(), C = armazensComNome()
    let escopo = '', centro = null, km = 0, dentro
    if (f.lugar) {
      km = Math.min(100, Math.max(1, Number(f.km) || 30))
      const { centros } = await centrosDoPedido({ lugar: f.lugar, municipio: f.municipio || '', todas_as_unidades: false })
      centro = centros[0]; escopo = `${km} km de ${centro.nome}`
      dentro = i => kmReta(centro.ponto, [A[i][1], A[i][0]]) <= km
    } else {
      const cods = new Set((f.municipios || []).map(m => codigoDe(b, m)).filter(cd => b.cab.municipios[cd]))
      if (!cods.size) throw domainError('Diga o município ou o raio ("a 30 km da nossa unidade de Santo Ângelo").', 422)
      escopo = [...cods].map(cd => b.cab.municipios[cd]).join(', ')
      dentro = i => cods.has(A[i][6])
    }
    const r5 = v => Math.round(v * 1e5) / 1e5
    const itens = []
    A.forEach((a, i) => { if (!dentro(i)) return; const pos = centro ? rumoKm(centro.ponto, [a[1], a[0]]) : null; itens.push({ id: `a:${i}`, nome: C[i].nome, empresa: C[i].chave, dono: ROT_DONO[a[4]] || 'Empresa', municipio: b.cab.municipios[a[6]] || '', capacidadeT: Math.round(a[2] || 0), lat: r5(a[0]), lng: r5(a[1]), ...(pos ? { km: pos.km, rumo: pos.rumo } : {}), mapa: linkMapa(a[0], a[1]) }) })
    // unidades cadastradas no Geomap (do VAL ou de concorrente) na mesma área
    const cad = (await store.all('unidades')).filter(u => Number.isFinite(u.lat) && Number.isFinite(u.lng) && (centro ? kmReta(centro.ponto, [u.lng, u.lat]) <= km : (f.municipios || []).some(m => codigoDe(b, m) === codigoDe(b, u.municipio || ''))))
      .map(u => { const pos = centro ? rumoKm(centro.ponto, [u.lng, u.lat]) : null; return { id: `u:${u.id}`, nome: u.nome, empresa: slugNome(u.nome), dono: TIPOS_UNIDADE[u.tipo] || 'Unidade', municipio: u.municipio || '', capacidadeT: 0, lat: r5(u.lat), lng: r5(u.lng), cadastrada: true, ...(pos ? { km: pos.km, rumo: pos.rumo } : {}), mapa: linkMapa(u.lat, u.lng) } })
    const todos = [...cad, ...itens]
    const porEmpresa = new Map(); for (const x of todos) { const g = porEmpresa.get(x.empresa) || { nome: x.nome, dono: x.dono, unidades: 0, capacidadeT: 0, municipios: new Set(), ids: [] }; g.unidades++; g.capacidadeT += x.capacidadeT; if (x.municipio) g.municipios.add(x.municipio); g.ids.push(x.id); porEmpresa.set(x.empresa, g) }
    return { escopo, km, centro: centro ? { id: centro.id, nome: centro.nome, lat: centro.ponto[1], lng: centro.ponto[0] } : null, total: todos.length, capacidadeT: todos.reduce((s, x) => s + x.capacidadeT, 0),
      empresas: [...porEmpresa.values()].map(g => ({ ...g, municipios: [...g.municipios] })).sort((x, y) => y.capacidadeT - x.capacidadeT), itens: todos.sort((x, y) => (x.km ?? 0) - (y.km ?? 0) || y.capacidadeT - x.capacidadeT) }
  }
  // grão no raio a partir de um lugar (unidade, armazém, município) para a VAL local
  async function raioLugarIA({ lugar = '', municipio = '', km = 30 }) {
    const { centros } = await centrosDoPedido({ lugar, municipio, todas_as_unidades: false })
    const c = centros[0], d = await raioIA({ lat: c.ponto[1], lng: c.ponto[0], km })
    return { ...d, centro: { id: c.id, nome: c.nome, tipo: c.rotulo, municipio: c.municipio, lat: c.ponto[1], lng: c.ponto[0] } }
  }
  function matriculaIA({ numero = '', municipio = '' }) {
    return { itens: buscarMatricula(numero, municipio).itens.slice(0, 50).map(r => ({ id: r.id, nome: r.nome || '', fonte: r.f, municipio: r.municipio, areaHa: r.a, cns: r.cns || '', matricula: r.mat || '' })) }
  }
  // VAL com a carga por estado: a consulta com município, imóvel do CAR ou ponto de outro estado com base própria
  // roda no motor daquele estado (server/geo-estados.js); o resto fica aqui. Nome de município que existe nesta base
  // fica aqui (Bom Jesus do RS e não o do PI).
  const ufDaEntradaIA = e => {
    const car = String(e?.id || '').match(/^CAR:([A-Z]{2})-/)?.[1]; if (car) return car
    const lista = [].concat(e?.municipios || [], e?.municipio ? [e.municipio] : []).map(String).filter(Boolean)
    if (lista.length) {
      const b = carregar(), br = brasilDe(), ufs = new Set()
      for (const t of lista) {
        if (b.cab.municipios[codigoDe(b, t)]) { ufs.add(null); continue }
        const x = /^\d{7}$/.test(t) ? { uf: ufDoCodigo(t)?.sigla } : br ? acharMunicipio(br, t) : null
        ufs.add(x && !x.ambiguo ? x.uf || null : null)
      }
      return ufs.size === 1 ? [...ufs][0] : null
    }
    if (Number.isFinite(e?.lat) && Number.isFinite(e?.lng) && localizarUF) return localizarUF(e.lng, e.lat)
    return null
  }
  const delegarIA = (nome, local) => async e => {
    const uf = outroEstado ? ufDaEntradaIA(e) : null
    if (uf && uf !== (ufBase || 'RS') && (ufsExtras?.() || []).includes(uf)) {
      const g = await outroEstado(uf)
      if (g?.consultas?.[nome]) return g.consultas[nome](e)
    }
    return local(e)
  }
  // marcações da resposta: o que esta base não conhece vai aos motores de estado (CAR pela UF; SIGEF e produtores
  // da base nos estados que estão na memória)
  async function referenciasIA(marcas) {
    const r = await referencias(marcas)
    if (!outroEstado) return r
    const faltamI = (marcas.i || []).filter(id => !r.i[id]), faltamP = (marcas.p || []).filter(id => !r.p[id])
    if (!faltamI.length && !faltamP.length) return r
    for (const uf of ufsExtras?.() || []) {
      const ids = faltamI.filter(id => { const m = id.match(/^CAR:([A-Z]{2})-/); return m ? m[1] === uf : true })
      const temCar = ids.some(id => id.startsWith(`CAR:${uf}-`))
      const g = await outroEstado(uf, { soCarregado: !temCar }); if (!g) continue
      const x = await g.consultas.referencias({ i: ids, p: faltamP })
      Object.assign(r.i, x.i || {}); Object.assign(r.p, x.p || {})
    }
    return r
  }
  const ia = createGeoIA({ cliente: clienteIA, consultas: { filtrarImoveis: delegarIA('filtrarImoveis', filtrarImoveis), buscarNomeGeral: delegarIA('buscarNomeGeral', buscarNomeGeral), fichaCompleta: delegarIA('fichaCompleta', fichaCompleta), rankingMunicipios: delegarIA('rankingMunicipios', rankingMunicipios), rankingBrasil: rankingBrasilIA, buscarEmpresas: buscarEmpresasIA, produtoresBase: delegarIA('produtoresBase', produtoresBaseIA), produtoresVal: produtoresValIA, imovel: delegarIA('imovel', imovelIA), raio: delegarIA('raio', raioIA), produtoresRaio: delegarIA('produtoresRaio', produtoresRaioIA), lugares: delegarIA('lugares', lugaresIA), referencias: referenciasIA, metricas: Object.keys(METRICAS_MUN), grupos: GRUPOS,
    // os agentes da VAL local e a base de conhecimento também servem à IA do Claude (quando ligada)
    agente: async e => { const r = await valLocal.perguntar({ pergunta: e.pedido, agente: e.agente }); return { agente: r.agente?.nome || '', texto: r.resposta, arquivos: r.arquivos.map(a => ({ rotulo: a.rotulo, url: a.url })) } },
    conhecimento: async e => { if (aprendizado) await aprendizado.preparar().catch(() => null); return { itens: buscarConhecimento(e.pergunta || '', { limite: 3 }).map(x => ({ titulo: x.e.titulo, texto: x.e.texto, fonte: x.e.fonte })) } } } })

  // ---------------------------------------------------------------------------------------------
  // Leitura de matrícula (server/geo-matricula.js) e cruzamento com a base
  // ---------------------------------------------------------------------------------------------
  const leitor = createLeitorMatricula({ cliente: clienteIA })
  const leituras = new Map()   // id → leitura em andamento (promessa)
  // divisão do CAR por matrícula (geo-divisao-motor.js): base, leituras e MapBiomas por injeção
  const divisoes = createMotorDivisao({ carregar, naJanela, contemPonto, store, domainError, leitor, clienteIA, rasterMB, usoDoDesenho: usoMBdoDesenho, localDe: localDoImovel, nomeArquivo: slugArq, prazoOrdemIAms, ...(trabalhoDivisao ? { trabalho: trabalhoDivisao } : {}) })
  const digitos = s => String(s || '').replace(/\D/g, '')
  // imóveis da base ligados à matrícula (o escolhido e os do mesmo número no município/cartório) e o que eles mostram
  async function cruzarMatricula(laudo, { imovelId = '', producerId = '' } = {}) {
    const b = carregar(), im = laudo.imovel || {}, enroscos = [], cand = new Map()
    const add = (nivel, tema, texto) => enroscos.push({ nivel, tema, texto, ato: '', origem: 'base' })
    if (imovelId && b.porId.has(imovelId)) cand.set(imovelId, { r: b.porId.get(imovelId), por: 'escolhido' })
    if (im.matricula) {
      // mesmo número no município; sem o município na base, só com o mesmo cartório (CNS), porque o número se repete
      let achados = im.municipio ? buscarMatricula(im.matricula, im.municipio).itens : []
      if (!achados.length && digitos(im.cns)) achados = buscarMatricula(im.matricula, '').itens.filter(r => digitos(r.cns) === digitos(im.cns))
      for (const r of achados) if (!(digitos(im.cns) && digitos(r.cns) && digitos(r.cns) !== digitos(im.cns)) && !cand.has(r.id)) cand.set(r.id, { r, por: 'mesma matrícula' })
    }
    const ativos = laudo.onus?.ativos || [], temGarantia = ativos.some(o => ['hipoteca', 'cedula_credito', 'alienacao_fiduciaria'].includes(o.tipo))
    const imoveis = [...cand.values()].slice(0, 6).map(({ r, por }) => {
      const car = r.f === 'CAR' ? r.car : (r.lk ? b.porId.get(r.lk)?.car : '') || ''
      const cr = creditoCurto(r).creditoAtivo || null
      if (im.areaHa > 0 && r.f === 'SIGEF' && r.a > 0) {
        const dif = Math.abs(r.a - im.areaHa) / im.areaHa
        if (dif > 0.05) add('atencao', 'area', `Área da matrícula (${im.areaHa.toLocaleString('pt-BR')} ha) diferente da parcela SIGEF ${r.parcela || r.id} (${(Math.round(r.a * 100) / 100).toLocaleString('pt-BR')} ha), ${Math.round(dif * 100)}% de diferença: pode faltar averbar retificação, desmembramento ou o georreferenciamento.`)
      }
      if (r.risco?.nivel === 'critico' || r.risco?.nivel === 'atencao') add(r.risco.nivel, 'socioambiental', `O imóvel ${r.f} ligado a esta matrícula (${r.nome || car || r.id}) tem alerta socioambiental: ${r.risco.motivos?.[0]?.texto || r.risco.nivel}.`)
      // histórico do MapBiomas: abertura de vegetação nativa depois de 2008 (não é área consolidada) e de 2020 (EUDR)
      const h = historicoDe(r), quem = `${r.f} ${r.nome || car || r.parcela || r.id}`, haTxt = v => `${(Math.round(v * 10) / 10).toLocaleString('pt-BR')} ha`
      const partes = (sufixo) => [h.alerta[`mata${sufixo}`] && `${haTxt(h[`mataConvertida${sufixo}Ha`])} de mata nativa viraram ${sufixo === '2020' ? 'lavoura, silvicultura ou pastagem plantada' : 'uso agropecuário'}`, h.alerta[`abertura${sufixo}`] && `${haTxt(h[`abertura${sufixo}Ha`])} de vegetação nativa viraram lavoura ou silvicultura`].filter(Boolean)
      if (h && h.anos.corte && partes('2020').length) add('atencao', 'historico', `MapBiomas (${h.anos.corte} × ${h.anos.atual}): no imóvel ${quem}, ${partes('2020').join(' e ')} depois de 2020. Pela data de corte do regulamento europeu contra o desmatamento (EUDR, 31/12/2020), soja, carne e madeira dessa área podem ser barradas na exportação para a UE. É comparação de mapas de satélite: confira em campo e a autorização de supressão.`)
      if (h && partes('2008').length) add('atencao', 'historico', `MapBiomas (${h.anos.base} × ${h.anos.atual}): no imóvel ${quem}, ${partes('2008').join(' e ')} depois de 2008. Abertura depois de 22/07/2008 não conta como área rural consolidada (Lei 12.651/2012): confira a autorização de supressão e a reserva legal no CAR. É comparação de mapas de satélite, não prova.`)
      if (cr) add('info', 'credito', `O CAR ${car} tem ${cr.operacoes} operaç${cr.operacoes === 1 ? 'ão' : 'ões'} de crédito rural em aberto (R$ ${Math.round(cr.valor).toLocaleString('pt-BR')}, ${cr.bancos.join(', ')}, até ${cr.venceAte.split('-').reverse().join('/')}) no Banco Central.${temGarantia ? '' : ' A matrícula não mostra hipoteca: a garantia pode ser penhor de safra ou aval, que não vão para a matrícula.'}`)
      return { id: r.id, fonte: r.f, nome: r.nome || '', municipio: r.municipio, codigoIbge: r.mun, areaHa: r.a, car, parcela: r.parcela || '', matricula: r.mat || '', cns: r.cns || '', por,
        risco: r.risco ? { nivel: r.risco.nivel, motivo: r.risco.motivos?.[0]?.texto || '' } : { nivel: 'ok', motivo: '' }, cobertura: coberturaCurta(r), historico: historicoCurto(r), creditoAtivo: cr, ponto: r.c, bbox: r.b }
    })
    if (!imoveis.length) add('info', 'base', `A matrícula ${im.matricula || ''} não foi achada nas parcelas do SIGEF da base${im.municipio ? ` em ${im.municipio}` : ''} (o CAR público não traz a matrícula). Abra a leitura a partir do imóvel no mapa para ligar os dois.`)
    // proprietário com o nome igual ao de um responsável por embargo do IBAMA (pode ser homônimo)
    for (const p of laudo.proprietarios || []) {
      const q = tokensNome(p.nome); if (q.length < 2) continue
      for (const [k, e] of Object.entries(responsaveis?.itens || {})) {
        const t = tokensNome(e.nome)
        if (t.length === q.length && compararNome(q, t).casou.every(v => v === 1)) { add('atencao', 'embargo', `${p.nome}: nome igual ao do responsável pelo embargo do IBAMA nº ${k.split('|')[1]}${e.data ? ` de ${e.data.split('-').reverse().join('/')}` : ''} (${b.cab.municipios[e.municipio] || e.municipio}). Pode ser homônimo: confira.`); break }
      }
    }
    // o produtor do VAL é um dos donos?
    if (producerId && laudo.proprietarios?.length) {
      const prod = await store.get('producers', producerId)
      if (prod?.name && !laudo.proprietarios.some(p => compararNome(tokensNome(prod.name), tokensNome(p.nome)).s >= 0.66))
        add('atencao', 'dono', `Nenhum proprietário tem o nome de ${prod.name} (produtor do VAL): a área pode ser de familiar, arrendada ou de outro dono.`)
    }
    return { imoveis, enroscos }
  }
  const semMeta = ({ id, createdAt, updatedAt, ...resto }) => resto
  const PERIMETRO_FALHOU = 'Não deu para ler o perímetro desta certidão; a matrícula entra na divisão do CAR pela área.'
  function lerMatriculaEmSegundoPlano(reg, arquivos) {
    const t0 = Date.now()
    const p = (async () => {
      try {
        const lendo = leitor.ler(arquivos)
        // certidão enviada pela divisão do CAR: o perímetro é lido junto, em paralelo (o par conta como uma leitura no
        // limite do dia); se ele falhar, o laudo sai assim mesmo, sem o perímetro
        const lendoPerimetro = reg.divisao ? leitor.lerPerimetro(arquivos).then(x => ({ perimetro: x.perimetro }), e => { console.error(`Perímetro da leitura ${reg.id}:`, e?.message || e); return { perimetro: null, perimetroErro: PERIMETRO_FALHOU } }) : null
        const { extraido, modelo, uso } = await lendo
        const base1 = analisarMatricula(extraido)
        const cruz = await cruzarMatricula(base1, { imovelId: reg.imovelId, producerId: reg.producerId })
        await store.update('matriculas', reg.id, { ...semMeta(reg), status: 'pronto', laudo: juntarEnroscos(base1, cruz.enroscos), imoveis: cruz.imoveis, modelo, uso, ...(lendoPerimetro ? await lendoPerimetro : {}), segundos: Math.round((Date.now() - t0) / 1000) })
      } catch (e) {
        await store.update('matriculas', reg.id, { ...semMeta(reg), status: 'erro', erro: e.message || 'Falha na leitura.', segundos: Math.round((Date.now() - t0) / 1000) }).catch(() => {})
      } finally { leituras.delete(reg.id) }
    })()
    leituras.set(reg.id, p)
    return p
  }
  const resumoLeitura = m => ({ id: m.id, status: m.status, createdAt: m.createdAt, producerId: m.producerId || '', imovelId: m.imovelId || '', arquivos: m.arquivos || [], erro: m.erro || '',
    matricula: m.laudo?.imovel?.matricula || '', cartorio: m.laudo?.imovel?.cartorio || '', municipio: m.laudo?.imovel?.municipio || '', situacao: m.laudo?.situacao || '', contagem: m.laudo?.contagem || null, resumo: m.laudo?.resumo || '' })

  // --- garantia pela matrícula: valor da terra nua (VTN × uso do solo), ônus que pesam e margem livre ----------------
  // O uso do solo vem do imóvel ligado à leitura (o escolhido, senão a parcela SIGEF da mesma matrícula); sem imóvel,
  // do município. Calculado na hora: vale para as leituras antigas e acompanha o VTN novo.
  const gruposMB = v => { const g = {}; CLASSES_MB.forEach((c, i) => { if (v[i]) g[c.grupo] = (g[c.grupo] || 0) + v[i] }); return g }
  // VTN do município; quem não informa à Receita (cerca de 60% do RS) fica com a média dos até 5 vizinhos que informam,
  // a até 80 km, pesada pelo inverso da distância entre os centros (média dos imóveis da base)
  const CATS_VTN = ['lavouraBoa', 'lavouraRegular', 'lavouraRestrita', 'pastagemPlantada', 'silviculturaOuPastagemNatural', 'preservacao']
  let vtnCache = null
  function vtnDoMunicipio(cod) {
    if (!cod) return null
    const proprio = estruturaDe(cod)?.vtn; if (proprio) return proprio
    const b = carregar()
    if (vtnCache?.base !== b) {
      const soma = new Map()
      for (const r of b.imoveis) if (r.c && r.mun) { const s = soma.get(r.mun) || [0, 0, 0]; s[0] += r.c[0]; s[1] += r.c[1]; s[2]++; soma.set(r.mun, s) }
      vtnCache = { base: b, centro: new Map([...soma].map(([c, s]) => [c, [s[0] / s[2], s[1] / s[2]]])), estimado: new Map() }
    }
    if (vtnCache.estimado.has(cod)) return vtnCache.estimado.get(cod)
    const c0 = vtnCache.centro.get(cod); let est = null
    if (c0) {
      const viz = [...vtnCache.centro].filter(([c]) => c !== cod && estruturaDe(c)?.vtn).map(([c, p]) => ({ c, km: kmReta(c0, p) })).filter(x => x.km <= 80).sort((x, y) => x.km - y.km).slice(0, 5)
      if (viz.length) {
        const peso = x => 1 / Math.max(5, x.km), media = k => { const l = viz.filter(x => estruturaDe(x.c).vtn[k] > 0); const p = l.reduce((s, x) => s + peso(x), 0); return p ? Math.round(l.reduce((s, x) => s + estruturaDe(x.c).vtn[k] * peso(x), 0) / p * 100) / 100 : null }
        const anos = viz.map(x => estruturaDe(x.c).vtn.ano).filter(Boolean)
        est = { ano: anos.sort((x, y) => anos.filter(a => a === y).length - anos.filter(a => a === x).length)[0] || null, ...Object.fromEntries(CATS_VTN.map(k => [k, media(k)])),
          informadoPor: 'estimado pelos vizinhos', vizinhos: viz.map(x => ({ municipio: b.cab.municipios[x.c] || x.c, km: Math.round(x.km) })) }
      }
    }
    vtnCache.estimado.set(cod, est)
    return est
  }
  function usoParaGarantia(m) {
    const b = carregar(), im = m.laudo?.imovel || {}
    const ligados = (m.imoveis || []).map(x => b.porId.get(x.id)).filter(Boolean)
    const r = ligados.find(x => x.id === m.imovelId) || ligados.find(x => x.f === 'SIGEF') || ligados[0] || (m.imovelId ? b.porId.get(m.imovelId) : null) || null
    const cod = r?.mun || (im.municipio ? codigoDe(b, im.municipio) : '')
    const vtn = vtnDoMunicipio(cod)
    let uso = null
    const v = r && haIm(r)
    if (v?.some(x => x > 0)) uso = { base: 'imovel', grupos: gruposMB(v), declividade: relevoDe(r)?.classes.map(c => c.ha) || null, areaHa: r.a, rotulo: `${r.f} ${r.nome || (r.f === 'CAR' ? r.car : r.parcela) || r.id}` }
    else if (cod && mapbiomasBase()?.municipios?.[cod]) uso = { base: 'municipio', grupos: gruposMB(mapbiomasBase().municipios[cod]), declividade: relevoMun(cod)?.classes.map(c => c.pct) || null, areaHa: 0, rotulo: b.cab.municipios[cod] || '' }
    return { vtn, uso, municipio: b.cab.municipios[cod] || im.municipio || '', codigoIbge: b.cab.municipios[cod] ? cod : '' }
  }
  const garantiaDaLeitura = (m, { ltv } = {}) => { if (!m?.laudo) return null; const u = usoParaGarantia(m); const g = avaliarGarantia({ laudo: m.laudo, vtn: u.vtn, uso: u.uso, ltv }); return g && { ...g, municipio: u.municipio } }
  const itemGarantia = (m, ltv) => ({ leituraId: m.id, lidaEm: String(m.createdAt || '').slice(0, 10), matricula: m.laudo.imovel?.matricula || '', cartorio: m.laudo.imovel?.cartorio || '', municipio: m.laudo.imovel?.municipio || '',
    donos: (m.laudo.proprietarios || []).map(p => p.nome).filter(Boolean), producerId: m.producerId || '', garantia: garantiaDaLeitura(m, { ltv }) })
  // a mesma matrícula lida mais de uma vez: fica a leitura mais nova
  const ultimaPorMatricula = lista => {
    const porChave = new Map()
    for (const m of [...lista].sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt)))) {
      const im = m.laudo?.imovel || {}, chave = `${digitos(im.matricula) || m.id}|${digitos(im.cns) || slugNome(im.municipio || im.cartorio || '')}`
      if (!porChave.has(chave)) porChave.set(chave, m)
    }
    return [...porChave.values()]
  }
  const leiturasProntas = async () => (await store.all('matriculas')).filter(m => m.status === 'pronto' && m.laudo?.imovel)
  async function garantiasDoProdutor({ v = '', p = '', ltv = LTV_PADRAO } = {}) {
    const links = await vinculos(), ids = new Set()
    let nome = '', municipio = ''
    if (v) {
      const pr = await store.get('producers', String(v)); if (!pr) throw domainError('Cliente do VAL não encontrado.', 404)
      nome = pr.name; municipio = pr.municipality || ''
      for (const l of links) if (l.producerId === pr.id) ids.add(l.imovelId)
    } else if (p) {
      const pros = prospectos().porId.get(String(p)); if (!pros) throw domainError('Produtor da base não encontrado.', 404)
      nome = pros.nome; municipio = carregar().cab.municipios[pros.mun] || ''
      for (const id of pros.areas || []) ids.add(id)
    } else throw domainError('Diga qual produtor (v ou p).', 422)
    const minhas = (await leiturasProntas()).filter(m => (v && m.producerId === String(v)) || ids.has(m.imovelId) || m.imoveis?.some(x => ids.has(x.id)))
    const itens = ultimaPorMatricula(minhas).map(m => itemGarantia(m, ltv)).sort((a, c) => (c.garantia?.margem || 0) - (a.garantia?.margem || 0))
    return { geradoEm: new Date().toISOString(), origem: v ? 'val' : 'base', id: String(v || p), nome, municipio, ltv: itens[0]?.garantia?.ltv || Number(ltv) || LTV_PADRAO, itens, totais: somarGarantias(itens.map(x => x.garantia)) }
  }
  // a carteira toda: cada cliente do VAL com matrícula lida (pela ficha dele ou por área vinculada)
  async function garantiasDaCarteira({ ltv = LTV_PADRAO } = {}) {
    const links = await vinculos(), prods = await store.all('producers'), dono = new Map()
    for (const l of links) if (!dono.has(l.imovelId)) dono.set(l.imovelId, l.producerId)
    const porProd = new Map()
    for (const m of await leiturasProntas()) {
      const pid = m.producerId || dono.get(m.imovelId) || m.imoveis?.map(x => dono.get(x.id)).find(Boolean)
      if (pid) (porProd.get(pid) || porProd.set(pid, []).get(pid)).push(m)
    }
    const clientes = [...porProd].map(([pid, l]) => {
      const pr = prods.find(x => x.id === pid), itens = ultimaPorMatricula(l).map(m => itemGarantia(m, ltv))
      return pr ? { id: pid, nome: pr.name, municipio: pr.municipality || '', itens, totais: somarGarantias(itens.map(x => x.garantia)) } : null
    }).filter(Boolean).sort((a, c) => c.totais.margem - a.totais.margem)
    return { geradoEm: new Date().toISOString(), origem: 'carteira', ltv: Math.min(100, Math.max(10, Number(ltv) || LTV_PADRAO)), clientes, totais: somarGarantias(clientes.flatMap(c => c.itens.map(x => x.garantia))), semLeitura: prods.length - clientes.length }
  }
  // pelo número da matrícula (e o município, se veio)
  async function garantiasPorMatricula({ numero = '', municipio = '', ltv = LTV_PADRAO } = {}) {
    const n = digitos(numero); if (!n) throw domainError('Diga o número da matrícula.', 422)
    const lista = (await leiturasProntas()).filter(m => digitos(m.laudo.imovel.matricula) === n && (!municipio || slugNome(m.laudo.imovel.municipio || '') === slugNome(municipio)))
    return { numero: n, municipio, itens: ultimaPorMatricula(lista).map(m => itemGarantia(m, ltv)) }
  }

  // --- rotas /api/geo/... (todas exigem sessão, como o resto da API) -------------------------
  async function handle({ request, response, url, segments, json, readBody }) {
    const method = request.method, rota = segments[2] || '', id = segments[3] ? decodeURIComponent(segments[3]) : ''
    await carregarAsync()   // primeira chamada espera a carga (em partes); as demais seguem direto
    if (rota === 'status' && method === 'GET') {
      const b = carregar()
      return json(response, 200, { carregado: true, ms: b.ms, geradoEm: b.cab.geradoEm, regiao: b.cab.regiao, fontes: b.cab.fontes, contagem: b.cab.contagem, municipios: b.cab.municipios, camadas: b.cab.camadas || null, embargosAoVivo: embargosVivo })
    }
    if (rota === 'panorama' && method === 'GET') {
      const b = carregar(), vinc = new Map()
      for (const l of await vinculos()) { const r = b.porId.get(l.imovelId); if (r) { if (!vinc.has(r.mun)) vinc.set(r.mun, new Set()); vinc.get(r.mun).add(r.id) } }
      return json(response, 200, { regiao: b.cab.regiao, uf: ufBase || 'RS', camadas: !!b.cab.camadas, itens: panorama().map(x => { const e = estruturaDe(x.codigoIbge); return { ...x, imoveisVinculados: vinc.get(x.codigoIbge)?.size || 0, armazemT: e?.armazens?.capacidadeT || 0, vtnLavouraBoa: e?.vtn?.lavouraBoa || null } }) })
    }
    // arquivos prontos do imóvel: ?formato=kmz|kml|geojson|shp|gpx|csv|txt|html|resumo&saida=norte|sul|leste|oeste&inicio=lat,lng
    if (rota === 'exportar' && method === 'GET' && id) {
      const resumoExp = await enviarExportacao(response, id, url.searchParams)
      if (resumoExp) return json(response, 200, resumoExp)
      return
    }
    // dossiê EUDR: ?producerId=… ou ?ids=a,b; formato=geojson baixa o arquivo do TRACES (incluir=todas, nome=0)
    if (rota === 'carteira' && method === 'GET') return json(response, 200, await painelCarteira())
    // arquivo da VAL: lista de produtores com áreas, matrículas e coordenadas (Excel, CSV ou página para PDF)
    if (rota === 'val' && id === 'arquivo' && method === 'GET') return enviarArquivoVal(response, url.searchParams)
    // aprendizado da VAL: avaliação da resposta, ensinar o agente certo, como foi a visita, conceitos da equipe, painel
    if (rota === 'val' && ['aprendizado', 'retorno', 'ensinar', 'visita', 'verbete'].includes(id)) {
      if (!aprendizado) throw domainError('O aprendizado da VAL precisa do banco do Geomap.', 503)
      carregar()
      if (id === 'aprendizado' && method === 'GET') return json(response, 200, await aprendizado.painel({ nomeAgente: NOME_AGENTE }))
      if (method === 'POST') {
        const body = await readBody(request), pergunta = String(body.pergunta || '').slice(0, 600)
        if (id === 'retorno') { const certo = String(body.agenteCerto || ''); return json(response, 201, await aprendizado.registrarRetorno({ pergunta, agente: String(body.agente || ''), util: body.util, comentario: String(body.comentario || ''), agenteCerto: certo, palavras: valLocal.moldeDe(pergunta), pedido: valLocal.pedidoDe(pergunta, certo) })) }
        if (id === 'ensinar') { const ag = String(body.agente || ''); const e = await aprendizado.ensinar({ pergunta, agente: ag, palavras: valLocal.moldeDe(pergunta), pedido: valLocal.pedidoDe(pergunta, ag) }); return json(response, 201, { ok: true, agente: e.agente }) }
        if (id === 'visita') return json(response, 201, await aprendizado.registrarVisita(body || {}))
        if (id === 'verbete') { const v = await aprendizado.adicionarVerbete({ titulo: String(body.titulo || ''), termos: body.termos || [], texto: String(body.texto || ''), fonte: String(body.fonte || '') }); return json(response, 201, { id: v.id, titulo: v.titulo }) }
      }
      if (id === 'verbete' && method === 'DELETE') return json(response, 200, await aprendizado.removerVerbete(String(url.searchParams.get('id') || '')))
      throw domainError('Rota não encontrada.', 404)
    }
    // ficha do produtor: ?p=<produtor da base> ou ?v=<cliente do VAL> (a mesma que a VAL monta e que vai para Excel e PDF)
    // roteiro de visitas: ?lugar=&municipio= (ou lat,lng)&km=&paradas=&quem=base|clientes&nc=1&tp=&potMin=&areaMin=&volta=0&minVisita=
    if (rota === 'roteiro' && method === 'GET') return json(response, 200, await roteiroVisitas(Object.fromEntries(url.searchParams)))
    // pivôs centrais: ?bbox=w,s,e,n (camada do mapa, leve) ou ?municipio=A,B | lugar=&km= (com imóvel, dono e outorga)
    if (rota === 'pivos' && method === 'GET') {
      const bb = String(url.searchParams.get('bbox') || '').split(',').map(Number)
      if (bb.length === 4 && bb.every(Number.isFinite)) {
        const d = pivosBase(); if (!d) throw domainError('A base de pivôs ainda não foi gerada neste servidor (scripts/geo-pivos.mjs).', 503)
        const idx = pivosNaCaixa(bb).slice(0, 4000)
        return json(response, 200, { ultimoLevantamento: d.ultimoLevantamento, ativoDesde: d.ativoDesde, levantamentoAna: d.levantamentoAna || d.ultimoLevantamento, mapbiomasAno: d.mapbiomas?.ano || null, fonte: d.fonte, fonteCurta: d.fonteCurta, total: idx.length,
          itens: idx.map(i => { const p = d.pivos[i]; return { id: `pv:${i}`, ha: p[2], municipio: carregar().cab.municipios[p[3]] || '', primeiroAno: p[4], ultimoAno: p[5], ...infoPivo(d, p), anel: anelPivo(p) } }) })
      }
      return json(response, 200, await pivosNaArea(Object.fromEntries(url.searchParams)))
    }
    // origem do grão de uma empresa (modelo de gravidade sobre os armazéns da CONAB): ?lugar=&municipio=&km=
    if (rota === 'origem-grao' && method === 'GET') return json(response, 200, await origemDoGrao(Object.fromEntries(url.searchParams)))
    // para onde vai o grão (fatia de mercado das empresas): ?municipio=A,B | lugar=&km=  (&empresa= destaca uma)
    if (rota === 'destino-grao' && method === 'GET') return json(response, 200, await destinoDoGrao(Object.fromEntries(url.searchParams)))
    // mercado do RS por município (líder, concentração) e a fatia de uma empresa em cada um: ?empresa=
    if (rota === 'mercado-rs' && method === 'GET') return json(response, 200, await mercadoRS(Object.fromEntries(url.searchParams)))
    // radar de oportunidades: ?(municipio= | lugar=&km=)&empresa=&potMin=&limite=
    if (rota === 'radar' && method === 'GET') return json(response, 200, await radarOportunidades(Object.fromEntries(url.searchParams)))
    // de quando é cada base (fonte, data, período)
    if (rota === 'fontes' && method === 'GET') return json(response, 200, { itens: fontesDosDados() })
    // carteira em risco: ?(municipio= | lugar=&km=)&empresa=&limite=
    if (rota === 'carteira-risco' && method === 'GET') return json(response, 200, await carteiraEmRisco(Object.fromEntries(url.searchParams)))
    if (rota === 'garantias' && method === 'GET') {
      const q = Object.fromEntries(url.searchParams)
      return json(response, 200, q.matricula ? await garantiasPorMatricula({ numero: q.matricula, municipio: q.municipio || '', ltv: q.ltv }) : q.v || q.p ? await garantiasDoProdutor(q) : await garantiasDaCarteira(q))
    }
    // análise de concorrente com o plano de ação: ?lugar=&municipio=&km=
    if (rota === 'concorrente' && method === 'GET') { const a = await analiseConcorrente(Object.fromEntries(url.searchParams)); return json(response, 200, { ...a.o, plano: { ...a.plano, itens: a.plano.itens.slice(0, 200) }, roteiroUrl: a.roteiroUrl }) }
    // crédito rural vencendo: ?de=&ate=&(municipio= | lugar=&km= | lat=&lng=&km= | carteira=1)&nc=1&cli=1&finalidade=&produto=&ord=data
    if (rota === 'credito-vencendo' && method === 'GET') {
      const d = await vencimentosCredito(pedidoCredito(Object.fromEntries(url.searchParams)))
      return json(response, 200, { ...d, itens: d.itens.slice(0, 500).map(x => ({ ...x, lista: x.lista.slice(0, 20) })) })
    }
    if (rota === 'ficha-produtor' && method === 'GET') return json(response, 200, await fichaProdutor({ p: String(url.searchParams.get('p') || ''), v: String(url.searchParams.get('v') || '') }))
    // lugares pelo nome (unidades, armazéns da CONAB, municípios): a mesma busca que a VAL usa para o centro do raio
    if (rota === 'lugares' && method === 'GET') return json(response, 200, { itens: await buscarLugares({ nome: String(url.searchParams.get('nome') || '').slice(0, 120), municipio: String(url.searchParams.get('municipio') || '').slice(0, 80), tipo: String(url.searchParams.get('tipo') || '') }) })
    // unidades de referência (do VAL e de concorrentes): centro do raio e da pesquisa com IA
    if (rota === 'unidades') {
      if (method === 'GET' && !id) return json(response, 200, { itens: (await store.all('unidades')).map(lugarDeUnidade) })
      if (method === 'POST' && !id) {
        const body = await readBody(request), nome = String(body.nome || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        const tipo = body.tipo === 'concorrente' ? 'concorrente' : 'val', lat = Number(body.lat), lng = Number(body.lng)
        if (nome.length < 2) throw domainError('Dê um nome para a unidade.', 422)
        if (!(lat >= -34.5 && lat <= -26.5 && lng >= -58.5 && lng <= -48.5)) throw domainError('A unidade precisa estar no Rio Grande do Sul.', 422)
        carregar()   // o município sai do imóvel que fica no ponto
        const municipio = String(body.municipio || '').trim().slice(0, 80) || (buscarPonto(lng, lat, 0.02).dentro[0]?.r.municipio || '')
        const u = await store.insert('unidades', { nome, tipo, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, municipio, obs: String(body.obs || '').trim().slice(0, 300) })
        return json(response, 201, lugarDeUnidade(u))
      }
      if (method === 'DELETE' && id) { if (!await store.remove('unidades', id)) throw domainError('Unidade não encontrada.', 404); return json(response, 200, { ok: true }) }
    }
    if (rota === 'raio' && method === 'GET') {
      const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng')), km = Number(url.searchParams.get('km') || 30)
      if (!(lat >= -34.5 && lat <= -26.5 && lng >= -58.5 && lng <= -48.5)) throw domainError('Escolha um ponto dentro do Rio Grande do Sul.', 422)
      if (!(km >= 2 && km <= 100)) throw domainError('O raio vai de 2 a 100 km.', 422)
      const nome = String(url.searchParams.get('nome') || '').slice(0, 120)
      return json(response, 200, { ...await raioCaptacao(lng, lat, km), nome: nome ? nomeHumano(nome) || nome : '' })
    }
    if (rota === 'eudr' && method === 'GET') {
      const x = await dossieEudr(url.searchParams)
      if (url.searchParams.get('formato') !== 'geojson') return json(response, 200, x.resumo)
      response.writeHead(200, { 'Content-Type': 'application/geo+json; charset=utf-8', 'Content-Disposition': `attachment; filename="${x.nomeArq}"; filename*=UTF-8''${encodeURIComponent(x.nomeArq)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return response.end(x.arquivo)
    }
    // camadas por janela do mapa: glebas financiadas (crédito rural, BCB) e outorgas de água (ANA)
    if ((rota === 'glebas' || rota === 'outorgas') && method === 'GET') {
      const bb = String(url.searchParams.get('bbox') || '').split(',').map(Number)
      if (bb.length !== 4 || bb.some(v => !Number.isFinite(v))) throw domainError('Informe bbox=oeste,sul,leste,norte.')
      if (rota === 'outorgas') {
        if (!outorgas.length) throw domainError('Outorgas não geradas (scripts/geo-nomes.mjs --outorgas).', 503)
        if ((bb[2] - bb[0]) * (bb[3] - bb[1]) > 12) throw domainError('Aproxime o mapa para ver as outorgas.', 422)
        const itens = outorgasNaCaixa(bb).slice(0, 5000).map(outorgaObj)
        return json(response, 200, { total: itens.length, fonte: outorgasArq.fonte, itens })
      }
      const g = glebasBase(), c = creditoBase()
      if (!g || !c) throw domainError('Glebas do crédito rural não geradas (scripts/geo-sicor.mjs).', 503)
      if ((bb[2] - bb[0]) * (bb[3] - bb[1]) > 1.2) throw domainError('Aproxime o mapa para ver as glebas financiadas.', 422)
      const vistos = new Set(), feats = []
      for (let x = Math.floor(bb[0] / 0.05); x <= Math.floor(bb[2] / 0.05); x++) for (let y = Math.floor(bb[1] / 0.05); y <= Math.floor(bb[3] / 0.05); y++)
        for (const i of g.grade.get(`${x}|${y}`) || []) {
          if (vistos.has(i)) continue; vistos.add(i)
          const it = g.itens[i]; if (it.b[2] < bb[0] || it.b[0] > bb[2] || it.b[3] < bb[1] || it.b[1] > bb[3]) continue
          const op = c.porOp.get(it.k)
          const p = op ? { ...operacaoObj(op.o, c), car: op.car } : { operacao: it.k }
          feats.push(`{"type":"Feature","properties":${JSON.stringify(p)},"geometry":${it.g}}`)
          if (feats.length >= 4000) break
        }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=600' })
      return response.end(`{"type":"FeatureCollection","fonte":${JSON.stringify(c.fonte)},"features":[${feats.join(',')}]}`)
    }
    if (rota === 'armazens' && method === 'GET') {
      if (!armazensPontos) throw domainError('Camada de armazéns não gerada (scripts/geo-estrutura.mjs).', 503)
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=86400' })
      return response.end(armazensPontos)
    }
    // Brasil: as 27 UFs (/api/geo/brasil), os municípios de uma UF (/api/geo/brasil/MT) e o ranking (/api/geo/brasil/ranking?uf=&ordem=&limite=)
    if (rota === 'brasil' && method === 'GET') {
      const br = brasilDe(); if (!br) throw domainError('Dados municipais do Brasil não gerados (scripts/geo-brasil.mjs --pam).', 503)
      const b = carregar(), comBase = ufsComBase(b), cache = { 'Cache-Control': 'private, max-age=3600' }
      const cab = { fonte: br.fonte, data: br.data, referencia: br.referencia, ufsComBase: comBase }
      if (!id) return json(response, 200, { ...cab, ufs: resumoUFs(br, { ufsComBase: comBase }) }, cache)
      if (id === 'ranking') {
        const q = url.searchParams, uf = q.get('uf') || null
        if (uf && !ufPorSigla(uf)) throw domainError('UF inválida.')
        return json(response, 200, { ...cab, uf: uf ? ufPorSigla(uf).sigla : null, itens: rankingBrasil(br, { uf, ordem: q.get('ordem') || 'mediaT', limite: Number(q.get('limite') || 30), minimoT: Number(q.get('minimoT') || 0) }) }, cache)
      }
      const uf = ufPorSigla(id); if (!uf) throw domainError('UF inválida.', 404)
      return json(response, 200, { ...cab, uf: uf.sigla, nome: uf.nome, baseImoveis: comBase.includes(uf.sigla), itens: rankingBrasil(br, { uf: uf.sigla, limite: 6000 }) }, cache)
    }
    // ficha do município: a parte local responde na hora; as de fora (culturas, chuva, relevo) vêm em rotas próprias
    if (rota === 'municipio' && method === 'GET' && id) {
      const b = carregar(), cod = codigoDe(b, id)
      const parte = segments[4] || ''
      if (!b.cab.municipios[cod]) {
        // fora da base de imóveis: a ficha nacional (qualquer município do Brasil, pelo código IBGE ou nome com UF)
        const br = brasilDe(), x = br ? acharMunicipio(br, id) : null
        if (x?.ambiguo) throw domainError(`Há mais de um município com esse nome: ${x.opcoes.map(o => `${o.municipio} (${o.uf})`).join(', ')}. Informe a UF.`, 422)
        if (!x) throw domainError('Município não encontrado.', 404)
        const c = x.codigoIbge
        if (!parte) return json(response, 200, await fichaNacional(x))
        if (parte === 'culturas') return json(response, 200, await fontes.culturas(c), { 'Cache-Control': 'private, max-age=3600' })
        if (parte === 'embargos') return json(response, 200, await fontes.embargos(c), { 'Cache-Control': 'private, max-age=1800' })
        if (parte === 'credito') return json(response, 200, await creditoNacional(c), { 'Cache-Control': 'private, max-age=3600' })
        if (parte === 'chuva' || parte === 'relevo') {
          const g = await geometriaMunicipio(c).catch(() => null)
          if (!g) throw domainError('Limite do município indisponível agora.', 503)
          return json(response, 200, await fontes[parte](c, g), { 'Cache-Control': `private, max-age=${parte === 'relevo' ? 86400 : 1800}` })
        }
        throw domainError('Parte da ficha desconhecida.', 404)
      }
      if (!parte) {
        const f = fichaMunicipio(cod), g = await geometriaMunicipio(cod).catch(() => null)
        const vinc = new Set(); for (const l of await vinculos()) { const r = b.porId.get(l.imovelId); if (r?.mun === cod) vinc.add(r.id) }
        const areaMun = g ? Math.round(areaHa(g)) : null
        const pan = panorama().find(x => x.codigoIbge === cod)
        const pros = prospectos().porMun.get(cod) || []
        return json(response, 200, { ...f, uf: ufDoCodigo(cod)?.sigla || null, territorio: { ...f.territorio, areaMunicipioHa: areaMun, carSobreMunicipioPct: areaMun ? Math.round(f.territorio.areaCarHa / areaMun * 1000) / 10 : null }, imoveisVinculados: vinc.size,
          producaoAnoBomT: pan?.potencialAnoBomT || 0, producaoMediaT: pan?.potencialMediaT || 0, estrutura: estruturaDe(cod), fontesEstrutura: pre.estrutura?.fontes || null,
          empresas: empresas.resumoMunicipio(cod), produtoresBase: { total: pros.length, comPin: pros.filter(p => p.ponto).length, pessoas: pros.filter(p => p.tipo === 'pessoa').length, empresas: pros.filter(p => p.tipo === 'empresa').length, comArmazem: pros.filter(p => p.fontes.conab).length } })
      }
      if (parte === 'culturas') return json(response, 200, await fontes.culturas(cod), { 'Cache-Control': 'private, max-age=3600' })
      if (parte === 'embargos') return json(response, 200, await fontes.embargos(cod), { 'Cache-Control': 'private, max-age=1800' })
      if (parte === 'credito') return json(response, 200, await creditoNacional(cod), { 'Cache-Control': 'private, max-age=3600' })
      if (parte === 'relevo' && relevoMun(cod)) {
        const rv = relevoMun(cod), pct = idx => Math.round(idx.reduce((s, i) => s + rv.classes[i].pct, 0) * 10) / 10
        const classes = [['plano', 'Plano', 3, [0]], ['suave', 'Suave ondulado', 8, [1]], ['ondulado', 'Ondulado', 20, [2, 3]], ['forte', 'Forte ondulado', 45, [4]], ['montanhoso', 'Montanhoso ou escarpado', null, [5]]]
          .map(([classe, rotulo, ate, idx]) => ({ classe, rotulo, ate, pct: pct(idx) }))
        return json(response, 200, { completo: true, fonte: rv.fonte, altitude: { min: rv.altitudeMin, media: rv.altitudeMedia, max: rv.altitudeMax }, amplitudeM: rv.altitudeMax - rv.altitudeMin,
          declividade: { media: rv.declividadeMedia, classes, mecanizavelPct: rv.mecanizavelPct } }, { 'Cache-Control': 'private, max-age=86400' })
      }
      if (parte === 'chuva' || parte === 'relevo') {
        const g = await geometriaMunicipio(cod).catch(() => null)
        if (!g) throw domainError('Limite do município indisponível agora.', 503)
        return json(response, 200, await fontes[parte](cod, g), { 'Cache-Control': `private, max-age=${parte === 'relevo' ? 86400 : 1800}` })
      }
      throw domainError('Parte da ficha desconhecida.', 404)
    }
    if (rota === 'municipios' && method === 'GET') {
      const b = carregar(), pan = new Map(panorama().map(x => [x.codigoIbge, x]))
      const linhas = Object.entries(b.cab.municipios).map(([cod, nome]) => {
        const m = b.mercado[nome], doMun = pan.get(cod)
        return { codigoIbge: cod, municipio: nome, imoveisCar: doMun.car, parcelasSigef: doMun.sigef,
          lavouraVeraoHa: m?.verao || 0, graoTHaAnoBom: m ? Math.round(m.thaBom * 100) / 100 : 0, graoTHaMedia: m ? Math.round(m.thaMed * 100) / 100 : 0,
          producaoAnoBomT: m ? arred(m.potBom) : 0, producaoMediaT: m ? arred(m.potMed) : 0, mercado: m }
      })
      return json(response, 200, { itens: linhas }, { 'Cache-Control': 'private, max-age=3600' })
    }
    if (rota === 'imoveis' && method === 'GET' && !id) {
      const bbox = String(url.searchParams.get('bbox') || '').split(',').map(Number)
      if (bbox.length !== 4 || bbox.some(v => !Number.isFinite(v))) throw domainError('Informe bbox=oeste,sul,leste,norte.')
      if ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) > 1.2) throw domainError('Aproxime o mapa para ver os imóveis (janela muito grande).', 422)
      const { total, itens } = naJanela(bbox, Math.min(5000, Number(url.searchParams.get('limite') || 3000)))
      const vinc = await mapaVinculos()
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      return response.end(`{"type":"FeatureCollection","total":${total},"features":[${itens.map(r => feature(r, vinc)).join(',')}]}`)
    }
    if (rota === 'imoveis' && method === 'GET' && id && segments[4] === 'detalhe') {
      const d = await detalheImovel(id); if (!d) throw domainError('Imóvel não encontrado.', 404)
      return json(response, 200, d)
    }
    // produtores da base: a camada de prospecção (pins por município, com filtros)
    if (rota === 'produtores-base' && method === 'GET' && !id) {
      const b = carregar(), f = lerFiltrosProspecto(b, url.searchParams)
      if (!f.municipios.length && !f.bbox && !f.nome) throw domainError('Escolha um município ou aproxime o mapa.', 422)
      const ctx = await clientes(), lista = filtrarProspectos(prospectos().lista, f, { clienteDe: ctx.clienteDe })
      const limite = Math.min(6000, Number(url.searchParams.get('limite') || 3000))
      return json(response, 200, { total: lista.length, comPin: lista.filter(x => x.p.ponto).length, clientes: lista.filter(x => x.cliente).length,
        fontes: { sigef: 'INCRA, SIGEF (nome da parcela)', conab: armazensPF?.fonte || null, cnpj: empresas.info()?.fonte || null }, itens: lista.slice(0, limite).map(x => resumoProspecto(x.p, x.cliente)) })
    }
    if (rota === 'produtores-base' && method === 'GET' && id) {
      const b = carregar(), p = prospectos().porId.get(id); if (!p) throw domainError('Produtor da base não encontrado.', 404)
      const ctx = await clientes()
      const credito = creditoDasAreas(p.areas)
      return json(response, 200, { ...resumoProspecto(p, ctx.clienteDe(p)), imoveis: p.areas.slice(0, 80).map(a => resumo(b.porId.get(a), ctx.vinc)), armazens: p.armazens, outorgas: p.outorgas, credito, empresasDetalhe: p.empresas.map(e => empresas.porCnpj(e.cnpj)).filter(Boolean) })
    }
    if (rota === 'empresas' && method === 'GET') {
      const b = carregar()
      if (id) { const e = empresas.porCnpj(id); if (!e) throw domainError('Empresa não encontrada na base do agro.', 404); return json(response, 200, e) }
      const muns = String(url.searchParams.get('municipio') || '').split(',').map(s => s.trim()).filter(Boolean).map(m => codigoDe(b, m))
      const r = empresas.buscar({ q: String(url.searchParams.get('q') || '').slice(0, 80), municipios: muns, grupos: String(url.searchParams.get('grupo') || '').split(',').filter(Boolean), capitalMin: Number(url.searchParams.get('capitalMin') || 0), limite: Number(url.searchParams.get('limite') || 30) })
      if (!r) throw domainError('Base de empresas não gerada (scripts/geo-nomes.mjs --empresas).', 503)
      return json(response, 200, { ...r, fonte: empresas.info()?.fonte })
    }
    // pesquisa com IA: GET diz se está ligada; POST responde em eventos (passos e resposta final)
    if (rota === 'ia' && method === 'GET') return json(response, 200, motorDaVal() === 'claude' ? { ...ia.status(), motor: 'claude', agentes: valLocal.agentes } : valLocal.status())
    if (rota === 'ia' && method === 'POST') {
      const body = await readBody(request)
      if (motorDaVal() === 'claude') return ia.responder(request, response, body)
      carregar()
      return valLocal.responder(request, response, body)
    }
    if (rota === 'imoveis' && method === 'GET' && id) {
      const b = carregar(), r = b.porId.get(id); if (!r) throw domainError('Imóvel não encontrado.', 404)
      const vinc = await mapaVinculos()
      const rel = [r.lk, ...(r.parcelas || [])].filter(x => x && b.porId.has(x)).map(x => b.porId.get(x))
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      return response.end(`{"type":"FeatureCollection","features":[${[r, ...rel].map(x => feature(x, vinc)).join(',')}]}`)
    }
    if ((rota === 'matricula' || rota === 'nome') && method === 'GET') {
      const municipio = String(url.searchParams.get('municipio') || '')
      const res = rota === 'matricula' ? buscarMatricula(url.searchParams.get('numero') || '', municipio)
        : await buscarTudo(String(url.searchParams.get('q') || '').slice(0, 120), municipio, { minimo: Number(url.searchParams.get('minimo') || 0.66), estrito: url.searchParams.get('estrito') === '1' })
      const vinc = await mapaVinculos()
      const comGeo = url.searchParams.get('geometria') === '1'
      const itens = res.itens.map(x => (x.r ? { ...resumo(x.r, vinc), pontuacao: x.s, confianca: confianca(x.s), relacao: x.relacao, noMunicipio: x.noMunicipio, motivos: x.motivos || [] } : resumo(x, vinc)))
      const soma = itens.reduce((s, i) => ({ areaHa: s.areaHa + (i.areaHa || 0), lavouraHa: s.lavouraHa + i.lavouraHa, anoBom: s.anoBom + i.potencialT.anoBom }), { areaHa: 0, lavouraHa: 0, anoBom: 0 })
      const corpo = { busca: rota === 'matricula' ? { numeros: res.numeros, municipio } : { palavras: res.tokens, municipio, sobrenomeCortado: res.sobrenomeCortado || 0 }, total: itens.length, ...(res.pontos ? { pontos: res.pontos } : {}), soma: { areaHa: Math.round(soma.areaHa), lavouraHa: Math.round(soma.lavouraHa), potencialAnoBomT: arred(soma.anoBom) }, itens }
      if (!comGeo) return json(response, 200, corpo)
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      const feats = itens.slice(0, 300).map(i => `{"type":"Feature","id":${JSON.stringify(i.id)},"properties":${JSON.stringify(i)},"geometry":${base.geom.get(i.id)}}`)
      return response.end(`${JSON.stringify(corpo).slice(0, -1)},"geojson":{"type":"FeatureCollection","features":[${feats.join(',')}]}}`)
    }
    // item de sugestão: resumo do imóvel + por que apareceu
    const item = (x, vinc, motivo) => x && ({ ...resumo(x.r, vinc), relacao: x.relacao || null, pontuacao: x.s ?? null, noMunicipio: x.noMunicipio ?? null, km: x.km == null ? null : Math.round(x.km * 100) / 100, motivo: motivo || x.motivo || null })
    if (rota === 'ponto' && method === 'GET') {
      const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng')), raio = Math.min(5, Math.max(0.1, Number(url.searchParams.get('raio') || 1.5)))
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw domainError('Informe lat e lng.')
      const p = buscarPonto(lng, lat, raio), vinc = await mapaVinculos()
      return json(response, 200, { dentro: p.dentro.map(x => item(x, vinc, 'ponto')), perto: p.perto.map(x => item(x, vinc, 'perto')) })
    }
    if (rota === 'sugestoes' && method === 'GET') {
      carregar()
      const producerId = String(url.searchParams.get('producerId') || '')
      const [links, vinc] = [await vinculos(), await mapaVinculos()]
      const doProdutor = id => new Set(links.filter(l => l.producerId === id).flatMap(l => [l.imovelId, ...(base.porId.get(l.imovelId)?.parcelas || [])]))
      if (producerId) {
        const p = await store.get('producers', producerId); if (!p) throw domainError('Produtor não encontrado.', 404)
        const s = await sugestoes(p, doProdutor(producerId))
        return json(response, 200, { producerId, temPonto: s.temPonto, melhor: item(s.melhor, vinc), nome: s.nome.map(x => item(x, vinc, 'nome')), dentro: s.dentro.map(x => item(x, vinc, 'ponto')), perto: s.perto.map(x => item(x, vinc, 'perto')) })
      }
      // todos os produtores: a melhor pista de cada um, para completar o cadastro
      const produtores = (await store.all('producers')).slice(0, 1000), itens = []
      for (const p of produtores) {
        const ja = doProdutor(p.id), s = await sugestoes(p, ja)
        itens.push({ producerId: p.id, name: p.name, municipality: p.municipality, areaHa: p.areaHa ?? null, areasVinculadas: links.filter(l => l.producerId === p.id).length,
          temPonto: s.temPonto, melhor: item(s.melhor, vinc), nNome: s.nome.length, nNomeForte: s.nome.filter(x => x.relacao === 'nome' || x.relacao === 'parecido').length, nNoPonto: s.dentro.length })
      }
      return json(response, 200, { itens })
    }
    // --- relatórios ---------------------------------------------------------------------------
    if (rota === 'relatorio' && id === 'produtor' && method === 'GET') {
      const producerId = String(url.searchParams.get('producerId') || '')
      const p = await store.get('producers', producerId); if (!p) throw domainError('Produtor não encontrado.', 404)
      const b = carregar()
      const [pot, interacoes, intencoes, documentos] = await Promise.all([
        potencialProdutor(producerId), store.all('interactions'), store.all('intents'), store.files ? store.files.list(producerId) : []
      ])
      const cod = codigoDe(b, p.municipality), nomeMun = b.cab.municipios[cod] || p.municipality || ''
      const porData = (x, y) => String(y.occurredAt || y.createdAt || '').localeCompare(String(x.occurredAt || x.createdAt || ''))
      return json(response, 200, {
        geradoEm: new Date().toISOString(), base: { regiao: b.cab.regiao, geradoEm: b.cab.geradoEm, fontes: b.cab.fontes, camadas: b.cab.camadas || null },
        produtor: p, ...pot,
        municipio: { nome: nomeMun, codigoIbge: cod && cod !== '__nenhum__' ? cod : '', mercado: b.mercado[nomeMun] || null, moduloFiscalHa: b.moduloHa[cod] || null },
        interacoes: interacoes.filter(x => x.producerId === producerId).sort(porData),
        intencoes: intencoes.filter(x => x.producerId === producerId).sort(porData),
        documentos
      })
    }
    if (rota === 'relatorio' && id === 'municipio' && method === 'GET') {
      const b = carregar(), cod = codigoDe(b, String(url.searchParams.get('municipio') || ''))
      const nome = b.cab.municipios[cod]; if (!nome) throw domainError('Município fora da base de imóveis.', 404)
      const [links, vinc, produtores] = [await vinculos(), await mapaVinculos(), await store.all('producers')]
      const doMun = b.imoveis.filter(r => r.mun === cod), contam = doMun.filter(r => !r.dup)
      const vinculados = new Set(contaveis(links.map(l => l.imovelId)).filter(x => b.porId.get(x).mun === cod))
      const soma = (lista, f) => lista.reduce((s, r) => s + (f(r) || 0), 0)
      const lavouraHa = soma(contam, r => r.lav), potBom = soma(contam, r => r.pot.bom), potMed = soma(contam, r => r.pot.med)
      const lavVinc = soma([...vinculados].map(x => b.porId.get(x)), r => r.lav), potVinc = soma([...vinculados].map(x => b.porId.get(x)), r => r.pot.bom), potVincMed = soma([...vinculados].map(x => b.porId.get(x)), r => r.pot.med)
      // porte dos imóveis do CAR (Lei 8.629/93)
      const portes = {}
      for (const r of doMun) if (r.f === 'CAR' && !r.gem) { const c = porte(modulosDe(r))?.classe || 'sem'; portes[c] ||= { imoveis: 0, areaHa: 0, lavouraHa: 0 }; portes[c].imoveis++; portes[c].areaHa += r.a || 0; portes[c].lavouraHa += r.lav || 0 }
      for (const v of Object.values(portes)) { v.areaHa = Math.round(v.areaHa); v.lavouraHa = Math.round(v.lavouraHa) }
      // maiores imóveis sem produtor do VAL: onde está o potencial ainda não atendido
      const oportunidades = contam.filter(r => r.f === 'CAR' && !vinc.has(r.id)).sort((x, y) => y.lav - x.lav).slice(0, 25).map(r => resumo(r, vinc))
      const comAlerta = contam.filter(r => r.risco && r.risco.nivel !== 'ok')
      const alertas = comAlerta.sort((x, y) => NIVEIS[y.risco.nivel] - NIVEIS[x.risco.nivel] || y.a - x.a).slice(0, 40).map(r => resumo(r, vinc))
      const idsProdutoresComArea = new Set(links.filter(l => vinculados.has(l.imovelId) || b.porId.get(l.imovelId)?.mun === cod).map(l => l.producerId))
      const carteira = produtores.filter(p => slugNome(p.municipality) === slugNome(nome) || idsProdutoresComArea.has(p.id))
        .map(p => ({ id: p.id, nome: p.name, municipio: p.municipality, relacionamento: p.relationship || '', consultor: p.consultant || '', areaHa: p.areaHa ?? null, volume: p.estimatedVolumeT ?? null, unidade: p.volumeUnit || 't', comArea: idsProdutoresComArea.has(p.id) }))
        .sort((x, y) => (y.areaHa || 0) - (x.areaHa || 0))
      return json(response, 200, {
        geradoEm: new Date().toISOString(), base: { regiao: b.cab.regiao, geradoEm: b.cab.geradoEm, fontes: b.cab.fontes, camadas: b.cab.camadas || null },
        municipio: { nome, codigoIbge: cod, mercado: b.mercado[nome] || null, moduloFiscalHa: b.moduloHa[cod] || null },
        imoveis: { car: doMun.filter(r => r.f === 'CAR' && !r.gem).length, carRepetidos: doMun.filter(r => r.gem).length, sigef: doMun.filter(r => r.f === 'SIGEF').length, carComNome: doMun.filter(r => r.f === 'CAR' && !r.gem && r.nome).length,
          areaCarHa: Math.round(soma(doMun.filter(r => r.f === 'CAR' && !r.gem), r => r.a)), lavouraHa: Math.round(lavouraHa), potencialAnoBomT: arred(potBom), potencialMediaT: arred(potMed) },
        cobertura: { imoveisVinculados: vinculados.size, lavouraHa: Math.round(lavVinc), potencialAnoBomT: arred(potVinc), potencialMediaT: arred(potVincMed), percentual: potMed > 0 ? Math.round(potVincMed / potMed * 1000) / 10 : 0 },
        portes, carteira, oportunidades,
        socioambiental: { critico: comAlerta.filter(r => r.risco.nivel === 'critico').length, atencao: comAlerta.filter(r => r.risco.nivel === 'atencao').length, imoveis: alertas }
      })
    }

    // --- documentos do produtor (matrícula, KML, laudos) ---------------------------------------
    if (rota === 'documentos') {
      if (!store.files) throw domainError('Armazenamento de documentos indisponível.', 501)
      if (method === 'GET' && !id) {
        const producerId = String(url.searchParams.get('producerId') || ''); if (!producerId) throw domainError('Informe o produtor.')
        return json(response, 200, { itens: await store.files.list(producerId) })
      }
      if (method === 'POST' && !id) {
        const producerId = String(url.searchParams.get('producerId') || '')
        if (!producerId || !await store.get('producers', producerId)) throw domainError('Produtor não encontrado.', 404)
        const nome = nomeArquivo(url.searchParams.get('nome')), ext = (nome.match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase() || ''
        if (!TIPOS_DOC[ext]) throw domainError(`Tipo de arquivo não aceito (.${ext || '?'}). Aceitos: ${Object.keys(TIPOS_DOC).join(', ')}.`, 415)
        const conteudo = await lerBinario(request, MAX_DOC)
        if (!conteudo.length) throw domainError('Arquivo vazio.')
        const categoria = CATEGORIAS_DOC.includes(url.searchParams.get('categoria')) ? url.searchParams.get('categoria') : 'outro'
        const descricao = String(url.searchParams.get('descricao') || '').slice(0, 200)
        return json(response, 201, await store.files.put({ producerId, nome, ext, mime: TIPOS_DOC[ext], categoria, descricao }, conteudo))
      }
      if (method === 'GET' && id) {
        const d = await store.files.get(id); if (!d) throw domainError('Documento não encontrado.', 404)
        // sempre download (nunca abre no próprio site), com o tipo da lista fechada
        response.writeHead(200, { 'Content-Type': TIPOS_DOC[d.ext] || 'application/octet-stream', 'Content-Length': d.content.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.nome)}`,
          'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store' })
        return response.end(d.content)
      }
      if (method === 'DELETE' && id) {
        if (!await store.files.remove(id)) throw domainError('Documento não encontrado.', 404)
        return json(response, 200, { removed: true })
      }
    }
    // --- divisão do CAR por matrícula: estado, proposta, cortes, salvar, apagar e memoriais -------
    // :id = o CAR ou uma parcela SIGEF dentro dele
    if (rota === 'divisao' && id) {
      const parte = segments[4] || ''
      if (method === 'GET' && !parte) return json(response, 200, await divisoes.estado(id))
      if (method === 'POST' && parte === 'propor') return json(response, 200, await divisoes.propor(id, await readBody(request)))
      if (method === 'POST' && parte === 'cortes') return json(response, 200, await divisoes.cortes(id, await readBody(request)))
      if (method === 'PUT' && !parte) return json(response, 200, await divisoes.salvar(id, await readBody(request)))
      if (method === 'DELETE' && !parte) return json(response, 200, await divisoes.apagar(id))
      // ?formato=html|zip|txt&estilo=simples|tecnico&saida=norte|sul|leste|oeste
      if (method === 'GET' && parte === 'memorial') return divisoes.enviarMemorial(response, id, url.searchParams)
    }
    // --- leitura de matrícula com IA: envia, acompanha e abre o laudo ----------------------------
    // divisao: true (gaveta Matrículas do CAR) lê também o perímetro da certidão, em paralelo
    if (rota === 'matriculas') {
      if (method === 'GET' && id === 'status') return json(response, 200, leitor.status())
      if (method === 'POST' && !id) {
        const b = carregar()
        let corpo
        try { corpo = JSON.parse((await lerBinario(request, Math.ceil(MAX_MATRICULA * 1.4) + 65536)).toString('utf8') || '{}') } catch (e) { if (e.statusCode) throw domainError(`Arquivos grandes demais: até ${MAX_MATRICULA / 1048576} MB somados.`, 413); throw domainError('Pedido inválido.') }
        let producerId = String(corpo.producerId || ''), imovelId = String(corpo.imovelId || '')
        if (imovelId && !b.porId.has(imovelId)) throw domainError('Imóvel não encontrado.', 404)
        let arquivos = []
        if (corpo.documentoId) {
          if (!store.files) throw domainError('Armazenamento de documentos indisponível.', 501)
          const d = await store.files.get(String(corpo.documentoId)); if (!d) throw domainError('Documento não encontrado.', 404)
          arquivos = [{ nome: d.nome, ext: d.ext, dados: d.content }]; producerId ||= d.producerId || ''
        } else {
          arquivos = (Array.isArray(corpo.arquivos) ? corpo.arquivos : []).slice(0, MAX_ARQUIVOS + 1).map(a => { const nome = nomeArquivo(a?.nome); return { nome, ext: (nome.match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase() || '', dados: Buffer.from(String(a?.dados || ''), 'base64') } })
        }
        if (!arquivos.length) throw domainError('Envie o PDF ou as fotos da matrícula.')
        if (arquivos.length > MAX_ARQUIVOS) throw domainError(`Até ${MAX_ARQUIVOS} arquivos por leitura.`)
        const ruim = arquivos.find(a => !TIPOS_ARQ_MATRICULA[a.ext]); if (ruim) throw domainError(`Tipo não aceito (${ruim.nome}). Use PDF, JPG, PNG ou WEBP.`, 415)
        if (arquivos.some(a => !a.dados.length)) throw domainError('Arquivo vazio.')
        if (arquivos.reduce((s, a) => s + a.dados.length, 0) > MAX_MATRICULA) throw domainError(`Arquivos grandes demais: até ${MAX_MATRICULA / 1048576} MB somados.`, 413)
        if (producerId && !await store.get('producers', producerId)) throw domainError('Produtor não encontrado.', 404)
        const st = leitor.status()
        if (!st.disponivel) throw domainError(st.motivo, 503)
        if (st.usadasHoje >= st.limiteDia) throw domainError(`Limite de ${st.limiteDia} leituras por dia atingido. Amanhã libera de novo.`, 429)
        // o arquivo enviado fica nos documentos do produtor (categoria matrícula), quando a leitura é de um produtor
        const documentoIds = corpo.documentoId ? [String(corpo.documentoId)] : []
        if (producerId && !corpo.documentoId && corpo.salvar !== false && store.files) for (const a of arquivos) if (a.dados.length <= MAX_DOC) documentoIds.push((await store.files.put({ producerId, nome: a.nome, ext: a.ext, mime: TIPOS_DOC[a.ext], categoria: 'matricula', descricao: 'Matrícula lida pelo Geomap' }, a.dados)).id)
        const reg = await store.insert('matriculas', { status: 'lendo', producerId, imovelId, arquivos: arquivos.map(a => ({ nome: a.nome, ext: a.ext, tamanho: a.dados.length })), documentoIds, ...(corpo.divisao === true ? { divisao: true } : {}) })
        lerMatriculaEmSegundoPlano(reg, arquivos)
        return json(response, 202, { id: reg.id, status: 'lendo' })
      }
      if (method === 'GET' && !id) {
        const producerId = String(url.searchParams.get('producerId') || ''), imovelId = String(url.searchParams.get('imovelId') || '')
        const todas = (await store.all('matriculas')).filter(m => (!producerId || m.producerId === producerId) && (!imovelId || m.imovelId === imovelId || m.imoveis?.some(x => x.id === imovelId)))
        return json(response, 200, { itens: todas.sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt))).slice(0, 100).map(resumoLeitura), status: leitor.status() })
      }
      if (method === 'GET' && id) {
        let m = await store.get('matriculas', id); if (!m) throw domainError('Leitura não encontrada.', 404)
        // leitura que ficou presa (o servidor reiniciou no meio)
        if (m.status === 'lendo' && !leituras.has(m.id) && Date.now() - Date.parse(m.createdAt) > 20 * 60000) m = await store.update('matriculas', m.id, { ...semMeta(m), status: 'erro', erro: 'A leitura foi interrompida. Envie de novo.' })
        // a ficha pronta para o cadastro (Bem Imóvel e Ônus do Imóvel) sai sempre da leitura guardada: vale para as antigas
        // e a garantia (valor da terra, ônus que pesam, margem), com o VTN e o uso do solo de agora
        return json(response, 200, m.laudo ? { ...m, cadastro: fichaCadastro(m.laudo), garantia: garantiaDaLeitura(m, { ltv: url.searchParams.get('ltv') || LTV_PADRAO }) } : m)
      }
      if (method === 'DELETE' && id) {
        if (!await store.remove('matriculas', id)) throw domainError('Leitura não encontrada.', 404)
        return json(response, 200, { removed: true })
      }
    }
    if (rota === 'vinculos') {
      if (method === 'GET' && !id) {
        const producerId = String(url.searchParams.get('producerId') || '')
        if (producerId) return json(response, 200, await potencialProdutor(producerId))
        carregar()
        return json(response, 200, { itens: await vinculos() })
      }
      if (method === 'POST' && !id) {
        const b = carregar(), body = await readBody(request)
        const producerId = String(body.producerId || '')
        if (!producerId || !await store.get('producers', producerId)) throw domainError('Produtor não encontrado.', 404)
        const pedidos = (Array.isArray(body.imovelIds) ? body.imovelIds : [body.imovelId]).map(String).filter(Boolean)
        if (!pedidos.length) throw domainError('Informe os imóveis.')
        if (pedidos.length > 500) throw domainError('Vincule no máximo 500 imóveis por vez.')
        const atuais = (await vinculos()).filter(l => l.producerId === producerId)
        const jaTem = new Set(atuais.map(l => l.imovelId)), criados = []
        for (const imovelId of pedidos) {
          const r = b.porId.get(imovelId); if (!r) throw domainError(`Imóvel não encontrado: ${imovelId}`, 404)
          if (jaTem.has(imovelId)) continue
          criados.push(await store.insert('geo_links', { producerId, imovelId, fonte: r.f, municipio: r.municipio, codigoIbge: r.mun, nome: r.nome || '', matricula: r.mat || '', areaHa: r.a, origem: String(body.origem || 'tela').slice(0, 40), busca: String(body.busca || '').slice(0, 160) }))
          jaTem.add(imovelId)
        }
        return json(response, 201, { criados: criados.length, ...(await potencialProdutor(producerId)) })
      }
      if (method === 'DELETE' && id) {
        if (!await store.remove('geo_links', id)) throw domainError('Vínculo não encontrado.', 404)
        return json(response, 200, { removed: true })
      }
    }
    throw domainError('Rota não encontrada.', 404)
  }

  return { handle, encerrar: () => { encerrado = true }, atualizarEmbargos, embargosAoVivo: () => embargosVivo, aguardarMatricula: idm => leituras.get(idm) || Promise.resolve(), carregar, carregarAsync, buscarMatricula, buscarNome, buscarTudo, buscarPonto, sugestoes, naJanela, potencialProdutor, prospectos, detalheImovel, ia,
    consultas: { filtrarImoveis, buscarNomeGeral, fichaCompleta, rankingMunicipios, rankingBrasil: rankingBrasilIA, buscarEmpresas: buscarEmpresasIA, produtoresBase: produtoresBaseIA, produtoresVal: produtoresValIA, imovel: imovelIA, raio: raioIA, produtoresRaio: produtoresRaioIA, lugares: lugaresIA, referencias } }
}
