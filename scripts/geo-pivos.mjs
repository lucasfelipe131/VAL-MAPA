// VAL Geomap — pivôs centrais de irrigação no RS, juntando três fontes de satélite:
//   1. ANA e Embrapa (SNIRH, ArcGIS REST): levantamentos de 1985 a 2019, com o ano em que cada pivô aparece pela primeira vez
//   2. ANA e INPE, levantamento de 2022 (shapefile do catálogo de metadados da ANA): o desenho mais recente de cada pivô,
//      o município e a dinâmica de safra (simples, dupla, tripla...)
//   3. MapBiomas Coleção 11, mapa anual "Sistema de Irrigação" (30 m): confirma quais pivôs ainda aparecem no ano do mapa
//      e acha os pivôs novos que não estavam em 2022
//
//   node --max-old-space-size=4096 scripts/geo-pivos.mjs [--ana2022 <pasta>] [--mapbiomas <irrigacao.tif>] [--ano-mapbiomas 2025]
//
//   --ana2022     pasta com ANA_PivosCentrais_2022_BR_env.shp/.shx/.dbf (zip "Pivôs Mapeados em 2022" em
//                 metadados.snirh.gov.br, registro e2d38e3f-5e62-41ad-87ab-990490841073)
//   --mapbiomas   GeoTIFF do RS da plataforma do MapBiomas (Downloads → Gerar mapa personalizado → Rio Grande do Sul →
//                 Agricultura → Sistema de Irrigação; o ano é o do mapa)
//
// Grava data/geo/pivos-rs.json.gz. Cada pivô: [lng, lat do centro, hectares, código IBGE, primeiro ano, último ano em que
// aparece, anel simplificado [lng, lat, lng, lat, ...], fonte do desenho, dinâmica de safra de 2022, fração do pivô que o
// MapBiomas marca como pivô no ano do mapa (0 a 1; null sem o mapa)].
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const destino = path.join(raiz, 'data', 'geo', 'pivos-rs.json.gz')
const args = process.argv.slice(2)
const arg = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null }
const dirAna22 = arg('--ana2022'), tifMb = arg('--mapbiomas'), anoMb = Number(arg('--ano-mapbiomas') || 2025)
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// pivô visto pelo MapBiomas: ao menos esta fração do desenho marcada como pivô no mapa do ano
const VISTO_MB = 0.3
// pivô novo do MapBiomas: mancha de pivô fora dos desenhos conhecidos com ao menos esta área e este preenchimento da caixa
// (círculo = 0,785; faixa estreita de arroz ou borda de pivô conhecido fica abaixo)
const NOVO_MIN_HA = 8, NOVO_MIN_PREENCHE = 0.5
// mesmo pivô em levantamentos diferentes: centros a até 150 m
const MESMO_KM = 0.15

const r5 = v => Math.round(v * 1e5) / 1e5
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 110.57)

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
const anelPlano = anel => simplificar(anel, 0.00004).flatMap(p => [r5(p[0]), r5(p[1])])
const anelDe = plano => { const a = []; for (let k = 0; k + 1 < plano.length; k += 2) a.push([plano[k], plano[k + 1]]); return a }

// índice espacial simples (células de 0,01°) para achar o mesmo pivô em outra fonte
function indice(lista) {
  const g = new Map()
  for (const p of lista) { const k = `${Math.floor(p[0] / 0.01)}|${Math.floor(p[1] / 0.01)}`; if (!g.has(k)) g.set(k, []); g.get(k).push(p) }
  return pt => {
    let melhor = null, dm = MESMO_KM
    const gx = Math.floor(pt[0] / 0.01), gy = Math.floor(pt[1] / 0.01)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const u of g.get(`${gx + dx}|${gy + dy}`) || []) { const d = km(u, pt); if (d <= dm) { dm = d; melhor = u } }
    return melhor
  }
}

