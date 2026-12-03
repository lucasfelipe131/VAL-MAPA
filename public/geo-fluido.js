// VAL Geomap — comportamento fluido (par do fluido.css, carregado por último):
//  · celular: os cartões do mapa (imóvel, produtor da base, ponto vazio) abrem numa gaveta na largura da tela, que
//    desce arrastando; o mapa centra o ponto acima dela
//  · abas do topo: a ativa fica à vista e as bordas mostram que há mais abas para rolar
//  · tabelas: cada célula ganha o rótulo da coluna, para virar cartão no celular
//  · tablet e notebook pequeno: abrir a ficha do município recolhe o painel lateral e devolve ao fechar
//  · ao cruzar o tamanho de celular (girar a tela, redimensionar), o painel e os cartões se ajustam sozinhos
const V = window.valMapa
// gaveta no celular em pé e também deitado (tela baixa, onde o cartão flutuante sai cortado embaixo)
const CELULAR = matchMedia('(max-width: 640px), (max-height: 520px) and (orientation: landscape)'), ESTREITO = matchMedia('(max-width: 900px)'), APERTADO = matchMedia('(min-width: 901px) and (max-width: 1280px)')
const F = { folha: null, pop: null, obs: null, painelAntes: null }
const ehCartao = p => /geo-ficha-pop/.test(p?.options?.className || '')
// mudança de tamanho de tela; Safari 13 e anteriores só têm addListener
const aoMudar = (mq, fn) => (mq.addEventListener ? mq.addEventListener('change', fn) : mq.addListener(fn))

if (V) iniciar()
function iniciar() {
  abas(); tabelas()
  const t = setInterval(() => {
    const map = V.state.map
    if (!map || !document.getElementById('view-map')) return
    clearInterval(t)
    gaveta(map); fichaEPainel()
  }, 300)
}

// --- gaveta dos cartões no celular --------------------------------------------------------------
function gaveta(map) {
  // no celular, o cartão não puxa o mapa para caber (ele abre na gaveta); o resto fica como o Leaflet faz
  const ajustar = L.Popup.prototype._adjustPan
  L.Popup.prototype._adjustPan = function (...a) { if (CELULAR.matches && ehCartao(this)) return; return ajustar.apply(this, a) }
  map.on('popupopen', e => { if (CELULAR.matches && ehCartao(e.popup)) abrirFolha(map, e.popup) })
  map.on('popupclose', e => { if (e.popup === F.pop) fecharFolha() })
  // girou a tela ou mudou o tamanho: o cartão aberto volta para o formato certo
  aoMudar(CELULAR, () => { if (F.pop || map._popup) map.closePopup() })
}
function montarFolha(map) {
  if (F.folha) return F.folha
  const d = document.createElement('section')
  d.className = 'geo-folha'; d.setAttribute('aria-label', 'Detalhes'); d.setAttribute('role', 'dialog')
  d.innerHTML = '<div class="geo-folha-topo" title="Arraste para baixo para fechar"></div><button type="button" class="geo-folha-x" aria-label="Fechar">×</button><div class="geo-folha-corpo"></div>'
  L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d)
  d.querySelector('.geo-folha-x').addEventListener('click', () => map.closePopup())
  // arrastar a alça para baixo fecha
  const topo = d.querySelector('.geo-folha-topo')
  let y0 = null, dy = 0
  topo.addEventListener('pointerdown', e => { y0 = e.clientY; dy = 0; d.classList.add('arrastando'); topo.setPointerCapture(e.pointerId) })
  topo.addEventListener('pointermove', e => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); d.style.transform = `translateY(${dy}px)` })
  const soltar = () => { if (y0 === null) return; y0 = null; d.classList.remove('arrastando'); d.style.transform = ''; if (dy > 70) map.closePopup() }
  topo.addEventListener('pointerup', soltar); topo.addEventListener('pointercancel', soltar)
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && F.pop && !document.querySelector('.im-dialogo,.mt-dialogo')) map.closePopup() })
  map.getContainer().append(d)
  return (F.folha = d)
}
function abrirFolha(map, pop) {
  const d = montarFolha(map), corpo = d.querySelector('.geo-folha-corpo'), el = pop.getElement(), conteudo = el?.querySelector('.leaflet-popup-content')
  if (!conteudo) return
  F.obs?.disconnect()
  F.pop = pop; el.classList.add('em-folha')
  const mover = () => { if (conteudo.childNodes.length) corpo.replaceChildren(...conteudo.childNodes) }
  mover(); corpo.scrollTop = 0
  // se o cartão for redesenhado pelo Leaflet (setContent), o conteúdo novo também vem para a gaveta
  F.obs = new MutationObserver(mover); F.obs.observe(conteudo, { childList: true })
  document.getElementById('view-map')?.classList.add('com-folha')
  requestAnimationFrame(() => {
    d.classList.add('aberta')
    // o ponto do cartão fica no meio da parte do mapa que sobra acima da gaveta
    const ll = pop.getLatLng(); if (!ll) return
    const tam = map.getSize(), p = map.latLngToContainerPoint(ll), livre = tam.y - d.offsetHeight
    const alvo = L.point(tam.x / 2, Math.max(70, livre / 2 + 30))
    if (p.y > livre - 20 || p.y < 60 || p.x < 20 || p.x > tam.x - 20) map.panBy(p.subtract(alvo), { animate: true, duration: 0.35 })
  })
}
function fecharFolha() {
  F.obs?.disconnect(); F.obs = null; F.pop = null
  if (F.folha) { F.folha.classList.remove('aberta'); F.folha.querySelector('.geo-folha-corpo').replaceChildren() }
  document.getElementById('view-map')?.classList.remove('com-folha')
}

