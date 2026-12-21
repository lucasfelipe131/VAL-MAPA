// VAL Geomap — cobertura e uso da terra do MapBiomas (30 m) no RS: classes do Geomap, leitura do raster compacto
// (data/geo/mapbiomas-rs.json + mapbiomas-rs-N.bin, gerados por scripts/geo-mapbiomas.mjs) e recorte por imóvel,
// com a área de cada classe e os polígonos para o Google Earth.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import './limite-recorte.js'   // antes do polygon-clipping: ele lê o limite ao carregar
import polygonClipping from 'polygon-clipping'

// classes do Geomap (índice 1…12 no raster compacto); grupo = como aparecem nos resumos
export const CLASSES_MB = [
  { id: 'mata', rotulo: 'Mata nativa (floresta)', cor: '#1f7a3a', grupo: 'mata' },
  { id: 'campo', rotulo: 'Campo nativo e outras formações naturais', cor: '#a7c957', grupo: 'campo' },
  { id: 'soja', rotulo: 'Soja', cor: '#d4a017', grupo: 'lavoura' },
  { id: 'arroz', rotulo: 'Arroz', cor: '#9b6dd6', grupo: 'lavoura' },
  { id: 'temporaria', rotulo: 'Outras lavouras temporárias (milho, trigo, fumo, cana…)', cor: '#f2c14e', grupo: 'lavoura' },
  { id: 'perene', rotulo: 'Lavouras perenes (frutas, erva-mate, café…)', cor: '#b5651d', grupo: 'lavoura' },
  { id: 'pastagem', rotulo: 'Pastagem plantada', cor: '#f3e79b', grupo: 'pastagem' },
  { id: 'silvicultura', rotulo: 'Silvicultura (eucalipto, pinus, acácia)', cor: '#8d5a2b', grupo: 'silvicultura' },
  { id: 'mosaico', rotulo: 'Mosaico de usos (lavoura e pastagem)', cor: '#f0c8a0', grupo: 'mosaico' },
  { id: 'agua', rotulo: 'Água (rios, lagos, açudes)', cor: '#2b83ba', grupo: 'agua' },
  { id: 'urbano', rotulo: 'Área urbana e infraestrutura', cor: '#d7301f', grupo: 'outros' },
  { id: 'outras', rotulo: 'Outras áreas sem vegetação', cor: '#9e9e9e', grupo: 'outros' }
]
// código do MapBiomas (legenda das coleções 10 e 11) → índice da classe do Geomap
export const LUT_MB = (() => {
  const t = new Uint8Array(256), set = (codigos, i) => { for (const c of codigos) t[c] = i }
  set([1, 3, 4, 5, 6, 7, 49], 1)              // floresta, formação florestal, savânica, mangue, floresta alagável, savana alagada, restinga arbórea
  set([10, 11, 12, 13, 29, 32, 50, 77, 84], 2) // herbácea e arbustiva, campo alagado, campestre, outras não florestais, afloramento, apicum, restinga herbácea, herbáceo-arbustiva, marisma
  set([39], 3); set([40], 4); set([18, 19, 20, 41, 62], 5); set([35, 36, 46, 47, 48], 6)
  set([15], 7); set([9], 8); set([14, 21], 9); set([26, 31, 33], 10); set([24, 30, 75, 91], 11); set([22, 23, 25], 12)
  return t
})()
export const GRUPOS_MB = { mata: 'Mata nativa', campo: 'Campo nativo', lavoura: 'Lavoura', pastagem: 'Pastagem plantada', silvicultura: 'Silvicultura', mosaico: 'Mosaico de usos', agua: 'Água', outros: 'Outros' }

// resumo por grupo a partir do vetor de hectares por classe (como sai de mapbiomas-imoveis.tsv.gz)
export function resumoCobertura(ha) {
  if (!ha) return null
  const total = ha.reduce((s, v) => s + v, 0); if (!(total > 0)) return null
  const grupos = {}
  CLASSES_MB.forEach((c, i) => { grupos[c.grupo] = Math.round(((grupos[c.grupo] || 0) + (ha[i] || 0)) * 10) / 10 })
  const classes = CLASSES_MB.map((c, i) => ({ id: c.id, rotulo: c.rotulo, cor: c.cor, areaHa: ha[i] || 0, pct: Math.round((ha[i] || 0) / total * 1000) / 10 })).filter(c => c.areaHa > 0).sort((a, b) => b.areaHa - a.areaHa)
  return { totalHa: Math.round(total * 10) / 10, grupos, classes }
}

