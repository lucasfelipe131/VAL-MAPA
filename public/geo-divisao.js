// VAL Geomap — Matrículas do CAR: divide um imóvel do CAR matrícula por matrícula sobre o satélite e gera os memoriais.
// Gaveta lateral no padrão do raio de captação (aside#im-div; no celular sobe de baixo em três alturas) e as camadas no
// mapa: contorno do CAR em amarelo, cada matrícula na sua cor com o rótulo "M 6.919", lavoura e agricultável
// hachurados por cima, a parte sem matrícula cinza listrada, "a conferir" com borda tracejada e as linhas de corte
// brancas com alças de arrastar. Todas as contas são do servidor (/api/geo/divisao/:id): a tela junta as matrículas a
// encaixar, manda os cortes arrastados e mostra o resultado. Fechar tira do mapa tudo o que a gaveta pôs.
// Entrada: "Matrículas do CAR" no cartão do imóvel (window.valDivisao.abrir). Carregado depois de geo-matricula.js.
const V = window.valMapa
const esc = s => (V ? V.esc(s) : String(s ?? ''))
const fmt = (v, d = 0) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d }))
const ha = (v, d = 2) => `${fmt(v, d)} ha`
const ico = n => window.valImersivo?.ICO?.[n] || ''
// mesma paleta e mesma ordem de CORES_MATRICULAS em server/geo-memorial-car.js: o mapa e o memorial impresso batem
const CORES = ['#1e88e5', '#e53935', '#8e24aa', '#00897b', '#fb8c00', '#6d4c41', '#3949ab', '#c0ca33', '#d81b60', '#00acc1']
const COR_CAR = '#ffd54a'
const corDe = i => CORES[i % CORES.length]
const ORIGEM = { sigef: 'SIGEF', certidao: 'Certidão com coordenadas', proposta: 'Proposta da VAL', desenhada: 'Desenhada' }
const ehResto = p => p.origem === 'sigef' && Boolean(p.separadaDe || /:resto$/.test(p.id || ''))
const origemTxt = p => (ehResto(p) ? 'SIGEF, parte que sobrou' : ORIGEM[p.origem] || '—')
const soDig = v => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '')
const listaMat = v => (Array.isArray(v) ? v : String(v ?? '').split(/\s*[;,]\s*/)).map(s => String(s).trim()).filter(Boolean)
// "6919" → "6.919" e o rótulo da peça como rotuloPeca do servidor: "M 6.919", "M 1.234 e 1.235", "Sem número 2"
const milhar = v => String(v ?? '').trim().replace(/\d+/, d => d.replace(/\B(?=(\d{3})+(?!\d))/g, '.'))
const juntar = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}` : l[0] || '')
const mats = x => (x.matriculas || []).map(milhar).filter(Boolean)
const rotulo = (p, i) => { const ms = mats(p); return ms.length ? `M ${juntar(ms)}` : `Sem número ${i + 1}` }
const nomePend = p => { const ms = mats(p); return ms.length ? `Matrícula ${juntar(ms)}` : p.status === 'lendo' ? 'Certidão em leitura' : 'Matrícula sem número' }
// CNS em lista ("09.961-4;09.961-4") sem repetição; outro cartório só quando os dois lados têm CNS e nenhum em comum
const cnsTxt = v => [...new Set(String(v ?? '').split(/[;,/]/).map(s => s.trim()).filter(Boolean))].join(', ')
const cnsDe = v => new Set(String(v ?? '').split(/[;,/]/).map(soDig).filter(Boolean))
const outroCartorio = (a, b) => { const x = cnsDe(a), y = cnsDe(b); return x.size > 0 && y.size > 0 && ![...x].some(c => y.has(c)) }
const mesmaMat = (a, b) => { const x = a.matriculas.map(soDig).filter(Boolean).sort().join(','); return Boolean(x) && x === b.matriculas.map(soDig).filter(Boolean).sort().join(',') && !outroCartorio(a.cns, b.cns) }
const cartorioTxt = x => { const c = cnsTxt(x.cns); return x.cartorio ? `${x.cartorio}${c ? ` (CNS ${c})` : ''}` : c ? `CNS ${c}` : 'cartório não informado' }
// "12,5" e "1.234,5" → número (o servidor lê do mesmo jeito)
const lerHa = v => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); return Number.isFinite(n) && n > 0 ? n : null }
const haCampo = v => (v ? String(Math.round(v * 10000) / 10000).replace('.', ',') : '')
const poligonos = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
const celular = () => innerWidth <= 900
const SNAPS = ['peek', 'meio', 'cheio']
const OUTRAS = ['im-fm', 'im-ia', 'detail', 'im-raio']   // gavetas do mesmo lado da tela
const outraAberta = () => OUTRAS.some(id => { const x = document.getElementById(id); return Boolean(x) && !x.hidden })

// estado da gaveta: dados = { divisao, salva, salvaEm, baseMudou, leituras, iaDisponivel } da última resposta;
// pend = matrículas a encaixar ({ id, matriculas, cns, cartorio, areaHa, areaAlvoHa, leituraId, dentroDe, status })
const D = { id: null, carId: null, seq: 0, dados: null, pend: [], sujo: false, pendMudou: false, baseMudou: false, ocupado: '', nota: '', erro: '',
  corte: null, estilo: 'simples', snap: 'meio', form: false, abertos: new Set(), camada: null, rend: null, carGeo: null, carGeoId: null,
  cortesL: [], alcas: [], pecasL: [], baseAntes: null, encoberta: false, timer: null, foco: null, cont: 0,
  conhecidas: new Set(), mexeu: false, tEnq: null, dedo: false, renderDepois: false }
const enc = () => encodeURIComponent(D.carId || D.id)
const urlMemorial = formato => `/api/geo/divisao/${enc()}/memorial?formato=${formato}&estilo=${D.estilo}`
const pecas = () => D.dados?.divisao?.pecas || []
const pecaPorId = id => pecas().find(p => p.id === id) || null

function gaveta() {
  let el = document.getElementById('im-div')
  if (el) return el
  el = document.createElement('aside')
  el.id = 'im-div'; el.className = 'im-fm im-div'; el.hidden = true; el.tabIndex = -1
  el.setAttribute('aria-label', 'Matrículas do CAR')
  document.getElementById('view-map').append(el)
  L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el)
  el.addEventListener('click', clique)
  el.addEventListener('change', mudou)
  el.addEventListener('submit', enviarForm)
  arrastar(el)
  vigiarOutras()
  padroes()
  // dedo (ou mouse) apertado na gaveta: redesenhos de fundo esperam o clique terminar
  el.addEventListener('pointerdown', () => { D.dedo = true }, true)
  const soltou = () => { D.dedo = false; if (D.renderDepois) { D.renderDepois = false; setTimeout(render, 0) } }
  addEventListener('pointerup', soltou, true); addEventListener('pointercancel', soltou, true)
  // a pessoa mexeu no mapa: a divisão que chega depois não reenquadra
  const c = V.state.map.getContainer(), mexeu = () => { D.mexeu = true }
  c.addEventListener('pointerdown', mexeu, true); c.addEventListener('wheel', mexeu, { capture: true, passive: true })
  return el
}
// a ficha do município, a VAL, o cartão do produtor e o raio ficam do mesmo lado: quando um deles abre, a gaveta sai
// da frente (as camadas e o que foi feito continuam) e volta quando ele fecha
function vigiarOutras() {
  const vistos = new WeakSet()
  const checar = () => {
    const el = document.getElementById('im-div'); if (!el || !D.id) return
    if (outraAberta()) { if (!el.hidden) { el.hidden = true; D.encoberta = true } } else if (D.encoberta) {
      D.encoberta = false; el.hidden = false
      document.getElementById('view-map').classList.add('com-ficha'); medir()
    }
  }
  const obs = new MutationObserver(checar)
  const ligar = () => { for (const id of OUTRAS) { const x = document.getElementById(id); if (x && !vistos.has(x)) { vistos.add(x); obs.observe(x, { attributes: true, attributeFilter: ['hidden'] }) } } }
  ligar()
  new MutationObserver(ligar).observe(document.getElementById('view-map'), { childList: true })
}
// hachuras do mapa (SVG): lavoura mais forte, o resto do agricultável mais claro, a parte sem matrícula listrada
function padroes() {
  if (document.getElementById('im-div-padroes')) return
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.id = 'im-div-padroes'; s.setAttribute('width', '0'); s.setAttribute('height', '0'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false')
  s.style.position = 'absolute'
  s.innerHTML = `<defs>
    <pattern id="im-div-agr" patternUnits="userSpaceOnUse" width="9" height="9" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="9" stroke="#fff" stroke-width="1.4" stroke-opacity=".6"/></pattern>
    <pattern id="im-div-lav" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#fff" stroke-width="2.6" stroke-opacity=".95"/></pattern>
    <pattern id="im-div-livre" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="rotate(-45)"><rect width="10" height="10" fill="#8a8a8a" fill-opacity=".45"/><line x1="0" y1="0" x2="0" y2="10" stroke="#d9d9d9" stroke-width="4" stroke-opacity=".75"/></pattern>
  </defs>`
  document.body.append(s)
}

// ---- abrir e fechar -------------------------------------------------------------------------------------------------
// imovelId = o CAR ou uma parcela SIGEF dentro dele (o servidor abre o CAR dela)
async function abrir(imovelId) {
  const id = String(imovelId || ''); if (!id || !V?.state?.map) return
  const el = gaveta(), jaAberta = Boolean(D.id)
  if (jaAberta && (D.id === id || D.carId === id)) return mostrarDeNovo()   // o mesmo CAR: só traz a gaveta para a frente
  if (jaAberta && D.sujo && !confirm('Abrir outro CAR sem salvar a divisão deste? As mudanças feitas aqui se perdem.')) return
  if (jaAberta) tirarDoMapa(); else D.foco = document.activeElement
  clearTimeout(D.timer)
  Object.assign(D, { id, carId: null, dados: null, pend: [], sujo: false, pendMudou: false, baseMudou: false, ocupado: 'Calculando as matrículas do CAR…',
    nota: 'Na primeira vez, um CAR grande pode levar até meio minuto.', erro: '', corte: null, form: false, abertos: new Set(), carGeo: null, carGeoId: null, encoberta: false,
    conhecidas: new Set(), mexeu: false })
  const seq = ++D.seq
  fecharOutras()
  if (!jaAberta) satelite()
  el.hidden = false; el.scrollTop = 0
  document.getElementById('view-map').classList.add('com-ficha')
  altura(celular() ? 'meio' : D.snap)
  render()
  try { el.focus({ preventScroll: true }) } catch { /* sem foco */ }
  contorno(id, seq)
  try {
    const d = await V.api(`/api/geo/divisao/${encodeURIComponent(id)}`)
    if (seq !== D.seq) return
    D.ocupado = ''
    receber(d, { inicial: true })
  } catch (e) { if (seq === D.seq) { D.ocupado = ''; D.erro = e.message; render() } }
}
function fecharOutras() {
  const map = V.state.map
  window.valImersivo?.fecharFichaMun?.(); window.valPesquisa?.fecharIA?.(); window.valRaio?.fechar?.()
  const det = document.getElementById('detail'); if (det && !det.hidden) det.hidden = true
  map.closePopup()
  // a dica do imóvel embaixo do cartão (CAR, riscos) ficava aberta: as peças cobrem o polígono e o mouseout não chega
  const dicas = []; map.eachLayer(l => { if (l instanceof L.Tooltip) dicas.push(l) })
  for (const t of dicas) map.removeLayer(t)
}
function mostrarDeNovo() {
  const el = gaveta()
  fecharOutras()
  D.encoberta = false; el.hidden = false
  document.getElementById('view-map').classList.add('com-ficha')
  render()
}
// fecha de vez: tira as camadas, volta a base do mapa e esquece a divisão que não foi salva
function fechar() {
  const el = document.getElementById('im-div')
  if (!D.id && (!el || el.hidden)) return
  const tinhaFoco = !el || el.contains(document.activeElement) || document.activeElement === document.body
  D.seq++; clearTimeout(D.timer); clearTimeout(D.tEnq)
  tirarDoMapa(); voltarBase()
  if (el) { el.hidden = true; el.innerHTML = '' }
  Object.assign(D, { id: null, carId: null, dados: null, pend: [], sujo: false, pendMudou: false, baseMudou: false, ocupado: '', erro: '', corte: null, form: false, carGeo: null, carGeoId: null, encoberta: false })
  if (!outraAberta()) document.getElementById('view-map').classList.remove('com-ficha')
  const f = D.foco; D.foco = null
  if (!tinhaFoco) return
  if (f?.isConnected && typeof f.focus === 'function' && f !== document.body) f.focus({ preventScroll: true })
  else V.state.map?.getContainer().focus({ preventScroll: true })
}
function pedirFechar() {
  if (D.sujo && !confirm('Fechar sem salvar a divisão? As mudanças feitas aqui se perdem.')) return
  fechar()
}
function tirarDoMapa() {
  D.camada?.remove(); D.camada = null
  D.rend?.remove(); D.rend = null
  D.cortesL = []; D.alcas = []; D.pecasL = []
}
// o mapa vai para o satélite ao abrir; ao fechar, volta para a base de antes se a pessoa não trocou no meio
function satelite() {
  const im = window.valImersivo, atual = im?.baseAtual?.()
  D.baseAntes = null
  if (!im?.trocarBase || !atual || /^Satélite/.test(atual)) return
  D.baseAntes = atual; im.trocarBase('Satélite')
}
function voltarBase() {
  const im = window.valImersivo
  if (D.baseAntes && im?.baseAtual?.() === 'Satélite') im.trocarBase(D.baseAntes)
  D.baseAntes = null
}
// contorno do CAR (amarelo) e enquadramento, antes mesmo de a divisão chegar
async function contorno(id, seq) {
  try {
    const fc = await V.api(`/api/geo/imoveis/${encodeURIComponent(id)}`)
    if (seq !== D.seq) return
    const f = (fc.features || []).find(x => x.properties?.fonte === 'CAR' && x.geometry && (!D.carId || x.id === D.carId))
    if (!f) return
    D.carGeo = f.geometry; D.carGeoId = f.id
    desenhar(); enquadrarLogo()
  } catch { /* sem o contorno: o mapa fica com as peças e a parte sem matrícula */ }
}

// ---- respostas do servidor ------------------------------------------------------------------------------------------
function receber(d, { inicial = false, sujo = false } = {}) {
  D.dados = d; D.carId = d.divisao?.car?.id || D.carId; D.erro = ''
  if (inicial) {
    D.pend = pendentesIniciais(d); D.sujo = false; D.baseMudou = Boolean(d.baseMudou)
    D.pendMudou = D.pend.some(p => p.status === 'pronto' && !pecaPorId(`mat:${p.id}`))   // certidão lida que ainda não foi proposta
    D.conhecidas = new Set((d.leituras || []).map(l => l.id))
  } else { D.sujo = sujo; atualizarLeituras(d.leituras || []); novasLeituras(d.leituras || []) }
  if (D.corte && !d.divisao?.fragmentos?.[D.corte.f]?.cortes?.[D.corte.k]) D.corte = null
  if (D.carGeoId && D.carId && D.carGeoId !== D.carId) { D.carGeoId = D.carId; contorno(D.carId, D.seq) }
  desenhar(); render()
  if (inicial && (!D.carGeo || !D.mexeu)) enquadrarLogo()   // com a gaveta já no tamanho dela; não puxa o mapa de quem já mexeu
  vigiar()
}
// pedido ao servidor com a gaveta travada ("calculando…"); resposta de outro CAR ou com a gaveta fechada é ignorada.
// Erro (422 com texto simples) fica escrito no alto da gaveta.
async function pedir(texto, nota, fn) {
  if (D.ocupado || !D.id) return null
  const seq = D.seq
  D.ocupado = texto; D.nota = nota; D.erro = ''
  render(); travarAlcas(true)
  try { const r = await fn(); return seq === D.seq ? r : null } catch (e) { if (seq === D.seq) D.erro = e.message; return null } finally {
    if (seq === D.seq) { D.ocupado = ''; render(); travarAlcas(false) }
  }
}
// a divisão de volta ao servidor, sem o que ele refaz ou não lê (uso e manchas do MapBiomas, vizinhos, área livre)
function paraEnviar() {
  const d = D.dados.divisao
  return { ...d, livre: null, pecas: d.pecas.map(({ uso, agricultavelGeom, lavouraGeom, ...p }) => p), fragmentos: (d.fragmentos || []).map(({ vizinhos, ...f }) => f) }
}
const paraPendente = p => ({ id: p.id, matriculas: p.matriculas, cns: p.cns, cartorio: p.cartorio, areaHa: p.areaHa, areaAlvoHa: p.areaAlvoHa,
  ...(p.leituraId ? { leituraId: p.leituraId } : {}), ...(p.dentroDe ? { dentroDe: p.dentroDe } : {}) })

// ---- matrículas a encaixar ------------------------------------------------------------------------------------------
const novoId = () => `n${Date.now().toString(36)}${++D.cont}`
const pendDeLeitura = l => ({ id: `l-${l.id}`, matriculas: listaMat(l.matricula), cns: l.cns || '', cartorio: l.cartorio || '', areaHa: lerHa(l.areaHa), areaAlvoHa: null,
  leituraId: l.id, dentroDe: null, status: l.status === 'pronto' ? 'pronto' : l.status === 'lendo' ? 'lendo' : 'erro' })
// a lista ao abrir: as matrículas que já estão na divisão (fora as do SIGEF) e as certidões lidas para este CAR (com
// divisão salva, só as lidas depois de salvar); a leitura mais nova de cada matrícula
function pendentesIniciais(d) {
  const ps = d.divisao?.pecas || [], out = []
  for (const p of ps) {
    const m = /^mat:(.+)$/.exec(p.id || ''); if (!m) continue
    out.push({ id: m[1], matriculas: listaMat(p.matriculas), cns: p.cns || '', cartorio: p.cartorio || '', areaHa: p.areaCertidaoHa || null, areaAlvoHa: p.areaAlvoHa || null,
      leituraId: p.leituraId || null, dentroDe: p.separadaDe || null, status: p.leituraId ? 'pronto' : 'manual', foi: true })
  }
  const usadas = new Set(ps.map(p => p.leituraId).filter(Boolean))
  for (const l of d.leituras || []) {
    if (usadas.has(l.id) || (l.status !== 'pronto' && l.status !== 'lendo')) continue
    if (d.salva && d.salvaEm && String(l.lidaEm || '') <= String(d.salvaEm)) continue
    const p = pendDeLeitura(l)
    if (p.matriculas.length && out.some(q => mesmaMat(q, p))) continue
    usadas.add(l.id); out.push(p)
  }
  return out
}
// o que a leitura diz; o que ela não disse fica como estava na lista
function aplicarLeitura(p, m) {
  const im = m.laudo?.imovel || {}, ms = listaMat(im.matricula)
  Object.assign(p, { leituraId: m.id, status: m.status === 'pronto' ? 'pronto' : m.status === 'erro' ? 'erro' : 'lendo', matriculas: ms.length ? ms : p.matriculas,
    cns: im.cns || p.cns, cartorio: im.cartorio || p.cartorio, areaHa: lerHa(im.areaHa) || lerHa(m.perimetro?.areaHa) || p.areaHa })
  return p
}
// a leitura do resumo que o servidor manda (leituras do CAR) no formato da leitura completa, para encaixarLeitura
const leituraDoResumo = l => ({ id: l.id, status: l.status, createdAt: l.lidaEm || '', laudo: { imovel: { matricula: l.matricula, cns: l.cns, cartorio: l.cartorio, areaHa: l.areaHa } } })
function atualizarLeituras(ls) {
  for (const p of [...D.pend]) {
    if (p.status !== 'lendo') continue
    const l = ls.find(x => x.id === p.leituraId); if (!l || l.status === 'lendo') continue
    // pronta: a mesma junção de encaixarLeitura (a mesma matrícula noutra linha fica com a leitura e esta linha sai)
    if (l.status === 'pronto') encaixarLeitura(leituraDoResumo(l))
    else Object.assign(p, { ...pendDeLeitura(l), id: p.id, dentroDe: p.dentroDe, areaAlvoHa: p.areaAlvoHa })
  }
}
// leitura pronta na lista: na linha dela; a mesma matrícula já na lista (sem certidão ou com outra leitura) fica com esta
// (guarda a área neste CAR e a parcela a separar) e a linha da leitura sai
function encaixarLeitura(m) {
  let p = D.pend.find(x => x.leituraId === m.id) || null
  const novo = aplicarLeitura({ id: `l-${m.id}`, matriculas: [], cns: '', cartorio: '', areaHa: null, areaAlvoHa: null, leituraId: null, dentroDe: null, status: 'pronto' }, m)
  const igual = novo.matriculas.length ? D.pend.find(x => x !== p && mesmaMat(x, novo)) : null
  if (igual) { aplicarLeitura(igual, m); if (p) D.pend = D.pend.filter(x => x !== p); p = igual } else if (p) aplicarLeitura(p, m); else { p = novo; D.pend.push(p) }
  const im = m.laudo?.imovel || {}
  if (D.dados && !(D.dados.leituras || []).some(l => l.id === m.id)) D.dados.leituras = [{ id: m.id, status: 'pronto', matricula: im.matricula || '', cns: im.cns || '', cartorio: im.cartorio || '', areaHa: p.areaHa, lidaEm: m.createdAt || '' }, ...(D.dados.leituras || [])]
  D.conhecidas.add(m.id); D.pendMudou = true
  return p
}
// certidão mandada pela gaveta ("Ler certidão"): entra na lista já no envio, como "lendo…", mesmo que a pessoa feche a
// janela da leitura; a volta de 6 s a vira em pronta
function leituraEnviada(carId, id) {
  if (!id || !D.id || D.carId !== carId) return
  D.conhecidas.add(id)
  if (!D.pend.some(p => p.leituraId === id)) D.pend.push({ id: `l-${id}`, matriculas: [], cns: '', cartorio: '', areaHa: null, areaAlvoHa: null, leituraId: id, dentroDe: null, status: 'lendo' })
  render(); vigiar()
}
// leituras deste CAR que apareceram depois de a gaveta abrir (lidas por outra tela, por exemplo): entram na lista
function novasLeituras(ls) {
  for (const l of ls) {
    if (D.conhecidas.has(l.id)) continue
    D.conhecidas.add(l.id)
    if ((l.status !== 'pronto' && l.status !== 'lendo') || pecas().some(p => p.leituraId === l.id) || D.pend.some(p => p.leituraId === l.id)) continue
    const n = pendDeLeitura(l), igual = n.matriculas.length ? D.pend.find(p => mesmaMat(p, n)) : null
    if (igual && igual.leituraId) continue
    if (igual) Object.assign(igual, { leituraId: l.id, status: n.status, cns: n.cns || igual.cns, cartorio: n.cartorio || igual.cartorio, areaHa: n.areaHa || igual.areaHa })
    else D.pend.push(n)
    if (n.status === 'pronto') D.pendMudou = true
  }
}
// redesenha a gaveta, mas não com o dedo (ou o mouse) apertado nela: trocar os botões no meio perderia o clique
function renderLivre() { if (D.dedo) D.renderDepois = true; else render() }
// certidões ainda em leitura: confere a cada 6 s enquanto a gaveta está aberta
function vigiar() {
  clearTimeout(D.timer)
  if (!D.pend.some(p => p.status === 'lendo' && p.leituraId)) return
  const seq = D.seq
  D.timer = setTimeout(async () => {
    let mudou = false
    for (const p of D.pend.filter(x => x.status === 'lendo' && x.leituraId)) {
      try {
        const m = await V.api(`/api/geo/matriculas/${encodeURIComponent(p.leituraId)}`)
        if (seq !== D.seq) return
        if (m.status === 'pronto') { encaixarLeitura(m); mudou = true } else if (m.status === 'erro') { aplicarLeitura(p, m); mudou = true }
      } catch { /* tenta de novo na próxima volta */ }
    }
    if (seq !== D.seq) return
    if (mudou) renderLivre()
    vigiar()
  }, 6000)
}
function estadoPend(p) {
  if (p.status === 'lendo') return ['lendo…', 'lendo']
  if (p.status === 'erro') return ['a leitura falhou; envie a certidão de novo', 'erro']
  if (pecaPorId(`mat:${p.id}`)) return ['no mapa', 'ok']
  const ms = p.matriculas.map(soDig).filter(Boolean)
  if (!p.dentroDe && ms.length && pecas().some(q => q.origem === 'sigef' && !ehResto(q) && ms.every(m => (q.matriculas || []).some(x => soDig(x) === m)))) return ['já está numa parcela SIGEF', 'sigef']
  return [p.foi ? 'ficou fora do mapa (veja os avisos)' : 'falta propor a divisão', 'falta']
}
// "Voltar às matrículas do CAR" no laudo pronto: a leitura entra (ou atualiza) na lista
function leituraPronta(carId, m) {
  if (!m || m.status !== 'pronto') return
  if (!D.id || D.carId !== carId) { abrir(carId); return }   // a gaveta fechou ou mudou de CAR: abre o deste (a leitura vem junto)
  const p = encaixarLeitura(m)
  const el = document.getElementById('im-div'); if (el?.hidden && !outraAberta()) { el.hidden = false; D.encoberta = false }
  render(); vigiar()
  document.getElementById('im-div-pend')?.scrollIntoView({ block: 'start' })
  V.toast(`${nomePend(p)} entrou na lista. Toque em Propor divisão para encaixar.`)
}

// ---- ações ----------------------------------------------------------------------------------------------------------
async function propor({ refazer = false } = {}) {
  const lista = D.pend.filter(p => p.status === 'pronto' || p.status === 'manual'), lendo = D.pend.some(p => p.status === 'lendo')
  const r = await pedir(refazer ? 'Calculando a divisão com a base de hoje…' : 'Calculando a proposta de divisão…', 'Em CAR grande pode levar até meio minuto.',
    () => V.api(`/api/geo/divisao/${enc()}/propor`, { method: 'POST', body: { pendentes: lista.map(paraPendente) } }))
  if (!r) return
  for (const p of lista) p.foi = true
  D.corte = null; D.pendMudou = false; D.baseMudou = false
  receber(r, { sujo: true })
  if (lendo) V.toast('As certidões que ainda estão sendo lidas entram quando a leitura terminar.')
}
async function moverCorte(fi, k, a, b) {
  if (a.equals(b)) { desenhar(); return }
  // a peça k fica à esquerda de a→b: alça arrastada para além da outra vira a reta; o sentido antigo fica
  const c = D.dados?.divisao?.fragmentos?.[fi]?.cortes?.[k]
  if (c) { const kx = Math.cos(a.lat * Math.PI / 180); if (((b.lng - a.lng) * (c.b[0] - c.a[0]) * kx * kx + (b.lat - a.lat) * (c.b[1] - c.a[1])) < 0) [a, b] = [b, a] }
  const r = await pedir('Recalculando as áreas…', 'Num CAR grande leva alguns segundos.',
    () => V.api(`/api/geo/divisao/${enc()}/cortes`, { method: 'POST', body: { divisao: paraEnviar(), cortes: [{ fragmento: fi, k, a: [a.lng, a.lat], b: [b.lng, b.lat] }] } }))
  if (r) receber(r, { sujo: true }); else if (D.id) desenhar()   // não deu: a linha volta para onde estava
}
async function ajustar() {
  const c = D.corte; if (!c) return
  const r = await pedir('Calculando o corte pela área…', 'Num CAR grande leva alguns segundos.',
    () => V.api(`/api/geo/divisao/${enc()}/cortes`, { method: 'POST', body: { divisao: paraEnviar(), cortes: [], ajustar: { fragmento: c.f, k: c.k } } }))
  if (r) receber(r, { sujo: true })
}
async function salvar() {
  const r = await pedir('Salvando a divisão…', 'O Geomap confere cada matrícula contra o contorno do CAR.',
    () => V.api(`/api/geo/divisao/${enc()}`, { method: 'PUT', body: { divisao: paraEnviar() } }))
  if (!r) return false
  D.baseMudou = false
  receber(r, { sujo: false })
  V.toast('Divisão salva.')
  return true
}
// salva (se preciso) e abre a página dos memoriais numa aba nova: a aba abre já no clique, para o navegador não bloquear
async function memoriais() {
  const w = window.open('', '_blank')
  if (w) {
    try {
      w.opener = null; w.document.title = 'Memoriais · VAL Geomap'
      const p = w.document.createElement('p'); p.textContent = 'Salvando a divisão e montando os memoriais…'
      p.style.cssText = 'font:15px/1.5 system-ui,sans-serif;margin:28px;color:#10231f'; w.document.body?.append(p)
    } catch { /* aba sem acesso */ }
  }
  if ((D.sujo || !D.dados?.salva) && !await salvar()) { w?.close(); return }
  if (!D.id) { w?.close(); return }
  if (w && !w.closed) w.location.href = urlMemorial('html')
  else V.toast('Libere as janelas do navegador para abrir os memoriais.', true)
}
// o ZIP sai da divisão salva: com mudanças na tela, salva antes de baixar
async function baixarZip(e) {
  if (D.ocupado) { e.preventDefault(); return }
  if (!D.sujo && D.dados?.salva) return
  e.preventDefault()
  if (!await salvar()) return
  const a = document.createElement('a'); a.href = urlMemorial('zip'); a.download = ''
  document.body.append(a); a.click(); a.remove()
}
function lerCertidao() {
  const car = D.dados?.divisao?.car; if (!car?.id || !window.valMatricula) return
  const carId = car.id
  window.valMatricula.abrir({ imovel: { id: car.id, fonte: 'CAR', car: car.car, nome: car.nome, municipio: car.municipio }, divisao: true, aoEnviar: id => leituraEnviada(carId, id), aoTerminar: m => leituraPronta(carId, m) })
}
// parcela SIGEF com várias matrículas no mesmo desenho: as matrículas dela entram na lista para separar (com a certidão
// lida, quando houver) e a proposta divide a parcela entre elas
const podeSeparar = p => p.origem === 'sigef' && !ehResto(p) && !p.separadaDe && (p.matriculas || []).length >= 2
function separar(i) {
  const s = pecas()[i]; if (!s || !podeSeparar(s)) return
  for (const m of s.matriculas) {
    const alvo = { matriculas: [m], cns: s.cns }
    const ja = D.pend.find(p => mesmaMat(p, alvo))
    if (ja) { ja.dentroDe = s.id; ja.foi = false; continue }
    const l = (D.dados.leituras || []).find(x => x.status === 'pronto' && !D.pend.some(p => p.leituraId === x.id) && mesmaMat({ matriculas: listaMat(x.matricula), cns: x.cns }, alvo))
    D.pend.push(l ? { ...pendDeLeitura(l), dentroDe: s.id } : { id: novoId(), matriculas: [m], cns: s.cns || '', cartorio: s.cartorio || '', areaHa: null, areaAlvoHa: null, leituraId: null, dentroDe: s.id, status: 'manual' })
  }
  D.pendMudou = true; render()
  document.getElementById('im-div-pend')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  V.toast('As matrículas da parcela entraram na lista. Confira as áreas e toque em Propor divisão.')
}
function tirar(id) {
  D.pend = D.pend.filter(p => p.id !== id)
  D.pendMudou = true; render(); vigiar()
}
function enviarForm(e) {
  const f = e.target.closest('[data-div-form]'); if (!f) return
  e.preventDefault()
  const numero = String(f.elements.numero.value || '').trim(), cart = String(f.elements.cartorio.value || '').trim(), areaTxt = String(f.elements.area.value || '').trim()
  if (!/\d/.test(numero)) { V.toast('Escreva o número da matrícula.', true); f.elements.numero.focus(); return }
  const area = lerHa(areaTxt)
  if (areaTxt && !area) { V.toast('Escreva a área em hectares, como 12,5.', true); f.elements.area.focus(); return }
  const ehCns = /^[\d.\-\s/;]+$/.test(cart) && soDig(cart).length >= 5
  const novo = { id: novoId(), matriculas: [numero], cns: ehCns ? cart : '', cartorio: ehCns ? '' : cart, areaHa: area, areaAlvoHa: null, leituraId: null, dentroDe: null, status: 'manual' }
  if (D.pend.some(p => mesmaMat(p, novo))) { V.toast(`A ${nomePend(novo).toLowerCase()} já está na lista.`, true); return }
  D.pend.push(novo); D.form = false; D.pendMudou = true
  render()
}
function mudou(e) {
  const r = e.target.closest('[name="div-estilo"]')
  if (r) { D.estilo = r.value === 'tecnico' ? 'tecnico' : 'simples'; const z = document.querySelector('#im-div [data-div-zip]'); if (z) z.href = urlMemorial('zip'); return }
  const a = e.target.closest('[data-div-alvo]'); if (!a) return
  const p = D.pend.find(x => x.id === a.dataset.divAlvo); if (!p) return
  const v = lerHa(a.value)
  if (a.value.trim() && !v) { V.toast('Escreva a área em hectares, como 12,5.', true); a.value = haCampo(p.areaAlvoHa); return }
  if (v === p.areaAlvoHa) return
  p.areaAlvoHa = v; D.pendMudou = true
  // a peça desta matrícula já no mapa passa a usar a área nova em "Ajustar pela área"
  const peca = pecaPorId(`mat:${p.id}`); if (peca) { peca.areaAlvoHa = v; D.sujo = true }
  // sem redesenhar: o change vem do mousedown num botão, e trocar a gaveta ali perderia o clique; muda só o que depende
  marcarMudancas()
}
// Propor e Salvar em destaque, o estado "não salvo" e o texto da linha de corte, nos próprios elementos
function marcarMudancas() {
  const el = document.getElementById('im-div'); if (!el || !D.dados) return
  el.querySelector('[data-div-propor]')?.classList.toggle('primary', D.pendMudou)
  const sv = el.querySelector('[data-div-salvar]')
  if (sv) { sv.classList.toggle('primary', D.sujo || !D.dados.salva); sv.disabled = Boolean(D.ocupado) || (D.dados.salva && !D.sujo) }
  const est = el.querySelector('.im-div-estado'); if (est && D.sujo) { est.textContent = 'Mudanças ainda não salvas.'; est.classList.add('sujo') }
  const info = infoCorte(D.dados.divisao), tit = el.querySelector('[data-div-corte-tit]'), nota = el.querySelector('[data-div-corte-nota]'), aj = el.querySelector('[data-div-ajustar]')
  if (info && tit && nota) { tit.textContent = info.titulo; nota.textContent = info.nota; if (aj) aj.disabled = Boolean(D.ocupado) || !info.alvo }
  medir()
}
function clique(e) {
  const t = e.target, el = document.getElementById('im-div')
  if (t.closest('[data-div-fechar]')) return pedirFechar()
  if (t.closest('[data-div-alternar]')) { if (!celular() || Date.now() - (D.semClique || 0) < 350) return; return altura(D.snap === 'peek' ? 'meio' : 'peek', { enquadrar: true }) }
  if (t.closest('[data-div-zip]')) return baixarZip(e)
  const mo = t.closest('[data-div-motivos]'); if (mo) { const id = mo.dataset.divMotivos; D.abertos.has(id) ? D.abertos.delete(id) : D.abertos.add(id); return render() }
  const ver = t.closest('[data-div-ver]'); if (ver) return verPeca(Number(ver.dataset.divVer))
  if (D.ocupado || !D.dados) return
  if (t.closest('[data-div-propor]')) return propor()
  if (t.closest('[data-div-refazer]')) return propor({ refazer: true })
  if (t.closest('[data-div-salvar]')) return salvar()
  if (t.closest('[data-div-memoriais]')) return memoriais()
  if (t.closest('[data-div-ajustar]')) return ajustar()
  if (t.closest('[data-div-soltar]')) return escolherCorte(null)
  const sep = t.closest('[data-div-separar]'); if (sep) return separar(Number(sep.dataset.divSeparar))
  if (t.closest('[data-div-ler]')) return lerCertidao()
  if (t.closest('[data-div-nova]')) { D.form = true; render(); el.querySelector('[data-div-form] [name="numero"]')?.focus(); return }
  if (t.closest('[data-div-form-x]')) { D.form = false; return render() }
  const tir = t.closest('[data-div-tirar]'); if (tir) return tirar(tir.dataset.divTirar)
}

// ---- gaveta ---------------------------------------------------------------------------------------------------------
const acao = (travado = false) => (D.ocupado || travado ? 'disabled' : '')
// números distintos (o resto de uma parcela separada repete números dela); peça sem número conta uma
// mesma conta da capa dos memoriais (contarMatriculas em server/geo-memorial-car.js): mude as duas juntas
const contarMatriculas = d => { const ns = new Set(); let sem = 0; for (const p of d.pecas) { const ms = (p.matriculas || []).map(soDig).filter(Boolean); if (ms.length) ms.forEach(m => ns.add(m)); else sem++ } return ns.size + sem }
const temCortes = d => (d.fragmentos || []).some(f => f.cortes?.length)
// redesenha a gaveta guardando o que está sendo digitado, o foco e a rolagem
function render() {
  const el = document.getElementById('im-div'); if (!el || !D.id) return
  const ativo = el.contains(document.activeElement) ? document.activeElement : null
  const foco = ativo?.dataset?.divAlvo ? `[data-div-alvo="${CSS.escape(ativo.dataset.divAlvo)}"]` : ativo?.name && ativo.closest('[data-div-form]') ? `[data-div-form] [name="${CSS.escape(ativo.name)}"]` : null
  const form = el.querySelector('[data-div-form]'), valores = form ? Object.fromEntries(new FormData(form)) : null
  const alvos = Object.fromEntries([...el.querySelectorAll('[data-div-alvo]')].map(i => [i.dataset.divAlvo, i.value]))
  const topo = el.scrollTop
  el.innerHTML = htmlTopo() + htmlCorpo()
  const f = el.querySelector('[data-div-form]')
  if (f && valores) for (const [k, v] of Object.entries(valores)) if (f.elements[k]) f.elements[k].value = v
  for (const i of el.querySelectorAll('[data-div-alvo]')) if (i.dataset.divAlvo in alvos) i.value = alvos[i.dataset.divAlvo]
  el.scrollTop = topo
  if (foco) el.querySelector(foco)?.focus({ preventScroll: true })
  medir()
}
function htmlTopo() {
  const d = D.dados?.divisao, car = d?.car
  const titulo = car ? car.nome || `CAR …${String(car.car || '').slice(-8)}` : 'Abrindo o CAR…'
  const sub = car ? [car.municipio, car.car ? `CAR ${car.car}` : ''].filter(Boolean).join(' · ') : ''
  const n = d ? contarMatriculas(d) : null
  return `<header class="im-fm-topo">
      <button type="button" class="im-div-pega" data-div-alternar aria-expanded="${D.snap !== 'peek'}" aria-label="Expandir ou recolher o painel"></button>
      <div><span>Matrículas do CAR</span><h2>${esc(titulo)}</h2>${sub ? `<small class="im-div-sub" title="${esc(sub)}">${esc(sub)}</small>` : ''}</div>
      <button type="button" class="im-fm-x" data-div-fechar title="Fechar (tira as camadas do mapa)" aria-label="Fechar as matrículas do CAR">${ico('fechar') || '×'}</button>
    </header>
    <div class="im-div-cab">
      <button type="button" class="im-div-resumo" data-div-alternar aria-expanded="${D.snap !== 'peek'}">
        <span><b>${car ? ha(car.areaHa, 1) : '…'}</b><small>área do CAR</small></span>
        <span><b>${n === null ? '…' : fmt(n)}</b><small>${n === 1 ? 'matrícula' : 'matrículas'}</small></span>
        <span><b>${d ? ha(d.livre?.areaHa || 0, 1) : '…'}</b><small>sem matrícula</small></span>
        <i aria-hidden="true">Detalhes</i></button>
      ${D.ocupado ? `<p class="im-div-ocupado" role="status"><i class="im-div-giro" aria-hidden="true"></i><span>${esc(D.ocupado)}${D.nota ? `<small>${esc(D.nota)}</small>` : ''}</span></p>` : ''}
      ${D.erro ? `<p class="im-fm-erro im-div-erro" role="alert"><span>${esc(D.erro)}</span></p>` : ''}
      ${d && temCortes(d) ? htmlCorte(d) : ''}
    </div>`
}
// a linha de corte escolhida no mapa: entre quais matrículas fica e quanto a da esquerda deve ter (null: nenhuma escolhida)
function infoCorte(d) {
  const c = D.corte, f = c && d.fragmentos?.[c.f]
  if (!f?.cortes?.[c.k]) return null
  const vaga = j => { const id = f.pecas?.[j]; if (id) { const p = pecaPorId(id); return p ? rotulo(p, pecas().indexOf(p)) : 'matrícula que ficou sem área' } return f.separadaDe ? 'o resto da parcela SIGEF' : 'a parte sem matrícula' }
  const p = pecaPorId(f.pecas?.[c.k]), alvo = p && (p.areaAlvoHa || p.areaCertidaoHa)
  return { titulo: `Corte entre ${vaga(c.k)} e ${vaga(c.k + 1)}`, alvo: Boolean(alvo),
    nota: alvo ? `${vaga(c.k)} deve ter ${ha(alvo)} e tem ${ha(p.areaNoCarHa)}. "Ajustar pela área" mantém o ângulo da linha e corre a linha até a área bater.` : 'Esta matrícula não tem área da certidão nem área neste CAR para ajustar o corte.' }
}
// a linha de corte escolhida e o "Ajustar pela área" dela
function htmlCorte(d) {
  const info = infoCorte(d)
  if (!info) return `<div class="im-div-corte"><span><b>Linhas de corte</b><small>Arraste as alças brancas para mudar a divisa. Toque numa linha para escolher e ajustar pela área.</small></span><button type="button" class="btn small" disabled>Ajustar pela área</button></div>`
  return `<div class="im-div-corte on"><span><b data-div-corte-tit>${esc(info.titulo)}</b><small data-div-corte-nota>${esc(info.nota)}</small></span>
    <button type="button" class="btn small primary" data-div-ajustar ${acao(!info.alvo)}>Ajustar pela área</button>
    <button type="button" class="im-div-corte-x" data-div-soltar aria-label="Soltar a linha escolhida" title="Soltar a linha">${ico('fechar') || '×'}</button></div>`
}
function htmlCorpo() {
  const d = D.dados?.divisao
  if (!d) return D.ocupado ? '<div class="im-fm-sec im-div-sec"><div class="im-fm-esq" aria-hidden="true"><i></i><i></i><i></i></div></div>' : ''
  return htmlBase() + htmlMapa(d) + htmlAvisos(d) + htmlPendentes() + htmlSalvar() +
    '<p class="im-div-rodape">"A conferir": a divisa não vem do SIGEF nem das coordenadas da certidão, ou as coordenadas vieram sem o sistema geodésico; confira no satélite antes de usar. Agricultável e lavoura pelo MapBiomas, na parte dentro deste CAR. O memorial não substitui o levantamento de profissional habilitado (ART/TRT).</p>'
}
function htmlBase() {
  const x = D.dados
  if (D.baseMudou) return `<div class="im-div-aviso"><b>A base mudou desde que a divisão foi salva</b><span>O contorno do CAR ou as parcelas SIGEF mudaram na base nova. Confira as matrículas ou refaça a divisão com a base de hoje; ela só fica salva quando você tocar em Salvar divisão.</span><button type="button" class="btn small" data-div-refazer ${acao()}>Refazer</button></div>`
  const quando = x.salvaEm ? new Date(x.salvaEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''
  return `<p class="im-div-estado${D.sujo ? ' sujo' : ''}">${D.sujo ? 'Mudanças ainda não salvas.' : x.salva ? `Divisão salva em ${esc(quando)}.` : 'Rascunho com as parcelas SIGEF; ainda não foi salvo.'}</p>`
}
function htmlMapa(d) {
  const livre = d.livre?.areaHa || 0, total = d.car?.areaHa || 0
  return `<section class="im-fm-sec im-div-sec"><h3>Matrículas no mapa</h3>
    <ul class="im-div-leg" aria-label="Legenda do mapa"><li><i class="car"></i>Contorno do CAR</li><li><i class="lav"></i>Lavoura</li><li><i class="agr"></i>Agricultável</li><li><i class="livre"></i>Sem matrícula</li><li><i class="conf"></i>A conferir</li></ul>
    ${d.pecas.length ? `<ol class="im-div-pecas">${d.pecas.map(htmlPeca).join('')}</ol>` : '<p class="im-fm-vazio">Nenhuma matrícula no mapa ainda. Leia as certidões ou adicione as matrículas abaixo e toque em Propor divisão.</p>'}
    <div class="im-div-livre"><i aria-hidden="true"></i><span><b>Parte sem matrícula</b><small>${livre >= 0.01 ? `${ha(livre)}${total ? ` · ${fmt(livre / total * 100, 1)}% do CAR` : ''}` : 'Nenhuma: o CAR está todo dividido.'}</small></span></div>
  </section>`
}
function htmlPeca(p, i) {
  const u = p.uso, cert = p.areaCertidaoHa, motivos = (p.motivos || []).filter(Boolean), aberto = D.abertos.has(p.id)
  const dif = cert ? (p.areaMatriculaHa || 0) - cert : 0
  const nums = [
    ['Neste CAR', ha(p.areaNoCarHa)],
    cert ? ['Certidão', `${ha(cert)}<small class="${Math.abs(dif) > 0.05 * cert ? 'longe' : ''}">diferença ${dif >= 0 ? '+' : '−'}${ha(Math.abs(dif))}</small>`] : null,
    ...(u ? [['Agricultável', ha(u.agricultavelHa)], ['Lavoura', ha(u.lavouraHa)], ['Mata', ha(u.mataHa)], ['Água', ha(u.aguaHa)]] : [])
  ].filter(Boolean)
  const separando = podeSeparar(p) && p.matriculas.every(m => D.pend.some(q => q.dentroDe === p.id && mesmaMat(q, { matriculas: [m], cns: p.cns })))
  return `<li class="im-div-peca" data-div-linha="${i}">
    <button type="button" class="im-div-cor${p.conferir ? ' conf' : ''}" style="--c:${corDe(i)}" data-div-ver="${i}" title="Ver no mapa" aria-label="Ver ${esc(rotulo(p, i))} no mapa"></button>
    <div class="im-div-peca-txt">
      <div class="im-div-peca-tit"><b>${esc(rotulo(p, i))}</b>${p.conferir ? `<button type="button" class="im-div-conf" data-div-motivos="${esc(p.id)}" aria-expanded="${aberto}" title="${esc(motivos.join(' '))}">a conferir</button>` : ''}</div>
      <small>${esc(origemTxt(p))} · ${esc(cartorioTxt(p))}${p.nome ? ` · ${esc(p.nome)}` : ''}</small>
      ${p.conferir && motivos.length ? `<ul class="im-div-motivos"${aberto ? '' : ' hidden'}>${motivos.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
      <dl class="im-div-num">${nums.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      ${p.foraDoCarHa >= 0.01 ? `<p class="im-div-fora">${ha(p.foraDoCarHa)} fora deste CAR</p>` : ''}
      ${podeSeparar(p) ? (separando ? '<p class="im-div-nota">As matrículas desta parcela estão na lista para separar: toque em Propor divisão.</p>'
        : `<button type="button" class="btn small" data-div-separar="${i}" ${acao()} title="O SIGEF traz estas matrículas num desenho só: separa uma da outra pelas certidões ou pela área">Separar</button>`) : ''}
    </div></li>`
}
function htmlAvisos(d) {
  const av = d.avisos || [], prop = (d.fragmentos || []).some(f => f.pecas?.length)
  const ordem = prop && d.ordem?.justificativa ? `<p class="im-div-ordem"><b>${d.ordem.fonte === 'ia' ? 'Ordem sugerida pela VAL' : 'Ordem da proposta'}:</b> ${esc(d.ordem.justificativa)}</p>` : ''
  if (!av.length && !ordem) return ''
  return `<section class="im-fm-sec im-div-sec"><h3>Avisos da divisão</h3>${ordem}${av.length ? `<ul class="im-div-avisos">${av.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}</section>`
}
function htmlPendentes() {
  const ia = D.dados.iaDisponivel
  return `<section class="im-fm-sec im-div-sec" id="im-div-pend"><h3>Matrículas a encaixar</h3>
    <p class="im-div-nota">As matrículas que não vêm do SIGEF. Com a certidão lida, a matrícula entra pelas coordenadas quando elas conferem; sem coordenadas, a VAL propõe a divisa pela área e pelas confrontações. Corrija a área neste CAR quando a matrícula continua num CAR vizinho.</p>
    ${D.pend.length ? `<ul class="im-div-pend">${D.pend.map(htmlPend).join('')}</ul>` : '<p class="im-fm-vazio">Nenhuma matrícula na lista.</p>'}
    ${D.form ? htmlForm() : ''}
    <div class="gf-acoes im-div-acoes">
      <button type="button" class="btn small" data-div-ler ${acao(!ia)}>Ler certidão</button>
      ${D.form ? '' : `<button type="button" class="btn small" data-div-nova ${acao()}>Adicionar matrícula sem certidão</button>`}
    </div>
    ${ia ? '' : '<p class="im-div-nota">A leitura de certidão está desligada neste servidor. Dá para adicionar a matrícula sem certidão, com o número e a área.</p>'}
    <div class="gf-acoes im-div-acoes"><button type="button" class="btn${D.pendMudou ? ' primary' : ''}" data-div-propor ${acao()}>Propor divisão</button></div>
  </section>`
}
function htmlPend(p) {
  const [txt, cls] = estadoPend(p), nome = nomePend(p)
  const dono = p.dentroDe ? pecaPorId(p.dentroDe) : null
  const usavel = p.status === 'pronto' || p.status === 'manual'
  return `<li class="im-div-pend-l ${cls}">
    <div class="im-div-pend-txt"><b>${esc(nome)}</b>
      <small>${p.status === 'lendo' ? 'certidão enviada' : `${esc(cartorioTxt(p))} · ${p.leituraId ? 'certidão lida' : 'sem certidão'}`}${p.dentroDe ? ` · separar da parcela SIGEF${dono ? ` ${esc(rotulo(dono, pecas().indexOf(dono)))}` : ''}` : ''}</small>
      <small class="im-div-pend-est">${esc(txt)}</small></div>
    ${usavel ? `<div class="im-div-pend-areas"><span>Certidão <b>${p.areaHa ? ha(p.areaHa) : '—'}</b></span>
      <label>Área neste CAR <span><input type="text" inputmode="decimal" autocomplete="off" data-div-alvo="${esc(p.id)}" value="${esc(haCampo(p.areaAlvoHa))}" placeholder="${esc(p.areaHa ? haCampo(p.areaHa) : 'a dividir')}" ${acao()} aria-label="Área neste CAR da ${esc(nome.toLowerCase())}, em hectares"> ha</span></label></div>` : ''}
    <button type="button" class="im-div-tirar" data-div-tirar="${esc(p.id)}" ${acao()} title="Tirar da lista" aria-label="Tirar a ${esc(nome.toLowerCase())} da lista">${ico('fechar') || '×'}</button>
  </li>`
}
const htmlForm = () => `<form class="im-div-form" data-div-form>
    <b>Matrícula sem certidão</b>
    <label>Número da matrícula<input name="numero" required maxlength="40" autocomplete="off" placeholder="Ex.: 6919"></label>
    <label>Cartório ou CNS<input name="cartorio" maxlength="200" autocomplete="off" placeholder="Opcional"></label>
    <label>Área da matrícula (ha)<input name="area" inputmode="decimal" maxlength="20" autocomplete="off" placeholder="Opcional; sem área, divide o que sobra"></label>
    <div class="gf-acoes"><button type="submit" class="btn small primary" ${acao()}>Pôr na lista</button><button type="button" class="btn small ghost" data-div-form-x>Cancelar</button></div>
  </form>`
function htmlSalvar() {
  const x = D.dados
  return `<section class="im-fm-sec im-div-sec"><h3>Salvar e memoriais</h3>
    <div class="gf-acoes im-div-acoes"><button type="button" class="btn${D.sujo || !x.salva ? ' primary' : ''}" data-div-salvar ${acao(x.salva && !D.sujo)}>Salvar divisão</button></div>
    <fieldset class="im-div-estilo"><legend>Texto do memorial</legend>
      <label><input type="radio" name="div-estilo" value="simples"${D.estilo === 'simples' ? ' checked' : ''}> Simples</label>
      <label><input type="radio" name="div-estilo" value="tecnico"${D.estilo === 'tecnico' ? ' checked' : ''}> Técnico</label></fieldset>
    <div class="gf-acoes im-div-acoes"><button type="button" class="btn" data-div-memoriais ${acao()}>${ico('doc')}<span>Gerar memoriais</span></button>
      <a class="btn ghost" href="${esc(urlMemorial('zip'))}" data-div-zip download>Baixar arquivos (ZIP)</a></div>
    <p class="im-div-nota">Gerar memoriais salva a divisão e abre, numa aba nova, a página para imprimir ou salvar em PDF: capa com o croqui de satélite do CAR e um memorial por matrícula. O ZIP traz o KMZ, os memoriais em texto, o Shapefile e o GeoJSON.</p>
  </section>`
}
// leva a linha da matrícula à vista na gaveta (clique na peça do mapa)
function destacarLinha(i) {
  const el = document.getElementById('im-div'); if (!el || el.hidden) return
  if (celular() && D.snap === 'peek') altura('meio')
  const li = el.querySelector(`[data-div-linha="${i}"]`); if (!li) return
  li.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  li.classList.add('realce'); setTimeout(() => li.classList.remove('realce'), 1600)
}
function verPeca(i) {
  const p = pecas()[i], l = D.pecasL[i]; if (!p || !l) return
  if (celular() && D.snap === 'cheio') altura('meio')
  enquadrar(l.getBounds())
  l.setStyle({ weight: 5 }); setTimeout(() => l.setStyle({ weight: 2.5 }), 1400)
}

// ---- mapa -----------------------------------------------------------------------------------------------------------
function desenhar() {
  const map = V.state.map; if (!map || !D.id) return
  if (!map.getPane('imDivisao')) map.createPane('imDivisao').style.zIndex = 420
  D.rend ||= L.svg({ pane: 'imDivisao', padding: 0.5 })
  if (D.camada) D.camada.clearLayers(); else D.camada = L.layerGroup().addTo(map)
  D.cortesL = []; D.alcas = []; D.pecasL = []
  const op = { pane: 'imDivisao', renderer: D.rend }, cam = D.camada, d = D.dados?.divisao
  if (d) {
    // a parte sem matrícula também segura o mouse: dentro do CAR nada de baixo (o polígono do imóvel) abre dica que fica presa
    if (d.livre?.geom) L.geoJSON(d.livre.geom, { ...op, style: { color: '#e6e6e6', weight: 1, opacity: 0.8, dashArray: '2 4', fillColor: 'url(#im-div-livre)', fillOpacity: 1 } })
      .bindTooltip(`<b>Parte sem matrícula</b><span>${ha(d.livre.areaHa)}</span>`, { sticky: true, className: 'im-tip', direction: 'top', offset: [0, -8] })
      .on('click', e => L.DomEvent.stopPropagation(e)).addTo(cam)
    d.pecas.forEach((p, i) => {
      const cor = corDe(i)
      // a matrícula SIGEF ou da certidão que passa do contorno do CAR: o desenho inteiro em traço fino
      if (p.foraDoCarHa >= 0.01 && p.geomMatricula) L.geoJSON(p.geomMatricula, { ...op, interactive: false, style: { color: cor, weight: 1.5, opacity: 0.9, dashArray: '2 5', fill: false } }).addTo(cam)
      if (!p.geomNoCar) return
      D.pecasL[i] = L.geoJSON(p.geomNoCar, { ...op, style: { color: cor, weight: 2.5, opacity: 1, dashArray: p.conferir ? '8 6' : null, fillColor: cor, fillOpacity: 0.32 } })
        .bindTooltip(`<b>${esc(rotulo(p, i))}</b><span>${esc(origemTxt(p))} · ${ha(p.areaNoCarHa)} neste CAR${p.conferir ? ' · a conferir' : ''}</span>`, { sticky: true, className: 'im-tip', direction: 'top', offset: [0, -8] })
        .on('click', e => { L.DomEvent.stopPropagation(e); destacarLinha(i) })
        .addTo(cam)
    })
    for (const k of ['agricultavelGeom', 'lavouraGeom']) for (const p of d.pecas) {
      if (p[k]) L.geoJSON(p[k], { ...op, interactive: false, style: { stroke: false, fillColor: k === 'lavouraGeom' ? 'url(#im-div-lav)' : 'url(#im-div-agr)', fillOpacity: 1 } }).addTo(cam)
    }
  }
  if (D.carGeo) L.geoJSON(D.carGeo, { ...op, interactive: false, style: { color: COR_CAR, weight: 3, opacity: 1, fill: false } }).addTo(cam)
  if (!d) return
  d.pecas.forEach((p, i) => {
    const pt = pontoInterno(p.geomNoCar); if (!pt) return
    L.marker([pt[1], pt[0]], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'im-div-rot', html: `<span style="--c:${corDe(i)}">${esc(rotulo(p, i))}</span>`, iconSize: null }) }).addTo(cam)
  })
  desenharCortes(d, op)
}
// cortes: linha branca entre duas alças arrastáveis, nas bordas da caixa do pedaço (o corte é a reta inteira por elas)
function desenharCortes(d, op) {
  (d.fragmentos || []).forEach((f, fi) => {
    if (!f.cortes?.length) return
    const cx = caixaDe(f.geom); if (!cx) return
    const m = Math.max(cx[2] - cx[0], cx[3] - cx[1]) * 0.08 || 3e-4, caixa = [cx[0] - m, cx[1] - m, cx[2] + m, cx[3] + m]
    f.cortes.forEach((c, k) => {
      const pts = pontasNaCaixa(c.a, c.b, caixa); if (!pts) return
      const ll = pts.map(([x, y]) => L.latLng(y, x)), on = D.corte?.f === fi && D.corte?.k === k
      const sombra = L.polyline(ll, { ...op, interactive: false, color: '#0b2b27', weight: 6, opacity: 0.45 }).addTo(D.camada)
      const linha = L.polyline(ll, { ...op, interactive: false, color: on ? '#c8f25e' : '#fff', weight: on ? 4 : 3, opacity: 1 }).addTo(D.camada)
      const toque = L.polyline(ll, { ...op, color: '#fff', weight: 18, opacity: 0 }).addTo(D.camada)
      toque.on('click', e => { L.DomEvent.stopPropagation(e); escolherCorte({ f: fi, k }) })
      const alca = p => L.marker(p, { draggable: !D.ocupado, keyboard: false, zIndexOffset: 1000, title: 'Arraste para mudar a divisa', icon: L.divIcon({ className: `im-div-alca${on ? ' on' : ''}`, html: '<span></span>', iconSize: [30, 30], iconAnchor: [15, 15] }) })
      const [ma, mb] = [alca(ll[0]), alca(ll[1])]
      for (const mk of [ma, mb]) {
        mk.on('dragstart', () => { if (D.corte?.f !== fi || D.corte?.k !== k) escolherCorte({ f: fi, k }) })
        mk.on('drag', () => { for (const l of [sombra, linha, toque]) l.setLatLngs([ma.getLatLng(), mb.getLatLng()]) })
        mk.on('dragend', () => moverCorte(fi, k, ma.getLatLng(), mb.getLatLng()))
        mk.on('click', e => { L.DomEvent.stopPropagation(e); escolherCorte({ f: fi, k }) })
        mk.addTo(D.camada)
      }
      D.cortesL.push({ f: fi, k, linha, alcas: [ma, mb] }); D.alcas.push(ma, mb)
    })
  })
}
function escolherCorte(c) {
  D.corte = c
  for (const x of D.cortesL) {
    const on = Boolean(c) && x.f === c.f && x.k === c.k
    x.linha.setStyle({ color: on ? '#c8f25e' : '#fff', weight: on ? 4 : 3 })
    for (const m of x.alcas) m.getElement()?.classList.toggle('on', on)
  }
  if (c && celular() && D.snap === 'cheio') altura('meio')
  render()
}
function travarAlcas(travar) { for (const m of D.alcas) { if (travar) m.dragging?.disable(); else m.dragging?.enable() } }
// O CAR inteiro na parte do mapa que se vê: a gaveta cobre a direita (no celular, a parte de baixo, na altura em que
// ela vai ficar), a busca cobre o alto e o painel, quando aberto, a esquerda. As bordas saem de offset*, que não sofre
// a animação de entrada da gaveta (o mapa ocupa o #view-map inteiro).
function enquadrar(limites) {
  const map = V.state.map, el = document.getElementById('im-div'), vista = document.getElementById('view-map'); if (!map || !D.id || !vista) return
  let b = limites
  if (!b) {
    const gs = D.carGeo ? [D.carGeo] : [D.dados?.divisao?.livre?.geom, ...pecas().map(p => p.geomNoCar)].filter(Boolean)
    if (!gs.length) return
    b = L.geoJSON({ type: 'GeometryCollection', geometries: gs }).getBounds()
  }
  if (!b?.isValid()) return
  const tam = map.getSize(), aberta = Boolean(el) && !el.hidden, busca = vista.querySelector('.im-busca')
  let topo = Math.max(16, busca ? busca.offsetTop + busca.offsetHeight + 12 : 70), esq = 16, dir = 16, baixo = 16
  if (celular()) baixo = (aberta ? alturaPx() : 0) + 16
  else {
    const painel = vista.querySelector('.map-panel'), comPainel = painel && vista.classList.contains('imersivo') && !vista.classList.contains('painel-fechado')
    esq = comPainel ? painel.offsetLeft + painel.offsetWidth + 20 : 30
    dir = aberta && el.offsetParent === vista ? Math.max(30, tam.x - el.offsetLeft + 20) : aberta ? el.offsetWidth + 50 : 30
    baixo = 30
  }
  // janela pequena demais para tudo: a folga não passa do mapa (o Leaflet erraria o zoom)
  if (tam.x - esq - dir < 160) { esq = 16; dir = Math.max(16, Math.min(dir, tam.x - 176)) }
  if (tam.y - topo - baixo < 120) { baixo = Math.max(16, tam.y - topo - 120); if (tam.y - topo - baixo < 120) topo = 16 }
  map.fitBounds(b, { paddingTopLeft: [esq, topo], paddingBottomRight: [dir, baixo], maxZoom: 17 })
}
// enquadra depois que a tela assenta: a gaveta no tamanho dela, o painel que recolhe sozinho em tela média e o Leaflet
// que remede o mapa quando as classes do #view-map mudam
function enquadrarLogo() {
  clearTimeout(D.tEnq)
  const seq = D.seq
  D.tEnq = setTimeout(() => requestAnimationFrame(() => { if (seq === D.seq) enquadrar() }), 150)
}

// ---- geometria só para desenhar (as contas são do servidor) ---------------------------------------------------------
const areaAnel = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s) / 2 }
// ponto dentro da peça para o rótulo: no meio do trecho mais largo da horizontal que passa pelo centroide da maior parte
function pontoInterno(geom) {
  const ps = poligonos(geom); if (!ps.length) return null
  const anel = ps.map(p => p[0]).filter(r => r?.length > 3).sort((a, b) => areaAnel(b) - areaAnel(a))[0]; if (!anel) return null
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
  return melhor ? [(melhor[0] + melhor[1]) / 2, y] : [anel.reduce((s, p) => s + p[0], 0) / anel.length, y]
}
function caixaDe(geom) {
  const c = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of poligonos(geom)) for (const [x, y] of p[0] || []) { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (x > c[2]) c[2] = x; if (y > c[3]) c[3] = y }
  return c[0] <= c[2] ? c : null
}
// a reta por a e b (lng/lat) recortada na caixa; se não cruza a caixa, um trecho da reta perto do centro dela
function pontasNaCaixa(a, b, cx) {
  const dx = b[0] - a[0], dy = b[1] - a[1]; if (!dx && !dy) return null
  let t0 = -Infinity, t1 = Infinity
  for (const [p, q] of [[-dx, a[0] - cx[0]], [dx, cx[2] - a[0]], [-dy, a[1] - cx[1]], [dy, cx[3] - a[1]]]) {
    if (p === 0) { if (q < 0) { t0 = Infinity; break } continue }
    const r = q / p
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r)
  }
  if (t0 < t1 && Number.isFinite(t0) && Number.isFinite(t1)) return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]]
  const L2 = dx * dx + dy * dy, mx = (cx[0] + cx[2]) / 2, my = (cx[1] + cx[3]) / 2, t = ((mx - a[0]) * dx + (my - a[1]) * dy) / L2
  const meio = Math.hypot(cx[2] - cx[0], cx[3] - cx[1]) / 2 / Math.sqrt(L2), px = a[0] + t * dx, py = a[1] + t * dy
  return [[px - meio * dx, py - meio * dy], [px + meio * dx, py + meio * dy]]
}

// ---- celular: alturas da gaveta (como no raio de captação) ----------------------------------------------------------
// 'peek' mostra só o cabeçalho, o resumo e a linha de corte escolhida: o mapa fica livre para arrastar as alças
function medir() {
  const el = document.getElementById('im-div'), fim = el?.querySelector('.im-div-cab'); if (!fim) return
  el.style.setProperty('--div-peek', `${fim.offsetTop + fim.offsetHeight}px`)
}
function alturaPx(snap = D.snap) {
  const el = document.getElementById('im-div'), total = document.getElementById('view-map').clientHeight
  if (snap === 'peek') return Math.min(parseFloat(el?.style.getPropertyValue('--div-peek')) || 172, total * 0.6)
  return Math.round(total * (snap === 'cheio' ? 0.92 : 0.52))
}
function altura(snap, { enquadrar: reenquadrar = false } = {}) {
  const el = document.getElementById('im-div'); if (!el) return
  D.snap = SNAPS.includes(snap) ? snap : 'meio'
  el.dataset.snap = D.snap
  if (D.snap === 'peek') el.scrollTop = 0
  for (const b of el.querySelectorAll('[data-div-alternar]')) b.setAttribute('aria-expanded', String(D.snap !== 'peek'))
  // no celular, a gaveta mudou de altura pela mão da pessoa: o CAR volta inteiro para a parte do mapa que ficou à vista
  if (reenquadrar && celular() && D.snap !== 'cheio') enquadrarLogo()
}
// arrastar o cabeçalho muda a altura; ao soltar, encaixa na mais próxima
function arrastar(el) {
  let a = null
  el.addEventListener('pointerdown', e => {
    if (!celular() || !e.target.closest('.im-fm-topo') || e.target.closest('button:not([data-div-alternar])')) return
    a = { y: e.clientY, h: el.offsetHeight, dy: 0, id: e.pointerId, t: Date.now() }
  })
  el.addEventListener('pointermove', e => {
    if (!a || e.pointerId !== a.id) return
    a.dy = e.clientY - a.y
    if (Math.abs(a.dy) < 6 && !el.classList.contains('arrastando')) return
    if (!el.classList.contains('arrastando')) { el.classList.add('arrastando'); try { el.setPointerCapture(a.id) } catch { /* sem captura */ } }
    el.style.setProperty('--div-arrasto', `${Math.max(alturaPx('peek'), Math.min(alturaPx('cheio'), a.h - a.dy))}px`)
  })
  const soltar = e => {
    if (!a || (e.pointerId !== undefined && e.pointerId !== a.id)) return
    const { dy, h, t } = a; a = null
    if (!el.classList.contains('arrastando')) return   // foi toque, não arrasto: o clique resolve
    el.classList.remove('arrastando'); el.style.removeProperty('--div-arrasto')
    D.semClique = Date.now()
    const alvo = h - dy, rapido = Date.now() - t < 350 && Math.abs(dy) > 40, i = SNAPS.indexOf(D.snap)
    if (rapido) return altura(SNAPS[Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)))], { enquadrar: true })
    altura(SNAPS.reduce((m, s) => (Math.abs(alturaPx(s) - alvo) < Math.abs(alturaPx(m) - alvo) ? s : m), 'peek'), { enquadrar: true })
  }
  el.addEventListener('pointerup', soltar); el.addEventListener('pointercancel', soltar)
}
addEventListener('resize', () => { const el = document.getElementById('im-div'); if (el && !el.hidden) medir() })
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  const el = document.getElementById('im-div')
  // o Leaflet 1.9 não limpa map._popup ao fechar: só conta o cartão que está aberto mesmo
  if (!el || el.hidden || document.querySelector('.modal:not([hidden]), .mt-dialogo') || V?.state?.map?._popup?.isOpen?.()) return
  pedirFechar()
})

window.valDivisao = { abrir, fechar }
