// VAL Geomap — roteiro de visitas: ordem das paradas, quilômetros e links do Google Maps.
// Sem serviço de rotas: a ordem sai da menor distância em linha reta (vizinho mais próximo + 2-opt) e a distância de
// estrada é estimada pelo fator de desvio das estradas do interior (1,3). O Google Maps traça a rota real no link.

export const FATOR_ESTRADA = 1.3
export const VELOCIDADE_KMH = 55
// o Google Maps aceita até 3 paradas intermediárias por link quando abre no celular (9 no computador)
export const PARADAS_POR_LINK = 3

// distância em km entre dois pontos [lng, lat]
export function kmReta(a, b) {
  const dx = (b[0] - a[0]) * 111.32 * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180), dy = (b[1] - a[1]) * 110.57
  return Math.hypot(dx, dy)
}

// ordem das paradas a partir do início (e de volta a ele, com voltar): vizinho mais próximo, depois 2-opt até não
// melhorar mais. Devolve os índices das paradas na ordem de visita.
export function ordenarParadas(inicio, paradas, { voltar = true } = {}) {
  const n = paradas.length
  if (n <= 1) return paradas.map((_, i) => i)
  const pts = [inicio, ...paradas]   // 0 é o início
  const d = (i, j) => kmReta(pts[i], pts[j])
  // vizinho mais próximo
  const rota = [0], resta = new Set(paradas.map((_, i) => i + 1))
  while (resta.size) {
    const ult = rota[rota.length - 1]
    let melhor = -1, dm = Infinity
    for (const j of resta) { const x = d(ult, j); if (x < dm) { dm = x; melhor = j } }
    rota.push(melhor); resta.delete(melhor)
  }
  // 2-opt: inverte trechos enquanto encurta (o início fica fixo; com volta, a rota fecha no início)
  const fim = voltar ? [...rota, 0] : rota
  let melhorou = true, voltas = 0
  while (melhorou && voltas++ < 50) {
    melhorou = false
    for (let i = 1; i < fim.length - 2; i++) {
      for (let k = i + 1; k < fim.length - (voltar ? 1 : 0); k++) {
        const a = fim[i - 1], b = fim[i], c = fim[k], e = fim[k + 1]
        const antes = d(a, b) + (e !== undefined ? d(c, e) : 0), depois = d(a, c) + (e !== undefined ? d(b, e) : 0)
        if (depois + 1e-9 < antes) { fim.splice(i, k - i + 1, ...fim.slice(i, k + 1).reverse()); melhorou = true }
      }
    }
  }
  return (voltar ? fim.slice(1, -1) : fim.slice(1)).map(i => i - 1)
}

// trechos e totais da rota já ordenada; minutosPorVisita entra no tempo do dia
export function medirRota(inicio, ordenadas, { voltar = true, minutosPorVisita = 40 } = {}) {
  let ant = inicio, acum = 0
  const trechos = ordenadas.map(p => { const k = kmReta(ant, p) * FATOR_ESTRADA; acum += k; ant = p; return { kmTrecho: k, kmAcumulado: acum } })
  const volta = voltar && ordenadas.length ? kmReta(ant, inicio) * FATOR_ESTRADA : 0
  const totalKm = acum + volta
  const minutosEstrada = totalKm / VELOCIDADE_KMH * 60, minutosVisitas = ordenadas.length * minutosPorVisita
  return { trechos, voltaKm: volta, totalKm, minutosEstrada, minutosVisitas, minutosTotal: minutosEstrada + minutosVisitas }
}

const ll = p => `${p[1].toFixed(6)},${p[0].toFixed(6)}`
// links de navegação do Google Maps em trechos de até PARADAS_POR_LINK paradas intermediárias (abre no celular)
export function linksGoogleMaps(inicio, ordenadas, { voltar = true, nomeInicio = 'Saída' } = {}) {
  const pts = [{ p: inicio, rot: nomeInicio }, ...ordenadas.map((p, i) => ({ p, rot: `parada ${i + 1}` })), ...(voltar && ordenadas.length ? [{ p: inicio, rot: 'volta' }] : [])]
  const links = [], passo = PARADAS_POR_LINK + 1
  for (let i = 0; i < pts.length - 1; i += passo) {
    const trecho = pts.slice(i, Math.min(pts.length, i + passo + 1))
    const [o, ...meio] = trecho, dest = meio.pop()
    const q = new URLSearchParams({ api: '1', origin: ll(o.p), destination: ll(dest.p), travelmode: 'driving' })
    if (meio.length) q.set('waypoints', meio.map(x => ll(x.p)).join('|'))
    links.push({ rotulo: `${o.rot} → ${dest.rot}`, paradas: trecho.length - 1, url: `https://www.google.com/maps/dir/?${q.toString()}` })
  }
  return links
}

export const horasTxt = min => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h${m ? ` ${String(m).padStart(2, '0')}` : ''}` : `${m} min` }