// Raster compacto: blocos de 512 × 512 (um byte por pixel), lidos sob demanda e guardados (os últimos 96)
export function createRasterMB(dir) {
  let meta = null, fds = null
  const cache = new Map()
  function abrir() {
    if (meta !== null) return meta
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'mapbiomas-rs.json'), 'utf8')); fds = meta.arquivos.map(a => fs.openSync(path.join(dir, a), 'r')) } catch { meta = false }
    return meta
  }
  function bloco(i) {
    if (cache.has(i)) return cache.get(i)
    const b = meta.blocos[i]
    let t = null
    if (b) { const z = Buffer.alloc(b[2]); fs.readSync(fds[b[0]], z, 0, b[2], b[1]); t = zlib.inflateRawSync(z) }
    if (cache.size > 96) cache.delete(cache.keys().next().value)
    cache.set(i, t)
    return t
  }
  // janela de pixels que cobre a caixa [oeste, sul, leste, norte]
  function janela([w, s, e, n]) {
    const m = abrir(); if (!m) return null
    const c0 = Math.max(0, Math.floor((w - m.x0) / m.dx)), c1 = Math.min(m.largura - 1, Math.floor((e - m.x0) / m.dx))
    const r0 = Math.max(0, Math.floor((m.y0 - n) / m.dy)), r1 = Math.min(m.altura - 1, Math.floor((m.y0 - s) / m.dy))
    if (c1 < c0 || r1 < r0) return null
    const cols = c1 - c0 + 1, rows = r1 - r0 + 1, px = new Uint8Array(cols * rows), T = m.bloco
    for (let by = Math.floor(r0 / T); by <= Math.floor(r1 / T); by++) for (let bx = Math.floor(c0 / T); bx <= Math.floor(c1 / T); bx++) {
      const t = bloco(by * m.colunas + bx); if (!t) continue
      const ra = Math.max(r0, by * T), rb = Math.min(r1, by * T + T - 1), ca = Math.max(c0, bx * T), cb = Math.min(c1, bx * T + T - 1)
      for (let r = ra; r <= rb; r++) for (let c = ca; c <= cb; c++) px[(r - r0) * cols + (c - c0)] = t[(r - by * T) * T + (c - bx * T)]
    }
    return { px, cols, rows, x0: m.x0 + c0 * m.dx, y0: m.y0 - r0 * m.dy, dx: m.dx, dy: m.dy }
  }
  return { dir, disponivel: () => Boolean(abrir()), info: () => (abrir() ? { fonte: meta.fonte, ano: meta.ano, colecao: meta.colecao } : null), janela }   // dir: a worker da divisão abre o mesmo raster
}

// janela do raster que cobre o perímetro (null se não há desenho ou raster)
function janelaDoPerimetro(geom, raster) {
  const polis = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []
  const pts = polis.flatMap(p => p[0]); if (!pts.length) return null
  const c = [Infinity, Infinity, -Infinity, -Infinity]   // laço, não Math.min(...): perímetro enorme estouraria a pilha
  for (const [x, y] of pts) { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (x > c[2]) c[2] = x; if (y > c[3]) c[3] = y }
  return raster.janela(c)
}

// máscara do perímetro: 1 onde o centro do pixel está dentro (par-ímpar, com furos); j = janela do raster
export function mascaraPerimetro(geom, { cols, rows, x0, y0, dx, dy }) {
  const polis = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []
  const mask = new Uint8Array(cols * rows)
  for (const p of polis) {
    const ar = []
    for (const anel of p) for (let i = 0, k = anel.length - 1; i < anel.length; k = i++) {
      const ax = (anel[k][0] - x0) / dx, ay = (y0 - anel[k][1]) / dy, bx = (anel[i][0] - x0) / dx, by = (y0 - anel[i][1]) / dy
      if (ay !== by) ar.push(ax, ay, bx, by)
    }
    for (let r = 0; r < rows; r++) {
      const yc = r + 0.5, cortes = []
      for (let k = 0; k < ar.length; k += 4) { const ay = ar[k + 1], by = ar[k + 3]; if ((ay > yc) !== (by > yc)) cortes.push(ar[k] + (yc - ay) * (ar[k + 2] - ar[k]) / (by - ay)) }
      cortes.sort((a, b) => a - b)
      for (let k = 0; k + 1 < cortes.length; k += 2) { const c0 = Math.max(0, Math.ceil(cortes[k] - 0.5)), c1 = Math.min(cols - 1, Math.floor(cortes[k + 1] - 0.5)); for (let c = c0; c <= c1; c++) mask[r * cols + c] ^= 1 }
    }
  }
  return mask
}

