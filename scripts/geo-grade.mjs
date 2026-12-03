// VAL Geomap — peças comuns dos scripts que cruzam rasters com os imóveis (solos, relevo, histórico do MapBiomas):
// leitura das bases de imóveis, a grade de 30 m do MapBiomas, contagem por polígono e gravação em TSV compacto.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

// percorre os imóveis de data/geo/imoveis*.ndjson.gz: chama fn(props, geomJson) para cada um
export function cadaImovel(dirGeo, fn, { aviso = 100000 } = {}) {
  let n = 0
  for (const nome of fs.readdirSync(dirGeo).filter(x => /^imoveis.*\.ndjson\.gz$/.test(x)).sort()) {
    const buf = zlib.gunzipSync(fs.readFileSync(path.join(dirGeo, nome)))
    let ini = buf.indexOf(10) + 1
    while (ini < buf.length) {
      let fim = buf.indexOf(10, ini); if (fim < 0) fim = buf.length
      const tab = buf.indexOf(9, ini)
      if (tab > ini && tab < fim) {
        fn(JSON.parse(buf.toString('utf8', ini, tab)), buf.toString('utf8', tab + 1, fim))
        if (++n % aviso === 0) process.stdout.write(`\r  ${n} imóveis`)
      }
      ini = fim + 1
    }
  }
  process.stdout.write('\r')
  return n
}
export const poligonos = g => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [])

// grade raster (x0/y0 = canto noroeste, dx/dy em graus, W × H): soma `peso(r)` por classe dos pixels com o centro dentro
// do polígono (regra par-ímpar, com furos). Devolve Float64Array(nClasses).
export function contarNaGrade(R, { W, H, x0, y0, dx, dy }, geom, nClasses, peso) {
  const soma = new Float64Array(nClasses)
  for (const p of poligonos(geom)) {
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
      const base = r * W, w = peso(r)
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5))
        for (let c = c0; c <= c1; c++) soma[R[base + c]] += w
      }
    }
  }
  return soma
}
// pinta um polígono (anéis em lng/lat) na grade com o valor v
export function pintar(R, { W, H, x0, y0, dx, dy }, aneis, v) {
  let rmin = Infinity, rmax = -Infinity
  const arestas = []
  for (const anel of aneis) for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
    const ax = (anel[j][0] - x0) / dx, ay = (y0 - anel[j][1]) / dy, bx = (anel[i][0] - x0) / dx, by = (y0 - anel[i][1]) / dy
    if (ay === by) continue
    arestas.push(ax, ay, bx, by); rmin = Math.min(rmin, ay, by); rmax = Math.max(rmax, ay, by)
  }
  const r0 = Math.max(0, Math.ceil(rmin - 0.5)), r1 = Math.min(H - 1, Math.floor(rmax - 0.5))
  for (let r = r0; r <= r1; r++) {
    const yc = r + 0.5, xs = []
    for (let k = 0; k < arestas.length; k += 4) { const ay = arestas[k + 1], by = arestas[k + 3]; if ((ay > yc) !== (by > yc)) xs.push(arestas[k] + (yc - ay) * (arestas[k + 2] - arestas[k]) / (by - ay)) }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) { const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); if (c1 >= c0) R.fill(v, r * W + c0, r * W + c1 + 1) }
  }
}
// Filtro de vizinhança 3×3: o pixel marcado (marcado[valor] = 1) só fica se ao menos `min` dos 8 vizinhos também forem
// marcados; senão vira R[i] & manter. Conta sobre os valores originais (guarda as linhas r-1 e r; a r+1 ainda está
// intacta em R). O valor 0 não pode ser marcado (é a borda de fora). Devolve quantos pixels caíram.
export function filtrarVizinhanca(R, { W, H }, marcado, min, manter) {
  let ant = new Uint8Array(W), atual = new Uint8Array(W), caiu = 0
  atual.set(R.subarray(0, W))
  for (let r = 0; r < H; r++) {
    const base = r * W, temProx = r + 1 < H, pb = base + W
    for (let c = 0; c < W; c++) {
      if (!marcado[atual[c]]) continue
      let n = marcado[ant[c]] + (temProx ? marcado[R[pb + c]] : 0)
      if (c > 0) n += marcado[ant[c - 1]] + marcado[atual[c - 1]] + (temProx ? marcado[R[pb + c - 1]] : 0)
      if (c + 1 < W) n += marcado[ant[c + 1]] + marcado[atual[c + 1]] + (temProx ? marcado[R[pb + c + 1]] : 0)
      if (n < min) { R[base + c] &= manter; caiu++ }
    }
    const t = ant; ant = atual; atual = t
    if (temProx) atual.set(R.subarray(pb, pb + W))
  }
  return caiu
}
// hectares de um pixel em cada linha da grade
export const haPorLinha = ({ H, y0, dx, dy }) => { const h = new Float64Array(H); for (let r = 0; r < H; r++) { const lat = y0 - (r + 0.5) * dy; h[r] = dx * 111320 * Math.cos(lat * Math.PI / 180) * dy * 110574 / 10000 } return h }

// arquivo TSV compactado: 1ª linha = cabeçalho JSON; depois "id TAB valores"
export function gravarTsv(arquivo, cabecalho, linhas) {
  for (const x of fs.readdirSync(path.dirname(arquivo))) if (x === path.basename(arquivo)) fs.rmSync(path.join(path.dirname(arquivo), x))
  fs.writeFileSync(arquivo, zlib.gzipSync([JSON.stringify(cabecalho), ...linhas].join('\n'), { level: 9 }))
  return fs.statSync(arquivo).size
}
