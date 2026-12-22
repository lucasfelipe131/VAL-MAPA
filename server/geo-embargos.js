// VAL Geomap — embargos do IBAMA ao vivo. A camada pública do PAMGIA traz só os embargos ATIVOS (o desembargado sai) e
// é atualizada todo dia; o RS tem perto de mil polígonos, que vêm numa consulta de ~2 s. O servidor baixa a camada
// depois de carregar a base e a cada 12 h, cruza com os imóveis e atualiza a triagem: embargo novo entra, embargo que
// saiu da lista ativa vira "fora da lista do IBAMA" (atenção), e os do ICMBio ficam como vieram na base.
// Nunca pede nome nem CPF/CNPJ do embargado: só número, data, área, bioma e tipo.
import { indexarCamadas, cruzarImovelAosPoucos, caixa, caixasDasPartes } from './geo-socioambiental.js'

export const PAMGIA_EMBARGOS = 'https://pamgia.ibama.gov.br/server/rest/services/01_Publicacoes_Bases/adm_embargos_ibama_a/FeatureServer/0/query'
export const CAMPOS_EMBARGO = ['num_tad', 'serie_tad', 'dat_embargo', 'qtd_area_embargada', 'des_tipo_bioma', 'tipo_area', 'dat_ult_alteracao', 'cod_municipio', 'num_latitude_tad', 'num_longitude_tad']
const POR_PAGINA = 2000
const dia = ms => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : '')
export const chaveTad = s => String(s || '').split('-')[0].trim().toUpperCase()

// geometria da camada (rings do ArcGIS, já em WGS 84) → GeoJSON Polygon/MultiPolygon. Anel horário = externo; anti-horário
// = furo do externo anterior (regra do ArcGIS).
function paraGeoJson(g) {
  const rings = g?.rings || []
  const area = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s }
  const polis = []
  for (const r of rings) {
    if (r.length < 4) continue
    if (area(r) < 0 || !polis.length) polis.push([r])   // horário no ArcGIS: área com sinal negativa nesta fórmula
    else polis[polis.length - 1].push(r)
  }
  if (!polis.length) return null
  return polis.length === 1 ? { type: 'Polygon', coordinates: polis[0] } : { type: 'MultiPolygon', coordinates: polis }
}

// Douglas-Peucker em graus: tira vértices a menos de `tol` da reta (3e-5° ≈ 3 m, bem abaixo da amostra de ~50 m da
// sobreposição). Só para anéis muito detalhados: um
// embargo do RS tem 17 mil vértices e deixava a conta de sobreposição lenta, sem mudar a área de forma visível.
export function simplificarAnel(anel, tol = 3e-5) {
  if (anel.length <= 500) return anel
  const manter = new Uint8Array(anel.length); manter[0] = manter[anel.length - 1] = 1
  const pilha = [[0, anel.length - 1]]
  while (pilha.length) {
    const [i, j] = pilha.pop(), [x1, y1] = anel[i], [x2, y2] = anel[j], dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy)
    let max = 0, k = -1
    for (let m = i + 1; m < j; m++) {
      const [x, y] = anel[m], d = L ? Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / L : Math.hypot(x - x1, y - y1)
      if (d > max) { max = d; k = m }
    }
    if (max > tol && k > 0) { manter[k] = 1; pilha.push([i, k], [k, j]) }
  }
  const out = anel.filter((_, i) => manter[i])
  return out.length >= 4 ? out : anel
}
const simplificar = g => (g.type === 'Polygon' ? { ...g, coordinates: g.coordinates.map(r => simplificarAnel(r)) } : { ...g, coordinates: g.coordinates.map(p => p.map(r => simplificarAnel(r))) })

// baixa os embargos ativos de uma UF, em páginas, sem dados pessoais
export async function baixarEmbargos(fetchImpl, { uf = 'RS', url = PAMGIA_EMBARGOS, timeoutMs = 60000 } = {}) {
  const itens = []
  let semLocal = 0
  for (let offset = 0, pagina = 0; pagina < 20; pagina++, offset += POR_PAGINA) {
    const corpo = new URLSearchParams({ where: `uf='${uf}'`, outFields: CAMPOS_EMBARGO.join(','), returnGeometry: 'true', outSR: '4326', geometryPrecision: '6', orderByFields: 'objectid', resultRecordCount: String(POR_PAGINA), resultOffset: String(offset), f: 'json' })
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: corpo.toString(), signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`IBAMA HTTP ${res.status}`)
    const j = await res.json()
    if (j.error) throw new Error(`IBAMA: ${j.error.message || 'erro na consulta'}`)
    for (const f of j.features || []) {
      const a = f.attributes || {}, g0 = paraGeoJson(f.geometry), g = g0 && simplificar(g0)
      if (!a.num_tad) continue
      // sem polígono: vale o ponto do termo de embargo, quando tem (os antigos, de antes de 2018, às vezes nem isso)
      const p = !g && Number.isFinite(a.num_longitude_tad) && Number.isFinite(a.num_latitude_tad) ? [a.num_longitude_tad, a.num_latitude_tad] : null
      if (!g && !p) { semLocal++; continue }
      itens.push({ numero: String(a.num_tad).trim(), serie: String(a.serie_tad || '').trim(), data: dia(a.dat_embargo), haTad: Number(a.qtd_area_embargada) || 0, bioma: a.des_tipo_bioma || '', tipo: a.tipo_area || '', atualizado: dia(a.dat_ult_alteracao), mun: String(a.cod_municipio || ''), ...(g ? { g } : { p }) })
    }
    if (!j.exceededTransferLimit && (j.features || []).length < POR_PAGINA) break
  }
  itens.semLocal = semLocal   // ativos sem polígono nem ponto: não dá para saber que imóvel atingem
  return itens
}