// hectares de um pixel da linha r da janela
const haDoPixel = (y0, dx, dy, r) => dx * 111320 * Math.cos((y0 - (r + 0.5) * dy) * Math.PI / 180) * dy * 110574 / 10000

// Uso do solo de um imóvel pelo MapBiomas: área de cada classe e os polígonos (pixels de 30 m emendados em
// retângulos), recortados pelo perímetro
export function usoMapBiomas(geom, raster, { areaHa = null } = {}) {
  const j = janelaDoPerimetro(geom, raster); if (!j) return null
  const { px, cols, rows, x0, y0, dx, dy } = j
  const mask = mascaraPerimetro(geom, j)
  const ha = new Float64Array(CLASSES_MB.length + 1)
  for (let r = 0; r < rows; r++) {
    const haPx = haDoPixel(y0, dx, dy, r)
    for (let c = 0; c < cols; c++) if (mask[r * cols + c]) ha[px[r * cols + c]] += haPx
  }
  const dentro = ha.reduce((s, v, k) => (k ? s + v : s), 0); if (!dentro) return null
  const fator = areaHa ? areaHa / dentro : 1
  // retângulos por classe: corridas na linha, emendadas com as da linha de baixo de mesma largura
  const rets = CLASSES_MB.map(() => [])
  let abertos = new Map()
  for (let r = 0; r <= rows; r++) {
    const agora = new Map()
    if (r < rows) for (let c = 0; c < cols;) {
      const v = mask[r * cols + c] ? px[r * cols + c] : 0
      let f = c; while (f + 1 < cols && (mask[r * cols + f + 1] ? px[r * cols + f + 1] : 0) === v) f++
      if (v) agora.set(`${v}|${c}|${f}`, { v, c0: c, c1: f, r0: r })
      c = f + 1
    }
    for (const [k, a] of abertos) { if (agora.has(k)) agora.get(k).r0 = a.r0; else rets[a.v - 1].push([a.c0, a.c1, a.r0, r - 1]) }
    abertos = agora
  }
  const ll = (c, r) => [Math.round((x0 + c * dx) * 1e6) / 1e6, Math.round((y0 - r * dy) * 1e6) / 1e6]
  const classes = CLASSES_MB.map((c, i) => ({
    ...c, areaHa: Math.round(ha[i + 1] * fator * 100) / 100, pct: Math.round(ha[i + 1] / dentro * 1000) / 10,
    geom: { type: 'MultiPolygon', coordinates: rets[i].map(([c0, c1, r0, r1]) => [[ll(c0, r0), ll(c0, r1 + 1), ll(c1 + 1, r1 + 1), ll(c1 + 1, r0), ll(c0, r0)]]) }
  })).filter(c => c.areaHa > 0).sort((a, b) => b.areaHa - a.areaHa)
  return { classes, celulaM: 30 }
}

// o que conta como lavoura e como área agricultável (talhão = bloco contínuo de agricultável)
export const LAVOURA_MB = ['soja', 'arroz', 'temporaria', 'perene']
export const AGRICULTAVEL_MB = [...LAVOURA_MB, 'mosaico', 'pastagem']

// resumo agrícola a partir das classes de usoMapBiomas ({ id, areaHa })
export function resumoAgricola(classes) {
  const ha = id => (classes || []).filter(c => c.id === id).reduce((s, c) => s + (c.areaHa || 0), 0)
  const soma = ids => Math.round(ids.reduce((s, id) => s + ha(id), 0) * 100) / 100
  return {
    lavouraHa: soma(LAVOURA_MB), agricultavelHa: soma(AGRICULTAVEL_MB), mataHa: soma(['mata']), campoHa: soma(['campo']),
    aguaHa: soma(['agua']), silviculturaHa: soma(['silvicultura']), outrosHa: soma(['urbano', 'outras'])
  }
}

