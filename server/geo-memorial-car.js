// VAL Geomap — memoriais de um CAR dividido por matrícula: uma página para imprimir (capa com o quadro resumo e um
// memorial por matrícula, cada um em página nova) e o ZIP de arquivos (KMZ, um TXT por matrícula, Shapefile, GeoJSON).
// Funções puras. `divisao` vem de montarDivisao (geo-divisao.js); `itens` é montado pelo motor, um por peça:
//   { peca, im, per, conf, opts, uso, talhoes, agric }
//   im = dados do imóvel como em memorialSimples (areaHa da matrícula, proprietarios, origemTexto… são opcionais: o que
//        faltar sai da peça); per = perimetro(peca.geomMatricula); conf = confrontantesDaPeca(per, peca, divisao.pecas);
//   opts = { saida, inicio, geradoEm }; uso = uso do solo ({ classes… }) ou null;
//   talhoes = talhoesAgricultaveis(...); agric = { geom, ...resumoAgricola(classes) } (ou null).
import { esc } from './geo-texto.js'
import { croquiSatelite } from './geo-croqui.js'
import { unir } from './geo-divisao.js'
import { resumoAgricola } from './geo-mapbiomas.js'
import { notaConversao } from './geo-perimetro.js'
import {
  memorialSimples, memorialTecnico, memorial, corpoMemorialSimples, corpoMemorialTecnico, ESTILO_MEMORIAL, ASSINATURAS,
  milharMatricula, num, deUTM, poligonoKml, corKml, zip, shapefileCamadasZip, diagonalUTM
} from './geo-exportar.js'

// Cores das matrículas, na ordem das peças. A tela do mapa usa a mesma paleta (mesma ordem).
export const CORES_MATRICULAS = ['#1e88e5', '#e53935', '#8e24aa', '#00897b', '#fb8c00', '#6d4c41', '#3949ab', '#c0ca33', '#d81b60', '#00acc1']
const COR_CAR = '#ffd54a', COR_LIVRE = '#9e9e9e', COR_TALHAO = '#ff6d00', COR_VERTICE = '#e53935'
const ORIGENS = { sigef: 'SIGEF (parcela certificada)', certidao: 'Certidão com coordenadas', proposta: 'Proposta da VAL', desenhada: 'Desenhada na tela' }

