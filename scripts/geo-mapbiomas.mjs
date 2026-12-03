// VAL Geomap — cobertura e uso da terra do MapBiomas (30 m) por imóvel e o raster compacto do RS para o servidor.
//
//   node --max-old-space-size=4096 scripts/geo-mapbiomas.mjs <mapa.tif> [--ano 2025] [--colecao 11]
//
// <mapa.tif> = GeoTIFF do RS baixado na plataforma do MapBiomas (Downloads → Gerar mapa personalizado → Estado
// Rio Grande do Sul → Cobertura 30 m → ano). Gera em data/geo/:
//   mapbiomas-imoveis.tsv.gz       hectares de cada classe dentro de cada imóvel (CAR e SIGEF) e de cada município
//   mapbiomas-rs.json + mapbiomas-rs-N.bin   o raster reclassificado em blocos de 512 × 512 compactados (deflate), para
//                                  o servidor recortar o imóvel na hora (arquivos de até ~85 MB, limite do GitHub)
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { fromFile } from 'geotiff'
import { CLASSES_MB, LUT_MB } from '../server/geo-mapbiomas.js'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirGeo = path.join(raiz, 'data', 'geo')
const args = process.argv.slice(2)
const arg = (n, padrao) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : padrao }
const arquivo = args.find(a => /\.tiff?$/i.test(a))
if (!arquivo || !fs.existsSync(arquivo)) { console.error('Uso: node scripts/geo-mapbiomas.mjs <mapa.tif> [--ano 2025] [--colecao 11]'); process.exit(1) }
const ano = Number(arg('--ano', 2025)), colecao = arg('--colecao', '11')
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// 1) lê o GeoTIFF em faixas e reclassifica para as classes do Geomap (um byte por pixel)
const tiff = await fromFile(arquivo), img = await tiff.getImage()
const W = img.getWidth(), H = img.getHeight(), [x0, , , y0] = img.getBoundingBox(), [dx, dyNeg] = img.getResolution(), dy = Math.abs(dyNeg)
const geo = img.getGeoKeys() || {}
console.log(`raster ${W} × ${H}, pixel ${dx.toFixed(7)}° × ${dy.toFixed(7)}°, origem ${x0.toFixed(4)}, ${y0.toFixed(4)}, EPSG ${geo.GeographicTypeGeoKey || geo.ProjectedCSTypeGeoKey || '?'}`)
if (!(geo.GeographicTypeGeoKey === 4326 || geo.GeographicTypeGeoKey === 4674 || (dx < 0.01 && Math.abs(x0) < 180))) throw new Error('Esperado GeoTIFF em graus (EPSG:4326/4674).')
const R = Buffer.alloc(W * H)
const contaMB = new Map()
for (let y = 0; y < H; y += 512) {
  const y1 = Math.min(H, y + 512), [banda] = await img.readRasters({ window: [0, y, W, y1], samples: [0] })
  for (let i = 0; i < banda.length; i++) { const v = banda[i]; contaMB.set(v, (contaMB.get(v) || 0) + 1); R[y * W + i] = LUT_MB[v] || 0 }
  if ((y / 512) % 10 === 0) process.stdout.write(`\r  lendo ${Math.round(y1 / H * 100)}%`)
}
console.log(`\rlido e reclassificado (${seg()}); códigos do MapBiomas: ${[...contaMB].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, n]) => `${k}:${Math.round(n / 1e6)}M`).join(' ')}`)
const semPar = [...contaMB.keys()].filter(k => k && !LUT_MB[k]); if (semPar.length) console.log(`  códigos sem classe no Geomap (ficam como 0): ${semPar.join(', ')}`)

// área de um pixel (ha) em cada linha
const haLinha = new Float64Array(H)
for (let r = 0; r < H; r++) { const lat = y0 - (r + 0.5) * dy; haLinha[r] = dx * 111320 * Math.cos(lat * Math.PI / 180) * dy * 110574 / 10000 }

// conta as classes dentro de um polígono (centro do pixel dentro, regra par-ímpar)
function contar(geom) {
  const polis = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []
  const soma = new Float64Array(CLASSES_MB.length + 1)
  for (const p of polis) {
    let rmin = Infinity, rmax = -Infinity
    const arestas = []
    for (const anel of p) for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const ax = (anel[j][0] - x0) / dx, ay = (y0 - anel[j][1]) / dy, bx = (anel[i][0] - x0) / dx, by = (y0 - anel[i][1]) / dy
      if (ay === by) continue
      arestas.push(ax, ay, bx, by); rmin = Math.min(rmin, ay, by); rmax = Math.max(rmax, ay, by)
    }
    const r0 = Math.max(0, Math.ceil(rmin - 0.5)), r1 = Math.min(H - 1, Math.floor(rmax - 0.5))
    for (let r = r0; r <= r1; r++) {
      const yc = r + 0.5, xs = []
      for (let k = 0; k < arestas.length; k += 4) { const ay = arestas[k + 1], by = arestas[k + 3]; if ((ay > yc) !== (by > yc)) xs.push(arestas[k] + (yc - ay) * (arestas[k + 2] - arestas[k]) / (by - ay)) }
      if (xs.length < 2) continue
      xs.sort((a, b) => a - b)
      const base = r * W, ha = haLinha[r]
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5))
        for (let c = c0; c <= c1; c++) soma[R[base + c]] += ha
      }
    }
  }
  return soma
}
const compacto = soma => { const o = []; for (let k = 1; k < soma.length; k++) o.push(Math.round(soma[k] * 10) / 10); return o }

