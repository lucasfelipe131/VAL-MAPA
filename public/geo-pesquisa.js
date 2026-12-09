// VAL Geomap — pesquisa: produtores da base e pesquisa com IA. Carregado depois de geo-imersivo.js.
//  · Produtores da base (tecla R): pessoas e empresas dos cadastros públicos (nome da parcela SIGEF, armazém de
//    pessoa física da CONAB, CNPJ do agro) já com pin, por município; os filtros só escolhem o que aparece.
//    "Cadastrar no VAL" leva o nome e as áreas para o cadastro do produtor (nada entra sozinho na carteira).
//  · Pesquisa com IA (tecla Q, ou a busca com uma pergunta): pergunta em português, a IA consulta a base e
//    responde com os itens marcados no mapa.
const V = window.valMapa
const P = { ativo: false, camada: null, rend: null, itens: [], total: 0, comPin: 0, seq: 0, timer: null, filtros: { municipio: '', areaMin: 0, tipo: '', fonte: '', naoClientes: false, semCritico: false }, aberto: true, lista: false,
  ia: { status: null, conversa: [], ocupado: false, camada: null } }
const esc = s => (V ? V.esc(s) : String(s ?? ''))
const fmt = (v, d = 0) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d }))
const guardar = (k, v) => { try { localStorage.setItem(k, v) } catch { /* sem armazenamento */ } }
const ler = k => { try { return localStorage.getItem(k) } catch { return null } }
const real = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3, 0)} mil` : `R$ ${fmt(v)}`)
const tCurto = t => (t >= 1e6 ? `${fmt(t / 1e6, 1)} mi t` : t >= 1e3 ? `${fmt(t / 1e3, t >= 1e4 ? 0 : 1)} mil t` : `${fmt(t)} t`)
const potC = t => (window.valUnidade ? window.valUnidade.curto(t) : tCurto(t))
const COR = { pessoa: '#0f766e', empresa: '#b45309', cliente: '#4d7c0f', risco: '#d92d20', ia: '#c8f25e' }
const ROT_FONTE = { sigef: 'área no SIGEF', conab: 'armazém próprio (CONAB)', cnpj: 'CNPJ do agro', outorga: 'outorga de água (ANA)' }
const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
const ico = n => window.valImersivo?.ICO?.[n] || ''

if (V) iniciar()

function iniciar() {
  const t = setInterval(() => {
    if (!V.state.map || !window.valImersivo || !window.valGeo || !document.querySelector('.im-busca')) return
    clearInterval(t)
    try { Object.assign(P.filtros, JSON.parse(ler('val-geomap-pb-filtros') || '{}')) } catch { /* filtros padrão */ }
    const salvo = ler('val-geomap-pb-aberto'); P.aberto = salvo === null ? innerWidth > 900 : salvo !== '0'   // no celular começa recolhido
    V.state.map.on('moveend', () => { if (P.ativo && !P.filtros.municipio) { clearTimeout(P.timer); P.timer = setTimeout(carregar, 300) } })
    montarBotaoIA()
    if (ler('val-geomap-pb') === '1') camada(true, { salvar: false })
    for (const nome of Object.keys(EXTRA)) if (ler(`val-geomap-${nome}`) === '1') camadaExtra(nome, true, { salvar: false })
    V.state.map.on('moveend', () => { for (const nome of Object.keys(EXTRA)) if (EXTRA[nome].on) { clearTimeout(EXTRA[nome].timer); EXTRA[nome].timer = setTimeout(() => carregarExtra(nome), 300) } })
    addEventListener('geo:unidade', () => { if (P.ativo) { desenharPins(); estado() } })
  }, 300)
}

// ---------------------------------------------------------------------------------------------
// Produtores da base: camada de pins com filtros
// ---------------------------------------------------------------------------------------------
function camada(on, { salvar = true } = {}) {
  const map = V.state.map
  P.ativo = on
  if (salvar) guardar('val-geomap-pb', on ? '1' : '0')
  if (!map.getPane('imProspectos')) { map.createPane('imProspectos'); map.getPane('imProspectos').style.zIndex = 397 }
  P.rend ||= L.svg({ pane: 'imProspectos', padding: 0.3 })
  P.camada ||= L.layerGroup()
  if (on) { P.camada.addTo(map); cartaoFiltros(); carregar() } else { map.removeLayer(P.camada); document.getElementById('im-pb')?.remove() }
  window.valImersivo.desenharCamadas()
}
function mostrarMunicipio(code) {
  P.filtros.municipio = code; guardarFiltros()
  if (!P.ativo) camada(true); else { cartaoFiltros(); carregar() }
  window.valImersivo.voarMunicipio(code)
}
const guardarFiltros = () => guardar('val-geomap-pb-filtros', JSON.stringify(P.filtros))
function consulta(extra = {}) {
  const f = { ...P.filtros, ...extra }, sp = new URLSearchParams()
  if (f.municipio) sp.set('municipio', f.municipio)
  else { const b = V.state.map.getBounds(); sp.set('bbox', [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(v => v.toFixed(4)).join(',')) }
  if (f.areaMin) sp.set('areaMin', f.areaMin)
  if (f.tipo) sp.set('tipo', f.tipo)
  if (f.fonte) sp.set('fonte', f.fonte)
  if (f.naoClientes) sp.set('naoClientes', '1')
  if (f.semCritico) sp.set('semCritico', '1')
  sp.set('limite', '3000')
  return sp.toString()
}
async function carregar() {
  if (!P.ativo) return
  const map = V.state.map, seq = ++P.seq
  if (!P.filtros.municipio && map.getZoom() < 9) { P.camada.clearLayers(); P.itens = []; P.total = 0; return estado('Escolha um município ou aproxime o mapa (zoom 9 ou mais) para ver os produtores.') }
  estado('Carregando…')
  try {
    const r = await V.api(`/api/geo/produtores-base?${consulta()}`)
    if (seq !== P.seq) return
    P.itens = r.itens; P.total = r.total; P.comPin = r.comPin; P.clientes = r.clientes
    desenharPins()
    estado()
  } catch (e) { if (seq === P.seq) estado(e.message, true) }
}
function raio(p) { const v = p.potencialT || p.areaHa * 2 || p.armazemT / 2 || 0; return Math.max(4, Math.min(14, 3.5 + Math.sqrt(v) / 7)) }
function desenharPins() {
  P.camada.clearLayers()
  for (const p of P.itens) {
    if (!p.ponto) continue
    const cor = p.cliente ? COR.cliente : COR[p.tipo] || COR.pessoa
    L.circleMarker([p.ponto[1], p.ponto[0]], { pane: 'imProspectos', renderer: P.rend, radius: raio(p), color: p.risco === 'critico' ? COR.risco : '#fff', weight: p.risco === 'critico' ? 2.4 : 1.3, fillColor: cor, fillOpacity: 0.9 })
      .bindTooltip(`<b>${esc(p.nome)}</b><span>${p.tipo === 'empresa' ? 'Empresa' : 'Pessoa'} · ${esc(p.municipio)}${p.cliente ? ' · cliente VAL' : ''}</span><span class="im-tip-v">${p.areaHa ? `${fmt(p.areaHa)} ha` : ''}${p.potencialT ? ` · ~${potC(p.potencialT)}` : ''}${p.armazemT ? ` · armazém ${tCurto(p.armazemT)}` : ''}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -6] })
      .on('click', e => { L.DomEvent.stopPropagation(e); abrirProspecto(p.id, p) })
      .addTo(P.camada)
  }
  // quem só tem CNPJ não tem o ponto da lavoura: um pin de grupo no município, com a quantidade, abre a lista
  const sem = P.itens.filter(p => !p.ponto), ll = sem.length && P.filtros.municipio ? window.valImersivo.pontoMunicipio?.(P.filtros.municipio) : null
  if (ll) {
    L.marker(ll, { pane: 'imProspectos', keyboard: true, title: `${sem.length} produtores só com CNPJ`, icon: L.divIcon({ className: 'im-pb-grupo-wrap', html: `<span class="im-pb-grupo">${fmt(sem.length)}</span>`, iconSize: [36, 36], iconAnchor: [18, 18] }) })
      .bindTooltip(`<b>${fmt(sem.length)} produtor${sem.length === 1 ? '' : 'es'} só com CNPJ</b><span>O CNPJ não traz o ponto da lavoura: o pin fica no município.</span><span class="im-tip-v">Clique para ver a lista</span>`, { className: 'im-tip', direction: 'top', offset: [0, -16] })
      .on('click', e => { L.DomEvent.stopPropagation(e); P.lista = true; P.aberto = true; cartaoFiltros() })
      .addTo(P.camada)
  }
}
function cartaoFiltros() {
  let el = document.getElementById('im-pb')
  if (!el) {
    el = document.createElement('div'); el.id = 'im-pb'; el.className = 'im-pb'
    document.getElementById('view-map').append(el)
    L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el)
    el.addEventListener('change', e => {
      const c = e.target.closest('[data-pb]'); if (!c) return
      const k = c.dataset.pb
      P.filtros[k] = c.type === 'checkbox' ? c.checked : k === 'areaMin' ? Number(c.value) : c.value
      guardarFiltros(); carregar()
      if (k === 'municipio' && c.value) window.valImersivo.voarMunicipio(c.value)
    })
    el.addEventListener('click', e => {
      if (e.target.closest('[data-pb-fechar]')) return camada(false)
      if (e.target.closest('[data-pb-min]')) { P.aberto = !P.aberto; guardar('val-geomap-pb-aberto', P.aberto ? '1' : '0'); return cartaoFiltros() }
      if (e.target.closest('[data-pb-lista]')) { P.lista = !P.lista; return estado() }
      const it = e.target.closest('[data-pb-item]')
      if (it) { const p = P.itens.find(x => x.id === it.dataset.pbItem); if (p) abrirProspecto(p.id, p, { voar: true }) }
    })
  }
  const f = P.filtros, muns = window.valImersivo.municipios().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  const op = (v, rot, atual) => `<option value="${esc(v)}" ${String(atual) === String(v) ? 'selected' : ''}>${esc(rot)}</option>`
  el.classList.toggle('min', !P.aberto)
  el.innerHTML = `
    <div class="im-pb-topo">
      <button type="button" class="im-pb-tit" data-pb-min aria-expanded="${P.aberto}" title="${P.aberto ? 'Recolher os filtros' : 'Mostrar os filtros'}"><span class="im-pb-ponto" aria-hidden="true"></span><b>Produtores da base</b><span id="im-pb-cont"></span></button>
      <button type="button" class="im-pb-x" data-pb-fechar title="Desligar a camada (R)" aria-label="Desligar a camada de produtores da base">${ico('fechar')}</button>
    </div>
    <div class="im-pb-corpo" ${P.aberto ? '' : 'hidden'}>
      <div class="im-pb-filtros">
        <label class="im-pb-campo largo"><span>Município</span><select data-pb="municipio">${op('', 'Área visível do mapa', f.municipio)}${muns.map(m => op(m.code, m.name, f.municipio)).join('')}</select></label>
        <label class="im-pb-campo"><span>Área</span><select data-pb="areaMin">${[[0, 'Qualquer área'], [20, '20 ha ou mais'], [50, '50 ha ou mais'], [100, '100 ha ou mais'], [300, '300 ha ou mais'], [1000, '1.000 ha ou mais']].map(([v, r]) => op(v, r, f.areaMin)).join('')}</select></label>
        <label class="im-pb-campo"><span>Quem</span><select data-pb="tipo">${op('', 'Pessoas e empresas', f.tipo)}${op('pessoa', 'Só pessoas', f.tipo)}${op('empresa', 'Só empresas', f.tipo)}</select></label>
        <label class="im-pb-campo largo"><span>Fonte do nome</span><select data-pb="fonte">${op('', 'Qualquer fonte', f.fonte)}${op('sigef', 'Com área no SIGEF', f.fonte)}${op('conab', 'Com armazém próprio (CONAB)', f.fonte)}${op('cnpj', 'Com CNPJ do agro', f.fonte)}${op('outorga', 'Com outorga de água (ANA)', f.fonte)}</select></label>
        <label class="im-pb-chk"><input type="checkbox" data-pb="naoClientes" ${f.naoClientes ? 'checked' : ''}><span>Só quem ainda não é cliente</span></label>
        <label class="im-pb-chk"><input type="checkbox" data-pb="semCritico" ${f.semCritico ? 'checked' : ''}><span>Sem risco socioambiental crítico</span></label>
      </div>
      <div class="im-pb-rodape"><span class="im-pb-leg"><i style="background:${COR.pessoa}"></i>pessoa <i style="background:${COR.empresa}"></i>empresa <i style="background:${COR.cliente}"></i>cliente VAL <i class="anel"></i>risco crítico</span><button type="button" class="btn small ghost" data-pb-lista>${P.lista ? 'Esconder lista' : 'Lista'}</button></div>
      <div class="im-pb-msg" id="im-pb-msg" role="status" aria-live="polite"></div>
      <ol class="im-pb-lista" id="im-pb-lista" hidden></ol>
    </div>`
  estado()
}
function estado(msg, erro = false) {
  const cont = document.getElementById('im-pb-cont'), box = document.getElementById('im-pb-msg'), lista = document.getElementById('im-pb-lista')
  if (!cont) return
  const semPin = P.total ? P.itens.filter(p => !p.ponto).length : 0
  cont.textContent = msg ? '' : P.total ? `${fmt(P.total)}${P.total > P.itens.length ? ` (${fmt(P.itens.length)} maiores)` : ''}` : '0'
  if (box) {
    box.className = `im-pb-msg ${erro ? 'erro' : ''}`
    box.innerHTML = msg ? esc(msg) : P.total ? `${fmt(P.comPin)} com pin${semPin ? ` · ${fmt(semPin)} só com CNPJ, sem local exato (na lista)` : ''}${P.clientes ? ` · ${fmt(P.clientes)} já são clientes` : ''}` : 'Nenhum produtor com esses filtros aqui.'
  }
  if (lista) {
    lista.hidden = !P.lista || !P.itens.length
    if (!lista.hidden) lista.innerHTML = P.itens.slice(0, 150).map(p => `<li><button type="button" data-pb-item="${esc(p.id)}"><b>${esc(p.nome)}</b><small>${esc(p.municipio)} · ${p.areaHa ? `${fmt(p.areaHa)} ha` : p.tipo === 'empresa' ? 'empresa' : 'pessoa'}${p.potencialT ? ` · ~${potC(p.potencialT)}` : ''}${p.cliente ? ' · cliente' : ''}${p.ponto ? '' : ' · sem pin'}</small></button></li>`).join('')
  }
  const btn = document.querySelector('[data-pb-lista]'); if (btn) btn.textContent = P.lista ? 'Esconder lista' : 'Lista'
}

