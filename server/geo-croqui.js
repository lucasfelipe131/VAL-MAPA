// VAL Geomap — croqui sobre imagem de satélite, montado no servidor e pronto para imprimir (sem JavaScript):
// ladrilhos Esri World Imagery como <img> posicionados e, por cima, um SVG com as camadas, o norte, a escala e o crédito.
// Camada: { tipo: 'poligono'|'linha'|'ponto'|'rotulo', geom (Polygon/MultiPolygon) | coords, cor, preenchimento?, opacidade?,
//   tracejado?, largura?, texto?, tamanho?, enquadrar? }   (enquadrar: false desenha a camada mas não conta para o enquadramento)
//   poligono: geom; preenchimento = cor, 'hachura' (listras da cor da linha) ou nada. linha: coords [[lng, lat], …].
//   ponto: coords [lng, lat]. rotulo: coords [lng, lat] e texto, com contorno branco para ler sobre a imagem.
import { esc } from './geo-texto.js'

export const URL_LADRILHO = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
export const CREDITO = 'Imagem: Esri, Maxar, Earthstar Geographics'
const T = 256, M_PIXEL_Z0 = 156543.034, MARGEM = 0.1
let nPadrao = 0

// pixel global (mundo de 256 × 2^z pixels) de uma coordenada, projeção Web Mercator
export function pixelMercator(lng, lat, z) {
  const n = T * 2 ** z, s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180)
  return [(lng + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]
}
// maior zoom (até zoomMax) em que o bbox [oeste, sul, leste, norte] cabe no quadro com 10% de margem em cada lado
export function zoomPara(bbox, largura, altura, zoomMax = 17) {
  const [o, s, l, n] = bbox
  for (let z = Math.min(zoomMax, 19); z > 0; z--) {
    const a = pixelMercator(o, n, z), b = pixelMercator(l, s, z)
    if ((b[0] - a[0]) * (1 + 2 * MARGEM) <= largura && (b[1] - a[1]) * (1 + 2 * MARGEM) <= altura) return z
  }
  return 0
}

const aneis = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
const pontosDe = c => {
  if (c.tipo === 'poligono') return aneis(c.geom).flatMap(p => p[0])
  if (c.tipo === 'linha') return c.coords || []
  return c.coords ? [c.coords] : []
}
const f = v => v.toFixed(1)
const COR_TEXTO = '#111'

// comprimento redondo (1, 2 ou 5 × 10^k m) mais perto de `alvo`
function escalaRedonda(alvo) {
  const k = Math.floor(Math.log10(alvo)); let melhor = 1, d = Infinity
  for (const e of [k - 1, k, k + 1]) for (const m of [1, 2, 5]) { const v = m * 10 ** e, dd = Math.abs(Math.log(v / alvo)); if (dd < d) { d = dd; melhor = v } }
  return melhor
}

