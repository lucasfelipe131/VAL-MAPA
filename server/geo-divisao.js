// VAL Geomap — núcleo geométrico da divisão do CAR em matrículas: recorte, fragmentos e cortes por área.
// Tudo é calculado em metros (UTM SIRGAS 2000 do centro da geometria de entrada) com polygon-clipping e devolvido
// em lat/long. Resultado menor que 0,01 ha é lasca de recorte: vira null / some. Funções puras.
import polygonClipping from 'polygon-clipping'
import { paraUTM, deUTM, fusoUTM } from './geo-exportar.js'

const LASCA_HA = 0.01
const partes = g => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [])
const areaAnel = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s) / 2 }
const areaPoligonoM2 = p => areaAnel(p[0]) - p.slice(1).reduce((s, r) => s + areaAnel(r), 0)
const areaMultiHa = mp => mp.reduce((s, p) => s + areaPoligonoM2(p), 0) / 10000

// fuso e plano de metros a partir do centro da caixa das coordenadas
function plano(...geoms) {
  const pts = geoms.flatMap(g => partes(g).flatMap(p => p[0] || []))
  if (!pts.length) return null
  const lng = (Math.min(...pts.map(p => p[0])) + Math.max(...pts.map(p => p[0]))) / 2
  const fuso = fusoUTM(lng)
  return { fuso, xy: g => partes(g).map(p => p.map(r => r.map(([x, y]) => paraUTM(x, y, fuso)))) }
}
const aGeom = (mp, fuso) => {
  const ps = mp.map(p => p.map(r => r.map(([e, n]) => deUTM(e, n, fuso))))
  return ps.length === 1 ? { type: 'Polygon', coordinates: ps[0] } : { type: 'MultiPolygon', coordinates: ps }
}
const final = (mp, fuso) => (areaMultiHa(mp) < LASCA_HA ? null : aGeom(mp, fuso))

export function areaHaGeom(geom) {
  const pl = plano(geom); return pl ? areaMultiHa(pl.xy(geom)) : 0
}
export function recortar(a, b) {
  const pl = plano(a, b); if (!pl) return null
  return final(polygonClipping.intersection(pl.xy(a), pl.xy(b)), pl.fuso)
}
export function tirar(a, ...bs) {
  const pl = plano(a, ...bs); if (!pl) return null
  return final(polygonClipping.difference(pl.xy(a), ...bs.map(pl.xy)), pl.fuso)
}
export function unir(...gs) {
  const pl = plano(...gs); if (!pl) return null
  const [p, ...r] = gs.map(pl.xy)
  return final(polygonClipping.union(p, ...r), pl.fuso)
}
// pedaços de um multipolígono, sem lascas, do maior para o menor
export function fragmentos(geom) {
  const pl = plano(geom); if (!pl) return []
  return pl.xy(geom).map(p => ({ p, ha: areaPoligonoM2(p) / 10000 })).filter(x => x.ha >= LASCA_HA)
    .sort((x, y) => y.ha - x.ha).map(x => ({ type: 'Polygon', coordinates: x.p.map(r => r.map(([e, n]) => deUTM(e, n, pl.fuso))) }))
}

// ---------------------------------------------------------------------------------------------
// Cortes: retas a→b (em lng/lat); a peça anterior fica à esquerda de a→b
// ---------------------------------------------------------------------------------------------
// semiplano à esquerda de a→b (metros) como retângulo grande
function semiplano(a, b, R) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L, nx = -uy, ny = ux
  const p1 = [a[0] - ux * R, a[1] - uy * R], p2 = [b[0] + ux * R, b[1] + uy * R]
  return [[[p1, p2, [p2[0] + nx * R, p2[1] + ny * R], [p1[0] + nx * R, p1[1] + ny * R], p1]]]
}
const caixa = mp => { const pts = mp.flatMap(p => p[0]); const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } }
const raio = mp => { const c = caixa(mp); return 10 * Math.hypot(c.x1 - c.x0, c.y1 - c.y0) || 1 }
const VETOR = { 'norte-sul': [0, -1], 'leste-oeste': [1, 0] }

