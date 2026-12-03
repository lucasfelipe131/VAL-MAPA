// VAL Geomap — relevo por imóvel e município: altitude e declividade (Copernicus DEM GLO-30, ESA, dados abertos).
//
//   node --max-old-space-size=4096 scripts/geo-relevo.mjs <pasta com os .tif do Copernicus DEM>
//
// Os arquivos (1° × 1°, 1 segundo de arco ≈ 30 m) vêm de https://copernicus-dem-30m.s3.amazonaws.com/ — um por
// quadrado, nome Copernicus_DSM_COG_10_S{lat}_00_W{lon}_00_DEM.tif (canto sudoeste). Para cada arquivo: declividade
// pelo método de Horn, em %, e as classes da Embrapa ajustadas para máquina (0–3 plano, 3–8 suave ondulado, 8–12,
// 12–20, 20–45, acima de 45). Cada imóvel recebe os hectares de cada classe, a altitude média, mínima e máxima e a
// declividade média; o mesmo para os municípios. É um modelo de superfície (inclui a copa das matas).
// Gera data/geo/relevo-imoveis.tsv.gz.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromFile } from 'geotiff'
import zlib from 'node:zlib'
import { poligonos, gravarTsv } from './geo-grade.mjs'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirGeo = path.join(raiz, 'data', 'geo')
const pasta = process.argv[2]
if (!pasta || !fs.existsSync(pasta)) { console.error('Uso: node scripts/geo-relevo.mjs <pasta com os .tif>'); process.exit(1) }
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`
export const LIMITES = [3, 8, 12, 20, 45]   // % de declividade
const N = 3600, PASSO = 1 / N

// quadrados disponíveis: "lat|lon" do canto sudoeste
const quadros = new Map()
for (const f of fs.readdirSync(pasta)) { const m = f.match(/_([NS])(\d+)_00_([EW])(\d+)_00_DEM\.tif$/); if (m) quadros.set(`${(m[1] === 'S' ? -1 : 1) * Number(m[2])}|${(m[3] === 'W' ? -1 : 1) * Number(m[4])}`, path.join(pasta, f)) }
console.log(`${quadros.size} arquivos do DEM`)

// --- lê um quadrado e calcula a classe de declividade (uint8) e a altitude (int16) ---------------------------
async function processarQuadro(arq, lat0) {
  const img = await (await fromFile(arq)).getImage()
  const [z] = await img.readRasters({ samples: [0] })
  const W = img.getWidth(), H = img.getHeight()
  const classe = new Uint8Array(W * H), alt = new Int16Array(W * H), decl = new Uint8Array(W * H)
  const dyM = 110574 * PASSO
  for (let r = 0; r < H; r++) {
    const lat = lat0 + 1 - (r + 0.5) / H, dxM = 111320 * Math.cos(lat * Math.PI / 180) * PASSO
    const ra = r > 0 ? r - 1 : r, rb = r < H - 1 ? r + 1 : r
    for (let c = 0; c < W; c++) {
      const ca = c > 0 ? c - 1 : c, cb = c < W - 1 ? c + 1 : c
      const a = z[ra * W + ca], b = z[ra * W + c], cc = z[ra * W + cb], d = z[r * W + ca], f = z[r * W + cb], g = z[rb * W + ca], h = z[rb * W + c], i = z[rb * W + cb]
      const dzdx = ((cc + 2 * f + i) - (a + 2 * d + g)) / (8 * dxM * ((cb - ca) / 2 || 1)), dzdy = ((g + 2 * h + i) - (a + 2 * b + cc)) / (8 * dyM * ((rb - ra) / 2 || 1))
      const s = Math.min(250, Math.sqrt(dzdx * dzdx + dzdy * dzdy) * 100)
      let k = 0; while (k < LIMITES.length && s >= LIMITES[k]) k++
      const p = r * W + c
      classe[p] = k; decl[p] = Math.round(s); alt[p] = Math.round(z[p])
    }
  }
  return { W, H, classe, alt, decl }
}
const cache = new Map()
async function quadro(chave) {
  if (cache.has(chave)) return cache.get(chave)
  const arq = quadros.get(chave); let q = null
  if (arq) q = await processarQuadro(arq, Number(chave.split('|')[0]))
  if (cache.size >= 8) cache.delete(cache.keys().next().value)
  cache.set(chave, q)
  return q
}

// --- soma do polígono em cada quadrado que ele toca ------------------------------------------------------------
// acumulador: [ha classe 0..5, soma altitude×ha, soma declividade×ha, altitude mínima, altitude máxima]
const novoAcc = () => { const a = new Float64Array(10); a[8] = Infinity; a[9] = -Infinity; return a }
function somarNoQuadro(q, lat0, lon0, geom, acc) {
  for (const p of poligonos(geom)) {
    const arestas = []; let rmin = Infinity, rmax = -Infinity
    for (const anel of p) for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const ax = (anel[j][0] - lon0) * N, ay = (lat0 + 1 - anel[j][1]) * N, bx = (anel[i][0] - lon0) * N, by = (lat0 + 1 - anel[i][1]) * N
      if (ay === by) continue
      arestas.push(ax, ay, bx, by); rmin = Math.min(rmin, ay, by); rmax = Math.max(rmax, ay, by)
    }
    const r0 = Math.max(0, Math.ceil(rmin - 0.5)), r1 = Math.min(q.H - 1, Math.floor(rmax - 0.5))
    for (let r = r0; r <= r1; r++) {
      const yc = r + 0.5, xs = []
      for (let k = 0; k < arestas.length; k += 4) { const ay = arestas[k + 1], by = arestas[k + 3]; if ((ay > yc) !== (by > yc)) xs.push(arestas[k] + (yc - ay) * (arestas[k + 2] - arestas[k]) / (by - ay)) }
      if (xs.length < 2) continue
      xs.sort((a, b) => a - b)
      const lat = lat0 + 1 - (r + 0.5) / N, ha = PASSO * 111320 * Math.cos(lat * Math.PI / 180) * PASSO * 110574 / 10000
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(q.W - 1, Math.floor(xs[k + 1] - 0.5))
        for (let c = c0; c <= c1; c++) {
          const i = r * q.W + c, a = q.alt[i]
          acc[q.classe[i]] += ha; acc[6] += a * ha; acc[7] += q.decl[i] * ha
          if (a < acc[8]) acc[8] = a; if (a > acc[9]) acc[9] = a
        }
      }
    }
  }
}
const caixaDe = geom => { let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity; for (const p of poligonos(geom)) for (const [x, y] of p[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y } return [w, s, e, n] }
const quadrosDa = ([w, s, e, n]) => { const l = []; for (let la = Math.floor(s); la <= Math.floor(n); la++) for (let lo = Math.floor(w); lo <= Math.floor(e); lo++) l.push(`${la}|${lo}`); return l }
const r1 = v => Math.round(v * 10) / 10
const fechar = acc => {
  const ha = acc.slice(0, 6).reduce((s, v) => s + v, 0); if (!(ha > 0)) return null
  return [...[...acc.slice(0, 6)].map(r1), Math.round(acc[6] / ha), Math.round(acc[8]), Math.round(acc[9]), r1(acc[7] / ha)]
}

// imóveis agrupados pelo quadrado (para ler cada arquivo do DEM uma vez só): guarda só onde está cada geometria
// nos arquivos descompactados (fora do heap), não o texto
const porQuadro = new Map(), geoms = [], bufs = []
for (const nome of fs.readdirSync(dirGeo).filter(x => /^imoveis.*\.ndjson\.gz$/.test(x)).sort()) {
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(dirGeo, nome))), f = bufs.push(buf) - 1
  let ini = buf.indexOf(10) + 1
  while (ini < buf.length) {
    let fim = buf.indexOf(10, ini); if (fim < 0) fim = buf.length
    const tab = buf.indexOf(9, ini)
    if (tab > ini && tab < fim) {
      const props = JSON.parse(buf.toString('utf8', ini, tab)), i = geoms.push({ id: props.id, f, s: tab + 1, e: fim }) - 1
      for (const k of quadrosDa(props.b || caixaDe(JSON.parse(buf.toString('utf8', tab + 1, fim))))) { if (!porQuadro.has(k)) porQuadro.set(k, []); porQuadro.get(k).push(i) }
    }
    ini = fim + 1
  }
}
const geomDe = it => JSON.parse(bufs[it.f].toString('utf8', it.s, it.e))
console.log(`${geoms.length} imóveis em ${porQuadro.size} quadrados (${seg()})`)
const accs = new Map()
let feitos = 0
for (const k of [...porQuadro.keys()].sort()) {
  const q = await quadro(k); feitos++
  if (!q) continue
  const [lat0, lon0] = k.split('|').map(Number)
  for (const i of porQuadro.get(k)) { const it = geoms[i]; let a = accs.get(i); if (!a) accs.set(i, (a = novoAcc())); somarNoQuadro(q, lat0, lon0, geomDe(it), a) }
  process.stdout.write(`\r  quadrado ${feitos}/${porQuadro.size} (${seg()})`)
  cache.delete(k)   // a ordem é por quadrado: não volta a ele
}
console.log(`\rimóveis somados (${seg()})`)
const linhas = []
for (const [i, a] of accs) { const v = fechar(a); if (v) linhas.push(`${geoms[i].id}\t${v.join(',')}`) }
geoms.length = 0; bufs.length = 0
// municípios
const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
const municipios = {}, mAcc = new Map(), mPor = new Map()
for (const f of malha.features) for (const k of quadrosDa(caixaDe(f.geometry))) { if (!mPor.has(k)) mPor.set(k, []); mPor.get(k).push(f) }
for (const k of [...mPor.keys()].sort()) {
  const q = await quadro(k); if (!q) continue
  const [lat0, lon0] = k.split('|').map(Number)
  for (const f of mPor.get(k)) { let a = mAcc.get(f.properties.code); if (!a) mAcc.set(f.properties.code, (a = novoAcc())); somarNoQuadro(q, lat0, lon0, f.geometry, a) }
  cache.delete(k)
}
for (const [cod, a] of mAcc) { const v = fechar(a); if (v) municipios[cod] = v }
console.log(`municípios: ${Object.keys(municipios).length} (${seg()})`)
const cab = { fonte: 'Copernicus DEM GLO-30 (ESA), modelo de superfície de 30 m; declividade pelo método de Horn', classes: ['0–3%', '3–8%', '8–12%', '12–20%', '20–45%', '45%+'],
  campos: ['ha 0–3%', 'ha 3–8%', 'ha 8–12%', 'ha 12–20%', 'ha 20–45%', 'ha 45%+', 'altitude média', 'altitude mínima', 'altitude máxima', 'declividade média %'], municipios, geradoEm: new Date().toISOString() }
const tam = gravarTsv(path.join(dirGeo, 'relevo-imoveis.tsv.gz'), cab, linhas)
console.log(`gravado data/geo/relevo-imoveis.tsv.gz: ${linhas.length} imóveis (${(tam / 1048576).toFixed(1)} MB, ${seg()})`)
