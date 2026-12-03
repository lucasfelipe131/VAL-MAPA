// VAL Geomap — arquivos prontos de um imóvel: Google Earth (KMZ/KML), GeoJSON, Shapefile, GPX, CSV dos vértices e
// memorial descritivo (texto e página para imprimir), com o uso do solo dentro da área (aberta/agricultável,
// vegetação nativa e água, do PRODES do INPE) e o perímetro descrito em UTM SIRGAS 2000 a partir do ponto escolhido.
// Funções puras; a busca das camadas do INPE e dos confrontantes fica no motor (geo-inteligencia.js).
import zlib from 'node:zlib'

// ---------------------------------------------------------------------------------------------
// UTM SIRGAS 2000 (elipsoide GRS 80), hemisfério sul
// ---------------------------------------------------------------------------------------------
const A = 6378137, F = 1 / 298.257222101, E2 = F * (2 - F), EP2 = E2 / (1 - E2), K0 = 0.9996
export const fusoUTM = lng => Math.floor((lng + 180) / 6) + 1
export function paraUTM(lng, lat, fuso = fusoUTM(lng)) {
  const rad = Math.PI / 180, phi = lat * rad, lam0 = (fuso * 6 - 183) * rad
  const sin = Math.sin(phi), cos = Math.cos(phi), tan = Math.tan(phi)
  const N = A / Math.sqrt(1 - E2 * sin * sin), T = tan * tan, C = EP2 * cos * cos, Aa = cos * (lng * rad - lam0)
  const e4 = E2 * E2, e6 = e4 * E2
  const M = A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * phi) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * phi) - (35 * e6 / 3072) * Math.sin(6 * phi))
  const x = K0 * N * (Aa + (1 - T + C) * Aa ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * EP2) * Aa ** 5 / 120) + 500000
  const y = K0 * (M + N * tan * (Aa * Aa / 2 + (5 - T + 9 * C + 4 * C * C) * Aa ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * EP2) * Aa ** 6 / 720)) + (lat < 0 ? 10000000 : 0)
  return [x, y]
}
const grausMinSeg = (v, casas = 0) => { const g = Math.floor(v), mt = (v - g) * 60, m = Math.floor(mt); let s = (mt - m) * 60; s = Math.round(s * 10 ** casas) / 10 ** casas; return s >= 60 ? [g, m + 1, 0] : [g, m, s] }
export function azimuteTexto(az) { let [g, m, s] = grausMinSeg(az); if (m >= 60) { g++; m -= 60 } return `${g}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"` }
export function coordTexto(v, eixo) { const [g, m, s] = grausMinSeg(Math.abs(v), 3); return `${g}°${String(m).padStart(2, '0')}'${s.toFixed(3).padStart(6, '0')}" ${v < 0 ? (eixo === 'lat' ? 'S' : 'W') : (eixo === 'lat' ? 'N' : 'E')}` }
const num = (v, d = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })

// ---------------------------------------------------------------------------------------------
// Perímetro: anéis externos em ordem horária, vértices sem repetidos nem quase colineares
// ---------------------------------------------------------------------------------------------
const poligonos = g => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [])
const areaAnel = xy => { let s = 0; for (let i = 0, j = xy.length - 1; i < xy.length; j = i++) s += (xy[i][0] - xy[j][0]) * (xy[i][1] + xy[j][1]); return s / 2 }   // > 0 = horário (x leste, y norte)
// Douglas-Peucker no plano UTM: tira vértices que desviam menos que `tol` metros da reta
function simplificar(pts, tol) {
  if (pts.length <= 2 || !(tol > 0)) return pts
  const manter = new Uint8Array(pts.length); manter[0] = manter[pts.length - 1] = 1
  const pilha = [[0, pts.length - 1]]
  while (pilha.length) {
    const [i, j] = pilha.pop(), [x1, y1] = pts[i].u, [x2, y2] = pts[j].u, dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1
    let max = 0, k = -1
    for (let m = i + 1; m < j; m++) { const d = Math.abs(dy * pts[m].u[0] - dx * pts[m].u[1] + x2 * y1 - y2 * x1) / L; if (d > max) { max = d; k = m } }
    if (max > tol && k > 0) { manter[k] = 1; pilha.push([i, k], [k, j]) }
  }
  return pts.filter((_, i) => manter[i])
}
// Glebas do perímetro, cada uma com os vértices (lng, lat, UTM), começando no vértice de saída
export function perimetro(geom, { saida = 'norte', inicio = null, tolerancia = 0.5 } = {}) {
  const todos = poligonos(geom).flatMap(p => p[0]); if (!todos.length) return null
  const lngC = todos.reduce((s, p) => s + p[0], 0) / todos.length, fuso = fusoUTM(lngC)
  const glebas = []
  for (const p of poligonos(geom)) {
    let pts = p[0].map(([lng, lat]) => ({ lng, lat, u: paraUTM(lng, lat, fuso) }))
    if (pts.length > 1 && pts[0].lng === pts[pts.length - 1].lng && pts[0].lat === pts[pts.length - 1].lat) pts.pop()
    pts = pts.filter((q, i) => i === 0 || Math.hypot(q.u[0] - pts[i - 1].u[0], q.u[1] - pts[i - 1].u[1]) > 0.01)
    if (pts.length < 3) continue
    if (areaAnel(pts.map(q => q.u)) < 0) pts.reverse()   // descrição em sentido horário
    // anel fechado: divide no vértice mais longe do primeiro e simplifica as duas metades (a reta do primeiro até ele
    // mesmo não serve de referência)
    { let k2 = 1, mx = -1; pts.forEach((q, i) => { const d = Math.hypot(q.u[0] - pts[0].u[0], q.u[1] - pts[0].u[1]); if (d > mx) { mx = d; k2 = i } })
      const a = simplificar(pts.slice(0, k2 + 1), tolerancia), b = simplificar([...pts.slice(k2), pts[0]], tolerancia)
      pts = [...a, ...b.slice(1, -1)] }
    // vértice de saída: o mais perto do ponto escolhido, ou o extremo pedido (norte, sul, leste, oeste)
    let k = 0
    if (inicio) { const u0 = paraUTM(inicio[0], inicio[1], fuso); let best = Infinity; pts.forEach((q, i) => { const d = Math.hypot(q.u[0] - u0[0], q.u[1] - u0[1]); if (d < best) { best = d; k = i } }) }
    else { const f = { norte: q => q.u[1], sul: q => -q.u[1], leste: q => q.u[0], oeste: q => -q.u[0] }[saida] || (q => q.u[1]); pts.forEach((q, i) => { if (f(q) > f(pts[k])) k = i }) }
    pts = [...pts.slice(k), ...pts.slice(0, k)]
    const lados = pts.map((q, i) => { const r = pts[(i + 1) % pts.length], dE = r.u[0] - q.u[0], dN = r.u[1] - q.u[1]; return { az: (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360, dist: Math.hypot(dE, dN) } })
    const areaM2 = Math.abs(areaAnel(pts.map(q => q.u))), furos = p.slice(1).reduce((s, h) => s + Math.abs(areaAnel(h.map(([lng, lat]) => paraUTM(lng, lat, fuso)))), 0)
    glebas.push({ vertices: pts, lados, areaHa: (areaM2 - furos) / 10000, perimetroM: lados.reduce((s, l) => s + l.dist, 0), furos: p.length - 1 })
  }
  glebas.sort((a, b) => b.areaHa - a.areaHa)
  // numeração contínua: V-001, V-002… entre as glebas
  let n = 0
  for (const g of glebas) for (const v of g.vertices) v.nome = `V-${String(++n).padStart(3, '0')}`
  return { fuso, meridiano: fuso * 6 - 183, glebas, areaHa: glebas.reduce((s, g) => s + g.areaHa, 0), perimetroM: glebas.reduce((s, g) => s + g.perimetroM, 0), vertices: n }
}

// ---------------------------------------------------------------------------------------------
// Memorial descritivo
// ---------------------------------------------------------------------------------------------
const TXT_SAIDA = { norte: 'o vértice mais ao norte do imóvel', sul: 'o vértice mais ao sul do imóvel', leste: 'o vértice mais a leste do imóvel', oeste: 'o vértice mais a oeste do imóvel' }
export function memorial(im, per, { saida = 'norte', inicio = null, confrontantes = null, geradoEm = new Date() } = {}) {
  const L = []
  L.push('MEMORIAL DESCRITIVO', '')
  L.push(`Imóvel: ${im.nome || '(sem denominação no registro)'}`)
  L.push(`Município/UF: ${im.municipio}/RS`)
  if (im.matricula) L.push(`Matrícula: ${im.matricula}${im.cns ? ` · Cartório (CNS): ${im.cns}` : ''}`)
  if (im.car) L.push(`Código do CAR: ${im.car}`)
  if (im.parcela) L.push(`Parcela SIGEF: ${im.parcela}${im.codigoIncra ? ` · Código INCRA: ${im.codigoIncra}` : ''}`)
  L.push(`Proprietário(s): ____________________________________________`)
  L.push(`Área: ${num(per.areaHa, 4)} ha · Perímetro: ${num(per.perimetroM)} m${per.glebas.length > 1 ? ` · ${per.glebas.length} glebas` : ''}`)
  L.push(`Sistema geodésico de referência: SIRGAS 2000. Coordenadas planas na projeção UTM, fuso ${per.fuso} Sul, meridiano central ${Math.abs(per.meridiano)}° W. Azimutes e distâncias calculados no plano de projeção UTM.`)
  L.push('')
  per.glebas.forEach((g, gi) => {
    if (per.glebas.length > 1) L.push(`GLEBA ${gi + 1} (${num(g.areaHa, 4)} ha)`)
    else L.push('DESCRIÇÃO DO PERÍMETRO')
    const v0 = g.vertices[0]
    const pv = v => `${v.nome}, de coordenadas N ${num(v.u[1])} m e E ${num(v.u[0])} m`
    const saidaTxt = gi > 0 ? '' : inicio ? `, o vértice mais próximo do ponto escolhido (${coordTexto(inicio[1], 'lat')}, ${coordTexto(inicio[0], 'lng')})` : `, ${TXT_SAIDA[saida] || TXT_SAIDA.norte}`
    const partes = [`Inicia-se a descrição deste perímetro no vértice ${pv(v0)}${saidaTxt}`]
    g.lados.forEach((l, i) => {
      const prox = g.vertices[(i + 1) % g.vertices.length], conf = confrontantes?.[gi]?.[i]
      partes.push(`deste, segue${conf ? ` confrontando com ${conf}` : ''}, com azimute de ${azimuteTexto(l.az)} e distância de ${num(l.dist)} m, até o vértice ${i === g.lados.length - 1 ? `${v0.nome}, ponto inicial da descrição deste perímetro` : pv(prox)}`)
    })
    L.push(`${partes.join('; ')}.`)
    if (g.furos) L.push(`(A gleba tem ${g.furos} área${g.furos === 1 ? '' : 's'} interna${g.furos === 1 ? '' : 's'} excluída${g.furos === 1 ? '' : 's'} do perímetro, já descontada${g.furos === 1 ? '' : 's'} da área.)`)
    L.push('')
  })
  if (im.usoSolo?.classes) {
    L.push('USO DO SOLO DENTRO DO PERÍMETRO')
    if (im.usoSolo.grupos?.length) L.push(`Resumo: ${im.usoSolo.grupos.map(g => `${g.rotulo} ${num(g.areaHa)} ha (${num(g.pct, 1)}%)`).join('; ')}.`, 'Por classe:')
    for (const c of im.usoSolo.classes) L.push(`- ${c.rotulo}: ${num(c.areaHa)} ha (${num(c.pct, 1)}%)`)
    L.push(`Fonte: ${im.usoSolo.fonte}.`, '')
  }
  L.push(`Perímetro tirado da base pública (${im.fonte === 'CAR' ? 'CAR, declarado pelo possuidor no SICAR' : 'SIGEF, parcela certificada pelo INCRA'}) e descrito automaticamente pelo VAL Geomap em ${geradoEm.toLocaleDateString('pt-BR')}.`)
  L.push('Este memorial não substitui o levantamento georreferenciado feito e assinado por profissional habilitado (ART/TRT), exigido para registro, desmembramento ou certificação.')
  return L.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Uso do solo dentro do imóvel: grade fina, preenchimento por linhas (scanline) e retângulos por classe
// ---------------------------------------------------------------------------------------------
// camadas: { antropizada: [geometrias], agua: [geometrias] } em lng/lat. Classes: aberta (convertida: lavoura,
// pastagem plantada, silvicultura), nativa (vegetação nativa remanescente: mata ou campo) e água.
export const CLASSES = [
  { id: 'aberta', rotulo: 'Área aberta / agricultável (convertida até hoje)', cor: '#f59e0b' },
  { id: 'nativa', rotulo: 'Vegetação nativa remanescente (mata ou campo nativo)', cor: '#15803d' },
  { id: 'agua', rotulo: 'Água (rios, açudes, banhados)', cor: '#0284c7' }
]
export function usoDoSolo(geomImovel, camadas, { maxCelulas = 200000, areaHa = null } = {}) {
  const todos = poligonos(geomImovel).flatMap(p => p.flat()); if (!todos.length) return null
  const lng0 = todos.reduce((s, p) => s + p[0], 0) / todos.length, lat0 = todos.reduce((s, p) => s + p[1], 0) / todos.length
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540
  const xy = ([lng, lat]) => [(lng - lng0) * kx, (lat - lat0) * ky], ll = (x, y) => [Math.round((x / kx + lng0) * 1e6) / 1e6, Math.round((y / ky + lat0) * 1e6) / 1e6]
  const pts = todos.map(xy), xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0
  const s = Math.max(10, Math.sqrt(w * h / maxCelulas)), cols = Math.max(1, Math.ceil(w / s)), rows = Math.max(1, Math.ceil(h / s))
  // preenche as células cujo centro cai dentro das geometrias (regra par-ímpar, furos incluídos)
  function preencher(geoms) {
    const grade = new Uint8Array(cols * rows), baldes = Array.from({ length: rows }, () => [])
    for (const g of geoms) for (const p of poligonos(g)) for (const anel of p) {
      for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
        const [ax, ay] = xy(anel[j]), [bx, by] = xy(anel[i]); if (ay === by) continue
        const ymin = Math.min(ay, by), ymax = Math.max(ay, by)
        const r0 = Math.max(0, Math.ceil((ymin - y0) / s - 0.5)), r1 = Math.min(rows - 1, Math.floor((ymax - y0) / s - 0.5))
        for (let r = r0; r <= r1; r++) baldes[r].push(ax, ay, bx, by)
      }
    }
    for (let r = 0; r < rows; r++) {
      const yc = y0 + (r + 0.5) * s, e = baldes[r], xsI = []
      for (let k = 0; k < e.length; k += 4) { const [ax, ay, bx, by] = [e[k], e[k + 1], e[k + 2], e[k + 3]]; if ((ay > yc) !== (by > yc)) xsI.push(ax + (yc - ay) * (bx - ax) / (by - ay)) }
      xsI.sort((a, b) => a - b)
      for (let k = 0; k + 1 < xsI.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xsI[k] - x0) / s - 0.5)), c1 = Math.min(cols - 1, Math.floor((xsI[k + 1] - x0) / s - 0.5))
        for (let c = c0; c <= c1; c++) grade[r * cols + c] ^= 1
      }
    }
    return grade
  }
  // cada geometria é preenchida à parte e somada (a regra par-ímpar entre polígonos sobrepostos apagaria a sobreposição)
  const uniao = geoms => { const u = new Uint8Array(cols * rows); for (const g of geoms) { const m = preencher([g]); for (let i = 0; i < u.length; i++) u[i] |= m[i] } return u }
  const mascara = preencher([geomImovel]), antro = uniao(camadas.antropizada || []), agua = uniao(camadas.agua || [])
  const classe = new Uint8Array(cols * rows), conta = [0, 0, 0, 0]
  for (let i = 0; i < classe.length; i++) { if (!mascara[i]) continue; classe[i] = agua[i] ? 3 : antro[i] ? 1 : 2; conta[classe[i]]++ }
  const dentro = conta[1] + conta[2] + conta[3]; if (!dentro) return null
  const fator = areaHa ? areaHa / (dentro * s * s / 10000) : 1   // a grade aproxima: as áreas fecham com a área do perímetro
  // retângulos: corridas de células iguais na linha, emendadas com as da linha de baixo quando têm a mesma largura
  const retangulos = [[], [], [], []]
  let abertos = new Map()
  for (let r = 0; r <= rows; r++) {
    const agora = new Map()
    if (r < rows) for (let c = 0; c < cols;) { const v = classe[r * cols + c]; let f = c; while (f + 1 < cols && classe[r * cols + f + 1] === v) f++; if (v) agora.set(`${v}|${c}|${f}`, { v, c0: c, c1: f, r0: r }); c = f + 1 }
    for (const [k, a] of abertos) { if (agora.has(k)) agora.get(k).r0 = a.r0; else retangulos[a.v].push([a.c0, a.c1, a.r0, r - 1]) }
    abertos = agora
  }
  const classes = CLASSES.map((c, i) => {
    const rets = retangulos[i + 1], areaC = conta[i + 1] * s * s / 10000 * fator
    const geom = { type: 'MultiPolygon', coordinates: rets.map(([c0, c1, r0, r1]) => { const xa = x0 + c0 * s, xb = x0 + (c1 + 1) * s, ya = y0 + r0 * s, yb = y0 + (r1 + 1) * s; return [[ll(xa, ya), ll(xa, yb), ll(xb, yb), ll(xb, ya), ll(xa, ya)]] }) }
    return { ...c, areaHa: Math.round(areaC * 100) / 100, pct: Math.round(conta[i + 1] / dentro * 1000) / 10, geom }
  }).filter(c => c.areaHa > 0)
  return { classes, celulaM: Math.round(s * 10) / 10 }
}

