// VAL Geomap — dossiê EUDR (Regulamento (UE) 2023/1115, contra o desmatamento). Para cada área de produção:
//   - o polígono no formato do sistema de informação da EUDR (TRACES): WGS 84, 6 casas decimais, sem buracos, sem bordas
//     que se cruzam;
//   - um parecer com o que as bases públicas mostram sobre os dois requisitos do art. 3º: (a) livre de desmatamento depois
//     de 31/12/2020 e (b) produzido conforme a legislação do país de produção.
// É triagem com dados públicos, não certificação: a diligência devida continua sendo do operador. Funções puras; quem
// junta os dados de cada área é o motor (geo-inteligencia.js).

import { repararPoligono } from './geo-qualidade.js'

export const EUDR = {
  regulamento: 'Regulamento (UE) 2023/1115 (EUDR), com as alterações do Regulamento (UE) 2025/2650',
  corte: '2020-12-31',
  aplicacao: { grandesEMedias: '2026-12-30', microEPequenas: '2027-06-30' },
  riscoPais: { pais: 'Brasil', nivel: 'padrão', fonte: 'Regulamento de Execução (UE) 2025/1093; a Comissão previa revisar a lista em 2026, confira a versão vigente' },
  arquivo: 'GeoJSON do sistema de informação da EUDR (TRACES): WGS 84, coordenadas com 6 casas decimais, polígonos sem buracos; até 25 MB por declaração',
  limiteBytes: 25 * 1024 * 1024
}
export const NIVEIS_EUDR = { bloqueio: 2, conferir: 1, ok: 0 }
const pior = lista => lista.reduce((m, x) => (NIVEIS_EUDR[x] > NIVEIS_EUDR[m] ? x : m), 'ok')
const fmtHa = v => `${(Math.round(v * 10) / 10).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ha`
const RELEVANTE_HA = 1   // abaixo disso, borda de mapeamento: pede conferência, não bloqueia

// ---------------------------------------------------------------------------------------------
// Geometria para o TRACES
// ---------------------------------------------------------------------------------------------
const poligonos = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
// anel em micrograus inteiros (a 6ª casa decimal): a conta de cruzamento fica exata
function anelMicro(anel) {
  const pts = []
  for (const [x, y] of anel || []) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const p = [Math.round(x * 1e6), Math.round(y * 1e6)], u = pts[pts.length - 1]
    if (!u || u[0] !== p[0] || u[1] !== p[1]) pts.push(p)
  }
  while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop()
  return pts   // aberto (sem repetir o primeiro)
}
const area2 = pts => { let s = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]); return s }   // > 0 = anti-horário
const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
const noSegmento = (p, q, r) => Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1])
function cruzam(a, b, c, d) {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b)
  if (o1 !== o2 && o3 !== o4) return true
  return (o1 === 0 && noSegmento(a, c, b)) || (o2 === 0 && noSegmento(a, d, b)) || (o3 === 0 && noSegmento(c, a, d)) || (o4 === 0 && noSegmento(c, b, d))
}
// o anel cruza ou encosta em si mesmo? (varredura pelos segmentos ordenados no eixo x)
export function anelInvalido(pts) {
  const n = pts.length; if (n < 3) return 'menos de 3 vértices'
  for (let i = 0; i < n; i++) {   // ida e volta no mesmo lugar (lados dobrados)
    const p = pts[(i + n - 1) % n], q = pts[i], r = pts[(i + 1) % n]
    if (orient(p, q, r) === 0 && (q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1]) < 0) return 'lados dobrados sobre si mesmos'
  }
  const seg = []
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; seg.push({ i, a, b, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) }) }
  seg.sort((s, t) => s.x0 - t.x0)
  for (let k = 0; k < n; k++) {
    const s = seg[k]
    for (let m = k + 1; m < n && seg[m].x0 <= s.x1; m++) {
      const t = seg[m], d = Math.abs(s.i - t.i)
      if (d === 1 || d === n - 1) continue   // vizinhos dividem o vértice
      if (t.y0 > s.y1 || t.y1 < s.y0) continue
      if (cruzam(s.a, s.b, t.a, t.b)) return 'bordas que se cruzam ou se encostam'
    }
  }
  return ''
}
// hectares de um anel em micrograus (projeção local, suficiente para o aviso)
const haMicro = pts => { if (pts.length < 3) return 0; const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length / 1e6; return Math.abs(area2(pts)) / 2 * 1e-12 * 111320 * Math.cos(lat * Math.PI / 180) * 110574 / 10000 }

