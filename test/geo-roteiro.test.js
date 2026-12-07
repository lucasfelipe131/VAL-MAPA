import test from 'node:test'
import assert from 'node:assert/strict'
import { ordenarParadas, medirRota, linksGoogleMaps, horasTxt, kmReta, FATOR_ESTRADA, PARADAS_POR_LINK } from '../server/geo-roteiro.js'

const ini = [-54.0, -28.0]
// 8 pontos num círculo de ~20 km, fora de ordem; a saída fica do lado de fora, a leste
const circulo = [0, 5, 2, 7, 1, 4, 6, 3].map(k => ({ k, p: [ini[0] + 0.2 * Math.cos(k * Math.PI / 4), ini[1] + 0.2 * Math.sin(k * Math.PI / 4)] }))
const saida = [ini[0] + 0.3, ini[1]]

test('roteiro: a ordem segue o círculo (sem cruzar), ida e volta ou só ida', () => {
  const ordem = ordenarParadas(saida, circulo.map(x => x.p)).map(i => circulo[i].k)
  const passos = ordem.slice(1).map((k, i) => (k - ordem[i] + 8) % 8)
  assert.ok(passos.every(s => s === 1) || passos.every(s => s === 7), `segue o círculo num sentido só: ${ordem}`)
  assert.ok([0, 7, 1].includes(ordem[0]), 'começa pelo ponto mais perto da saída')
  // só ida: termina longe da saída, sem voltar
  const ida = ordenarParadas(saida, circulo.map(x => x.p), { voltar: false }).map(i => circulo[i].k)
  assert.equal(ida.length, 8); assert.equal(new Set(ida).size, 8)
  // 2-opt desfaz o cruzamento que o vizinho mais próximo deixa
  const pts = [[-53.9, -28.0], [-53.8, -28.1], [-53.8, -28.0], [-53.9, -28.1]]
  const o = ordenarParadas([-54.0, -28.05], pts)
  const total = ord => medirRota([-54.0, -28.05], ord.map(i => pts[i])).totalKm
  const todas = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2], [0, 1, 3, 2], [0, 2, 3, 1], [0, 3, 2, 1]]
  assert.ok(Math.abs(total(o) - Math.min(...todas.map(total))) < 1e-6, 'acha a melhor volta com 4 paradas')
  assert.deepEqual(ordenarParadas(saida, []), []); assert.deepEqual(ordenarParadas(saida, [ini]), [0])
})

test('roteiro: quilômetros estimados, tempo do dia e links do Google Maps em trechos', () => {
  const ord = circulo.map(x => x.p)
  const m = medirRota(saida, ord, { minutosPorVisita: 30 })
  const reta = ord.reduce((s, p, i) => s + kmReta(i ? ord[i - 1] : saida, p), 0) + kmReta(ord.at(-1), saida)
  assert.ok(Math.abs(m.totalKm - reta * FATOR_ESTRADA) < 1e-6); assert.equal(m.minutosVisitas, 240)
  assert.ok(Math.abs(m.trechos.at(-1).kmAcumulado + m.voltaKm - m.totalKm) < 1e-6)
  assert.equal(medirRota(saida, ord, { voltar: false }).voltaKm, 0)
  const links = linksGoogleMaps(saida, ord, { nomeInicio: 'Saída' })
  // saída + 8 paradas + volta = 10 pontos → trechos de até 3 paradas intermediárias
  assert.deepEqual(links.map(l => l.rotulo), ['Saída → parada 4', 'parada 4 → parada 8', 'parada 8 → volta'])
  for (const l of links) {
    const u = new URL(l.url)
    assert.equal(u.origin + u.pathname, 'https://www.google.com/maps/dir/'); assert.equal(u.searchParams.get('api'), '1'); assert.equal(u.searchParams.get('travelmode'), 'driving')
    assert.ok((u.searchParams.get('waypoints') || '').split('|').filter(Boolean).length <= PARADAS_POR_LINK)
  }
  // cada trecho começa onde o anterior terminou; o último volta à saída
  const ps = links.map(l => new URL(l.url).searchParams)
  assert.equal(ps[1].get('origin'), ps[0].get('destination')); assert.equal(ps.at(-1).get('destination'), `${saida[1].toFixed(6)},${saida[0].toFixed(6)}`)
  assert.equal(linksGoogleMaps(saida, ord.slice(0, 2), { voltar: false }).length, 1)
  assert.equal(horasTxt(45), '45 min'); assert.equal(horasTxt(65), '1 h 05'); assert.equal(horasTxt(120), '2 h')
})

test('crédito: janela de vencimento e linha de crédito lidas da frase', async () => {
  const { janelaDaFrase: j, linhaDeCredito: l } = await import('../server/geo-val.js')
  const hoje = new Date('2026-12-07T12:00:00Z'), ate = s => j(s, hoje).ate
  assert.deepEqual(j('custeio vencendo', hoje), { de: '2026-12-07', ate: '2027-03-07', rotulo: 'nos próximos 90 dias' })
  assert.equal(ate('vencendo ate marco'), '2027-03-31'); assert.equal(ate('ate dezembro'), '2026-12-31'); assert.equal(ate('ate 31/03'), '2027-03-31')
  assert.equal(ate('nos proximos 6 meses'), '2027-06-05'); assert.equal(ate('neste mes'), '2026-12-31'); assert.equal(ate('em fevereiro de 2028'), '2028-02-29')
  assert.deepEqual(j('em maio', hoje), { de: '2027-05-01', ate: '2027-05-31', rotulo: 'em maio' })
  assert.deepEqual(j('vencendo entre marco e junho', hoje), { de: '2027-03-01', ate: '2027-06-30', rotulo: 'de março a junho' })
  assert.deepEqual(l('custeio de soja'), { finalidade: 'custeio', produto: 'soja' }); assert.deepEqual(l('investimento em maquinas'), { finalidade: 'investimento', produto: 'maquinas' })
  assert.deepEqual(l('financiamento de colheitadeira'), { finalidade: '', produto: 'colheitadeiras' })
})

test('nome da empresa numa frase livre', async () => {
  const { empresaDaFrase: e, candidatosEmpresa: c } = await import('../server/geo-val.js')
  assert.equal(e('onde sao as unidades do viera agrocereais e gere um relatorio pra mim de onde vem o grao deles'), 'viera agrocereais')
  assert.equal(e('de onde vem o grao da cotrijal'), 'cotrijal'); assert.equal(e('quem entrega para a tres tentos'), 'tres tentos')
  assert.equal(e('plano de acao para atender os produtores perto da camera agroalimentos'), 'camera agroalimentos')
  assert.equal(c('que seja possivel eu analisar um concorrente: analise a viera agrocereais, gere um pdf como relatorio')[0], 'viera agrocereais')
})