// ---------------------------------------------------------------------------------------------
// Formatos de saída
// ---------------------------------------------------------------------------------------------
const xml = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
const corKml = (hex, alfa) => `${alfa}${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`   // KML: aabbggrr
const coordsKml = anel => anel.map(([lng, lat]) => `${lng},${lat},0`).join(' ')
const poligonoKml = p => `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coordsKml(p[0])}</coordinates></LinearRing></outerBoundaryIs>${p.slice(1).map(h => `<innerBoundaryIs><LinearRing><coordinates>${coordsKml(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('')}</Polygon>`
export function kml(im, per, geom, { uso = null, memorialTxt = '', inicio = null } = {}) {
  const resumo = `<b>${xml(im.fonte)} · ${xml(im.municipio)}/RS</b><br>Área: ${num(per.areaHa, 2)} ha · Perímetro: ${num(per.perimetroM)} m · ${per.vertices} vértices${im.matricula ? `<br>Matrícula: ${xml(im.matricula)}` : ''}${im.car ? `<br>CAR: ${xml(im.car)}` : ''}${uso ? `<br><br><b>Uso do solo</b><br>${uso.grupos?.length ? `${uso.grupos.map(g => `<b>${xml(g.rotulo)}: ${num(g.areaHa)} ha (${num(g.pct, 1)}%)</b>`).join('<br>')}<br><br>` : ''}${uso.classes.map(c => `${xml(c.rotulo)}: ${num(c.areaHa)} ha (${num(c.pct, 1)}%)`).join('<br>')}<br><i>${xml(uso.fonte)}</i>` : ''}`
  const estilos = [
    `<Style id="perimetro"><LineStyle><color>ff00ffff</color><width>3</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>`,
    ...[...CLASSES, ...(uso?.classes || [])].filter((c, i, l) => l.findIndex(x => x.id === c.id) === i).map(c => `<Style id="${c.id}"><LineStyle><color>${corKml(c.cor, 'cc')}</color><width>0.5</width></LineStyle><PolyStyle><color>${corKml(c.cor, '80')}</color></PolyStyle></Style>`),
    `<Style id="vertice"><IconStyle><scale>0.5</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.6</scale></LabelStyle></Style>`,
    `<Style id="saida"><IconStyle><scale>1.1</scale><color>ff0000ff</color><Icon><href>http://maps.google.com/mapfiles/kml/paddle/red-stars.png</href></Icon></IconStyle></Style>`
  ]
  const marcaUso = c => `<Placemark><name>${xml(c.rotulo)} · ${num(c.areaHa)} ha</name><styleUrl>#${c.id}</styleUrl><MultiGeometry>${c.geom.coordinates.map(poligonoKml).join('')}</MultiGeometry></Placemark>`
  // com grupos (MapBiomas): uma pasta por grupo (Mata nativa, Lavoura, Pastagem…) com as classes dentro
  const usoKml = !uso ? '' : `<Folder><name>Uso do solo (${xml(uso.titulo || 'INPE, PRODES')})</name><open>1</open>${uso.grupos?.length
    ? uso.grupos.map(g => { const cs = uso.classes.filter(c => c.grupo === g.id); return cs.length === 1 && cs[0].rotulo.startsWith(g.rotulo) ? marcaUso(cs[0]) : `<Folder><name>${xml(g.rotulo)} · ${num(g.areaHa)} ha (${num(g.pct, 1)}%)</name>${cs.map(marcaUso).join('')}</Folder>` }).join('')
    : uso.classes.map(marcaUso).join('')}</Folder>`
  const v0 = per.glebas[0]?.vertices[0]
  const vertices = `<Folder><name>Vértices (${per.vertices})</name><visibility>0</visibility>${per.glebas.flatMap(g => g.vertices).map(v => `<Placemark><name>${v.nome}</name><visibility>0</visibility><styleUrl>#vertice</styleUrl><description>N ${num(v.u[1])} m · E ${num(v.u[0])} m (UTM ${per.fuso}S)</description><Point><coordinates>${v.lng},${v.lat},0</coordinates></Point></Placemark>`).join('')}</Folder>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(im.titulo)}</name><open>1</open><description><![CDATA[${resumo}]]></description>
