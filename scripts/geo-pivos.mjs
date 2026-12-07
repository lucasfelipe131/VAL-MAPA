// VAL Geomap — pivôs centrais de irrigação no RS (ANA e Embrapa, mapeamento por satélite; camada de 2019 com o ano em
// que cada pivô aparece pela primeira vez, de 1985 a 2019). Fonte: SNIRH, dados abertos da ANA (ArcGIS REST).
//
//   node scripts/geo-pivos.mjs            grava data/geo/pivos-rs.json.gz
//
// Cada pivô: [lng, lat do centro, hectares, código IBGE, ano, anel simplificado como [lng, lat, lng, lat, ...]].
// O serviço não pagina: os IDs vêm primeiro e as geometrias em lotes.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const destino = path.join(raiz, 'data', 'geo', 'pivos-rs.json.gz')
const URL_CAMADA = 'https://www.snirh.gov.br/arcgis/rest/services/SPR/Irrigada_por_Pivos_Mapiados/MapServer/0/query'
const ONDE = "CD_GEOCMU LIKE '43%'"

async function pedir(params, tentativas = 4) {
  for (let t = 1; t <= tentativas; t++) {
    try {
      const r = await fetch(URL_CAMADA, { method: 'POST', body: new URLSearchParams({ ...params, f: 'json' }), signal: AbortSignal.timeout(120000) })
      if (r.ok) { const j = await r.json(); if (!j.error) return j; console.log(`  erro do serviço: ${j.error.message}`) }
    } catch (e) { console.log(`  tentativa ${t}: ${e.message}`) }
    await new Promise(ok => setTimeout(ok, 4000 * t))
  }
  throw new Error('SNIRH sem resposta')
}

// Douglas-Peucker num anel [[x, y], ...]
function simplificar(pts, tol) {
  if (pts.length <= 8) return pts
  const d2 = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy; let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1]; return x * x + y * y }
  const manter = new Uint8Array(pts.length); manter[0] = manter[pts.length - 1] = 1
  const pilha = [[0, pts.length - 1]]
  while (pilha.length) {
    const [i, j] = pilha.pop(); let m = -1, dm = tol * tol
    for (let k = i + 1; k < j; k++) { const x = d2(pts[k], pts[i], pts[j]); if (x > dm) { dm = x; m = k } }
    if (m > 0) { manter[m] = 1; pilha.push([i, m], [m, j]) }
  }
  return pts.filter((_, k) => manter[k])
}
// centro pela área (fórmula do polígono); anel degenerado cai na média dos vértices
function centro(anel) {
  let a = 0, cx = 0, cy = 0
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const f = anel[j][0] * anel[i][1] - anel[i][0] * anel[j][1]; a += f; cx += (anel[j][0] + anel[i][0]) * f; cy += (anel[j][1] + anel[i][1]) * f }
  if (Math.abs(a) < 1e-12) return [anel.reduce((s, p) => s + p[0], 0) / anel.length, anel.reduce((s, p) => s + p[1], 0) / anel.length]
  return [cx / (3 * a), cy / (3 * a)]
}

const r5 = v => Math.round(v * 1e5) / 1e5
const { objectIds = [] } = await pedir({ where: ONDE, returnIdsOnly: 'true' })
console.log(`pivôs no RS: ${objectIds.length}`)
const pivos = [], LOTE = 250
for (let i = 0; i < objectIds.length; i += LOTE) {
  const j = await pedir({ objectIds: objectIds.slice(i, i + LOTE).join(','), outFields: 'HECTARES,CD_GEOCMU,ANO', returnGeometry: 'true', outSR: '4326', geometryPrecision: '6' })
  for (const f of j.features || []) {
    const anel = f.geometry?.rings?.sort((x, y) => y.length - x.length)[0]; if (!anel || anel.length < 4) continue
    const s = simplificar(anel, 0.00004), c = centro(anel)
    pivos.push([r5(c[0]), r5(c[1]), Math.round((f.attributes.HECTARES || 0) * 100) / 100, String(f.attributes.CD_GEOCMU || ''), Number(f.attributes.ANO) || null, s.flatMap(p => [r5(p[0]), r5(p[1])])])
  }
  process.stdout.write(`\r  ${Math.min(i + LOTE, objectIds.length)}/${objectIds.length}`)
}
console.log('')
// a camada repete o mesmo pivô em cada levantamento (2000, 2005, 2010, 2014, 2017, 2019): junta pelo centro (até 120 m),
// fica com o desenho mais recente e guarda o primeiro e o último ano em que aparece. Polígono com menos de 1 ha é ruído.
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 110.57)
const grade = new Map(), unicos = []
for (const p of pivos.filter(p => p[2] >= 1).sort((x, y) => (y[4] || 0) - (x[4] || 0))) {
  const gx = Math.floor(p[0] / 0.01), gy = Math.floor(p[1] / 0.01)
  let igual = null
  for (let dx = -1; dx <= 1 && !igual; dx++) for (let dy = -1; dy <= 1 && !igual; dy++) for (const u of grade.get(`${gx + dx}|${gy + dy}`) || []) if (km(u, p) <= 0.12) { igual = u; break }
  if (igual) { igual[4] = Math.min(igual[4] || p[4], p[4] || igual[4]); continue }
  const u = [p[0], p[1], p[2], p[3], p[4], p[4], p[5]]   // [lng, lat, ha, cod, primeiro ano, último ano, anel]
  unicos.push(u); const k = `${gx}|${gy}`; if (!grade.has(k)) grade.set(k, []); grade.get(k).push(u)
}
const ultimo = Math.max(...unicos.map(u => u[5] || 0))
console.log(`${pivos.length} desenhos → ${unicos.length} pivôs (${unicos.filter(u => u[5] === ultimo).length} no levantamento de ${ultimo})`)
const fonte = `ANA e Embrapa, levantamento de pivôs centrais de irrigação por satélite (SNIRH; levantamentos de 2000 a ${ultimo}), baixado em ${new Date().toISOString().slice(0, 10)}`
fs.writeFileSync(destino, zlib.gzipSync(JSON.stringify({ fonte, geradoEm: new Date().toISOString(), ultimoLevantamento: ultimo, campos: ['lng', 'lat', 'hectares', 'codigoIbge', 'primeiroAno', 'ultimoAno', 'anel'], pivos: unicos })))
console.log(`gravado ${path.relative(raiz, destino)}: ${unicos.length} pivôs, ${Math.round(unicos.reduce((s, p) => s + p[2], 0)).toLocaleString('pt-BR')} ha, ${(fs.statSync(destino).size / 1024).toFixed(0)} KB`)