// reta (em metros) perpendicular ao avanço d, na posição t, cobrindo a caixa
function retaEm(d, t, mp) {
  const c = caixa(mp), diag = Math.hypot(c.x1 - c.x0, c.y1 - c.y0), tx = -d[1], ty = d[0]
  const cx = d[0] * t, cy = d[1] * t   // ponto da reta mais perto da origem
  // desloca o centro da reta para o meio da caixa ao longo da tangente
  const m = ((c.x0 + c.x1) / 2) * tx + ((c.y0 + c.y1) / 2) * ty
  const px = cx + tx * m, py = cy + ty * m
  return { a: [px - tx * diag, py - ty * diag], b: [px + tx * diag, py + ty * diag] }
}
const xyCorte = (c, fuso) => ({ a: paraUTM(c.a[0], c.a[1], fuso), b: paraUTM(c.b[0], c.b[1], fuso) })
const lngLat = (p, fuso) => deUTM(p[0], p[1], fuso)

export function cortarPorArea(frag, alvosHa, eixo) {
  const pl = plano(frag); if (!pl) return { pecas: [], cortes: [] }
  const mp = pl.xy(frag), R = raio(mp), d = VETOR[eixo]
  if (!d) throw new Error(`eixo inválido: ${eixo}`)
  const proj = mp.flatMap(p => p[0]).map(([x, y]) => x * d[0] + y * d[1])
  const min = Math.min(...proj), max = Math.max(...proj)
  const areaAte = t => { const r = retaEm(d, t, mp); return areaMultiHa(polygonClipping.intersection(mp, semiplano(r.a, r.b, R))) }
  const cortes = []; let acum = 0
  for (const alvo of alvosHa) {
    acum += alvo
    let lo = min, hi = max
    for (let i = 0; i < 40; i++) { const t = (lo + hi) / 2; if (areaAte(t) < acum) lo = t; else hi = t }
    const r = retaEm(d, (lo + hi) / 2, mp)
    cortes.push({ a: lngLat(r.a, pl.fuso), b: lngLat(r.b, pl.fuso) })
  }
  return { pecas: aplicarCortes(frag, cortes), cortes }
}

// peça k = resto ∩ semiplano à esquerda do corte k; a última peça é o resto
export function aplicarCortes(frag, cortes) {
  const pl = plano(frag); if (!pl) return []
  let resto = pl.xy(frag); const R = raio(resto), pecas = []
  for (const c of cortes) {
    const { a, b } = xyCorte(c, pl.fuso), s = semiplano(a, b, R)
    pecas.push(final(polygonClipping.intersection(resto, s), pl.fuso))
    resto = polygonClipping.difference(resto, s)
  }
  pecas.push(final(resto, pl.fuso))
  return pecas
}

// mantém o ângulo do corte k e desliza a reta até a peça k ter alvoHa
export function ajustarCorte(frag, cortes, k, alvoHa) {
  const pl = plano(frag); if (!pl || !cortes?.[k]) return null
  let resto = pl.xy(frag); const R = raio(resto)
  for (let i = 0; i < k; i++) { const { a, b } = xyCorte(cortes[i], pl.fuso); resto = polygonClipping.difference(resto, semiplano(a, b, R)) }
  const { a, b } = xyCorte(cortes[k], pl.fuso), L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L
  const desloca = s => [[a[0] + nx * s, a[1] + ny * s], [b[0] + nx * s, b[1] + ny * s]]
  const areaCom = s => { const [p, q] = desloca(s); return areaMultiHa(polygonClipping.intersection(resto, semiplano(p, q, R))) }
  let lo = -R / 10, hi = R / 10   // mover a reta para a esquerda (s > 0) diminui a peça à esquerda
  for (let i = 0; i < 40; i++) { const s = (lo + hi) / 2; if (areaCom(s) > alvoHa) lo = s; else hi = s }
  const [p, q] = desloca((lo + hi) / 2)
  return { a: lngLat(p, pl.fuso), b: lngLat(q, pl.fuso) }
}