// 2) por imóvel: percorre as bases (props TAB geometria)
const itens = {}
let n = 0
for (const nome of fs.readdirSync(dirGeo).filter(x => /^imoveis.*\.ndjson\.gz$/.test(x)).sort()) {
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(dirGeo, nome)))
  let ini = buf.indexOf(10) + 1
  while (ini < buf.length) {
    let fim = buf.indexOf(10, ini); if (fim < 0) fim = buf.length
    const tab = buf.indexOf(9, ini)
    if (tab > ini && tab < fim) {
      const id = JSON.parse(buf.toString('utf8', ini, tab)).id
      const soma = contar(JSON.parse(buf.toString('utf8', tab + 1, fim)))
      if (soma.some(v => v > 0)) itens[id] = compacto(soma)
      if (++n % 50000 === 0) console.log(`  ${n} imóveis (${seg()})`)
    }
    ini = fim + 1
  }
}
console.log(`imóveis: ${n} lidos, ${Object.keys(itens).length} com cobertura (${seg()})`)
// 3) por município (malha do IBGE)
const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
const municipios = {}
for (const f of malha.features) municipios[f.properties.code] = compacto(contar(f.geometry))
console.log(`municípios: ${Object.keys(municipios).length} (${seg()})`)
const fonte = `MapBiomas, Coleção ${colecao}, cobertura e uso da terra ${ano} (30 m)`
// 1ª linha: cabeçalho em JSON (com os municípios); depois uma linha por imóvel: id TAB hectares por classe separados por vírgula
// (o servidor lê linha a linha para uma tabela numérica, sem montar um objeto gigante)
for (const x of fs.readdirSync(dirGeo)) if (/^mapbiomas-imoveis\./.test(x)) fs.rmSync(path.join(dirGeo, x))
const saidaImoveis = path.join(dirGeo, 'mapbiomas-imoveis.tsv.gz')
const linhas = [JSON.stringify({ fonte, ano, colecao, classes: CLASSES_MB.map(c => c.id), geradoEm: new Date().toISOString(), municipios })]
for (const [id, v] of Object.entries(itens)) linhas.push(`${id}\t${v.join(',')}`)
fs.writeFileSync(saidaImoveis, zlib.gzipSync(linhas.join('\n'), { level: 9 }))
console.log(`gravado ${path.relative(raiz, saidaImoveis)} (${(fs.statSync(saidaImoveis).size / 1048576).toFixed(1)} MB)`)

// 4) raster compacto em blocos de 512 × 512, deflate, em arquivos de até ~85 MB
for (const x of fs.readdirSync(dirGeo)) if (/^mapbiomas-rs(-\d+\.bin|\.json)$/.test(x)) fs.rmSync(path.join(dirGeo, x))
const T = 512, tx = Math.ceil(W / T), ty = Math.ceil(H / T), blocos = new Array(tx * ty).fill(null), arquivos = []
let parte = null, off = 0
const novaParte = () => { const nome = `mapbiomas-rs-${arquivos.length + 1}.bin`; arquivos.push(nome); parte = fs.openSync(path.join(dirGeo, nome), 'w'); off = 0 }
novaParte()
const tile = Buffer.alloc(T * T)
for (let by = 0; by < ty; by++) for (let bx = 0; bx < tx; bx++) {
  tile.fill(0); let algum = false
  for (let r = 0; r < T && by * T + r < H; r++) { const src = (by * T + r) * W + bx * T, len = Math.min(T, W - bx * T); R.copy(tile, r * T, src, src + len); if (!algum) for (let c = 0; c < len; c++) if (tile[r * T + c]) { algum = true; break } }
  if (!algum) continue
  const z = zlib.deflateRawSync(tile, { level: 9 })
  if (off + z.length > 85 * 1048576) { fs.closeSync(parte); novaParte() }
  fs.writeSync(parte, z, 0, z.length, off)
  blocos[by * tx + bx] = [arquivos.length - 1, off, z.length]; off += z.length
}
fs.closeSync(parte)
fs.writeFileSync(path.join(dirGeo, 'mapbiomas-rs.json'), JSON.stringify({ fonte, ano, colecao, largura: W, altura: H, x0, y0, dx, dy, bloco: T, colunas: tx, linhas: ty, classes: CLASSES_MB.map(c => c.id), arquivos, blocos }))
console.log(`raster: ${arquivos.map(a => `${a} ${(fs.statSync(path.join(dirGeo, a)).size / 1048576).toFixed(1)} MB`).join(', ')} (${seg()})`)