// o popup não fica embaixo do cartão de filtros nem da gaveta da direita
function folgaPopup() {
  const vista = document.getElementById('view-map'), pb = document.getElementById('im-pb')
  const topo = pb ? pb.getBoundingClientRect().bottom - vista.getBoundingClientRect().top + 12 : 80
  const direita = vista.classList.contains('com-ficha') && innerWidth > 900 ? 470 : 30
  return { autoPanPaddingTopLeft: L.point(20, Math.max(80, topo)), autoPanPaddingBottomRight: L.point(direita, 30) }
}
// cartão do produtor da base: popup no pin (ou caixa no meio da tela, quando não tem local exato)
async function abrirProspecto(id, resumo = null, { voar = false } = {}) {
  const map = V.state.map
  let p = resumo
  const el = document.createElement('div'); el.className = 'geo-ficha im-pb-card'
  const desenhar = (d, carregando) => { el.innerHTML = htmlProspecto(d, carregando) }
  if (p) desenhar(p, true)
  else el.innerHTML = '<p class="im-fm-carregando">Carregando…</p>'
  const mostrar = () => {
    if (p?.ponto) {
      const ll = L.latLng(p.ponto[1], p.ponto[0])
      if (voar) { map.once('moveend', () => L.popup({ className: 'geo-ficha-pop', maxWidth: 360, minWidth: 300, ...folgaPopup() }).setLatLng(ll).setContent(el).openOn(map)); map.flyTo(ll, Math.max(map.getZoom(), 13), { duration: 0.9 }) }
      else L.popup({ className: 'geo-ficha-pop', maxWidth: 360, minWidth: 300, ...folgaPopup() }).setLatLng(ll).setContent(el).openOn(map)
    } else dialogo(el)
  }
  if (p) mostrar()
  try {
    const d = await V.api(`/api/geo/produtores-base/${encodeURIComponent(id)}`)
    const primeiro = !p; p = d; desenhar(d, false)
    if (primeiro) mostrar()
    el.onclick = e => acaoProspecto(e, d)
  } catch (e) { el.innerHTML = `<p class="im-fm-erro"><span>${esc(e.message)}</span></p>`; if (!p) dialogo(el) }
}
function htmlProspecto(p, carregando) {
  const fontes = Object.entries(p.fontes || {}).filter(([, n]) => n > 0)
  const emp = p.empresasDetalhe?.length ? p.empresasDetalhe : p.empresas || []
  return `
    <div class="gf-topo"><span class="gf-fonte ${p.tipo === 'empresa' ? 'sigef' : 'car'}">${p.tipo === 'empresa' ? 'Empresa' : 'Pessoa'}</span><span class="gf-mun">${esc(p.municipio)}</span>${p.risco === 'critico' ? '<span class="badge risco-critico">risco</span>' : ''}</div>
    <b class="gf-nome">${esc(p.nome)}</b>
    <span class="gf-sub">Produtor da base · ${fontes.map(([k, n]) => `${n > 1 && k === 'sigef' ? `${fmt(n)} parcelas no SIGEF` : ROT_FONTE[k]}`).join(' · ')}</span>
    <div class="gf-kpis">
      <div><span>Área ligada</span><b>${p.areaHa ? `${fmt(p.areaHa)} ha` : '—'}</b></div>
      <div><span>Lavoura est.</span><b>${p.lavouraHa ? `${fmt(p.lavouraHa)} ha` : '—'}</b></div>
      <div><span>${p.armazemT && !p.potencialT ? 'Armazém' : 'Potencial'}</span><b>${p.potencialT ? `~${potC(p.potencialT)}` : p.armazemT ? tCurto(p.armazemT) : '—'}</b></div>
    </div>
    <ul class="gf-linhas">
      ${p.cliente ? `<li class="gf-vinc">Já é cliente do VAL: <a href="#" data-detail="${esc(p.cliente.id)}">${esc(p.cliente.nome)}</a> <small>(${esc(p.cliente.por)})</small></li>` : ''}
      ${p.armazemT ? `<li>Armazém próprio na CONAB: <b>${tCurto(p.armazemT)}</b> de capacidade</li>` : ''}
      ${p.credito ? `<li>Crédito rural (Banco Central): ${p.credito.ativas ? `<b>${fmt(p.credito.ativas)} em aberto</b>, ${real(p.credito.valorAtivo)}${p.credito.vencimentoFinal ? ` até ${dataBr(p.credito.vencimentoFinal)}` : ''}` : 'nada em aberto'} <small>${esc(p.credito.bancos.slice(0, 3).join(', '))}</small></li>` : ''}
      ${p.outorgas?.length ? `<li>Outorga de água (ANA): ${p.outorgas.slice(0, 2).map(o => esc(String(o[2] || 'uso').split('/')[0])).join(', ')}${p.outorgas.length > 2 ? ` e mais ${p.outorgas.length - 2}` : ''}</li>` : ''}
      ${emp.slice(0, 3).map(e => `<li><a href="#" data-pb-emp="${esc(e.id)}"><b>${esc(e.razaoSocial)}</b></a> <small>CNPJ ${esc(e.cnpj)}${e.atividade ? ` · ${esc(e.atividade.replace(/^\d+\s*/, ''))}` : e.grupo ? ` · ${esc(e.grupo)}` : ''}${e.capitalSocial ? ` · capital ${real(e.capitalSocial)}` : ''}${e.socio ? ` · sócio ${esc(e.socio)}` : ''}</small></li>`).join('')}
      ${p.imoveis?.length ? `<li>${p.imoveis.slice(0, 3).map(i => `<a href="#" data-pb-imovel="${esc(i.id)}">${esc(i.nome || i.fonte)}</a> (${fmt(i.areaHa)} ha)`).join(', ')}${p.imoveis.length > 3 ? ` e mais ${p.imoveis.length - 3}` : ''}</li>` : ''}
    </ul>
    <p class="gf-mais-aviso">Nome tirado de cadastro público: é pista, não prova de quem é o dono. Confirme pela matrícula ou com o produtor.</p>
    <div class="gf-acoes">
      ${p.cliente ? `<button type="button" class="btn small primary" data-detail="${esc(p.cliente.id)}">Abrir cliente</button>` : `<button type="button" class="btn small primary" data-pb-cadastrar ${carregando ? 'disabled' : ''}>Cadastrar no VAL</button>`}
      ${p.areas ? `<button type="button" class="btn small" data-pb-areas ${carregando ? 'disabled' : ''}>Ver as áreas</button>` : ''}
      <button type="button" class="btn small ghost" data-pb-mun="${esc(p.codigoIbge)}">Município</button>
    </div>
    <div class="gf-acoes gf-ficha" title="Tudo do produtor: áreas, matrículas, coordenadas, potencial, crédito rural, EUDR, empresas e o que fica perto">
      <span>Ficha do produtor:</span>
      <a class="btn small ghost" href="/api/geo/val/arquivo?formato=pdf&amp;tipo=ficha&amp;p=${encodeURIComponent(p.id)}" target="_blank" rel="noopener">PDF</a>
      <a class="btn small ghost" href="/api/geo/val/arquivo?formato=xlsx&amp;tipo=ficha&amp;p=${encodeURIComponent(p.id)}" download>Excel</a>
    </div>`
}
function acaoProspecto(e, p) {
  const map = V.state.map
  const det = e.target.closest('[data-detail]'); if (det) { e.preventDefault(); map.closePopup(); fecharDialogo(); return V.showDetail(det.dataset.detail) }
  const emp = e.target.closest('[data-pb-emp]'); if (emp) { e.preventDefault(); return abrirEmpresa(emp.dataset.pbEmp) }
  const im = e.target.closest('[data-pb-imovel]'); if (im) { e.preventDefault(); const i = p.imoveis.find(x => x.id === im.dataset.pbImovel); fecharDialogo(); return i && window.valGeo.mostrarImovel(i) }
  if (e.target.closest('[data-pb-mun]')) { map.closePopup(); fecharDialogo(); return window.valImersivo.voarMunicipio(p.codigoIbge, { ficha: true }) }
  if (e.target.closest('[data-pb-areas]')) {
    if (!p.imoveis?.length) return
    const ids = p.imoveis.map(i => i.id)
    const b = p.imoveis.reduce((x, i) => [[Math.min(x[0][0], i.bbox[1]), Math.min(x[0][1], i.bbox[0])], [Math.max(x[1][0], i.bbox[3]), Math.max(x[1][1], i.bbox[2])]], [[90, 180], [-90, -180]])
    map.closePopup(); fecharDialogo()
    map.once('moveend', () => window.valGeo.destacar(ids))
    map.flyToBounds(b, { padding: [70, 70], maxZoom: 15, duration: 1 })
    return
  }
  if (e.target.closest('[data-pb-cadastrar]')) {
    map.closePopup(); fecharDialogo()
    if (p.imoveis?.length) return window.valGeo.novoProdutorComAreas(p.imoveis, p.nome)
    const ponto = p.ponto || (p.armazens?.[0] ? [p.armazens[0][1], p.armazens[0][0]] : null)
    return V.openProducerForm({ name: p.nome, uf: 'RS', municipality: p.municipio, ibgeCode: p.codigoIbge, lat: ponto ? ponto[1] : '', lng: ponto ? ponto[0] : '', locationPrecision: ponto ? 'exact' : 'municipality', relationship: 'prospect' })
  }
}