${estilos.join('\n')}
<Placemark><name>${xml(im.titulo)} · perímetro</name><styleUrl>#perimetro</styleUrl><description><![CDATA[${resumo}${memorialTxt ? `<br><br><pre style="white-space:pre-wrap;font-size:11px">${xml(memorialTxt)}</pre>` : ''}]]></description><MultiGeometry>${poligonos(geom).map(poligonoKml).join('')}</MultiGeometry></Placemark>
${usoKml}
${v0 ? `<Placemark><name>Saída do memorial: ${v0.nome}</name><styleUrl>#saida</styleUrl><description>${inicio ? 'Vértice mais próximo do ponto escolhido' : 'Vértice de saída'}: N ${num(v0.u[1])} m · E ${num(v0.u[0])} m</description><Point><coordinates>${v0.lng},${v0.lat},0</coordinates></Point></Placemark>` : ''}
${vertices}
</Document></kml>`
}
export function geojson(im, per, geom, { uso = null } = {}) {
  const feats = [{ type: 'Feature', properties: { camada: 'perimetro', nome: im.titulo, fonte: im.fonte, municipio: im.municipio, matricula: im.matricula || null, car: im.car || null, area_ha: Math.round(per.areaHa * 10000) / 10000, perimetro_m: Math.round(per.perimetroM * 100) / 100, fuso_utm: `${per.fuso}S` }, geometry: geom }]
  for (const c of uso?.classes || []) feats.push({ type: 'Feature', properties: { camada: 'uso_do_solo', classe: c.id, descricao: c.rotulo, area_ha: c.areaHa, pct: c.pct, fonte: uso.fonte }, geometry: c.geom })
  per.glebas.forEach(g => g.vertices.forEach((v, i) => feats.push({ type: 'Feature', properties: { camada: 'vertice', vertice: v.nome, n_utm: Math.round(v.u[1] * 100) / 100, e_utm: Math.round(v.u[0] * 100) / 100, azimute: azimuteTexto(g.lados[i].az), distancia_m: Math.round(g.lados[i].dist * 100) / 100 }, geometry: { type: 'Point', coordinates: [v.lng, v.lat] } })))
  return JSON.stringify({ type: 'FeatureCollection', name: im.titulo, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } }, features: feats })
}
export function gpx(im, per) {
  const wpts = per.glebas.flatMap(g => g.vertices).map(v => `<wpt lat="${v.lat}" lon="${v.lng}"><name>${v.nome}</name></wpt>`).join('\n')
  const trks = per.glebas.map((g, i) => `<trk><name>${xml(im.titulo)}${per.glebas.length > 1 ? ` · gleba ${i + 1}` : ''}</name><trkseg>${[...g.vertices, g.vertices[0]].map(v => `<trkpt lat="${v.lat}" lon="${v.lng}"/>`).join('')}</trkseg></trk>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="VAL Geomap" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${xml(im.titulo)}</name></metadata>\n${wpts}\n${trks}\n</gpx>`
}
export function csvVertices(per, confrontantes = null) {
  const L = ['gleba;vertice;latitude;longitude;n_utm;e_utm;fuso;azimute_para_proximo;distancia_m;confrontante']
  per.glebas.forEach((g, gi) => g.vertices.forEach((v, i) => L.push([gi + 1, v.nome, v.lat.toFixed(8), v.lng.toFixed(8), v.u[1].toFixed(3), v.u[0].toFixed(3), `${per.fuso}S`, azimuteTexto(g.lados[i].az), g.lados[i].dist.toFixed(2), confrontantes?.[gi]?.[i] || ''].join(';'))))
  return `﻿${L.join('\r\n')}\r\n`
}
export function memorialHtml(im, per, texto) {
  const linhas = texto.split('\n'), esc = xml
  const tabela = per.glebas.map((g, gi) => `<table><thead><tr><th>Vértice</th><th>Latitude</th><th>Longitude</th><th>N (m)</th><th>E (m)</th><th>Azimute</th><th>Distância (m)</th></tr></thead><tbody>${g.vertices.map((v, i) => `<tr><td>${v.nome}</td><td>${coordTexto(v.lat, 'lat')}</td><td>${coordTexto(v.lng, 'lng')}</td><td>${num(v.u[1])}</td><td>${num(v.u[0])}</td><td>${azimuteTexto(g.lados[i].az)}</td><td>${num(g.lados[i].dist)}</td></tr>`).join('')}</tbody></table>${per.glebas.length > 1 ? `<p class="g">Gleba ${gi + 1}</p>` : ''}`).join('')
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Memorial descritivo · ${esc(im.titulo)}</title>
<style>body{font:13px/1.55 Georgia,serif;color:#111;max-width:820px;margin:24px auto;padding:0 18px;background:#fff}h1{font:700 18px Arial,sans-serif;text-align:center;letter-spacing:.06em}p{margin:0 0 8px;text-align:justify}.cab{font-family:Arial,sans-serif;font-size:12.5px}table{width:100%;border-collapse:collapse;margin:14px 0;font:11px Arial,sans-serif}th,td{border:1px solid #bbb;padding:3px 5px;text-align:right}th:first-child,td:first-child{text-align:left}th{background:#f1f1f1}.acoes{text-align:center;margin:18px 0}.acoes button{font:600 13px Arial,sans-serif;padding:8px 16px;border-radius:8px;border:1px solid #0b6247;background:#0b6247;color:#fff;cursor:pointer}.ass{margin-top:46px;display:flex;gap:40px}.ass div{flex:1;border-top:1px solid #333;padding-top:4px;font:11px Arial,sans-serif;text-align:center}@media print{.acoes{display:none}body{margin:0}}</style></head>
<body><div class="acoes"><button onclick="print()">Imprimir ou salvar em PDF</button></div><h1>${esc(linhas[0])}</h1>
${linhas.slice(1).map(l => (l.trim() ? `<p class="${/^(DESCRIÇÃO|GLEBA|USO DO SOLO)/.test(l) ? 'cab' : ''}">${/^(DESCRIÇÃO|GLEBA|USO DO SOLO)/.test(l) ? `<b>${esc(l)}</b>` : esc(l)}</p>` : '')).join('\n')}
${tabela}
<div class="ass"><div>Proprietário(s)</div><div>Responsável técnico (ART/TRT)</div></div></body></html>`
}