export function croquiSatelite(camadas, { largura = 720, altura = 520, zoomMax = 17, titulo = '' } = {}) {
  const todos = (camadas || []).filter(c => c.enquadrar !== false).flatMap(pontosDe).filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))
  if (!todos.length) return ''
  const bbox = [Infinity, Infinity, -Infinity, -Infinity]   // laço, não Math.min(...): desenho com 100 mil vértices estouraria a pilha
  for (const [x, y] of todos) { if (x < bbox[0]) bbox[0] = x; if (y < bbox[1]) bbox[1] = y; if (x > bbox[2]) bbox[2] = x; if (y > bbox[3]) bbox[3] = y }
  const z = zoomPara(bbox, largura, altura, zoomMax), n = 2 ** z
  const c0 = pixelMercator((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2, z)
  const ox = c0[0] - largura / 2, oy = c0[1] - altura / 2
  const P = ([lng, lat]) => { const p = pixelMercator(lng, lat, z); return [p[0] - ox, p[1] - oy] }

  // ladrilhos: em porcentagem do quadro, para o croqui encolher junto com a coluna
  let imgs = ''
  for (let ty = Math.floor(oy / T); ty <= Math.floor((oy + altura - 1) / T); ty++) {
    if (ty < 0 || ty >= n) continue
    for (let tx = Math.floor(ox / T); tx <= Math.floor((ox + largura - 1) / T); tx++) {
      const url = URL_LADRILHO.replace('{z}', z).replace('{y}', ty).replace('{x}', ((tx % n) + n) % n)
      imgs += `<img src="${url}" alt="" style="position:absolute;left:${((tx * T - ox) / largura * 100).toFixed(3)}%;top:${((ty * T - oy) / altura * 100).toFixed(3)}%;width:${(T / largura * 100).toFixed(3)}%;height:${(T / altura * 100).toFixed(3)}%;display:block">`
    }
  }

  let defs = '', svg = ''
  for (const c of camadas) {
    const cor = esc(c.cor || '#ffd54a'), traco = c.tracejado ? ` stroke-dasharray="${esc(c.tracejado === true ? '6 4' : c.tracejado)}"` : ''
    if (c.tipo === 'poligono') {
      const d = aneis(c.geom).map(p => p.map(a => `M${a.map(q => P(q).map(f).join(',')).join('L')}Z`).join('')).join('')
      if (!d) continue
      let fill = c.preenchimento && c.preenchimento !== 'hachura' ? esc(c.preenchimento) : 'none'
      if (c.preenchimento === 'hachura') {
        const id = `hachura${++nPadrao}`
        defs += `<pattern id="${id}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="${cor}" stroke-width="2"/></pattern>`
        fill = `url(#${id})`
      }
      svg += `<path d="${d}" fill="${fill}" fill-opacity="${c.opacidade ?? (fill === 'none' ? 1 : 0.3)}" fill-rule="evenodd" stroke="${cor}" stroke-width="${c.largura ?? 2}"${traco} stroke-linejoin="round"/>`
    } else if (c.tipo === 'linha') {
      if (!c.coords?.length) continue
      svg += `<polyline points="${c.coords.map(q => P(q).map(f).join(',')).join(' ')}" fill="none" stroke="${cor}" stroke-width="${c.largura ?? 3}" stroke-opacity="${c.opacidade ?? 1}"${traco} stroke-linecap="round" stroke-linejoin="round"/>`
    } else if (c.tipo === 'ponto') {
      const [x, y] = P(c.coords)
      svg += `<circle cx="${f(x)}" cy="${f(y)}" r="${c.largura ?? 4}" fill="${cor}" stroke="#fff" stroke-width="1.5"/>`
    } else if (c.tipo === 'rotulo') {
      const [x, y] = P(c.coords), t = c.tamanho ?? 12
      svg += `<text x="${f(x)}" y="${f(y + t * 0.35)}" text-anchor="middle" font-size="${t}" font-weight="700" fill="${esc(c.cor || COR_TEXTO)}" stroke="#fff" stroke-width="${(t / 4).toFixed(1)}" stroke-linejoin="round" paint-order="stroke">${esc(c.texto)}</text>`
    }
  }

  // norte, escala (metros por pixel = 156543,034 × cos(lat) / 2^z) e crédito
  const mpp = M_PIXEL_Z0 * Math.cos((bbox[1] + bbox[3]) / 2 * Math.PI / 180) / n, passo = escalaRedonda(mpp * largura / 5), lp = passo / mpp
  const rotuloEscala = passo >= 1000 ? `${passo / 1000} km` : `${passo} m`
  const halo = 'stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke"'
  const ferramentas = `<g transform="translate(${largura - 24},${altura - 24 - 22 - 40})"><circle cx="0" cy="8" r="19" fill="#fff" fill-opacity=".75"/><path d="M0 -8 L7 14 L0 9 L-7 14 Z" fill="#111" stroke="#fff" stroke-width=".8"/><text y="-11" text-anchor="middle" font-size="12" font-weight="700" fill="#111" ${halo}>N</text></g>`
    + `<g transform="translate(14,${altura - 38})"><rect x="-6" y="-14" width="${f(lp + 12 + 24)}" height="36" fill="#fff" fill-opacity=".75" rx="3"/><rect width="${f(lp / 2)}" height="6" fill="#111"/><rect x="${f(lp / 2)}" width="${f(lp / 2)}" height="6" fill="#fff" stroke="#111" stroke-width="1"/><text y="-3" font-size="10" fill="#111">0</text><text x="${f(lp)}" y="-3" font-size="10" text-anchor="middle" fill="#111">${rotuloEscala}</text><text y="19" font-size="9" fill="#333">Escala aproximada</text></g>`
    + `<text x="${largura - 6}" y="${altura - 6}" text-anchor="end" font-size="10" fill="#111" ${halo}>${esc(CREDITO)}</text>`

  return `<figure class="croqui" style="margin:0;width:100%;max-width:${largura}px;-webkit-print-color-adjust:exact;print-color-adjust:exact">`
    + `<div style="position:relative;width:100%;aspect-ratio:${largura}/${altura};overflow:hidden;background:#d5ddd9;border:1px solid #b9c7c1;box-sizing:border-box">${imgs}`
    + `<svg viewBox="0 0 ${largura} ${altura}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(titulo || 'Croqui sobre imagem de satélite')}" font-family="Arial, sans-serif" style="position:absolute;left:0;top:0;width:100%;height:100%">${defs ? `<defs>${defs}</defs>` : ''}${svg}${ferramentas}</svg></div>`
    + `${titulo ? `<figcaption style="font:12px Arial,sans-serif;color:#5b6b66;margin-top:4px">${esc(titulo)}</figcaption>` : ''}</figure>`
}