// cartão de empresa (CNPJ do agro)
async function abrirEmpresa(cnpj) {
  const el = document.createElement('div'); el.className = 'geo-ficha im-emp-card'; el.innerHTML = '<p class="im-fm-carregando">Carregando…</p>'
  dialogo(el)
  try {
    const e = await V.api(`/api/geo/empresas/${encodeURIComponent(cnpj)}`)
    el.innerHTML = `
      <div class="gf-topo"><span class="gf-fonte sigef">${e.cooperativa ? 'Cooperativa' : 'Empresa'}</span><span class="gf-mun">${esc(e.municipio)}</span></div>
      <b class="gf-nome">${esc(e.razaoSocial)}</b>
      <span class="gf-sub">${e.nomeFantasia ? `${esc(e.nomeFantasia)} · ` : ''}CNPJ ${esc(e.cnpj)} · ${e.matriz ? 'matriz' : 'filial'}${e.inicio ? ` · desde ${esc(e.inicio.slice(0, 4))}` : ''}</span>
      <ul class="gf-linhas">
        <li>${esc(e.atividade)}</li>
        ${e.atividadesAgro.length ? `<li><small>Também: ${e.atividadesAgro.slice(0, 4).map(esc).join('; ')}</small></li>` : ''}
        <li>${e.capitalSocial ? `Capital social <b>${real(e.capitalSocial)}</b> · ` : ''}${esc(e.porte)}${e.natureza ? ` · ${esc(e.natureza)}` : ''}</li>
        ${e.local ? `<li><small>${esc([e.local.lg, e.local.b, e.local.cep ? `CEP ${e.local.cep}` : ''].filter(Boolean).join(' · '))}</small></li>` : ''}
      </ul>
      ${e.socios?.length ? `<div class="gf-nomes"><span class="gf-mais-tit">Quadro de sócios (${fmt(e.totalSocios)})</span><ul>${e.socios.slice(0, 10).map(s => `<li><b>${esc(s.nome)}</b><small>${esc(s.qualificacao)}${s.desde ? ` · desde ${esc(s.desde)}` : ''}</small></li>`).join('')}</ul></div>` : ''}
      <p class="gf-mais-aviso">Receita Federal, dados abertos do CNPJ. Telefone, e-mail e CPF não são guardados.</p>
      <div class="gf-acoes"><button type="button" class="btn small" data-emp-nome>Procurar áreas com esse nome</button><button type="button" class="btn small ghost" data-fechar>Fechar</button></div>`
    el.onclick = ev => {
      if (ev.target.closest('[data-emp-nome]')) { fecharDialogo(); const nome = e.socios?.find(s => s.tipo === 'pessoa')?.nome || e.razaoSocial; window.valGeo.buscarNoPainel('nome', nome, e.municipio) }
    }
  } catch (err) { el.innerHTML = `<p class="im-fm-erro"><span>${esc(err.message)}</span></p>` }
}
function dialogo(conteudo) {
  fecharDialogo()
  const d = document.createElement('div'); d.className = 'im-ajuda im-dialogo'
  const card = document.createElement('div'); card.className = 'im-ajuda-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true')
  card.innerHTML = `<button type="button" class="im-ajuda-x" data-fechar aria-label="Fechar">${ico('fechar')}</button>`
  card.append(conteudo); d.append(card)
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-fechar]')) fecharDialogo() })
  P.teclaDialogo = e => { if (e.key === 'Escape') { e.stopPropagation(); fecharDialogo() } }
  document.addEventListener('keydown', P.teclaDialogo, true)
  document.body.append(d)
}
function fecharDialogo() { document.querySelector('.im-dialogo')?.remove(); if (P.teclaDialogo) document.removeEventListener('keydown', P.teclaDialogo, true); P.teclaDialogo = null }

// ---------------------------------------------------------------------------------------------
// Pesquisa com IA
// ---------------------------------------------------------------------------------------------
const EXEMPLOS = [
  'Mapeie os produtores num raio de 30 km da Cotrijal em Não-Me-Toque',
  'Os 10 maiores produtores de Santo Ângelo que ainda não são clientes',
  'Radar de oportunidades em São Luiz Gonzaga',
  'Quem tem custeio de soja vencendo até junho em Ijuí?',
  'Carteira em risco',
  'Imóveis com mais de 500 ha e embargo ativo no RS'
]
// agentes (a lista vem do servidor em /api/geo/ia; esta é a reserva enquanto carrega)
const AGENTES_PADRAO = [
  { id: 'visita', nome: 'Agente de Visita', papel: 'Prepara a visita a um produtor', icone: 'pessoa', modelo: 'Prepare a visita ao produtor ', exemplo: 'Prepare a visita ao Costa Beber em Santo Ângelo' },
  { id: 'semana', nome: 'Agente Comercial', papel: 'Monta a semana de campo', icone: 'rota', modelo: 'Monte minha semana de visitas em ', exemplo: 'Monte minha semana de visitas em São Luiz Gonzaga' },
  { id: 'credito', nome: 'Agente de Crédito', papel: 'Parecer para prazo ou barter', icone: 'moeda', modelo: 'Posso vender a prazo para o ', exemplo: 'Posso fazer barter com o Costa Beber?' },
  { id: 'socioambiental', nome: 'Agente Socioambiental', papel: 'EUDR, embargos e pendências', icone: 'folha', modelo: 'Pendências socioambientais da carteira', exemplo: 'Checagem EUDR da carteira' },
  { id: 'mercado', nome: 'Agente de Mercado', papel: 'Diagnóstico e estratégia de uma região', icone: 'grafico', modelo: 'Estratégia para ganhar mercado em ', exemplo: 'Estratégia para ganhar mercado em Ijuí' },
  { id: 'consultor', nome: 'Agente Consultor', papel: 'Explica conceitos e o Geomap', icone: 'livro', modelo: 'O que é ', exemplo: 'Qual a diferença entre CPR física e financeira?' }
]
// ícones de traço simples dos agentes (currentColor; o resto do Geomap usa o mesmo estilo)
const ICO_AGENTE = {
  pessoa: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 3.8-5.5 7-5.5s5.8 1.9 7 5.5"/>',
  rota: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6"/>',
  moeda: '<circle cx="12" cy="12" r="8"/><path d="M14.5 9.2c-.6-.8-1.5-1.2-2.5-1.2-1.5 0-2.6.8-2.6 2s1.1 1.7 2.6 2 2.6.8 2.6 2-1.1 2-2.6 2c-1 0-1.9-.4-2.5-1.2M12 6.5v11"/>',
  folha: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z"/><path d="M5 19l7-7"/>',
  grafico: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  livro: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5V5.5M8 7h8"/>'
}
const icoAgente = n => `<svg class="ia-ag-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO_AGENTE[n] || ICO_AGENTE.livro}</svg>`
const agentesDaVal = () => (P.ia.status?.agentes?.length ? P.ia.status.agentes : AGENTES_PADRAO)
function htmlAgentes() {
  return `<div class="ia-agentes"><span>Agentes da VAL</span><div class="ia-ag-grade">${agentesDaVal().map(a => `
    <div class="ia-ag">
      <button type="button" class="ia-ag-abrir" data-ia-agente="${esc(a.id)}" title="${esc(a.descricao || a.papel)}">${icoAgente(a.icone)}<b>${esc(a.nome)}</b><small>${esc(a.papel)}</small></button>
      <button type="button" class="ia-ag-ex" data-ia-ex="${esc(a.exemplo)}" data-ia-ex-agente="${esc(a.id)}">“${esc(a.exemplo)}”</button>
    </div>`).join('')}</div>
    <div class="ia-ag-aprende"><span>A VAL aprende com a equipe: marque <b>Ajudou?</b>, ensine o agente certo e registre como foi cada visita.</span><button type="button" class="btn small" data-ia-ex="O que você aprendeu?">O que a VAL já aprendeu</button></div></div>`
}