// ---------------------------------------------------------------------------------------------
// ZIP (KMZ e Shapefile) e Shapefile
// ---------------------------------------------------------------------------------------------
const TAB_CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = buf => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = TAB_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
export function zip(arquivos) {   // [{ nome, dados: Buffer|string }]
  const locais = [], central = []
  let off = 0
  for (const a of arquivos) {
    const dados = Buffer.isBuffer(a.dados) ? a.dados : Buffer.from(a.dados, 'utf8'), comp = zlib.deflateRawSync(dados, { level: 9 }), nome = Buffer.from(a.nome, 'utf8'), crc = crc32(dados)
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(dados.length, 22); h.writeUInt16LE(nome.length, 26)
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(dados.length, 24); c.writeUInt16LE(nome.length, 28); c.writeUInt32LE(off, 42)
    locais.push(h, nome, comp); central.push(c, nome); off += h.length + nome.length + comp.length
  }
  const cd = Buffer.concat(central), fim = Buffer.alloc(22)
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16)
  return Buffer.concat([...locais, cd, fim])
}
const PRJ = 'GEOGCS["SIRGAS 2000",DATUM["Sistema_de_Referencia_Geocentrico_para_las_AmericaS_2000",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]'
// camada de shapefile: tipo 5 (polígono) ou 1 (ponto); campos [{ nome (≤10), tipo 'C'|'N', tam, dec }]
function shapefile(tipo, feicoes, campos) {
  const reg = feicoes.map(f => {
    if (tipo === 1) { const b = Buffer.alloc(20); b.writeInt32LE(1, 0); b.writeDoubleLE(f.geom[0], 4); b.writeDoubleLE(f.geom[1], 12); return { b, box: [f.geom[0], f.geom[1], f.geom[0], f.geom[1]] } }
    // anéis: externos em sentido horário, furos anti-horário (x = lng, y = lat)
    const aneis = poligonos(f.geom).flatMap(p => p.map((r, i) => { const horario = areaAnel(r) > 0; return (i === 0) === horario ? r : [...r].reverse() }))
    const n = aneis.reduce((s, r) => s + r.length, 0), b = Buffer.alloc(44 + 4 * aneis.length + 16 * n)
    const xs = aneis.flat().map(p => p[0]), ys = aneis.flat().map(p => p[1]), box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    b.writeInt32LE(5, 0); box.forEach((v, i) => b.writeDoubleLE(v, 4 + 8 * i)); b.writeInt32LE(aneis.length, 36); b.writeInt32LE(n, 40)
    let k = 0; aneis.forEach((r, i) => { b.writeInt32LE(k, 44 + 4 * i); k += r.length })
    let o = 44 + 4 * aneis.length; for (const [x, y] of aneis.flat()) { b.writeDoubleLE(x, o); b.writeDoubleLE(y, o + 8); o += 16 }
    return { b, box }
  })
  const box = reg.reduce((m, r) => [Math.min(m[0], r.box[0]), Math.min(m[1], r.box[1]), Math.max(m[2], r.box[2]), Math.max(m[3], r.box[3])], [Infinity, Infinity, -Infinity, -Infinity])
  const cab = (len) => { const h = Buffer.alloc(100); h.writeInt32BE(9994, 0); h.writeInt32BE(len / 2, 24); h.writeInt32LE(1000, 28); h.writeInt32LE(tipo, 32); box.forEach((v, i) => h.writeDoubleLE(Number.isFinite(v) ? v : 0, 36 + 8 * i)); return h }
  const partesShp = [], partesShx = []
  let off = 100
  reg.forEach((r, i) => { const rh = Buffer.alloc(8); rh.writeInt32BE(i + 1, 0); rh.writeInt32BE(r.b.length / 2, 4); partesShp.push(rh, r.b); const x = Buffer.alloc(8); x.writeInt32BE(off / 2, 0); x.writeInt32BE(r.b.length / 2, 4); partesShx.push(x); off += 8 + r.b.length })
  const shp = Buffer.concat([cab(off), ...partesShp]), shx = Buffer.concat([cab(100 + 8 * reg.length), ...partesShx])
  // DBF (dBASE III), texto em Latin-1
  const tamReg = 1 + campos.reduce((s, c) => s + c.tam, 0), hdrLen = 32 + 32 * campos.length + 1
  const dbf = Buffer.alloc(hdrLen + tamReg * feicoes.length + 1, 0x20)
  const d = new Date(); dbf[0] = 3; dbf[1] = d.getFullYear() - 1900; dbf[2] = d.getMonth() + 1; dbf[3] = d.getDate()
  dbf.writeUInt32LE(feicoes.length, 4); dbf.writeUInt16LE(hdrLen, 8); dbf.writeUInt16LE(tamReg, 10); dbf.fill(0, 12, 32)
  campos.forEach((c, i) => { const o = 32 + 32 * i; dbf.fill(0, o, o + 32); dbf.write(c.nome.slice(0, 10), o, 'latin1'); dbf.write(c.tipo, o + 11, 'latin1'); dbf[o + 16] = c.tam; dbf[o + 17] = c.dec || 0 })
  dbf[hdrLen - 1] = 0x0d
  feicoes.forEach((f, i) => {
    let o = hdrLen + i * tamReg + 1
    for (const c of campos) {
      const v = f.atrib[c.nome]
      const t = c.tipo === 'N' ? (v == null ? '' : Number(v).toFixed(c.dec || 0)).padStart(c.tam).slice(-c.tam) : String(v ?? '').normalize('NFC').slice(0, c.tam).padEnd(c.tam)
      dbf.write(t, o, 'latin1'); o += c.tam
    }
  })
  dbf[dbf.length - 1] = 0x1a
  return { shp, shx, dbf }
}
export function shapefileZip(im, per, geom, { uso = null } = {}) {
  const base = 'imovel'
  const arqs = []
  const add = (nome, tipo, feicoes, campos) => { const s = shapefile(tipo, feicoes, campos); arqs.push({ nome: `${nome}.shp`, dados: s.shp }, { nome: `${nome}.shx`, dados: s.shx }, { nome: `${nome}.dbf`, dados: s.dbf }, { nome: `${nome}.prj`, dados: PRJ }, { nome: `${nome}.cpg`, dados: 'ISO-8859-1' }) }
  add(`${base}_perimetro`, 5, [{ geom, atrib: { nome: im.titulo, fonte: im.fonte, municipio: im.municipio, matricula: im.matricula || '', car: im.car || '', area_ha: per.areaHa, perim_m: per.perimetroM } }],
    [{ nome: 'nome', tipo: 'C', tam: 100 }, { nome: 'fonte', tipo: 'C', tam: 8 }, { nome: 'municipio', tipo: 'C', tam: 40 }, { nome: 'matricula', tipo: 'C', tam: 60 }, { nome: 'car', tipo: 'C', tam: 60 }, { nome: 'area_ha', tipo: 'N', tam: 14, dec: 4 }, { nome: 'perim_m', tipo: 'N', tam: 14, dec: 2 }])
  if (uso?.classes?.length) add(`${base}_uso_do_solo`, 5, uso.classes.map(c => ({ geom: c.geom, atrib: { classe: c.id, descricao: c.rotulo, area_ha: c.areaHa, pct: c.pct } })),
    [{ nome: 'classe', tipo: 'C', tam: 14 }, { nome: 'descricao', tipo: 'C', tam: 80 }, { nome: 'area_ha', tipo: 'N', tam: 14, dec: 2 }, { nome: 'pct', tipo: 'N', tam: 6, dec: 1 }])
  add(`${base}_vertices`, 1, per.glebas.flatMap(g => g.vertices.map((v, i) => ({ geom: [v.lng, v.lat], atrib: { vertice: v.nome, n_utm: v.u[1], e_utm: v.u[0], azimute: azimuteTexto(g.lados[i].az), dist_m: g.lados[i].dist } }))),
    [{ nome: 'vertice', tipo: 'C', tam: 8 }, { nome: 'n_utm', tipo: 'N', tam: 14, dec: 3 }, { nome: 'e_utm', tipo: 'N', tam: 14, dec: 3 }, { nome: 'azimute', tipo: 'C', tam: 14 }, { nome: 'dist_m', tipo: 'N', tam: 12, dec: 2 }])
  return zip(arqs)
}