// Geometria do imóvel → geometria aceita pelo TRACES. Buracos (áreas excluídas dentro do imóvel) não são aceitos: o
// anel externo fica, e o aviso diz quantos hectares a área declarada ganha.
export function geometriaEudr(geom) {
  // desenho com defeito (ponta dobrada, bordas que se encostam ou se cruzam): tenta o polígono corrigido (geo-qualidade.js)
  const conserto = repararPoligono(geom)
  if (conserto.corrigido && conserto.geometria) geom = conserto.geometria
  const partes = [], avisos = []
  if (conserto.corrigido && conserto.geometria) avisos.push(`O desenho do registro tinha ${conserto.texto}: o arquivo leva o polígono corrigido automaticamente${conserto.partes > 1 ? ` em ${conserto.partes} partes` : ''}${conserto.removidoHa >= 0.01 ? `, sem ${fmtHa(conserto.removidoHa)} de laços ou lascas do desenho` : ''}; confira o contorno antes de enviar`)
  let buracos = 0, buracosHa = 0, invalida = '', vertices = 0
  for (const p of poligonos(geom)) {
    // degenerado = sem largura ou sem altura (a área com sinal não serve: a "gravata" que se cruza tem área zero)
    const ext = anelMicro(p[0]), xs = ext.map(q => q[0]), ys = ext.map(q => q[1])
    if (ext.length < 3 || Math.min(...xs) === Math.max(...xs) || Math.min(...ys) === Math.max(...ys)) continue
    for (const furo of p.slice(1)) { const f = anelMicro(furo); if (f.length >= 3) { buracos++; buracosHa += haMicro(f) } }
    if (area2(ext) < 0) ext.reverse()   // RFC 7946: anel externo anti-horário
    const erro = anelInvalido(ext); if (erro && !invalida) invalida = erro
    vertices += ext.length
    partes.push([[...ext, ext[0]].map(([x, y]) => [x / 1e6, y / 1e6])])
  }
  if (!partes.length) return { geometria: null, invalida: 'geometria vazia ou degenerada', avisos, vertices: 0, areaHa: 0, buracos: 0, buracosHa: 0 }
  if (buracos) avisos.push(`${buracos} área${buracos === 1 ? '' : 's'} interna${buracos === 1 ? '' : 's'} excluída${buracos === 1 ? '' : 's'} (${fmtHa(buracosHa)}) fechada${buracos === 1 ? '' : 's'} no arquivo, porque o TRACES não aceita buracos`)
  const areaHa = partes.reduce((s, p) => s + haMicro(anelMicro(p[0])), 0)
  return {
    geometria: partes.length === 1 ? { type: 'Polygon', coordinates: partes[0] } : { type: 'MultiPolygon', coordinates: partes },
    invalida, avisos, vertices, areaHa: Math.round(areaHa * 10000) / 10000, buracos, buracosHa: Math.round(buracosHa * 100) / 100, corrigida: conserto.corrigido ? conserto.texto : ''
  }
}