// ---------- aprendizado: avaliar a resposta, ensinar o agente certo, registrar a visita, conceitos da equipe ----------
const RES_VISITA = [['positivo', 'Positiva'], ['neutro', 'Neutra'], ['negativo', 'Negativa']]
const RES_ROT = Object.fromEntries(RES_VISITA)
const POLEGAR = baixo => `<svg class="ia-ap-ico${baixo ? ' baixo' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-7c1.4 0 2.4 1.1 2.1 2.5L12.6 10H19a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/></svg>`
const nomeAg = id => (agentesDaVal().find(a => a.id === id) || {}).nome || 'agente'
const curtoAg = nome => String(nome || '').replace(/^Agente (de |do )?/, '')
const enviarVal = (rota, corpo, method = 'POST') => V.api(`/api/geo/val/${rota}`, { method, body: corpo })
const redesenhar = () => desenharConversa({ manter: true })
function erroAp(caixa, msg) {
  if (!caixa) return
  let el = caixa.querySelector('.ia-ap-erro'); if (!el) { el = document.createElement('small'); el.className = 'ia-ap-erro'; caixa.append(el) }
  el.textContent = msg || 'Não deu para salvar. Tente de novo.'
}
function htmlAprender(it, n) {
  const ap = it.aprender, partes = []
  if (ap?.naoEntendeu) partes.push(it.ensinado
    ? `<div class="ia-ap ok">Ensinado: perguntas assim vão para o <b>${esc(nomeAg(it.ensinado))}</b>.</div>`
    : `<div class="ia-ap" data-ia-caixa><b>Ensinar a VAL</b><span>Para qual agente era esta pergunta? Da próxima vez ela vai direto. Se nenhum serve, ela já ficou anotada para quem cuida do Geomap.</span><div class="ia-ap-chips">${agentesDaVal().map(a => `<button type="button" data-ia-ensinar="${n}" data-agente="${esc(a.id)}">${icoAgente(a.icone)}${esc(curtoAg(a.nome))}</button>`).join('')}</div></div>`)
  if (it.registro) partes.push(htmlRegistroVisita(it, n))
  if (it.paradas?.length) partes.push(htmlParadas(it, n))
  if (it.painel) partes.push(htmlVerbetes(it, n))
  if (ap || it.motor === 'claude') partes.push(htmlRetorno(it, n))
  return partes.join('')
}
function htmlRetorno(it, n) {
  if (it.retorno === 'enviado') return `<div class="ia-ap-ret ok">${esc(it.retornoMsg || 'Obrigado: a VAL guardou a sua avaliação.')}</div>`
  if (it.retorno === 'nao') return `<div class="ia-ap ia-ap-form" data-ia-caixa><b>O que faltou?</b>
    <textarea rows="2" maxlength="500" data-ia-ret-txt placeholder="Ex.: era outro município, faltou o crédito… (sem CPF, telefone ou e-mail)"></textarea>
    <label class="ia-ap-sel">Era para outro agente? <select data-ia-ret-ag><option value="">Não / não sei</option>${agentesDaVal().filter(a => a.id !== it.agente?.id).map(a => `<option value="${esc(a.id)}">${esc(a.nome)}</option>`).join('')}</select></label>
    <div class="ia-ap-acoes"><button type="button" class="btn small primary" data-ia-ret-enviar="${n}">Enviar</button><button type="button" class="btn small" data-ia-ret-cancelar="${n}">Cancelar</button></div></div>`
  return `<div class="ia-ap-ret"><span>Ajudou?</span><button type="button" data-ia-ret="${n}" data-util="1">${POLEGAR(false)}Sim</button><button type="button" data-ia-ret="${n}" data-util="0">${POLEGAR(true)}Não</button></div>`
}
function htmlRegistroVisita(it, n) {
  const g = it.registro, st = it.reg || {}
  if (st.feito) return `<div class="ia-ap ok">Visita a ${esc(g.nome)} registrada${st.noCadastro ? ' (também no cadastro do cliente)' : ''}. A VAL usa isso na próxima visita a ele e na ordem dos pontos de conversa.</div>`
  if (!st.aberto) return `<div class="ia-ap-linha"><button type="button" class="btn small primary" data-ia-reg-abrir="${n}">Registrar a visita</button><small>Depois da visita: como foi e o que funcionou. A VAL aprende com isso.</small></div>`
  return `<div class="ia-ap ia-ap-form" data-ia-caixa><b>Como foi a visita a ${esc(g.nome)}?</b>
    <div class="ia-ap-res" role="group" aria-label="Resultado da visita">${RES_VISITA.map(([v, r]) => `<button type="button" class="${st.resultado === v ? 'ativo' : ''}" aria-pressed="${st.resultado === v}" data-ia-reg-res="${n}" data-res="${v}">${r}</button>`).join('')}</div>
    ${g.pontos?.length ? `<span>O que funcionou na conversa?</span><div class="ia-ap-checks">${g.pontos.map(p => `<label><input type="checkbox" data-ia-reg-ponto value="${esc(p.tema)}">${esc(p.rotulo)}</label>`).join('')}</div>` : ''}
    <textarea rows="2" maxlength="600" data-ia-reg-nota placeholder="Anotação: o que ele disse, o que ficou combinado (sem CPF, telefone ou e-mail)"></textarea>
    <div class="ia-ap-acoes"><button type="button" class="btn small primary" data-ia-reg-salvar="${n}"${st.resultado ? '' : ' disabled'}>Salvar</button><button type="button" class="btn small" data-ia-reg-cancelar="${n}">Cancelar</button></div></div>`
}
function htmlParadas(it, n) {
  const st = it.par || {}, feitas = Object.keys(st.res || {}).length
  if (!st.aberto) return `<div class="ia-ap-linha"><button type="button" class="btn small primary" data-ia-par-abrir="${n}">Como foi a semana?</button><small>${feitas ? `${feitas} de ${it.paradas.length} visitas marcadas.` : 'Marque como foi cada visita: a VAL aprende que perfil de produtor dá resultado.'}</small></div>`
  return `<div class="ia-ap ia-ap-form" data-ia-caixa><b>Como foi cada visita?</b><span>Um toque registra. Visita a cliente do VAL entra no cadastro dele.</span>
    <ul class="ia-ap-paradas">${it.paradas.map((p, k) => { const r = st.res?.[k]; return `<li><span class="ia-ap-quem"><b>${p.dia}.${p.ordem}</b> ${esc(p.nome)}<small>${esc(p.municipio)} · ${p.tipoAlvo === 'defender' ? 'defender' : 'conquistar'}</small></span>${r ? `<em class="r-${esc(r)}">${esc(RES_ROT[r] || r)}</em>` : `<span class="ia-ap-res mini">${RES_VISITA.map(([v, rot]) => `<button type="button" data-ia-par="${n}" data-k="${k}" data-res="${v}">${rot}</button>`).join('')}</span>`}</li>` }).join('')}</ul>
    <div class="ia-ap-acoes"><button type="button" class="btn small" data-ia-par-fechar="${n}">Fechar</button></div></div>`
}
function htmlVerbetes(it, n) {
  const st = it.verb || {}, lista = (it.painel.verbetes || []).filter(v => !(st.apagados || []).includes(v.id))
  return `<div class="ia-ap" data-ia-caixa><b>Conceitos ensinados pela equipe</b>${lista.length ? `<ul class="ia-ap-verbetes">${lista.map(v => `<li><span>${esc(v.titulo)}</span><button type="button" class="btn small" data-ia-verb-apagar="${n}" data-id="${esc(v.id)}" data-titulo="${esc(v.titulo)}">Apagar</button></li>`).join('')}</ul>` : '<span>Nenhum ainda. O Agente Consultor responde com eles quando alguém pergunta "o que é …".</span>'}
    ${st.aberto ? `<div class="ia-ap-form"><input type="text" maxlength="80" data-ia-verb-titulo placeholder="Termo (ex.: FOB)" aria-label="Termo"><textarea rows="3" maxlength="1500" data-ia-verb-texto placeholder="Explicação, do jeito que a equipe usa" aria-label="Explicação"></textarea><input type="text" maxlength="120" data-ia-verb-fonte placeholder="Fonte (opcional: norma, manual, área)" aria-label="Fonte"><div class="ia-ap-acoes"><button type="button" class="btn small primary" data-ia-verb-salvar="${n}">Ensinar</button><button type="button" class="btn small" data-ia-verb-cancelar="${n}">Cancelar</button></div></div>`
      : `<div class="ia-ap-acoes"><button type="button" class="btn small" data-ia-verb-abrir="${n}">Ensinar um conceito</button>${st.ok ? `<small>${esc(st.ok)}</small>` : ''}</div>`}</div>`
}
// cliques do aprendizado; devolve true quando tratou
function cliqueAprender(e) {
  const alvo = sel => e.target.closest(sel)
  const itemDe = (b, attr) => P.ia.conversa[Number(b.getAttribute(attr))]
  const caixa = b => b.closest('[data-ia-caixa]')
  let b
  if ((b = alvo('[data-ia-ret]'))) {
    const it = itemDe(b, 'data-ia-ret'); if (!it) return true
    if (b.dataset.util === '1') {
      it.retorno = 'enviado'; it.retornoMsg = 'Obrigado: a VAL guardou que esta resposta ajudou.'; redesenhar()
      enviarVal('retorno', { pergunta: it.pergunta, agente: it.agente?.id || '', util: true }).catch(err => { it.retornoMsg = `Não deu para guardar: ${err.message}`; redesenhar() })
    } else { it.retorno = 'nao'; redesenhar() }
    return true
  }
  if ((b = alvo('[data-ia-ret-cancelar]'))) { const it = itemDe(b, 'data-ia-ret-cancelar'); if (it) { it.retorno = ''; redesenhar() } return true }
  if ((b = alvo('[data-ia-ret-enviar]'))) {
    const it = itemDe(b, 'data-ia-ret-enviar'), cx = caixa(b); if (!it || !cx) return true
    const comentario = cx.querySelector('[data-ia-ret-txt]')?.value || '', agenteCerto = cx.querySelector('[data-ia-ret-ag]')?.value || ''
    b.disabled = true
    enviarVal('retorno', { pergunta: it.pergunta, agente: it.agente?.id || '', util: false, comentario, agenteCerto }).then(r => {
      it.retorno = 'enviado'
      it.retornoMsg = r.ensinou ? `Obrigado. A VAL aprendeu: perguntas assim vão para o ${nomeAg(agenteCerto)}. Refazendo agora.` : 'Obrigado: a VAL guardou o que faltou. Quem cuida do Geomap vê isso no painel de aprendizado.'
      redesenhar(); if (r.ensinou) perguntar(it.pergunta, { agente: agenteCerto })
    }).catch(err => { b.disabled = false; erroAp(cx, err.message) })
    return true
  }
  if ((b = alvo('[data-ia-ensinar]'))) {
    const it = itemDe(b, 'data-ia-ensinar'), ag = b.dataset.agente, cx = caixa(b); if (!it) return true
    cx?.querySelectorAll('button').forEach(x => { x.disabled = true })
    enviarVal('ensinar', { pergunta: it.pergunta, agente: ag }).then(() => { it.ensinado = ag; redesenhar(); perguntar(it.pergunta, { agente: ag }) })
      .catch(err => { cx?.querySelectorAll('button').forEach(x => { x.disabled = false }); erroAp(cx, err.message) })
    return true
  }
  if ((b = alvo('[data-ia-reg-abrir]'))) { const it = itemDe(b, 'data-ia-reg-abrir'); if (it) { it.reg = { ...(it.reg || {}), aberto: true }; redesenhar() } return true }
  if ((b = alvo('[data-ia-reg-cancelar]'))) { const it = itemDe(b, 'data-ia-reg-cancelar'); if (it) { it.reg = { aberto: false }; redesenhar() } return true }
  if ((b = alvo('[data-ia-reg-res]'))) {
    // sem redesenhar: a anotação e os pontos marcados ficam como estão
    const it = itemDe(b, 'data-ia-reg-res'), cx = caixa(b); if (!it || !cx) return true
    it.reg = { ...(it.reg || {}), resultado: b.dataset.res }
    cx.querySelectorAll('[data-ia-reg-res]').forEach(x => { const on = x === b; x.classList.toggle('ativo', on); x.setAttribute('aria-pressed', String(on)) })
    const salvar = cx.querySelector('[data-ia-reg-salvar]'); if (salvar) salvar.disabled = false
    return true
  }
  if ((b = alvo('[data-ia-reg-salvar]'))) {
    const it = itemDe(b, 'data-ia-reg-salvar'), cx = caixa(b), st = it?.reg; if (!it || !cx || !st?.resultado) return true
    const g = it.registro
    const funcionaram = [...cx.querySelectorAll('[data-ia-reg-ponto]:checked')].map(x => x.value), nota = cx.querySelector('[data-ia-reg-nota]')?.value || ''
    b.disabled = true
    enviarVal('visita', { alvo: g.alvo, nome: g.nome, municipio: g.municipio, origem: g.origem, tipoAlvo: g.tipoAlvo, producerId: g.producerId, resultado: st.resultado, sugeridos: (g.pontos || []).map(p => p.tema), funcionaram, nota })
      .then(r => { it.reg = { feito: true, noCadastro: r.noCadastro }; redesenhar() })
      .catch(err => { b.disabled = false; erroAp(cx, err.message) })
    return true
  }
  if ((b = alvo('[data-ia-par-abrir]'))) { const it = itemDe(b, 'data-ia-par-abrir'); if (it) { it.par = { ...(it.par || {}), aberto: true }; redesenhar() } return true }
  if ((b = alvo('[data-ia-par-fechar]'))) { const it = itemDe(b, 'data-ia-par-fechar'); if (it) { it.par = { ...(it.par || {}), aberto: false }; redesenhar() } return true }
  if ((b = alvo('[data-ia-par]'))) {
    const it = itemDe(b, 'data-ia-par'), k = Number(b.dataset.k), p = it?.paradas?.[k], cx = caixa(b); if (!p) return true
    const grupo = b.closest('.ia-ap-res'); grupo?.querySelectorAll('button').forEach(x => { x.disabled = true })
    enviarVal('visita', { alvo: p.alvo, nome: p.nome, municipio: p.municipio, origem: 'semana', tipoAlvo: p.tipoAlvo, producerId: p.producerId, chaves: p.chaves, resultado: b.dataset.res })
      .then(() => { it.par = { ...(it.par || {}), res: { ...(it.par?.res || {}), [k]: b.dataset.res } }; redesenhar() })
      .catch(err => { grupo?.querySelectorAll('button').forEach(x => { x.disabled = false }); erroAp(cx, err.message) })
    return true
  }
  if ((b = alvo('[data-ia-verb-abrir]'))) { const it = itemDe(b, 'data-ia-verb-abrir'); if (it) { it.verb = { ...(it.verb || {}), aberto: true, ok: '' }; redesenhar(); document.querySelector('[data-ia-verb-titulo]')?.focus() } return true }
  if ((b = alvo('[data-ia-verb-cancelar]'))) { const it = itemDe(b, 'data-ia-verb-cancelar'); if (it) { it.verb = { ...(it.verb || {}), aberto: false }; redesenhar() } return true }
  if ((b = alvo('[data-ia-verb-salvar]'))) {
    const it = itemDe(b, 'data-ia-verb-salvar'), cx = b.closest('.ia-ap-form'); if (!it || !cx) return true
    const titulo = cx.querySelector('[data-ia-verb-titulo]')?.value || '', texto = cx.querySelector('[data-ia-verb-texto]')?.value || '', fonte = cx.querySelector('[data-ia-verb-fonte]')?.value || ''
    b.disabled = true
    enviarVal('verbete', { titulo, texto, fonte }).then(v => {
      it.painel = { ...it.painel, verbetes: [{ id: v.id, titulo: v.titulo }, ...(it.painel.verbetes || []).filter(x => x.id !== v.id)] }
      it.verb = { aberto: false, ok: `Pronto: pergunte "o que é ${v.titulo}?".`, apagados: it.verb?.apagados || [] }; redesenhar()
    }).catch(err => { b.disabled = false; erroAp(cx, err.message) })
    return true
  }
  if ((b = alvo('[data-ia-verb-apagar]'))) {
    const it = itemDe(b, 'data-ia-verb-apagar'), id = b.dataset.id, cx = caixa(b); if (!it) return true
    if (!window.confirm(`Apagar o conceito “${b.dataset.titulo}”? A VAL deixa de usar esta explicação.`)) return true
    b.disabled = true
    enviarVal(`verbete?id=${encodeURIComponent(id)}`, null, 'DELETE').then(() => { it.verb = { ...(it.verb || {}), apagados: [...(it.verb?.apagados || []), id] }; redesenhar() })
      .catch(err => { b.disabled = false; erroAp(cx, err.message) })
    return true
  }
  return false
}
// O botão da leitura de matrícula usa o mesmo visual (.im-ia-btn): procura só o da VAL (.ia-val-btn), senão, quando
// o da matrícula carregava antes, a VAL não aparecia. Fica sempre antes do da matrícula.
function montarBotaoIA() {
  const caixa = document.querySelector('.im-busca')
  if (!caixa || caixa.querySelector('.ia-val-btn')) return
  const b = document.createElement('button')
  b.type = 'button'; b.className = 'im-ia-btn ia-val-btn'; b.title = 'VAL: pergunte à base (Q)'; b.setAttribute('aria-label', 'Abrir a VAL')
  b.innerHTML = `${ico('ia')}<span>VAL</span>`
  b.onclick = () => abrirIA()
  const mt = caixa.querySelector('.mt-btn')
  if (mt) mt.before(b); else caixa.querySelector('kbd')?.before(b)
}
function gavetaIA() {
  let el = document.getElementById('im-ia')
  if (el) return el
  el = document.createElement('aside')
  el.id = 'im-ia'; el.className = 'im-fm im-ia'; el.hidden = true; el.setAttribute('aria-label', 'VAL')
  el.innerHTML = `
    <header class="im-fm-topo"><div><span>VAL</span><h2>Pergunte à base</h2></div><button type="button" class="btn small ia-ag-btn" data-ia-agentes aria-expanded="false" title="Mostrar os agentes da VAL">Agentes</button><button type="button" class="im-fm-x" data-ia-fechar title="Fechar (Esc)" aria-label="Fechar a VAL">${ico('fechar')}</button></header>
    <div class="ia-aviso" id="ia-aviso" hidden></div>
    <div class="ia-conversa" id="ia-conversa" aria-live="polite"></div>
    <form class="ia-form" id="ia-form">
      <textarea id="ia-q" rows="2" maxlength="2000" placeholder="Pergunte sobre produtores, áreas, empresas ou municípios do RS" aria-label="Sua pergunta"></textarea>
      <button type="submit" class="btn small primary" id="ia-enviar">Perguntar</button>
    </form>
    <p class="ia-rodape"><span>A VAL consulta só a base do Geomap. Nomes de donos são pistas de cadastros públicos.</span><button type="button" data-ia-limpar>Nova conversa</button></p>`
  document.getElementById('view-map').append(el)
  L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el)
  const q = el.querySelector('#ia-q')
  el.querySelector('#ia-form').addEventListener('submit', e => { e.preventDefault(); const t = q.value; q.value = ''; perguntar(t) })
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.querySelector('#ia-form').requestSubmit() } if (e.key === 'Escape') { e.stopPropagation(); fecharIA() } })
  el.addEventListener('click', cliqueIA)
  const det = document.getElementById('detail')
  if (det) new MutationObserver(() => { if (!det.hidden) fecharIA() }).observe(det, { attributes: true, attributeFilter: ['hidden'] })
  return el
}
const iaAberta = () => !document.getElementById('im-ia')?.hidden && Boolean(document.getElementById('im-ia'))
async function abrirIA() {
  const el = gavetaIA()
  window.valImersivo.fecharFichaMun()
  const det = document.getElementById('detail'); if (det && !det.hidden) det.hidden = true
  el.hidden = false
  document.getElementById('view-map').classList.add('com-ficha', 'com-ia')
  desenharConversa()
  setTimeout(() => el.querySelector('#ia-q')?.focus(), 60)
  if (!P.ia.status) {
    try { P.ia.status = await V.api('/api/geo/ia') } catch (e) { P.ia.status = { disponivel: false, motivo: e.message } }
    const aviso = document.getElementById('ia-aviso')
    if (aviso && !P.ia.status.disponivel) { aviso.hidden = false; aviso.innerHTML = `<b>VAL desligada neste servidor</b><span>${esc(P.ia.status.motivo || '')} Quem administra o servidor cria a chave no console da Anthropic e põe na variável ANTHROPIC_API_KEY do Railway.</span>` }
    desenharConversa()
  }
}
function fecharIA() {
  const el = document.getElementById('im-ia'); if (!el || el.hidden) return
  el.hidden = true
  document.getElementById('view-map').classList.remove('com-ia')
  if (document.getElementById('im-fm')?.hidden !== false) document.getElementById('view-map').classList.remove('com-ficha')
}
function cliqueIA(e) {
  if (e.target.closest('[data-ia-fechar]')) return fecharIA()
  if (e.target.closest('[data-ia-limpar]')) { P.ia.conversa = []; P.ia.galeria = false; P.ia.camada?.clearLayers(); return desenharConversa() }
  if (e.target.closest('[data-ia-agentes]')) { P.ia.galeria = !P.ia.galeria; desenharConversa(); if (P.ia.galeria) document.getElementById('ia-conversa')?.scrollTo({ top: 0 }); return }
  const ag = e.target.closest('[data-ia-agente]')
  if (ag) {
    const a = agentesDaVal().find(x => x.id === ag.dataset.iaAgente); const q = document.getElementById('ia-q'); if (!a || !q) return
    q.value = a.modelo; P.ia.agenteSugerido = { id: a.id, modelo: a.modelo }; P.ia.galeria = false; desenharConversa()
    q.focus(); q.setSelectionRange(q.value.length, q.value.length); return
  }
  const ex = e.target.closest('[data-ia-ex]'); if (ex) { P.ia.galeria = false; return perguntar(ex.dataset.iaEx, { agente: ex.dataset.iaExAgente || '' }) }
  const mapa = e.target.closest('[data-ia-mapa]'); if (mapa) { const it = P.ia.conversa[Number(mapa.dataset.iaMapa)]; if (it) marcarNoMapa(it, { voar: true }); return }
  if (cliqueAprender(e)) return
  const ref = e.target.closest('[data-ref]'); if (!ref) return
  e.preventDefault()
  const k = ref.dataset.ref.indexOf(':'), t = ref.dataset.ref.slice(0, k), id = ref.dataset.ref.slice(k + 1)   // ids do CAR têm ':' dentro
  const it = P.ia.conversa[Number(ref.dataset.n)], r = it?.refs?.[t]?.[id]
  if (t === 'i' && r) { if (innerWidth <= 900) fecharIA(); return window.valGeo.mostrarImovel(r) }
  if (t === 'p') { if (innerWidth <= 900) fecharIA(); return abrirProspecto(id, r || null, { voar: true }) }
  if (t === 'e') return abrirEmpresa(id)
  if (t === 'm') { fecharIA(); return window.valImersivo.voarMunicipio(id, { ficha: true }) }
  if (t === 'v') { if (r?.ponto) V.state.map.flyTo([r.ponto[1], r.ponto[0]], Math.max(V.state.map.getZoom(), 13), { duration: 0.8 }); return V.showDetail(id) }
  if (t === 'u' && r?.ponto) { if (innerWidth <= 900) fecharIA(); return window.valRaio?.abrir({ lat: r.ponto[1], lng: r.ponto[0], nome: r.nome }) }
}
async function perguntar(texto, { agente = '' } = {}) {
  const q = String(texto || '').trim()
  await abrirIA()
  if (!q || P.ia.ocupado) return
  const sug = P.ia.agenteSugerido; P.ia.agenteSugerido = null
  if (!agente && sug && q.toLowerCase().startsWith(sug.modelo.trim().toLowerCase().slice(0, 12))) agente = sug.id
  P.ia.ocupado = true; P.ia.galeria = false
  const item = { pergunta: q, resposta: '', passos: [], estado: 'pensando', t0: Date.now() }
  const historico = P.ia.conversa.filter(x => x.estado === 'ok').slice(-6).map(x => ({ pergunta: x.pergunta, resposta: x.resposta }))
  P.ia.conversa.push(item); desenharConversa()
  try {
    const resp = await fetch('/api/geo/ia', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ pergunta: q, historico, unidade: window.valUnidade?.get() || 't', ...(agente ? { agente } : {}) }) })
    if (!resp.ok || !resp.body) { const j = await resp.json().catch(() => ({})); throw new Error(j.error || j.message || `Erro ${resp.status}`) }
    const leitor = resp.body.getReader(), dec = new TextDecoder()
    let buf = '', fim = false
    while (!fim) {
      const { value, done } = await leitor.read(); if (done) break
      buf += dec.decode(value, { stream: true })
      let k
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const bloco = buf.slice(0, k); buf = buf.slice(k + 2)
        const tipo = (bloco.match(/^event: (.+)$/m) || [])[1], dado = (bloco.match(/^data: (.+)$/m) || [])[1]
        if (!tipo || !dado) continue
        const d = JSON.parse(dado)
        if (tipo === 'passo') { item.passos.push(d.texto); desenharConversa() }
        if (tipo === 'erro') { item.estado = 'erro'; item.erro = d.mensagem; fim = true }
        if (tipo === 'fim') { Object.assign(item, { resposta: d.resposta, refs: d.referencias, mapa: d.mapa, uso: d.uso, ms: d.ms, cortada: d.cortada, arquivos: d.arquivos || [], navegacao: (d.navegacao || []).filter(x => /^https:\/\/www\.google\.com\/maps\//.test(x.url || '')), motor: d.motor || '', agente: d.agente || null, aprender: d.aprender || null, registro: d.registro || null, paradas: d.paradas || null, painel: d.painel || null, estado: 'ok' }); fim = true; marcarNoMapa(item, { voar: true }) }
      }
    }
    if (item.estado === 'pensando') { item.estado = 'erro'; item.erro = 'A conexão caiu antes da resposta. Tente de novo.' }
  } catch (e) { item.estado = 'erro'; item.erro = e.message }
  finally { P.ia.ocupado = false; desenharConversa() }
}
function desenharConversa({ manter = false } = {}) {
  const box = document.getElementById('ia-conversa'); if (!box) return
  const topo = box.scrollTop
  const btn = document.getElementById('ia-enviar'); if (btn) { btn.disabled = P.ia.ocupado; btn.textContent = P.ia.ocupado ? 'Pesquisando…' : 'Perguntar' }
  const btnAg = document.querySelector('[data-ia-agentes]'); if (btnAg) { btnAg.setAttribute('aria-expanded', String(Boolean(P.ia.galeria))); btnAg.classList.toggle('ativo', Boolean(P.ia.galeria)) }
  if (!P.ia.conversa.length) {
    box.innerHTML = `<div class="ia-vazio"><p>Pergunte em português. A VAL cruza imóveis do CAR e do SIGEF, produtores da base, empresas do agro, dados dos municípios e a carteira do VAL, e marca no mapa o que citar. Os agentes juntam várias consultas numa resposta pronta para o campo.</p>
      ${htmlAgentes()}
      <span>Consultas diretas</span><div class="ia-exemplos">${EXEMPLOS.map(x => `<button type="button" data-ia-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>`
    return
  }
  box.innerHTML = (P.ia.galeria ? `<div class="ia-vazio ia-galeria">${htmlAgentes()}</div>` : '') + P.ia.conversa.map((it, n) => `
    <div class="ia-q">${esc(it.pergunta)}</div>
    <div class="ia-r ${it.estado}">
      ${it.estado === 'pensando' ? `<div class="ia-passos"><span class="ia-girando" aria-hidden="true"></span><b>Pesquisando na base…</b>${it.passos.map(p => `<small>✓ ${esc(p)}</small>`).join('')}</div>` : ''}
      ${it.estado === 'erro' ? `<p class="ia-erro">${esc(it.erro)}</p>` : ''}
      ${it.estado === 'ok' ? `${it.agente ? `<div class="ia-selo">${icoAgente((agentesDaVal().find(a => a.id === it.agente.id) || {}).icone)}<span>${esc(it.agente.nome)}</span></div>` : ''}<div class="ia-texto">${md(it.resposta, it.refs, n)}</div>
        ${it.arquivos?.length ? `<div class="ia-arquivos">${it.arquivos.map(a => `<a class="btn small ${a.formato === 'xlsx' ? 'primary' : ''}" href="${esc(a.url)}" ${a.formato === 'pdf' ? 'target="_blank" rel="noopener"' : 'download'} title="${esc(a.descricao || '')}">${ico('doc')}<span>${esc(a.rotulo)}</span></a>`).join('')}<small>${esc(it.arquivos[0].legenda || 'Produtores, áreas, matrículas, CAR, SIGEF e coordenadas')}</small></div>` : ''}
        ${it.navegacao?.length ? `<div class="ia-arquivos ia-nav"><small>Navegar no Google Maps (abre no celular; em trechos de até 3 paradas)</small>${it.navegacao.map(a => `<a class="btn small" href="${esc(a.url)}" target="_blank" rel="noopener">${ico('alvo')}<span>${esc(a.rotulo)}</span></a>`).join('')}</div>` : ''}
        <div class="ia-meta">${totalNoMapa(it) ? `<button type="button" class="btn small" data-ia-mapa="${n}">${ico('alvo')}Mostrar ${fmt(totalNoMapa(it))} no mapa</button>` : ''}<small>${it.passos.length} consulta${it.passos.length === 1 ? '' : 's'} à base · ${it.ms < 1000 ? `${fmt(it.ms || 0)} ms` : `${fmt((it.ms || 0) / 1000, 0)} s`}${it.motor === 'local' ? ' · VAL local, sem custo' : ''}${it.cortada ? ' · resposta cortada' : ''}</small></div>
        ${htmlAprender(it, n)}` : ''}
    </div>`).join('')
  if (manter) box.scrollTop = topo
  else if (!P.ia.galeria) box.scrollTop = box.scrollHeight
}
// Markdown simples e seguro: escapa tudo antes; marcações [[t:id]] viram chips
const ROT_REF = { i: 'imóvel', p: 'produtor', e: 'CNPJ', m: 'município', v: 'cliente', u: 'unidade' }
function md(texto, refs = {}, n = 0) {
  const inline = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[\[([imepvu]):([^\]\s|]{1,80})\]\]/g, (tudo, t, id) => (refs?.[t]?.[id] ? `<button type="button" class="ia-chip ia-chip-${t}" data-ref="${t}:${esc(id)}" data-n="${n}" title="Mostrar no mapa">${ico('alvo')}${ROT_REF[t]}</button>` : ''))
  const linhas = esc(texto).split('\n'), out = []
  let lista = null, tabela = null
  const fecha = () => { if (lista) { out.push(`<${lista.t}>${lista.itens.map(x => `<li>${inline(x)}</li>`).join('')}</${lista.t}>`); lista = null } if (tabela) { const [cab, ...corpo] = tabela.filter(l => !/^\|?\s*:?-{2,}/.test(l)); const cel = l => l.replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim())); out.push(`<div class="im-fm-rolar"><table class="im-fm-tab"><thead><tr>${cel(cab).map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${corpo.map(l => `<tr>${cel(l).map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); tabela = null } }
  for (const l of linhas) {
    const t = l.trim()
    if (/^\|.*\|$/.test(t)) { if (lista) fecha(); (tabela ||= []).push(t); continue }
    if (tabela) fecha()
    const ul = t.match(/^[-*•]\s+(.*)$/), ol = t.match(/^\d+[.)]\s+(.*)$/)
    if (ul || ol) { const tipo = ul ? 'ul' : 'ol'; if (lista && lista.t !== tipo) fecha(); (lista ||= { t: tipo, itens: [] }).itens.push((ul || ol)[1]); continue }
    fecha()
    if (!t) continue
    const h = t.match(/^#{1,4}\s+(.*)$/)
    out.push(h ? `<h4>${inline(h[1])}</h4>` : `<p>${inline(t)}</p>`)
  }
  fecha()
  return out.join('')
}
const totalNoMapa = it => ['i', 'p', 'v', 'u', 'contornos'].reduce((s, t) => s + (it.mapa?.[t]?.length || 0), 0)
// cores dos dias da semana do Agente Comercial (validadas para daltonismo; o rótulo "dia.parada" também diz o dia)
const COR_DIA = ['#1d4ed8', '#c2410c', '#7e22ce', '#0d9488', '#be123c']
const COR_LUGAR = { val: ['#0b2b27', '#c8f25e'], concorrente: ['#7a1f1f', '#ff8a7a'], armazem: ['#4f2d94', '#d9c8ff'], municipio: ['#0b2b27', '#ffffff'], ponto: ['#0b2b27', '#ffffff'] }
function marcarNoMapa(it, { voar = false } = {}) {
  const map = V.state.map
  // resposta sobre o mercado do RS: abre o panorama no modo pedido (líder ou a fatia da empresa)
  if (voar && it.mapa?.panorama?.metrica === 'mercado') window.valImersivo?.mercado?.(it.mapa.panorama)
  if (!map.getPane('imIA')) { map.createPane('imIA'); map.getPane('imIA').style.zIndex = 398 }
  P.ia.rend ||= L.svg({ pane: 'imIA', padding: 0.3 })
  P.ia.camada ||= L.layerGroup().addTo(map)
  P.ia.camada.clearLayers()
  const pts = []
  const marca = (ll, rot, sub, clique) => {
    pts.push(ll)
    L.circleMarker(ll, { pane: 'imIA', renderer: P.ia.rend, radius: 8, color: '#0b2b27', weight: 2.2, fillColor: COR.ia, fillOpacity: 0.95 })
      .bindTooltip(`<b>${esc(rot)}</b><span>${esc(sub)}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -8] }).on('click', e => { L.DomEvent.stopPropagation(e); clique() }).addTo(P.ia.camada)
  }
  // círculos dos raios (produtores no raio, raio de captação): centro e borda
  for (const c of it.mapa?.circulos || []) {
    if (!Number.isFinite(c.lat) || !Number.isFinite(c.lng)) continue
    const circ = L.circle([c.lat, c.lng], { pane: 'imIA', radius: c.km * 1000, color: '#c8f25e', weight: 2.5, dashArray: '8 6', fillColor: '#c8f25e', fillOpacity: 0.05, interactive: false }).addTo(P.ia.camada)
    pts.push(...[circ.getLatLng().toBounds(c.km * 2000).getNorthWest(), circ.getLatLng().toBounds(c.km * 2000).getSouthEast()])
  }
  // contornos (pivôs centrais da resposta): azul se ativo, verde se novo (MapBiomas), cinza tracejado se não aparece mais
  for (const c of it.mapa?.contornos || []) {
    if (!Array.isArray(c.anel) || c.anel.length < 3) continue
    const cor = c.novo ? ['#15803d', '#4ade80'] : c.ativo === false ? ['#64748b', '#94a3b8'] : ['#0369a1', '#38bdf8']
    const pg = L.polygon(c.anel, { pane: 'imIA', renderer: P.ia.rend, color: cor[0], weight: 1.6, fillColor: cor[1], fillOpacity: c.ativo === false ? 0.18 : 0.45, dashArray: c.ativo === false ? '4 4' : null })
      .bindTooltip(`<b>${esc(c.rot || '')}</b><span>${esc(c.sub || '')}</span>`, { className: 'im-tip', sticky: true }).addTo(P.ia.camada)
    pts.push(pg.getBounds().getCenter())
  }
  // roteiro de visitas: a linha na ordem das paradas e o número de cada parada (a saída é o 0); a semana do Agente
  // Comercial traz uma rota por dia, cada uma com a sua cor (o rótulo "2.3" = dia 2, 3ª parada)
  const rotas = it.mapa?.rotas?.length ? it.mapa.rotas : it.mapa?.rota ? [it.mapa.rota] : []
  rotas.forEach((rt, k) => {
    const rota = (rt?.pontos || []).filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])); if (rota.length < 2) return
    const cor = rotas.length > 1 ? COR_DIA[k % COR_DIA.length] : '#0b2b27'
    L.polyline(rota, { pane: 'imIA', renderer: P.ia.rend, color: cor, weight: 3, opacity: 0.85, dashArray: '2 7', lineCap: 'round', interactive: false }).addTo(P.ia.camada)
    const rot = rt.rotulos || []
    rota.forEach((p, i) => { if (rot[i] == null || rot[i] === '' || (k > 0 && rot[i] === 'S')) return; pts.push(p); L.marker(p, { pane: 'imIA', interactive: false, keyboard: false, icon: L.divIcon({ className: `ia-parada${String(rot[i]).length > 2 ? ' largo' : ''}`, html: `<span style="${rotas.length > 1 && rot[i] !== 'S' ? `background:${cor};color:#fff` : ''}">${esc(String(rot[i]))}</span>`, iconSize: [20, 20], iconAnchor: [-4, 22] }) }).addTo(P.ia.camada) })
  })
  for (const id of it.mapa?.i || []) { const r = it.refs.i[id]; if (r?.ponto) marca([r.ponto[1], r.ponto[0]], window.valGeo.rotulo(r), `${r.fonte} · ${r.municipio} · ${fmt(r.areaHa)} ha`, () => window.valGeo.mostrarImovel(r)) }
  for (const id of it.mapa?.p || []) { const r = it.refs.p[id]; if (r?.ponto) marca([r.ponto[1], r.ponto[0]], r.nome, `Produtor da base · ${r.municipio}${r.potencialT ? ` · ~${potC(r.potencialT)}` : ''}${r.cliente ? ' · cliente VAL' : ''}`, () => abrirProspecto(id, r)) }
  // clientes do VAL (azul) e unidades/armazéns (quadrado)
  for (const id of it.mapa?.v || []) {
    const r = it.refs.v?.[id]; if (!r?.ponto) continue
    pts.push([r.ponto[1], r.ponto[0]])
    L.circleMarker([r.ponto[1], r.ponto[0]], { pane: 'imIA', renderer: P.ia.rend, radius: 8, color: '#fff', weight: 2.2, fillColor: '#2d8cff', fillOpacity: 0.95 })
      .bindTooltip(`<b>${esc(r.nome)}</b><span>Cliente do VAL · ${esc(r.municipio || '')}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -8] }).on('click', e => { L.DomEvent.stopPropagation(e); V.showDetail(id) }).addTo(P.ia.camada)
  }
  for (const id of it.mapa?.u || []) {
    const r = it.refs.u?.[id]; if (!r?.ponto || r.tipo === 'municipio') continue
    const [borda, fundo] = COR_LUGAR[r.tipo] || COR_LUGAR.armazem
    pts.push([r.ponto[1], r.ponto[0]])
    L.marker([r.ponto[1], r.ponto[0]], { pane: 'imIA', icon: L.divIcon({ className: 'ia-lugar', html: `<span style="background:${fundo};border-color:${borda}"></span>`, iconSize: [18, 18] }) })
      .bindTooltip(`<b>${esc(r.nome)}</b><span>${esc(r.rotulo || '')}${r.municipio ? ` · ${esc(r.municipio)}` : ''}${r.capacidadeT ? ` · ${fmt(r.capacidadeT)} t` : ''}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -10] })
      .on('click', e => { L.DomEvent.stopPropagation(e); window.valRaio?.abrir({ lat: r.ponto[1], lng: r.ponto[0], nome: r.nome }) }).addTo(P.ia.camada)
  }
  if (voar && pts.length) {
    const largo = innerWidth > 900
    map.flyToBounds(L.latLngBounds(pts), { paddingTopLeft: [largo && !document.getElementById('view-map').classList.contains('painel-fechado') ? 420 : 40, 80], paddingBottomRight: [largo ? 480 : 40, largo ? 40 : Math.round(innerHeight * 0.55)], maxZoom: 13, duration: 1.1 })
  }
}

// ---------------------------------------------------------------------------------------------
// Camadas do GeoMart a partir das fontes oficiais: crédito rural por gleba (Banco Central, SICOR) e outorgas de água (ANA)
// ---------------------------------------------------------------------------------------------
const COR_FIN = { Custeio: '#7c3aed', Investimento: '#0891b2', 'Comercialização': '#ca8a04', 'Industrialização': '#be185d' }
const EXTRA = {
  glebas: { on: false, camada: null, seq: 0, zoom: 11, pane: 'imGlebas', z: 392, aviso: 'Glebas do crédito rural aparecem a partir do zoom 11: aproxime o mapa.' },
  outorgas: { on: false, camada: null, seq: 0, zoom: 9, pane: 'imOutorgas', z: 396, aviso: 'Outorgas de água aparecem a partir do zoom 9: aproxime o mapa.' },
  pivos: { on: false, camada: null, seq: 0, zoom: 8, pane: 'imPivos', z: 394, aviso: 'Pivôs centrais aparecem a partir do zoom 8: aproxime o mapa.' }
}
function camadaExtra(nome, on, { salvar = true } = {}) {
  const map = V.state.map, c = EXTRA[nome]
  c.on = on
  if (salvar) guardar(`val-geomap-${nome}`, on ? '1' : '0')
  if (!map.getPane(c.pane)) { map.createPane(c.pane); map.getPane(c.pane).style.zIndex = c.z }
  c.rend ||= L.svg({ pane: c.pane, padding: 0.3 })
  c.camada ||= L.layerGroup()
  if (on) { c.camada.addTo(map); if (map.getZoom() < c.zoom) V.toast(c.aviso); carregarExtra(nome) } else { map.removeLayer(c.camada); c.camada.clearLayers() }
  window.valImersivo.desenharCamadas()
}
async function carregarExtra(nome) {
  const map = V.state.map, c = EXTRA[nome], seq = ++c.seq
  if (!c.on) return
  if (map.getZoom() < c.zoom) { c.camada.clearLayers(); return }
  const b = map.getBounds(), bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(v => v.toFixed(4)).join(',')
  try {
    const r = await V.api(`/api/geo/${nome}?bbox=${bbox}`)
    if (seq !== c.seq || !c.on) return
    c.camada.clearLayers()
    if (nome === 'pivos') {
      // pivô central: azul se ativo (ANA 2022 ou MapBiomas), verde se novo (achado pelo MapBiomas depois de 2022),
      // cinza tracejado se não aparece nos levantamentos recentes
      const ativoAte = r.ativoDesde && r.ativoDesde < r.ultimoLevantamento ? `visto em ${r.ativoDesde} ou ${r.ultimoLevantamento}` : `no levantamento de ${r.ultimoLevantamento}`
      for (const p of r.itens) {
        const cor = p.novo ? ['#15803d', '#4ade80'] : p.ativo ? ['#0369a1', '#38bdf8'] : ['#64748b', '#94a3b8']
        const situacao = p.novo ? `novo: aparece no MapBiomas ${r.mapbiomasAno}, não estava em ${r.levantamentoAna}` : p.ativo ? `${ativoAte}${p.vistoMapbiomas ? ` · confirmado pelo MapBiomas ${r.mapbiomasAno}` : ''}` : `não aparece desde ${p.ultimoAno || '?'}`
        L.polygon(p.anel.map(([lng, lat]) => [lat, lng]), { pane: c.pane, renderer: c.rend, color: cor[0], weight: 1.3, fillColor: cor[1], fillOpacity: p.ativo ? 0.35 : 0.15, dashArray: p.ativo ? null : '4 4' })
          .bindTooltip(`<b>Pivô central · ${fmt(p.ha)} ha</b><span>${esc(p.municipio)} · desde ${p.primeiroAno || '?'}${p.safra ? ` · ${esc(p.safra)}` : ''}</span><span class="im-tip-v">${situacao}</span><span>${esc(p.fonte || '')}</span>`, { className: 'im-tip', sticky: true })
          .addTo(c.camada)
      }
    } else if (nome === 'glebas') {
      L.geoJSON(r, { pane: c.pane, renderer: c.rend, style: f => { const p = f.properties, cor = COR_FIN[p.finalidade] || '#6b7280'; return { color: cor, weight: 1.4, fillColor: cor, fillOpacity: p.ativa ? 0.32 : 0.1, dashArray: p.ativa ? null : '4 3' } },
        onEachFeature: (f, l) => { const p = f.properties; l.bindTooltip(`<b>${esc(p.produto || p.finalidade || 'Operação de crédito')}</b><span>${esc(p.finalidade || '')}${p.banco ? ` · ${esc(p.banco)}` : ''}</span><span class="im-tip-v">${p.valor ? real(p.valor) : ''}${p.areaHa ? ` · ${fmt(p.areaHa, 1)} ha` : ''}${p.emissao ? ` · ${dataBr(p.emissao)} a ${dataBr(p.vencimento)}` : ''}${p.ativa ? ' · em aberto' : ''}</span>`, { className: 'im-tip', sticky: true }) } }).addTo(c.camada)
    } else {
      for (const o of r.itens) {
        const irr = /irriga/i.test(o.finalidade)
        L.circleMarker([o.ponto[1], o.ponto[0]], { pane: c.pane, renderer: c.rend, radius: irr ? 6 : 4.5, color: '#fff', weight: 1.2, fillColor: irr ? '#0369a1' : '#38bdf8', fillOpacity: o.valida ? 0.95 : 0.45 })
          .bindTooltip(`<b>${esc(o.finalidade || o.interferencia || 'Outorga de água')}</b><span>${esc(o.responsavel || o.empreendimento || '')}</span><span class="im-tip-v">${o.volumeAnualM3 ? `${fmt(o.volumeAnualM3 / 1000, 0)} mil m³/ano · ` : ''}${o.valida ? `válida${o.validaAte ? ` até ${dataBr(o.validaAte)}` : ''}` : 'vencida'}${o.corpoHidrico ? ` · ${esc(o.corpoHidrico)}` : ''}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -6] })
          .addTo(c.camada)
      }
    }
  } catch (e) { if (seq === c.seq) V.toast(e.message, true) }
}

// ---------------------------------------------------------------------------------------------
// Arquivos prontos do imóvel: Google Earth (KMZ/KML), Shapefile, GeoJSON, GPX, vértices e memorial descritivo
// ---------------------------------------------------------------------------------------------
const FORMATOS_EXP = [
  ['kmz', 'Google Earth (KMZ)', 'Perímetro, uso do solo, vértices e memorial num arquivo só'],
  ['kml', 'KML', 'O mesmo, sem compactar'],
  ['shp', 'Shapefile (.zip)', 'Perímetro, uso do solo e vértices, SIRGAS 2000'],
  ['geojson', 'GeoJSON', 'Para QGIS, sistemas web'],
  ['gpx', 'GPX (GPS)', 'Trilha do perímetro e vértices para o GPS de campo'],
  ['csv', 'Vértices (CSV)', 'Lat/long, UTM, azimutes, distâncias e confrontantes'],
  ['txt', 'Memorial (texto)', 'Para colar no Word ou mandar por e-mail'],
  ['html', 'Memorial para imprimir', 'Abre pronto para imprimir ou salvar em PDF']
]
const EXP = { item: null, saida: 'norte', inicio: null, uso: '', estilo: '', marca: null, seq: 0 }
const ESTILOS_MEMORIAL = [['', 'Simples, em linguagem comum'], ['tecnico', 'Técnico, vértice a vértice (cartório)']]
const FONTES_USO = [['', 'MapBiomas: mata, lavoura (soja, arroz…), pastagem, silvicultura, água'], ['inpe', 'PRODES do INPE: área aberta × vegetação nativa'], ['0', 'Sem uso do solo (só o perímetro)']]
function exportarImovel(item, { inicio } = {}) {
  EXP.item = item
  if (inicio !== undefined) { EXP.inicio = inicio; EXP.saida = inicio ? 'ponto' : EXP.saida === 'ponto' ? 'norte' : EXP.saida }
  const el = document.createElement('div'); el.className = 'geo-ficha im-exp'
  el.innerHTML = `
    <div class="gf-topo"><span class="gf-fonte ${item.fonte === 'CAR' ? 'car' : 'sigef'}">${esc(item.fonte)}</span><span class="gf-mun">${esc(item.municipio)}</span></div>
    <b class="gf-nome">${esc(window.valGeo.rotulo(item))}</b>
    <span class="gf-sub">Arquivos prontos para o Google Earth, GIS e GPS, com o memorial descritivo</span>
    <div class="im-exp-saida"><span class="gf-mais-tit">Saída do memorial (vértice V-001)</span>
      <div class="im-exp-op">${[['norte', 'Mais ao norte'], ['sul', 'Mais ao sul'], ['leste', 'Mais a leste'], ['oeste', 'Mais a oeste'], ['ponto', 'Ponto escolhido']].map(([v, r]) => `<label><input type="radio" name="im-exp-saida" value="${v}" ${EXP.saida === v ? 'checked' : ''}><span>${r}</span></label>`).join('')}</div>
      <div class="im-exp-ponto"><button type="button" class="btn small" data-exp-mapa>Clicar no mapa</button><input type="text" data-exp-coord placeholder="ou digite: -28.3051, -54.2632" value="${EXP.inicio ? `${EXP.inicio[0].toFixed(6)}, ${EXP.inicio[1].toFixed(6)}` : ''}" aria-label="Coordenada do ponto de saída (latitude, longitude)"></div>
    </div>
    <label class="im-exp-fonteuso"><span class="gf-mais-tit">Memorial descritivo</span><select data-exp-estilo>${ESTILOS_MEMORIAL.map(([v, r]) => `<option value="${v}" ${EXP.estilo === v ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label class="im-exp-fonteuso"><span class="gf-mais-tit">Uso do solo nos arquivos</span><select data-exp-uso>${FONTES_USO.map(([v, r]) => `<option value="${v}" ${EXP.uso === v ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <div class="im-exp-resumo" data-exp-resumo><p class="im-fm-carregando">Calculando perímetro e uso do solo…</p></div>
    <div class="im-exp-formatos">${FORMATOS_EXP.map(([f, r, s], i) => `<a class="im-exp-f ${i === 0 ? 'principal' : ''}" data-exp-f="${f}" href="#"${f === 'html' ? ' target="_blank" rel="noopener"' : ' download'}><b>${r}</b><small>${s}</small></a>`).join('')}</div>
    <p class="gf-mais-aviso">Perímetro do ${item.fonte === 'CAR' ? 'CAR (declarado pelo possuidor)' : 'SIGEF (certificado pelo INCRA)'}; uso do solo por satélite (MapBiomas, 30 m, ou PRODES do INPE). O memorial não substitui levantamento de profissional habilitado (ART/TRT).</p>`
  dialogo(el)
  const atualizar = () => {
    const sp = new URLSearchParams({ saida: EXP.saida === 'ponto' ? 'norte' : EXP.saida })
    if (EXP.saida === 'ponto' && EXP.inicio) sp.set('inicio', `${EXP.inicio[0]},${EXP.inicio[1]}`)
    if (EXP.uso) sp.set('uso', EXP.uso)
    if (EXP.estilo) sp.set('estilo', EXP.estilo)
    el.querySelectorAll('[data-exp-f]').forEach(a => { a.href = `/api/geo/exportar/${encodeURIComponent(item.id)}?formato=${a.dataset.expF}&${sp}` })
    resumoExportacao(el, item, sp)
  }
  el.addEventListener('change', e => {
    const u = e.target.closest('[data-exp-uso]'); if (u) { EXP.uso = u.value; atualizar(); return }
    const es = e.target.closest('[data-exp-estilo]'); if (es) { EXP.estilo = es.value; atualizar(); return }
    const r = e.target.closest('input[name="im-exp-saida"]')
    if (r) { EXP.saida = r.value; if (r.value === 'ponto' && !EXP.inicio) return pedirPontoNoMapa(item); atualizar() }
    const c = e.target.closest('[data-exp-coord]')
    if (c) { const v = c.value.split(/[,;\s]+/).filter(Boolean).map(x => Number(x.replace(',', '.'))); if (v.length === 2 && v.every(Number.isFinite) && Math.abs(v[0]) <= 90) { EXP.inicio = v; EXP.saida = 'ponto'; el.querySelector('input[value="ponto"]').checked = true; atualizar() } else V.toast('Coordenada inválida. Use latitude, longitude (ex.: -28.3051, -54.2632).', true) }
  })
  el.addEventListener('click', e => { if (e.target.closest('[data-exp-mapa]')) pedirPontoNoMapa(item) })
  atualizar()
}
// escolher o ponto de saída clicando no mapa: a janela fecha, o cursor vira mira e o clique reabre com o ponto
function pedirPontoNoMapa(item) {
  const map = V.state.map
  fecharDialogo(); map.closePopup()
  map.getContainer().classList.add('im-mirando')
  V.toast('Clique no mapa no ponto de saída do memorial (Esc cancela).')
  const fim = () => { map.getContainer().classList.remove('im-mirando'); map.off('click', clique); document.removeEventListener('keydown', esc_, true) }
  const clique = e => { L.DomEvent.stopPropagation(e); fim(); exportarImovel(item, { inicio: [e.latlng.lat, e.latlng.lng] }) }
  const esc_ = e => { if (e.key === 'Escape') { e.stopPropagation(); fim(); exportarImovel(item) } }
  setTimeout(() => { map.once('click', clique); document.addEventListener('keydown', esc_, true) }, 50)
}
async function resumoExportacao(el, item, sp) {
  const box = el.querySelector('[data-exp-resumo]'), seq = ++EXP.seq
  box.innerHTML = '<p class="im-fm-carregando">Calculando perímetro e uso do solo…</p>'
  try {
    const r = await V.api(`/api/geo/exportar/${encodeURIComponent(item.id)}?formato=resumo&${sp}`)
    if (seq !== EXP.seq) return
    const barraUso = r.uso ? `<div class="gf-cob-barra" role="img" aria-label="${esc(r.uso.classes.map(c => `${c.rotulo} ${fmt(c.pct, 1)}%`).join(', '))}">${r.uso.classes.map(c => `<i style="flex:${c.areaHa};background:${c.cor}" title="${esc(`${c.rotulo}: ${fmt(c.areaHa, 1)} ha`)}"></i>`).join('')}</div>` : ''
    const gruposUso = r.uso?.grupos?.length ? `<p class="im-exp-grupos">${r.uso.grupos.slice(0, 4).map(g => `<span><b>${esc(g.rotulo)}</b> ${fmt(g.areaHa, 1)} ha (${fmt(g.pct, g.pct < 1 ? 1 : 0)}%)</span>`).join('')}</p>` : ''
    const usoHtml = EXP.uso === '0' ? '' : r.uso ? `<span class="gf-mais-tit">Uso do solo · ${esc(r.uso.titulo || 'INPE, PRODES')}</span>${gruposUso}${barraUso}<div class="im-exp-uso">${r.uso.classes.map(c => `<div><i style="background:${c.cor}"></i><span>${esc(c.rotulo)}</span><b>${fmt(c.areaHa, 1)} ha</b><small>${fmt(c.pct, 1)}%</small></div>`).join('')}<small class="im-exp-fonte">${esc(r.uso.fonte)}${r.uso.parcial ? ' · parte das camadas não respondeu' : ''}</small></div>` : `<p class="gf-mais-vazio">Uso do solo indisponível agora${r.usoErro ? ` (${esc(r.usoErro)})` : ''}: os arquivos saem só com o perímetro.</p>`
    box.innerHTML = `<div class="gf-kpis"><div><span>Área</span><b>${fmt(r.areaHa, 2)} ha</b></div><div><span>Perímetro</span><b>${fmt(r.perimetroM / 1000, 2)} km</b></div><div><span>Vértices</span><b>${fmt(r.vertices)}</b></div></div>
      <p class="im-exp-v0">Saída no <b>${esc(r.saida.vertice)}</b> · UTM ${esc(r.fuso)} · ${r.glebas > 1 ? `${r.glebas} glebas · ` : ''}${r.confrontantes ? 'com confrontantes' : 'sem confrontantes (perímetro com muitos vértices)'}</p>${r.correcao ? `<p class="gf-aviso-dado">O desenho do registro tinha ${esc(r.correcao.texto)}: os arquivos saem com o polígono corrigido${r.correcao.partes > 1 ? ` em ${r.correcao.partes} partes` : ''}${r.correcao.removidoHa >= 0.01 ? `, sem ${fmt(r.correcao.removidoHa, 2)} ha de laços ou lascas` : ''}. Confira com o produtor.</p>` : ''}${usoHtml}`
    // marca o vértice de saída no mapa
    EXP.marca?.remove()
    EXP.marca = L.marker([r.saida.lat, r.saida.lng], { interactive: false, icon: L.divIcon({ className: 'im-exp-v0-wrap', html: '<span class="im-exp-v0-pin">V-001</span>', iconSize: [44, 20], iconAnchor: [22, 26] }) }).addTo(V.state.map)
    setTimeout(() => { EXP.marca?.remove(); EXP.marca = null }, 20000)
  } catch (e) { if (seq === EXP.seq) box.innerHTML = `<p class="im-fm-erro"><span>${esc(e.message)}</span></p>` }
}

window.valPesquisa = { exportarImovel, camadaExtra, extraAtiva: nome => Boolean(EXTRA[nome]?.on), camada, ativo: () => P.ativo, mostrarMunicipio, abrirProspecto, abrirEmpresa, abrirIA, fecharIA, iaAberta, perguntar }