// cruza os embargos com os imóveis da base (pela grade do motor): Map imóvelId → [[IBAMA, número, data, ha, situação, '']].
// Só abre a geometria de quem tem a caixa encostando na caixa de alguma área embargada; `pausa` (async) deixa o servidor respirar.
// `parar` (estado que saiu da memória): larga a conta no meio e devolve null.
const encosta = (a, b) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3])
export async function cruzarEmbargos(embargos, { geom, grade, celula }, { pausa = null, parar = () => false } = {}) {
  const idx = indexarCamadas({ em: embargos.map(e => ({ o: 'IBAMA', n: e.serie ? `${e.numero}-${e.serie}` : e.numero, d: e.data, st: 'ativo', des: '', ...(e.g ? { g: e.g } : { p: e.p, ha: e.haTad }) })) }, celula)
  const candidatos = new Set()
  for (const e of embargos) for (const b of e.g ? caixasDasPartes(e.g) : [[e.p[0], e.p[1], e.p[0], e.p[1]]]) {
    for (let i = Math.floor(b[0] / celula); i <= Math.floor(b[2] / celula); i++)
      for (let j = Math.floor(b[1] / celula); j <= Math.floor(b[3] / celula); j++)
        for (const r of grade.get(`${i}|${j}`) || []) if (r.b && encosta(r.b, b)) candidatos.add(r)
  }
  const porImovel = new Map()
  // pausa por tempo (a cada ~30 ms de conta), também no meio de uma fazenda: no Pará há fazenda com mais de mil embargos
  // em cima, e o servidor precisa seguir respondendo as outras requisições
  let ultimo = Date.now(), maiorTrecho = 0
  const cansou = () => { const ms = Date.now() - ultimo; maiorTrecho = Math.max(maiorTrecho, ms); return pausa && ms > 30 }
  for (const r of candidatos) {
    if (cansou()) { await pausa(); ultimo = Date.now() }
    if (parar()) return null
    let g; try { g = simplificar(JSON.parse(String(geom.get(r.id)))) } catch { continue }   // CAR com dezenas de milhares de vértices também
    const conta = cruzarImovelAosPoucos(g, idx, caixa(g))
    let passo
    while (!(passo = conta.next()).done) {
      if (cansou()) { await pausa(); ultimo = Date.now() }
      if (parar()) return null
    }
    if (passo.value?.em?.length) porImovel.set(r.id, passo.value.em)
  }
  return { porImovel, candidatos: candidatos.size, maiorTrechoMs: maiorTrecho }
}

// quantos embargos ativos não vieram na base e estão sobre algum imóvel. Uma passada só: o Pará tem 18 mil embargos, e
// procurar cada um em todos os imóveis parava o servidor por perto de um minuto.
export function embargosNovos(ativos, tadsBase, porImovel) {
  const sobreImovel = new Set()
  for (const em of porImovel.values()) for (const e of em) sobreImovel.add(chaveTad(e[1]))
  let n = 0
  for (const k of ativos) if (!tadsBase.has(k) && sobreImovel.has(k)) n++
  return n
}

// junta o que a base trouxe com a consulta de hoje. emBase: a lista original do build (IBAMA e ICMBio).
//   IBAMA da base que está na lista ativa → sai (vale o de hoje, com a área recalculada)
//   IBAMA da base fora da lista ativa → fica como "fora da lista do IBAMA em dd/mm" (desembargo provável)
//   ICMBio da base → fica igual
export function juntarEmbargos(emBase, emHoje, { ativos, data }) {
  const hoje = emHoje || [], base = emBase || []
  const ativosAqui = new Set(hoje.map(e => chaveTad(e[1])))
  const dataBr = data ? data.split('-').reverse().join('/') : ''
  const out = []
  for (const e of base) {
    if (e[0] !== 'IBAMA') { out.push(e); continue }
    const k = chaveTad(e[1])
    if (ativosAqui.has(k)) continue
    if (ativos.has(k)) { out.push(e); continue }   // ativo hoje, mas o polígono de hoje não pega mais o imóvel: mantém o da base
    const jaDesembargado = /^(s|sim|desembargad)/i.test(String(e[5] || '').trim())
    out.push([e[0], e[1], e[2], e[3], jaDesembargado ? e[4] : `fora da lista ativa do IBAMA em ${dataBr}`, jaDesembargado ? e[5] : 'Sim'])
  }
  for (const e of hoje) out.push([e[0], e[1], e[2], e[3], `ativo na lista do IBAMA de ${dataBr}`, ''])
  return out
}