// --- 1) histórico ANA e Embrapa (SNIRH) --------------------------------------------------------------------------
const URL_CAMADA = 'https://www.snirh.gov.br/arcgis/rest/services/SPR/Irrigada_por_Pivos_Mapiados/MapServer/0/query'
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
const { objectIds = [] } = await pedir({ where: "CD_GEOCMU LIKE '43%'", returnIdsOnly: 'true' })
console.log(`ANA e Embrapa (SNIRH): ${objectIds.length} desenhos no RS`)
const desenhos = [], LOTE = 250
for (let i = 0; i < objectIds.length; i += LOTE) {
  const j = await pedir({ objectIds: objectIds.slice(i, i + LOTE).join(','), outFields: 'HECTARES,CD_GEOCMU,ANO', returnGeometry: 'true', outSR: '4326', geometryPrecision: '6' })
  for (const f of j.features || []) {
    const anel = f.geometry?.rings?.sort((x, y) => y.length - x.length)[0]; if (!anel || anel.length < 4) continue
    const c = centro(anel)
    desenhos.push([r5(c[0]), r5(c[1]), Math.round((f.attributes.HECTARES || 0) * 100) / 100, String(f.attributes.CD_GEOCMU || ''), Number(f.attributes.ANO) || null, anelPlano(anel)])
  }
  process.stdout.write(`\r  ${Math.min(i + LOTE, objectIds.length)}/${objectIds.length}`)
}
console.log('')
// a camada repete o mesmo pivô em cada levantamento: junta pelo centro, fica com o desenho mais recente e guarda o
// primeiro e o último ano em que aparece. Polígono com menos de 1 ha é ruído.
const historico = []
{
  const g = new Map(), add = u => { const k = `${Math.floor(u[0] / 0.01)}|${Math.floor(u[1] / 0.01)}`; if (!g.has(k)) g.set(k, []); g.get(k).push(u); historico.push(u) }
  const perto = pt => { let m = null, dm = 0.12; const gx = Math.floor(pt[0] / 0.01), gy = Math.floor(pt[1] / 0.01); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const u of g.get(`${gx + dx}|${gy + dy}`) || []) { const d = km(u, pt); if (d <= dm) { dm = d; m = u } } return m }
  for (const p of desenhos.filter(p => p[2] >= 1).sort((x, y) => (y[4] || 0) - (x[4] || 0))) {
    const igual = perto(p)
    if (igual) { igual[4] = Math.min(igual[4] || p[4], p[4] || igual[4]); continue }
    add([p[0], p[1], p[2], p[3], p[4], p[4], p[5]])   // [lng, lat, ha, cod, primeiro ano, último ano, anel]
  }
}
const ultimoHist = Math.max(...historico.map(u => u[5] || 0))
console.log(`  ${desenhos.length} desenhos → ${historico.length} pivôs (último levantamento ${ultimoHist}) (${seg()})`)

// --- 2) levantamento ANA e INPE de 2022 (shapefile) -----------------------------------------------------------------
const pivos = []   // [lng, lat, ha, cod, primeiro, último, anel, fonte, safra, mb]
const safras = {}
let ultimoLevantamento = ultimoHist
if (dirAna22) {
  const base = path.join(dirAna22, 'ANA_PivosCentrais_2022_BR_env')
  const shp = fs.readFileSync(`${base}.shp`), shx = fs.readFileSync(`${base}.shx`), dbf = fs.readFileSync(`${base}.dbf`)
  const nReg = dbf.readUInt32LE(4), hl = dbf.readUInt16LE(8), rl = dbf.readUInt16LE(10), campos = {}
  for (let o = 32, pos = 1; o < hl - 1 && dbf[o] !== 0x0d; o += 32) { campos[dbf.toString('latin1', o, o + 11).replace(/\0.*$/, '')] = { pos, len: dbf[o + 16] }; pos += dbf[o + 16] }
  const val = (i, k) => { const c = campos[k]; return dbf.toString('utf8', hl + i * rl + c.pos, hl + i * rl + c.pos + c.len).trim() }
  const achar = indice(historico), usados = new Set()
  for (let i = 0; i < nReg; i++) {
    if (val(i, 'UF') !== 'RS') continue
    const off = shx.readUInt32BE(100 + i * 8) * 2 + 8
    if (shp.readInt32LE(off) !== 5) continue
    const nParts = shp.readInt32LE(off + 36), nPts = shp.readInt32LE(off + 40), pOff = off + 44 + nParts * 4
    let anel = []
    for (let k = 0; k < nParts; k++) {
      const ini = shp.readInt32LE(off + 44 + k * 4), fim = k + 1 < nParts ? shp.readInt32LE(off + 44 + (k + 1) * 4) : nPts
      if (fim - ini > anel.length) { anel = []; for (let q = ini; q < fim; q++) anel.push([shp.readDoubleLE(pOff + q * 16), shp.readDoubleLE(pOff + q * 16 + 8)]) }
    }
    const ha = Math.round(Number(val(i, 'Hectares')) * 100) / 100
    if (anel.length < 4 || !(ha >= 1)) continue
    const c = [r5(centro(anel)[0]), r5(centro(anel)[1])]
    const h = achar(c); if (h) usados.add(h)
    const din = val(i, 'din_class'); if (din) safras[din] = val(i, 'din_classF')
    pivos.push([c[0], c[1], ha, val(i, 'MUNIC_CD') || h?.[3] || '', h ? h[4] : 2022, 2022, anelPlano(anel), 'ana22', din, null])
  }
  const antigos = historico.filter(h => !usados.has(h))
  for (const h of antigos) pivos.push([...h, 'ana', '', null])
  ultimoLevantamento = 2022
  console.log(`ANA e INPE 2022: ${pivos.length - antigos.length} pivôs no RS (${usados.size} já estavam no histórico); ${antigos.length} do histórico não aparecem em 2022 (${seg()})`)
} else {
  for (const h of historico) pivos.push([...h, 'ana', '', null])
}