// Talhões: blocos contínuos (4 vizinhos) das classes escolhidas dentro do perímetro, com pelo menos minHa; o maior
// primeiro. A área usa o mesmo ajuste de usoMapBiomas (areaHa do imóvel); lavouraHa é a parte do bloco em lavoura;
// centro é o centro do pixel do bloco mais perto do centroide (sempre dentro, mesmo em talhão em L).
export function talhoesAgricultaveis(geom, raster, { minHa = 1, areaHa = null, classes = AGRICULTAVEL_MB } = {}) {
  const j = janelaDoPerimetro(geom, raster); if (!j) return []
  const { px, cols, rows, x0, y0, dx, dy } = j
  const mask = mascaraPerimetro(geom, j)
  const alvo = new Uint8Array(CLASSES_MB.length + 1), lav = new Uint8Array(CLASSES_MB.length + 1)
  CLASSES_MB.forEach((c, i) => { if ([...classes].includes(c.id)) alvo[i + 1] = 1; if (LAVOURA_MB.includes(c.id)) lav[i + 1] = 1 })
  const haLinha = Array.from({ length: rows }, (_, r) => haDoPixel(y0, dx, dy, r))
  let dentro = 0
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (mask[r * cols + c] && px[r * cols + c]) dentro += haLinha[r]
  if (!dentro) return []
  const fator = areaHa ? areaHa / dentro : 1
  const ll = (c, r) => [Math.round((x0 + c * dx) * 1e6) / 1e6, Math.round((y0 - r * dy) * 1e6) / 1e6]
  const visto = new Uint8Array(cols * rows), blocos = []
  for (let i0 = 0; i0 < cols * rows; i0++) {
    if (visto[i0] || !mask[i0] || !alvo[px[i0]]) continue
    // inundação 4-vizinhos (pilha explícita)
    const pix = [], pilha = [i0]; visto[i0] = 1
    while (pilha.length) {
      const i = pilha.pop(); pix.push(i)
      const r = (i / cols) | 0, c = i - r * cols
      for (const k of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
        if (k >= 0 && !visto[k] && mask[k] && alvo[px[k]]) { visto[k] = 1; pilha.push(k) }
      }
    }
    let ha = 0, haLav = 0, sc = 0, sr = 0
    for (const i of pix) { const r = (i / cols) | 0, h = haLinha[r]; ha += h; if (lav[px[i]]) haLav += h; sc += (i - r * cols + 0.5) * h; sr += (r + 0.5) * h }
    const area = ha * fator
    if (area < minHa) continue
    // pixel mais perto do centroide (ponderado pela área)
    let melhor = pix[0], dist = Infinity
    for (const i of pix) { const r = (i / cols) | 0, d = (i - r * cols + 0.5 - sc / ha) ** 2 + (r + 0.5 - sr / ha) ** 2; if (d < dist) { dist = d; melhor = i } }
    const rc = (melhor / cols) | 0, cc = melhor - rc * cols
    // contorno: corridas por linha, emendadas na vertical quando têm a mesma largura, e unidas
    const porLinha = new Map()
    for (const i of pix) { const r = (i / cols) | 0; if (!porLinha.has(r)) porLinha.set(r, []); porLinha.get(r).push(i - r * cols) }
    const rets = []; let abertos = new Map()
    const linhas = [...porLinha.keys()].sort((a, b) => a - b)
    for (let r = linhas[0]; r <= linhas[linhas.length - 1] + 1; r++) {
      const agora = new Map(), cs = (porLinha.get(r) || []).sort((a, b) => a - b)
      for (let k = 0; k < cs.length;) {
        let f = k; while (f + 1 < cs.length && cs[f + 1] === cs[f] + 1) f++
        const chave = `${cs[k]}|${cs[f]}`
        agora.set(chave, { c0: cs[k], c1: cs[f], r0: abertos.has(chave) ? abertos.get(chave).r0 : r })
        k = f + 1
      }
      for (const [k, a] of abertos) if (!agora.has(k)) rets.push([a.c0, a.c1, a.r0, r - 1])
      abertos = agora
    }
    const uniao = polygonClipping.union(...rets.map(([c0, c1, r0, r1]) => [[ll(c0, r0), ll(c0, r1 + 1), ll(c1 + 1, r1 + 1), ll(c1 + 1, r0), ll(c0, r0)]]))
    blocos.push({
      area, lavouraHa: haLav * fator, centro: [Math.round((x0 + (cc + 0.5) * dx) * 1e6) / 1e6, Math.round((y0 - (rc + 0.5) * dy) * 1e6) / 1e6],
      geom: { type: 'MultiPolygon', coordinates: uniao }
    })
  }
  return blocos.sort((a, b) => b.area - a.area).map((b, i) => ({
    n: i + 1, areaHa: Math.round(b.area * 100) / 100, lavouraHa: Math.round(b.lavouraHa * 100) / 100, centro: b.centro, geom: b.geom
  }))
}