// --- abas do topo --------------------------------------------------------------------------------
function abas() {
  const tabs = document.querySelector('.tabs'); if (!tabs) return
  const sombra = () => { const resto = tabs.scrollWidth - tabs.clientWidth; tabs.classList.toggle('rola-esq', tabs.scrollLeft > 4); tabs.classList.toggle('rola-dir', resto > 4 && tabs.scrollLeft < resto - 4) }
  const mostrarAtiva = (suave = true) => tabs.querySelector('button.active')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: suave && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' })
  tabs.addEventListener('scroll', sombra, { passive: true })
  new ResizeObserver(sombra).observe(tabs)
  new MutationObserver(() => mostrarAtiva()).observe(tabs, { subtree: true, attributes: true, attributeFilter: ['class'] })
  mostrarAtiva(false); sombra()
}

// --- tabelas: rótulo da coluna em cada célula --------------------------------------------------------
function tabelas() {
  const rotular = tabela => {
    const cab = [...tabela.querySelectorAll('thead th')].map(th => th.textContent.trim())
    if (!cab.length) return
    const principal = cab.findIndex(t => /^(produtor|nome|município)$/i.test(t))
    for (const tr of tabela.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => {
      if (td.dataset.rotulo === undefined) td.dataset.rotulo = cab[i] || ''
      if (i === principal) td.dataset.principal = ''
      if (!cab[i] && td.querySelector('button,a.btn')) td.dataset.acoes = ''
    })
  }
  const todas = () => document.querySelectorAll('.table-wrap table.table').forEach(rotular)
  todas()
  let quadro = 0
  new MutationObserver(() => { cancelAnimationFrame(quadro); quadro = requestAnimationFrame(todas) }).observe(document.querySelector('main') || document.body, { childList: true, subtree: true })
}

// --- ficha do município × painel lateral em telas médias ------------------------------------------------
function fichaEPainel() {
  const vista = document.getElementById('view-map')
  const aberto = () => !vista.classList.contains('painel-fechado')
  // muda o painel sem gravar a preferência do usuário (é ajuste automático)
  const painel = abrir => window.valImersivo?.painel?.(abrir, { salvar: false })
  // em tela média, ficha e painel juntos deixam o mapa estreito demais: a ficha recolhe o painel e devolve ao fechar
  new MutationObserver(() => {
    const ficha = vista.classList.contains('com-ficha')
    if (ficha && APERTADO.matches && aberto() && F.painelAntes === null) { F.painelAntes = true; painel(false) }
    else if (!ficha && F.painelAntes) { F.painelAntes = null; if (!aberto()) painel(true) }
    else if (!ficha) F.painelAntes = null
  }).observe(vista, { attributes: true, attributeFilter: ['class'] })
  // ao virar celular, o painel (que cobre o mapa) recolhe; ao voltar para tela larga, reabre se estava aberto ou se
  // a preferência guardada é aberto (o padrão em tela larga)
  const preferencia = () => { try { return localStorage.getItem('val-geomap-painel') } catch { return null } }
  let antes = aberto()
  aoMudar(ESTREITO, e => {
    if (e.matches) { antes = aberto(); if (antes) painel(false) }
    else if (!aberto() && (antes || preferencia() !== '0')) painel(true)
  })
}