// --- 3) MapBiomas: pivôs que ainda aparecem no ano do mapa e pivôs novos ---------------------------------------------
let mbResumo = null
if (tifMb) {
  const { fromFile } = await import('geotiff')
  const img = await (await fromFile(tifMb)).getImage()
  const W = img.getWidth(), H = img.getHeight(), [x0, , , y0] = img.getBoundingBox(), [dx, dyNeg] = img.getResolution(), dy = Math.abs(dyNeg)
  console.log(`MapBiomas ${anoMb}: raster ${W} × ${H}, pixel ${dx.toFixed(7)}°`)
  // bit 1 = pixel de pivô no mapa; bit 2 = dentro (com folga) de um pivô conhecido; bit 4 = já visitado
  const R = new Uint8Array(W * H), conta = new Map()
  let classePivo = Number(arg('--classe-pivo') || 0)
  // lê o mapa bloco a bloco guardando a classe crua em R (cabe em um byte). O GeoTIFF do MapBiomas não grava os blocos
  // sem dado (TileByteCounts = 0, "sparse"): o leitor falha neles, e eles são zero.
  const fd = img.fileDirectory, TW = fd.TileWidth || W, TH = fd.TileLength || fd.RowsPerStrip || 512, contagens = fd.TileByteCounts || null
  const porLinha = Math.ceil(W / TW)
  for (let y = 0; y < H; y += TH) for (let x = 0; x < W; x += TW) {
    if (contagens && !contagens[Math.floor(y / TH) * porLinha + Math.floor(x / TW)]) continue
    const x1 = Math.min(W, x + TW), y1 = Math.min(H, y + TH), [b] = await img.readRasters({ window: [x, y, x1, y1], samples: [0] }), w = x1 - x
    for (let i = 0; i < b.length; i++) { const v = b[i]; if (v) { conta.set(v, (conta.get(v) || 0) + 1); R[(y + Math.floor(i / w)) * W + x + (i % w)] = v > 255 ? 255 : v } }
  }
  console.log(`  classes no mapa: ${[...conta].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${k}: ${n.toLocaleString('pt-BR')} pixels`).join(' · ')}`)
  // sem --classe-pivo: a classe que mais cai no centro dos pivôs de 2022
  const pixel = (lng, lat) => { const c = Math.floor((lng - x0) / dx), r = Math.floor((y0 - lat) / dy); return c >= 0 && c < W && r >= 0 && r < H ? r * W + c : -1 }
  if (!classePivo) {
    const votos = new Map()
    for (const p of pivos) { const i = pixel(p[0], p[1]); if (i >= 0 && R[i]) votos.set(R[i], (votos.get(R[i]) || 0) + 1) }
    classePivo = [...votos].sort((a, b) => b[1] - a[1])[0]?.[0] || 1
    console.log(`  classe de pivô: ${classePivo} (no centro dos pivôs conhecidos: ${[...votos].map(([k, n]) => `${k}=${n}`).join(', ')})`)
  }
  for (let i = 0; i < R.length; i++) R[i] = R[i] === classePivo ? 1 : 0
  const haPx = r => dx * 111320 * Math.cos((y0 - (r + 0.5) * dy) * Math.PI / 180) * dy * 110574 / 10000

  // varre os pixels de um anel (centro do pixel dentro, par-ímpar) chamando fn(i)
  function cadaPixel(anel, fn) {
    let rmin = Infinity, rmax = -Infinity; const ar = []
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const ax = (anel[j][0] - x0) / dx, ay = (y0 - anel[j][1]) / dy, bx = (anel[i][0] - x0) / dx, by = (y0 - anel[i][1]) / dy
      if (ay === by) continue
      ar.push(ax, ay, bx, by); rmin = Math.min(rmin, ay, by); rmax = Math.max(rmax, ay, by)
    }
    for (let r = Math.max(0, Math.ceil(rmin - 0.5)); r <= Math.min(H - 1, Math.floor(rmax - 0.5)); r++) {
      const yc = r + 0.5, xs = []
      for (let k = 0; k < ar.length; k += 4) { const ay = ar[k + 1], by = ar[k + 3]; if ((ay > yc) !== (by > yc)) xs.push(ar[k] + (yc - ay) * (ar[k + 2] - ar[k]) / (by - ay)) }
      xs.sort((a, b) => a - b)
      for (let k = 0; k + 1 < xs.length; k += 2) for (let c = Math.max(0, Math.ceil(xs[k] - 0.5)); c <= Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); c++) fn(r * W + c)
    }
  }
  // fração de cada pivô conhecido marcada como pivô; marca o pivô com 60 m de folga (borda do pixel de 30 m)
  for (const p of pivos) {
    const anel = anelDe(p[6]); let n = 0, s = 0
    cadaPixel(anel, i => { n++; s += R[i] & 1 })
    p[9] = n ? Math.round(s / n * 100) / 100 : 0
    const raio = Math.sqrt(p[2] * 10000 / Math.PI), f = 1 + 60 / Math.max(raio, 60)
    cadaPixel(anel.map(([x, y]) => [p[0] + (x - p[0]) * f, p[1] + (y - p[1]) * f]), i => { R[i] |= 2 })
  }
  // manchas de pivô fora dos conhecidos (vizinhança de 8): candidatas a pivô novo
  const novos = []
  const fila = new Int32Array(4_000_000)
  for (let i0 = 0; i0 < R.length; i0++) {
    if (R[i0] !== 1) continue
    let ini = 0, fim = 0, n = 0, sr = 0, sc = 0, ha = 0, rmin = Infinity, rmax = -1, cmin = Infinity, cmax = -1
    const pts = []
    fila[fim++] = i0; R[i0] |= 4
    while (ini < fim) {
      const i = fila[ini++], r = Math.floor(i / W), c = i - r * W
      n++; sr += r; sc += c; ha += haPx(r); rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); cmin = Math.min(cmin, c); cmax = Math.max(cmax, c)
      pts.push([c, r])
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        if (!a && !b) continue
        const rr = r + a, cc = c + b; if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue
        const j = rr * W + cc; if (R[j] === 1 && fim < fila.length) { R[j] |= 4; fila[fim++] = j }
      }
    }
    const preenche = n / ((rmax - rmin + 1) * (cmax - cmin + 1))
    if (ha < NOVO_MIN_HA || preenche < NOVO_MIN_PREENCHE) continue
    // contorno: casco convexo dos cantos dos pixels (pivô é círculo ou setor de círculo, os dois convexos)
    const cantos = []
    for (const [c, r] of pts) cantos.push([c, r], [c + 1, r], [c, r + 1], [c + 1, r + 1])
    cantos.sort((p, q) => p[0] - q[0] || p[1] - q[1])
    const cruz = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    const baixo = [], cima = []
    for (const p of cantos) { while (baixo.length >= 2 && cruz(baixo[baixo.length - 2], baixo[baixo.length - 1], p) <= 0) baixo.pop(); baixo.push(p) }
    for (let k = cantos.length - 1; k >= 0; k--) { const p = cantos[k]; while (cima.length >= 2 && cruz(cima[cima.length - 2], cima[cima.length - 1], p) <= 0) cima.pop(); cima.push(p) }
    const casco = baixo.slice(0, -1).concat(cima.slice(0, -1)).map(([c, r]) => [x0 + c * dx, y0 - r * dy])
    casco.push(casco[0])
    const lng = x0 + (sc / n + 0.5) * dx, lat = y0 - (sr / n + 0.5) * dy
    novos.push([r5(lng), r5(lat), Math.round(ha * 100) / 100, '', anoMb, anoMb, anelPlano(casco), 'mb', '', 1])
  }
  // pivô conhecido que o MapBiomas ainda vê passa a ter o ano do mapa como último ano
  let vistos = 0
  for (const p of pivos) if (p[9] >= VISTO_MB) { p[5] = anoMb; vistos++ }
  const hist = [0, 0.1, 0.3, 0.5, 0.7, 0.9].map((a, k, l) => `${a}–${l[k + 1] ?? 1}: ${pivos.filter(p => p[9] >= a && (k + 1 < l.length ? p[9] < l[k + 1] : true)).length}`)
  console.log(`  pivôs conhecidos vistos em ${anoMb} (≥ ${VISTO_MB * 100}% do desenho): ${vistos} de ${pivos.length}; frações: ${hist.join(' · ')}`)
  console.log(`  pivôs novos (manchas ≥ ${NOVO_MIN_HA} ha fora dos conhecidos): ${novos.length}, ${Math.round(novos.reduce((s, p) => s + p[2], 0)).toLocaleString('pt-BR')} ha (${seg()})`)
  pivos.push(...novos)
  mbResumo = { ano: anoMb, vistos, novos: novos.length, haNovos: Math.round(novos.reduce((s, p) => s + p[2], 0)) }
  ultimoLevantamento = anoMb
}

// município dos pivôs sem código (os novos do MapBiomas): ponto no polígono da malha do IBGE
const semCod = pivos.filter(p => !p[3])
if (semCod.length) {
  const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
  const munis = malha.features.map(f => {
    const polis = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
    for (const p of polis) for (const [x, y] of p[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y) }
    return { cod: f.properties.code, polis, caixa: [w, s, e, n] }
  })
  const dentro = (pt, anel) => { let d = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const [xi, yi] = anel[i], [xj, yj] = anel[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d } return d }
  const ptDentro = (pt, polis) => polis.some(p => dentro(pt, p[0]) && !p.slice(1).some(b => dentro(pt, b)))
  for (const p of semCod) {
    const m = munis.find(m => p[0] >= m.caixa[0] && p[0] <= m.caixa[2] && p[1] >= m.caixa[1] && p[1] <= m.caixa[3] && ptDentro(p, m.polis))
    p[3] = m?.cod || ''
  }
  const fora = pivos.filter(p => !p[3])
  if (fora.length) { console.log(`  ${fora.length} pivôs fora da malha do RS ficam de fora`); for (const p of fora) pivos.splice(pivos.indexOf(p), 1) }
}

const hoje = new Date().toISOString().slice(0, 10)
const fontes = [`ANA e Embrapa, pivôs por satélite de 1985 a ${ultimoHist} (SNIRH)`]
if (dirAna22) fontes.push('ANA e INPE, levantamento de pivôs de 2022 (catálogo de metadados da ANA)')
if (mbResumo) fontes.push(`MapBiomas Coleção 11, Sistema de Irrigação ${anoMb} (30 m)`)
const fonte = `${fontes.join('; ')}; baixado em ${hoje}`
const t = pivos.reduce((s, p) => s + p[2], 0)
fs.writeFileSync(destino, zlib.gzipSync(JSON.stringify({
  fonte, fontes, geradoEm: new Date().toISOString(), ultimoLevantamento, ativoDesde: dirAna22 ? 2022 : ultimoLevantamento, levantamentoAna: dirAna22 ? 2022 : ultimoHist,
  levantamentoHistorico: ultimoHist, mapbiomas: mbResumo, limiarMapbiomas: VISTO_MB, safras,
  campos: ['lng', 'lat', 'hectares', 'codigoIbge', 'primeiroAno', 'ultimoAno', 'anel', 'fonte', 'safra', 'fracaoMapbiomas'], pivos
})))
const porFonte = f => pivos.filter(p => p[7] === f)
console.log(`gravado ${path.relative(raiz, destino)}: ${pivos.length} pivôs, ${Math.round(t).toLocaleString('pt-BR')} ha (ANA 2022 ${porFonte('ana22').length}, histórico ${porFonte('ana').length}, MapBiomas ${porFonte('mb').length}); ${pivos.filter(p => p[5] === ultimoLevantamento).length} no levantamento de ${ultimoLevantamento}; ${(fs.statSync(destino).size / 1024).toFixed(0)} KB (${seg()})`)