const ha = v => `${num(v, 2)} ha`
const juntar = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}` : l[0] || '')
const mats = peca => (peca.matriculas || []).map(milharMatricula).filter(Boolean)
// "M 1.235", "M 1.234 e 1.236" (a primeira e as outras) ou, sem número, a posição na divisão: "Sem número 2"
export const rotuloPeca = (peca, i) => { const ms = mats(peca); return ms.length ? `M ${juntar(ms)}` : `Sem número ${i + 1}` }
// quantas matrículas a divisão tem: os números diferentes (só os dígitos, sem zeros à esquerda) e uma por peça sem
// número. Mesma conta de contarMatriculas na gaveta (public/geo-divisao.js): mude as duas juntas.
export const contarMatriculas = pecas => {
  const ns = new Set(); let sem = 0
  for (const p of pecas || []) { const ms = (p.matriculas || []).map(m => String(m ?? '').replace(/\D/g, '').replace(/^0+/, '')).filter(Boolean); if (ms.length) ms.forEach(m => ns.add(m)); else sem++ }
  return ns.size + sem
}
const poligonosDe = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])

// ponto dentro do polígono para pôr o rótulo: no meio do trecho mais largo da linha que passa pelo centroide
function pontoInterno(geom) {
  const ps = poligonosDe(geom); if (!ps.length) return null
  const anel = ps.map(p => p[0]).sort((a, b) => b.length - a.length)[0]
  let A = 0, cy = 0
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) { const f = anel[j][0] * anel[i][1] - anel[i][0] * anel[j][1]; A += f; cy += (anel[j][1] + anel[i][1]) * f }
  const y = Math.abs(A) > 1e-14 ? cy / (3 * A) : anel.reduce((s, p) => s + p[1], 0) / anel.length, xs = []
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
    const [ax, ay] = anel[j], [bx, by] = anel[i]
    if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) * (bx - ax) / (by - ay))
  }
  xs.sort((a, b) => a - b)
  let melhor = null
  for (let k = 0; k + 1 < xs.length; k += 2) if (!melhor || xs[k + 1] - xs[k] > melhor[1] - melhor[0]) melhor = [xs[k], xs[k + 1]]
  if (melhor) return [(melhor[0] + melhor[1]) / 2, y]
  const c = [Infinity, Infinity, -Infinity, -Infinity]   // laço, não Math.min(...): anel enorme estouraria a pilha
  for (const [x, yy] of anel) { if (x < c[0]) c[0] = x; if (yy < c[1]) c[1] = yy; if (x > c[2]) c[2] = x; if (yy > c[3]) c[3] = yy }
  return [(c[0] + c[2]) / 2, (c[1] + c[3]) / 2]
}

// o resto de uma parcela SIGEF separada: o lado de fora é do SIGEF, a divisa com as matrículas separadas não
const restoSigef = peca => peca.origem === 'sigef' && Boolean(peca.separadaDe || /:resto$/.test(peca.id || ''))
const origemCurta = peca => (restoSigef(peca) ? 'SIGEF, parte que sobrou (a conferir)' : ORIGENS[peca.origem] || peca.origem || '—')
// o que cada peça diz sobre a origem do desenho (sem termos técnicos nem nome de fornecedor de IA)
function origemTexto(peca) {
  // parcela que passa para fora do CAR: onde ela sai, o lado de fora do resto é a borda do CAR, não o SIGEF
  if (restoSigef(peca) && peca.parcelaForaDoCarHa > 0) return 'O contorno é a parte da parcela SIGEF, dentro deste CAR, que sobrou depois de separar as outras matrículas: o lado de fora vem do SIGEF onde a parcela fica dentro do CAR e da borda do CAR onde ela passa para fora; nem a borda do CAR nem a divisa com as matrículas separadas são certificadas (a conferir).'
  if (restoSigef(peca)) return 'O contorno é a parte da parcela SIGEF que sobrou depois de separar as outras matrículas: o lado de fora vem do SIGEF, mas a divisa com as matrículas separadas não é certificada (a conferir).'
  if (peca.origem === 'sigef') return 'O contorno vem do SIGEF: parcela georreferenciada e certificada pelo INCRA, desenho inteiro e sem alteração.'
  if (peca.origem === 'certidao') return 'O contorno vem das coordenadas escritas na certidão desta matrícula, desenhadas como estão.'
  if (peca.origem === 'proposta') return 'O contorno é uma proposta da VAL: a divisão deste CAR entre as matrículas foi calculada a partir das áreas das certidões e não é o desenho do registro.'
  return 'O contorno foi desenhado à mão na tela, a partir da divisão do CAR entre as matrículas; não é o desenho do registro.'
}

// im de cada matrícula: o que o motor mandou, completado e corrigido com o que a divisão sabe da peça
function imDaPeca({ peca, im = {}, uso }, rotulo) {
  const ms = mats(peca), nome = peca.nome || im.nome || '', notas = [...(im.notas || [])]
  const area = Number.isFinite(im.areaHa) ? im.areaHa : peca.areaMatriculaHa
  // coordenadas da certidão em SAD 69 ou Córrego Alegre: os números do memorial (SIRGAS 2000) não são os da certidão
  if (peca.origem === 'certidao' && notaConversao(peca.datumCertidao)) notas.push(notaConversao(peca.datumCertidao))
  if (peca.foraDoCarHa > 0) notas.push(`${ha(peca.foraDoCarHa)} desta matrícula ficam fora deste CAR. Este memorial descreve a matrícula inteira (${ha(area)}); dentro do CAR ficam ${ha(peca.areaNoCarHa)}.`)
  if (peca.conferir) notas.push(`A conferir: ${(peca.motivos || []).filter(Boolean).join(' ') || 'esta divisão precisa ser conferida com a matrícula e com o levantamento do local.'}`)
  return {
    ...im, nome: [rotulo, nome].filter(Boolean).join(' · '), titulo: im.titulo || nome || rotulo,
    matriculas: ms, matricula: ms.join(', '), cns: peca.cns || im.cns || '', areaHa: area,
    proprietarios: Array.isArray(peca.proprietarios) && peca.proprietarios.length ? peca.proprietarios : im.proprietarios,
    origemTexto: im.origemTexto || origemTexto(peca), notas, usoSolo: im.usoSolo ?? uso ?? undefined
  }
}
// peça sem desenho aproveitável (sem geometria da matrícula ou sem perímetro) não entra nos memoriais nem nos arquivos
const temDesenho = it => Boolean(it?.peca?.geomMatricula && it.per?.glebas?.length && it.per.vertices > 0)
const agricDe = it => it.agric || (it.uso?.classes ? resumoAgricola(it.uso.classes) : null)
// a capa mostra o agricultável da mesma área que a coluna "Área no CAR" (dentro do CAR); o memorial usa a matrícula inteira
const agricCapa = it => it?.agricNoCar || (it ? agricDe(it) : null)

// ---------------------------------------------------------------------------------------------
// Croquis
// ---------------------------------------------------------------------------------------------
function croquiCapa(divisao, cores, rotulos) {
  const camadas = []
  const pecas = divisao.pecas.filter(p => p.geomNoCar)
  let contorno = null
  try { contorno = unir(...[divisao.livre?.geom, ...pecas.map(p => p.geomNoCar)].filter(Boolean)) } catch { contorno = null }
  if (divisao.livre?.geom) camadas.push({ tipo: 'poligono', geom: divisao.livre.geom, cor: COR_LIVRE, preenchimento: COR_LIVRE, opacidade: 0.4, largura: 1 })
  divisao.pecas.forEach((p, i) => {
    if (!p.geomNoCar) return
    camadas.push({ tipo: 'poligono', geom: p.geomNoCar, cor: cores[i], preenchimento: cores[i], opacidade: 0.45, largura: 2, tracejado: p.conferir })
    const c = pontoInterno(p.geomNoCar); if (c) camadas.push({ tipo: 'rotulo', coords: c, texto: rotulos[i], cor: cores[i], tamanho: 13 })
  })
  camadas.push({ tipo: 'poligono', geom: contorno || { type: 'MultiPolygon', coordinates: pecas.flatMap(p => poligonosDe(p.geomNoCar)) }, cor: COR_CAR, largura: 3.5 })
  return croquiSatelite(camadas, { titulo: `Croqui do CAR sobre imagem de satélite, com as matrículas coloridas${divisao.livre?.areaHa > 0 ? ' e a parte sem matrícula em cinza' : ''}` })
}
function croquiMatricula(it, i, divisao, cores, rotulos) {
  const { peca, per, talhoes = [] } = it, camadas = []
  divisao.pecas.forEach((o, k) => {
    if (o.id === peca.id || !o.geomNoCar) return   // vizinhas do mesmo CAR: contorno fino, sem puxar o enquadramento
    camadas.push({ tipo: 'poligono', geom: o.geomNoCar, cor: '#ffffff', largura: 1, enquadrar: false })
    const c = pontoInterno(o.geomNoCar); if (c) camadas.push({ tipo: 'rotulo', coords: c, texto: rotulos[k], cor: '#ffffff', tamanho: 10, enquadrar: false })
  })
  for (const g of per.glebas) camadas.push({ tipo: 'poligono', geom: { type: 'Polygon', coordinates: [[...g.vertices, g.vertices[0]].map(v => [v.lng, v.lat])] }, cor: COR_CAR, preenchimento: cores[i], opacidade: 0.15, largura: 3 })
  for (const t of talhoes) {
    camadas.push({ tipo: 'poligono', geom: t.geom, cor: COR_TALHAO, preenchimento: 'hachura', largura: 1.5 })
    camadas.push({ tipo: 'rotulo', coords: t.centro, texto: `T${t.n}`, cor: COR_TALHAO, tamanho: 13 })
  }
  const vs = per.glebas.flatMap(g => g.vertices), diag = diagonalUTM(vs)
  const perto = v => deUTM(v.u[0] + diag * 0.02, v.u[1] + diag * 0.02, per.fuso)
  if (vs.length <= 400) for (const v of vs.slice(1)) camadas.push({ tipo: 'ponto', coords: [v.lng, v.lat], cor: '#ffffff', largura: 2.5 })
  if (vs.length <= 60) for (const v of vs.slice(1)) camadas.push({ tipo: 'rotulo', coords: perto(v), texto: String(Number(v.nome.slice(2))), cor: '#ffffff', tamanho: 9 })
  camadas.push({ tipo: 'ponto', coords: [vs[0].lng, vs[0].lat], cor: COR_VERTICE, largura: 6 }, { tipo: 'rotulo', coords: perto(vs[0]), texto: vs[0].nome, cor: COR_VERTICE, tamanho: 12 })
  return croquiSatelite(camadas, { titulo: `Croqui de ${rotulos[i]} sobre imagem de satélite: perímetro, vértices numerados (${vs[0].nome} em vermelho)${talhoes.length ? ' e talhões agricultáveis hachurados' : ''}` })
}

// ---------------------------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------------------------
const CSS_CAR = `@page{size:A4;margin:14mm}.mat{break-before:page;page-break-before:always}
.cor{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-1px;margin-right:6px;border:1px solid rgba(0,0,0,.25)}
td.t,th.t{text-align:left}tr.total td{font-weight:700;border-top:1.5px solid #1c2421}tr.livre td{color:#5b6b66}td small{display:block;color:#b45309;font-size:10.5px}
.etiqueta{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:13px;color:#5b6b66}.etiqueta b{color:#1c2421}.conf{background:#fff3cd;color:#8a5a00;border-radius:4px;padding:1px 7px;font-size:11.5px;font-weight:700}
.capa .aviso{background:#f4f7f6;border-left:3px solid #0b6247;padding:6px 10px;margin:8px 0;font-size:12px}`

function quadroCapa(divisao, itens, cores, rotulos) {
  const porId = new Map(itens.map(it => [it.peca.id, it]))
  const linhas = divisao.pecas.map((p, i) => {
    const it = porId.get(p.id), sem = Boolean(it) && !temDesenho(it), a = it && !sem ? agricCapa(it) : null
    return `<tr class="peca"><td class="t"><i class="cor" style="background:${cores[i]}"></i>${esc(rotulos[i])}</td><td class="t">${esc(p.cartorio || (p.cns ? `CNS ${p.cns}` : '—'))}</td><td class="t">${esc(origemCurta(p))}</td>`
      + `<td>${num(p.areaNoCarHa)}${p.foraDoCarHa > 0 ? `<small>${num(p.foraDoCarHa)} ha fora deste CAR</small>` : ''}</td><td>${p.areaCertidaoHa ? num(p.areaCertidaoHa) : '—'}</td>`
      + `<td>${sem ? 'sem desenho' : a ? num(a.agricultavelHa) : '—'}</td><td>${sem ? 'sem desenho' : a ? num(a.lavouraHa) : '—'}</td><td class="t">${p.conferir ? 'a conferir' : '—'}</td></tr>`
  })
  const comD = itens.filter(temDesenho), soma = k => comD.reduce((s, it) => s + (agricCapa(it)?.[k] || 0), 0), temAgric = comD.some(it => agricCapa(it))
  linhas.push(`<tr class="livre"><td class="t" colspan="3">Parte sem matrícula</td><td>${num(divisao.livre?.areaHa || 0)}</td><td>—</td><td>—</td><td>—</td><td class="t">—</td></tr>`)
  linhas.push(`<tr class="total"><td class="t" colspan="3">Total do CAR</td><td>${num(divisao.car.areaHa)}</td><td>—</td><td>${temAgric ? num(soma('agricultavelHa')) : '—'}</td><td>${temAgric ? num(soma('lavouraHa')) : '—'}</td><td class="t"></td></tr>`)
  return `<table><thead><tr><th class="t">Matrícula</th><th class="t">Cartório</th><th class="t">Origem</th><th>Área no CAR (ha)</th><th>Área da certidão (ha)</th><th>Agricultável (ha)</th><th>Lavoura (ha)</th><th class="t">Situação</th></tr></thead><tbody>${linhas.join('')}</tbody></table>`
}
function capaHtml(divisao, itens, cores, rotulos, geradoEm, semDesenho = []) {
  const c = divisao.car, algumaConferir = divisao.pecas.some(p => p.conferir)
  return `<section class="capa"><h1>Memoriais do CAR</h1><p class="sub">${esc(c.nome || 'Imóvel sem nome no CAR')}${c.municipio ? ` · ${esc(c.municipio)}/RS` : ''}</p>
<dl><dt>Código do CAR</dt><dd>${esc(c.car || String(c.id ?? ''))}</dd><dt>Área do CAR</dt><dd>${ha(c.areaHa)}</dd><dt>Matrículas</dt><dd>${contarMatriculas(divisao.pecas)}</dd></dl>
${croquiCapa(divisao, cores, rotulos)}
<h2>Quadro resumo</h2>${quadroCapa(divisao, itens, cores, rotulos)}
<p class="nota">As áreas são as de dentro do CAR; os totais fecham com a área do CAR. Agricultável = lavoura + mosaico de usos + pastagem plantada, pelo MapBiomas.${algumaConferir ? ' As linhas marcadas pedem conferência com a matrícula e com o levantamento do local.' : ''}</p>
${semDesenho.map(t => `<p class="aviso">${esc(t)}</p>`).join('')}
${(divisao.avisos || []).length ? `<h2>Avisos</h2><ul class="obs">${divisao.avisos.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
<p class="aviso">Feito automaticamente pelo VAL Geomap em ${geradoEm.toLocaleDateString('pt-BR')}, com dados públicos e as certidões enviadas. Serve para conferir áreas e conversar com o produtor. Para registro em cartório, desmembramento ou certificação no INCRA, é preciso o levantamento de um profissional habilitado, com ART ou TRT.</p></section>`
}
const LINHAS_USO = [['lavouraHa', 'Lavoura (soja, arroz, outras temporárias e perenes)'], ['agricultavelHa', 'Agricultável (lavoura + mosaico de usos + pastagem plantada)'], ['mataHa', 'Mata nativa'], ['campoHa', 'Campo nativo'], ['silviculturaHa', 'Silvicultura'], ['aguaHa', 'Água'], ['outrosHa', 'Outros']]
function extraMatricula(it, area) {
  const a = agricDe(it), talhoes = it.talhoes || []
  const uso = a ? `<table><thead><tr><th class="t">Uso (MapBiomas)</th><th>Área (ha)</th><th>% da matrícula</th></tr></thead><tbody>${LINHAS_USO.map(([k, r]) => `<tr><td class="t">${esc(r)}</td><td>${num(a[k] || 0)}</td><td>${area > 0 ? num((a[k] || 0) / area * 100, 1) : '—'}</td></tr>`).join('')}</tbody></table>` : '<p class="nota">Sem dados de uso da terra para esta matrícula.</p>'
  const tabela = talhoes.length
    ? `<table><thead><tr><th class="t">Talhão</th><th>Área (ha)</th><th>Lavoura (ha)</th><th class="t">Centro (latitude, longitude)</th></tr></thead><tbody>${talhoes.map(t => `<tr><td class="t">T${t.n}</td><td>${num(t.areaHa)}</td><td>${num(t.lavouraHa || 0)}</td><td class="t">${t.centro[1].toFixed(6)}, ${t.centro[0].toFixed(6)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="nota">Nenhum bloco contínuo de área agricultável com 1 ha ou mais.</p>'
  return `<h2>Área agricultável</h2>${uso}<h2>Talhões agricultáveis</h2>${tabela}`
}
function secaoMatricula(it, i, divisao, cores, rotulos, estilo, geradoEm) {
  const im = imDaPeca(it, rotulos[i]), opts = { ...(it.opts || {}), confrontantes: it.opts?.confrontantes ?? it.conf, geradoEm: it.opts?.geradoEm || geradoEm }
  const croquiHtml = croquiMatricula(it, i, divisao, cores, rotulos), extraHtml = extraMatricula(it, im.areaHa)
  const corpo = estilo === 'tecnico'
    ? corpoMemorialTecnico(memorialTecnico(im, it.per, opts), it.per, { croquiHtml, extraHtml })
    : corpoMemorialSimples(memorialSimples(im, it.per, opts), it.per, { croquiHtml, extraHtml })
  return `<section class="mat" id="mat-${i + 1}"><p class="etiqueta"><i class="cor" style="background:${cores[i]}"></i><b>${esc(rotulos[i])}</b>${it.peca.conferir ? '<span class="conf">a conferir</span>' : ''}</p>${corpo}${ASSINATURAS}</section>`
}
// cores e rótulos na ordem de divisao.pecas (a mesma da lista e do mapa)
const identidades = divisao => ({ cores: divisao.pecas.map((_, i) => CORES_MATRICULAS[i % CORES_MATRICULAS.length]), rotulos: divisao.pecas.map(rotuloPeca) })
const posicaoDe = (divisao, it, i) => { const k = divisao.pecas.findIndex(p => p.id === it.peca.id); return k >= 0 ? k : Math.min(i, divisao.pecas.length - 1) }

export function memoriaisCarHtml({ divisao, itens: itens0 = [], estilo = 'simples', geradoEm = new Date() } = {}) {
  const { cores, rotulos } = identidades(divisao)
  let itens = itens0
  const semDesenho = itens.filter(it => !temDesenho(it)).map(it => `${rotulos[posicaoDe(divisao, it, 0)]}: sem desenho, não entrou nos memoriais.`)
  itens = itens.filter(temDesenho)
  const secoes = itens.map((it, i) => secaoMatricula(it, posicaoDe(divisao, it, i), divisao, cores, rotulos, estilo, geradoEm))
  const titulo = `Memoriais do CAR · ${divisao.car.nome || divisao.car.car || ''}`
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(titulo)}</title><style>${ESTILO_MEMORIAL}${CSS_CAR}</style></head><body><div class="acoes"><button onclick="print()">Imprimir ou salvar em PDF</button></div>${capaHtml(divisao, itens0, cores, rotulos, geradoEm, semDesenho)}${secoes.join('\n')}</body></html>`
}

// ---------------------------------------------------------------------------------------------
// Arquivos
// ---------------------------------------------------------------------------------------------
const kmlCar = (divisao, itens, rotulos) => {
  const estilos = `<Style id="perimetro"><LineStyle><color>ff00ffff</color><width>3</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>`
    + `<Style id="agricultavel"><LineStyle><color>${corKml('#f59e0b', 'cc')}</color><width>0.5</width></LineStyle><PolyStyle><color>${corKml('#f59e0b', '80')}</color></PolyStyle></Style>`
    + `<Style id="talhao"><LineStyle><color>${corKml(COR_TALHAO, 'ff')}</color><width>1.5</width></LineStyle><PolyStyle><color>${corKml(COR_TALHAO, '66')}</color></PolyStyle></Style>`
    + `<Style id="vertice"><IconStyle><scale>0.5</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.6</scale></LabelStyle></Style>`
  const multi = g => `<MultiGeometry>${poligonosDe(g).map(poligonoKml).join('')}</MultiGeometry>`
  const pastas = itens.map((it, i) => {
    const k = posicaoDe(divisao, it, i), { peca, per } = it, a = agricDe(it), rot = rotulos[k]
    const agric = it.agric?.geom ? `<Placemark><name>Agricultável · ${num(a.agricultavelHa)} ha</name><styleUrl>#agricultavel</styleUrl>${multi(it.agric.geom)}</Placemark>` : ''
    const talhoes = (it.talhoes || []).map(t => `<Placemark><name>T${t.n} · ${num(t.areaHa)} ha</name><styleUrl>#talhao</styleUrl>${multi(t.geom)}</Placemark>`).join('')
    const vertices = per.glebas.flatMap(g => g.vertices).map(v => `<Placemark><name>${v.nome}</name><visibility>0</visibility><styleUrl>#vertice</styleUrl><description>N ${num(v.u[1])} m · E ${num(v.u[0])} m (UTM ${per.fuso}S)</description><Point><coordinates>${v.lng},${v.lat},0</coordinates></Point></Placemark>`).join('')
    return `<Folder><name>${esc(rot)} · ${num(peca.areaMatriculaHa)} ha</name><open>0</open><description>${esc(`${origemCurta(peca)}${peca.conferir && !restoSigef(peca) ? ' · a conferir' : ''}`)}</description>`
      + `<Placemark><name>Perímetro · ${esc(rot)}</name><styleUrl>#perimetro</styleUrl>${multi(peca.geomMatricula)}</Placemark>`
      + `${agric ? `<Folder><name>Agricultável</name>${agric}</Folder>` : ''}${talhoes ? `<Folder><name>Talhões</name>${talhoes}</Folder>` : ''}`
      + `<Folder><name>Vértices (${per.vertices})</name><visibility>0</visibility>${vertices}</Folder></Folder>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(`CAR ${divisao.car.car || divisao.car.id || ''} · ${divisao.car.nome || ''}`)}</name><open>1</open>${estilos}${pastas.join('\n')}</Document></kml>`
}
const arred = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d
function geojsonCar(divisao, itens, rotulos) {
  const feats = []
  itens.forEach((it, i) => {
    const { peca, per } = it, rot = rotulos[posicaoDe(divisao, it, i)], mat = mats(peca).join(', '), base = { rotulo: rot, matricula: mat, car: divisao.car.car || null }, a = agricDe(it)
    feats.push({ type: 'Feature', properties: { camada: 'perimetro', ...base, cns: peca.cns || null, origem: peca.origem, conferir: Boolean(peca.conferir), area_ha: peca.areaMatriculaHa, no_car_ha: peca.areaNoCarHa, fora_ha: peca.foraDoCarHa, fuso_utm: `${per.fuso}S` }, geometry: peca.geomMatricula })
    if (it.agric?.geom) feats.push({ type: 'Feature', properties: { camada: 'agricultavel', ...base, area_ha: a.agricultavelHa, lavoura_ha: a.lavouraHa }, geometry: it.agric.geom })
    for (const t of it.talhoes || []) feats.push({ type: 'Feature', properties: { camada: 'talhao', ...base, talhao: `T${t.n}`, area_ha: t.areaHa, lavoura_ha: t.lavouraHa || 0, centro: t.centro }, geometry: t.geom })
    per.glebas.forEach(g => g.vertices.forEach(v => feats.push({ type: 'Feature', properties: { camada: 'vertice', ...base, vertice: v.nome, n_utm: arred(v.u[1], 2), e_utm: arred(v.u[0], 2) }, geometry: { type: 'Point', coordinates: [v.lng, v.lat] } })))
  })
  return JSON.stringify({ type: 'FeatureCollection', name: `CAR ${divisao.car.car || divisao.car.id || ''}`, crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } }, features: feats })
}
function shapefilesCar(divisao, itens, rotulos) {
  const dados = itens.map((it, i) => ({ it, rot: rotulos[posicaoDe(divisao, it, i)], mat: mats(it.peca).join(', ') }))
  return shapefileCamadasZip([
    { nome: 'matriculas', tipo: 5, campos: [{ nome: 'matricula', tipo: 'C', tam: 60 }, { nome: 'rotulo', tipo: 'C', tam: 40 }, { nome: 'cns', tipo: 'C', tam: 14 }, { nome: 'origem', tipo: 'C', tam: 10 }, { nome: 'area_ha', tipo: 'N', tam: 14, dec: 4 }, { nome: 'no_car_ha', tipo: 'N', tam: 14, dec: 4 }, { nome: 'fora_ha', tipo: 'N', tam: 14, dec: 4 }, { nome: 'conferir', tipo: 'C', tam: 3 }, { nome: 'car', tipo: 'C', tam: 60 }],
      feicoes: dados.map(({ it, rot, mat }) => ({ geom: it.peca.geomMatricula, atrib: { matricula: mat, rotulo: rot, cns: it.peca.cns || '', origem: it.peca.origem, area_ha: it.peca.areaMatriculaHa, no_car_ha: it.peca.areaNoCarHa, fora_ha: it.peca.foraDoCarHa, conferir: it.peca.conferir ? 'sim' : 'não', car: divisao.car.car || '' } })) },
    { nome: 'agricultavel', tipo: 5, campos: [{ nome: 'matricula', tipo: 'C', tam: 60 }, { nome: 'rotulo', tipo: 'C', tam: 40 }, { nome: 'area_ha', tipo: 'N', tam: 14, dec: 4 }, { nome: 'lavoura_ha', tipo: 'N', tam: 14, dec: 4 }],
      feicoes: dados.filter(d => d.it.agric?.geom).map(({ it, rot, mat }) => ({ geom: it.agric.geom, atrib: { matricula: mat, rotulo: rot, area_ha: agricDe(it).agricultavelHa, lavoura_ha: agricDe(it).lavouraHa } })) }
  ])
}
// nome do TXT: só dígitos (matricula-1235, matricula-1234-1235) ou a posição (matricula-sem-numero-2); nunca repete
function nomesTxt(divisao, itens) {
  const usados = new Set()
  return itens.map((it, i) => {
    const digitos = (it.peca.matriculas || []).map(m => String(m).replace(/\D/g, '')).filter(Boolean)
    const base = digitos.length ? `matricula-${digitos.join('-')}` : `matricula-sem-numero-${posicaoDe(divisao, it, i) + 1}`
    let nome = base; for (let k = 2; usados.has(nome); k++) nome = `${base}-${k}`
    usados.add(nome); return `${nome}.txt`
  })
}
// o memorial em texto de cada matrícula com desenho: [{ nome, dados }] (os TXT do ZIP e a rota formato=txt)
export function memoriaisCarTxt({ divisao, itens: todos = [], estilo = 'simples', geradoEm = new Date() } = {}) {
  const itens = todos.filter(temDesenho), { rotulos } = identidades(divisao), nomes = nomesTxt(divisao, itens)
  return itens.map((it, i) => {
    const im = imDaPeca(it, rotulos[posicaoDe(divisao, it, i)]), opts = { ...(it.opts || {}), confrontantes: it.opts?.confrontantes ?? it.conf, geradoEm: it.opts?.geradoEm || geradoEm }
    return { nome: nomes[i], dados: estilo === 'tecnico' ? memorialTecnico(im, it.per, opts) : memorial(im, it.per, opts) }
  })
}
export function memoriaisCarZip({ divisao, itens: todos = [], estilo = 'simples', geradoEm = new Date() } = {}) {
  const itens = todos.filter(temDesenho), { rotulos } = identidades(divisao)
  const cod = String(divisao.car.car || divisao.car.id || 'sem-codigo').replace(/[^\w.-]+/g, '_')
  const kmz = zip([{ nome: 'doc.kml', dados: kmlCar(divisao, itens, rotulos) }])
  const txts = memoriaisCarTxt({ divisao, itens, estilo, geradoEm })
  return zip([{ nome: `car-${cod}.kmz`, dados: kmz }, ...txts, { nome: 'matriculas.shp.zip', dados: shapefilesCar(divisao, itens, rotulos) }, { nome: 'matriculas.geojson', dados: geojsonCar(divisao, itens, rotulos) }])
}