// ---------------------------------------------------------------------------------------------
// Parecer por área: três critérios, cada um com itens (status bloqueio | conferir | ok, texto, fonte)
// ---------------------------------------------------------------------------------------------
const desembargado = s => /^(s|sim|desembargad)/i.test(String(s || '').trim())
export function parecerEudr({ fonte = 'CAR', situacaoCar = null, temCar = true, sa = null, historico = null, geometria = null, semCamadas = false } = {}) {
  // semCamadas: estado em que PRODES, terras indígenas e unidades de conservação ainda não foram cruzados com os imóveis.
  // Não ter apontamento ali não quer dizer livre: vira "conferir".
  // (a) desmatamento depois de 31/12/2020
  const desm = []
  const porAno = new Map()
  for (const [ano, ha, bioma] of sa?.d || []) { const k = `${ano}|${bioma}`; porAno.set(k, (porAno.get(k) || 0) + ha) }
  const depois = [...porAno].map(([k, ha]) => { const [ano, b] = k.split('|'); return { ano: Number(ano), bioma: b === 'P' ? 'Pampa' : 'Mata Atlântica', ha } }).filter(x => x.ano >= 2021).sort((x, y) => y.ano - x.ano)
  for (const x of depois) {
    if (x.bioma === 'Mata Atlântica') desm.push(x.ha >= RELEVANTE_HA
      ? { status: 'bloqueio', texto: `${fmtHa(x.ha)} de supressão de vegetação nativa em ${x.ano} na Mata Atlântica, depois da data de corte`, fonte: 'INPE PRODES' }
      : { status: 'conferir', texto: `${fmtHa(x.ha)} de supressão em ${x.ano} na Mata Atlântica, na borda do imóvel (provável diferença de limite): confira em imagem`, fonte: 'INPE PRODES' })
    else desm.push({ status: 'conferir', texto: `${fmtHa(x.ha)} de supressão de vegetação nativa em ${x.ano} no Pampa. No Pampa o PRODES inclui campo nativo, que não é floresta pela definição do EUDR: confira em imagem se era mata`, fonte: 'INPE PRODES' })
  }
  if (semCamadas) desm.push({ status: 'conferir', texto: 'Supressão de vegetação nativa depois de 2020 ainda não consultada para este estado: confira no PRODES (TerraBrasilis)', fonte: 'INPE PRODES' })
  else if (!depois.length) desm.push({ status: 'ok', texto: 'Nenhuma supressão de vegetação nativa mapeada no imóvel depois de 2020', fonte: 'INPE PRODES' })
  const h = historico
  if (h?.anos?.corte) {
    const mata = h.mataConvertida2020Ha || 0
    if (h.alerta?.mata2020) desm.push({ status: 'conferir', texto: `${fmtHa(mata)} de mata em ${h.anos.corte} que em ${h.anos.atual} aparecem como lavoura, silvicultura ou pastagem. É comparação de mapas anuais: confirme em imagem de alta resolução`, fonte: 'MapBiomas' })
    else desm.push({ status: 'ok', texto: mata >= 0.1 ? `${fmtHa(mata)} de mata convertida entre ${h.anos.corte} e ${h.anos.atual}, abaixo do limite de alerta (borda de mapeamento)` : `Nenhuma mata convertida entre ${h.anos.corte} e ${h.anos.atual}`, fonte: 'MapBiomas' })
  } else desm.push({ status: 'conferir', texto: 'Comparação de mapas do MapBiomas depois de 2020 não disponível para esta área', fonte: 'MapBiomas' })

  // (b) legislação do país de produção (o que as bases públicas alcançam)
  const leg = []
  for (const [orgao, num, data, ha, st, des] of sa?.em || []) {
    const quando = data ? ` de ${String(data).split('-').reverse().join('/')}` : ''
    if (desembargado(des)) leg.push({ status: 'conferir', texto: /fora da lista/i.test(st || '') ? `Embargo ${orgao} nº ${num}${quando} ${st} (${fmtHa(ha)} no imóvel): provável desembargo, peça o termo de desembargo` : `Embargo ${orgao} nº ${num}${quando} já desembargado (${fmtHa(ha)} no imóvel): guarde o termo de desembargo`, fonte: orgao })
    else leg.push({ status: 'bloqueio', texto: `Embargo ${orgao} nº ${num}${quando}${st ? ` (${/IBAMA/.test(st) ? st : String(st).toLowerCase()})` : ''} sobre ${fmtHa(ha)} do imóvel`, fonte: orgao })
  }
  for (const [nome, ha, fase] of sa?.ti || []) leg.push(ha >= RELEVANTE_HA
    ? { status: 'bloqueio', texto: `Sobrepõe a Terra Indígena ${nome}${fase ? ` (${String(fase).toLowerCase()})` : ''} em ${fmtHa(ha)}`, fonte: 'FUNAI/INPE' }
    : { status: 'conferir', texto: `Encosta na Terra Indígena ${nome} (${fmtHa(ha)}, provável diferença de limite)`, fonte: 'FUNAI/INPE' })
  for (const [nome, ha, grupo, esfera] of sa?.uc || []) {
    const pi = String(grupo).toUpperCase() === 'PI'
    leg.push(pi && ha >= RELEVANTE_HA
      ? { status: 'bloqueio', texto: `Dentro de unidade de conservação de proteção integral: ${nome}${esfera ? ` (${esfera})` : ''}, ${fmtHa(ha)}`, fonte: 'CNUC/INPE' }
      : { status: 'conferir', texto: `Sobrepõe a unidade de conservação ${nome} (${pi ? 'proteção integral' : 'uso sustentável'}) em ${fmtHa(ha)}: confira o plano de manejo`, fonte: 'CNUC/INPE' })
  }
  // supressão depois de 22/07/2008 pede autorização (Lei 12.651/2012, art. 26); inclui o campo nativo do Pampa
  const sup2008 = [...porAno].filter(([k, ha]) => Number(k.split('|')[0]) >= 2009 && ha >= RELEVANTE_HA).reduce((s, [, ha]) => s + ha, 0)
  const partes = []
  if (sup2008 > 0) partes.push(`${fmtHa(sup2008)} de supressão mapeada pelo PRODES desde 2009`)
  if (h?.alerta?.abertura2008 || h?.alerta?.mata2008) partes.push(`${fmtHa(Math.max(h.abertura2008Ha || 0, h.mataConvertida2008Ha || 0))} de vegetação nativa convertida desde 2008 no MapBiomas`)
  if (partes.length) leg.push({ status: 'conferir', texto: `${partes.join(' e ')}: confira a autorização de supressão (ASV) do órgão ambiental (Lei 12.651/2012, art. 26)`, fonte: partes.length > 1 ? 'INPE PRODES e MapBiomas' : sup2008 > 0 ? 'INPE PRODES' : 'MapBiomas' })
  if (semCamadas) leg.push({ status: 'conferir', texto: 'Terra indígena, unidade de conservação e embargo do ICMBio ainda não consultados para este estado: confira nas listas oficiais', fonte: 'FUNAI, CNUC, ICMBio' })
  else if (!(sa?.em?.length || sa?.ti?.length || sa?.uc?.length)) leg.push({ status: 'ok', texto: 'Sem embargo ambiental, terra indígena ou unidade de conservação de proteção integral nas camadas consultadas', fonte: 'IBAMA, ICMBio, FUNAI, CNUC' })
  // CAR (por último)
  const st = String(situacaoCar || '')
  if (!temCar) leg.push({ status: 'conferir', texto: `${fonte === 'SIGEF' ? 'Parcela SIGEF' : 'Área'} sem CAR ligado na base: confirme a inscrição no Cadastro Ambiental Rural`, fonte: 'SICAR' })
  else if (/cancelad/i.test(st)) leg.push({ status: 'bloqueio', texto: `CAR cancelado (${st})`, fonte: 'SICAR' })
  else if (/suspens|pendente/i.test(st)) leg.push({ status: 'conferir', texto: `CAR ${st.toLowerCase()}: regularize antes de declarar`, fonte: 'SICAR' })
  else leg.push({ status: 'ok', texto: `CAR inscrito${st ? ` (${st.toLowerCase()})` : ''}`, fonte: 'SICAR' })

  // geolocalização (art. 9º, 1, d)
  const geo = []
  if (!geometria?.geometria) geo.push({ status: 'bloqueio', texto: 'Sem polígono válido para esta área', fonte: 'Geomap' })
  else {
    if (geometria.invalida) geo.push({ status: 'bloqueio', texto: `O polígono tem ${geometria.invalida}: o TRACES rejeita. Corrija o desenho no CAR ou no SIGEF antes de declarar`, fonte: fonte === 'SIGEF' ? 'INCRA SIGEF' : 'SICAR' })
    for (const a of geometria.avisos || []) geo.push({ status: 'conferir', texto: `${a.charAt(0).toUpperCase()}${a.slice(1)}`, fonte: 'Geomap' })
    if (!geometria.invalida) geo.push({ status: 'ok', texto: `Polígono com ${geometria.vertices.toLocaleString('pt-BR')} vértices e ${fmtHa(geometria.areaHa)}, em WGS 84 com 6 casas decimais${geometria.areaHa <= 4 ? ' (até 4 ha o EUDR aceita um ponto, mas o arquivo leva o polígono)' : ''}`, fonte: fonte === 'SIGEF' ? 'INCRA SIGEF' : 'SICAR' })
  }
  const criterios = [
    { id: 'desmatamento', titulo: 'Livre de desmatamento depois de 31/12/2020', artigo: 'art. 3º, a', itens: desm },
    { id: 'legalidade', titulo: 'Produzido conforme a legislação brasileira', artigo: 'art. 3º, b', itens: leg },
    { id: 'geolocalizacao', titulo: 'Geolocalização da área de produção', artigo: 'art. 9º, 1, d', itens: geo }
  ].map(c => ({ ...c, status: pior(c.itens.map(i => i.status)) }))
  return { nivel: pior(criterios.map(c => c.status)), criterios }
}

// ---------------------------------------------------------------------------------------------
// Arquivo para o TRACES: só as propriedades que o sistema reconhece (as outras ele ignora)
// ---------------------------------------------------------------------------------------------
export function geojsonTraces(areas, { produtor = '' } = {}) {
  const nome = String(produtor || '').trim().slice(0, 200)
  return JSON.stringify({
    type: 'FeatureCollection',
    features: areas.filter(a => a.geometria).map(a => ({
      type: 'Feature',
      properties: { ...(nome ? { ProducerName: nome } : {}), ProducerCountry: 'BR', ProductionPlace: String(a.lugar || '').slice(0, 200), Area: Math.round((a.areaArquivoHa ?? a.areaHa ?? 0) * 10000) / 10000 },
      geometry: a.geometria
    }))
  })
}
