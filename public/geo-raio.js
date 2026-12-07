// VAL Geomap — raio de captação: o que cai num raio a partir de um ponto do mapa ou de um armazém. Grão (lavoura e
// potencial dos imóveis), a fatia que já está com produtores do VAL, a armazenagem da CONAB, faixas de distância, as
// maiores áreas sem cliente e os municípios. Abre pelo clique direito no mapa ("Raio de captação daqui") ou no clique
// num armazém da camada de armazéns. Carregado depois de geo-imersivo.js.
const V = window.valMapa
const esc = s => (V ? V.esc(s) : String(s ?? ''))
const fmt = (v, d = 0) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d }))
const tCurto = t => (t >= 1e6 ? `${fmt(t / 1e6, 1)} mi t` : t >= 1e3 ? `${fmt(t / 1e3, t >= 1e4 ? 0 : 1)} mil t` : `${fmt(t)} t`)
const haCurto = v => (v >= 1e6 ? `${fmt(v / 1e6, 1)} mi ha` : v >= 1e4 ? `${fmt(v / 1e3)} mil ha` : `${fmt(v)} ha`)
const potC = t => (window.valUnidade ? window.valUnidade.curto(t) : tCurto(t))
const ico = n => window.valImersivo?.ICO?.[n] || ''
const RAIOS = [10, 20, 30, 50]
const COR = { circulo: '#c8f25e', val: '#2d8cff', oport: '#e5a528', centro: '#0b2b27' }
const R = { centro: null, km: 30, nome: '', dados: null, camada: null, seq: 0, mover: false }

function gaveta() {
  let el = document.getElementById('im-raio')
  if (el) return el
  el = document.createElement('aside')
  el.id = 'im-raio'; el.className = 'im-fm im-raio'; el.hidden = true; el.tabIndex = -1
  el.setAttribute('aria-label', 'Raio de captação')
  document.getElementById('view-map').append(el)
  L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el)
  el.addEventListener('click', clique)
  // a ficha do município e o cartão do produtor ficam do mesmo lado: abrir um fecha o outro
  const fm = () => document.getElementById('im-fm'), det = document.getElementById('detail')
  const obs = new MutationObserver(() => { if ((fm() && !fm().hidden) || (det && !det.hidden)) fechar() })
  if (det) obs.observe(det, { attributes: true, attributeFilter: ['hidden'] })
  new MutationObserver(() => { if (fm()) obs.observe(fm(), { attributes: true, attributeFilter: ['hidden'] }) }).observe(document.getElementById('view-map'), { childList: true })
  if (fm()) obs.observe(fm(), { attributes: true, attributeFilter: ['hidden'] })
  return el
}

// abre o raio num ponto: { lat, lng, nome?, km? }
async function abrir({ lat, lng, nome = '', km } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return
  R.centro = [lat, lng]; R.nome = nome; if (km) R.km = km
  window.valImersivo?.fecharFichaMun?.()
  const det = document.getElementById('detail'); if (det && !det.hidden) det.hidden = true
  V.state.map.closePopup()
  const el = gaveta()
  el.hidden = false; el.scrollTop = 0
  document.getElementById('view-map').classList.add('com-ficha')
  await carregar()
}
async function carregar() {
  const el = gaveta(), seq = ++R.seq, [lat, lng] = R.centro
  el.innerHTML = `${topo()}<p class="im-fm-carregando" style="margin:18px">Somando imóveis, clientes e armazéns no raio…</p>`
  desenharCirculo(null)
  try {
    const d = await V.api(`/api/geo/raio?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}&km=${R.km}${R.nome ? `&nome=${encodeURIComponent(R.nome)}` : ''}`)
    if (seq !== R.seq) return
    R.dados = d; if (d.nome) R.nome = d.nome   // o servidor devolve o nome legível (armazém da CONAB vem em caixa alta)
    el.innerHTML = topo() + corpo(d)
    desenharCirculo(d)
  } catch (e) { if (seq === R.seq) el.innerHTML = `${topo()}<p class="im-fm-erro" style="margin:18px"><span>${esc(e.message)}</span></p>` }
}
function fechar() {
  const el = document.getElementById('im-raio'); if (!el || el.hidden) return
  el.hidden = true; R.seq++; R.dados = null
  R.camada?.remove(); R.camada = null
  if (!document.getElementById('im-fm') || document.getElementById('im-fm').hidden) document.getElementById('view-map').classList.remove('com-ficha')
  pararMover()
}

const titulo = () => R.nome || (R.dados?.municipios?.[0] ? `Perto de ${R.dados.municipios[0].municipio}` : 'Ponto escolhido')
const topo = () => `
  <header class="im-fm-topo">
    <div><span>Raio de captação · ${R.km} km</span><h2>${esc(titulo())}</h2><small class="im-raio-coord">${R.centro[0].toFixed(5)}, ${R.centro[1].toFixed(5)}</small></div>
    <button type="button" class="im-fm-x" data-raio-fechar title="Fechar (Esc)" aria-label="Fechar o raio de captação">${ico('fechar')}</button>
  </header>
  <div class="im-raio-km" role="group" aria-label="Tamanho do raio">${RAIOS.map(k => `<button type="button" data-raio-km="${k}" aria-pressed="${k === R.km}">${k} km</button>`).join('')}
    <button type="button" class="im-raio-mover" data-raio-mover title="Clique no mapa para mudar o centro">${ico('alvo')}<span>Mudar o centro</span></button></div>`

function frase(d) {
  const a = d.armazens, v = d.val, o = d.oportunidades
  const partes = [`Num raio de <b>${d.km} km</b> há ${fmt(d.imoveis.car)} imóveis no CAR, com <b>${fmt(d.imoveis.lavouraHa)} ha</b> de lavoura estimada e <b>${potC(d.potencialT.media)}</b> de potencial na safra média.`]
  partes.push(v.imoveis ? `O VAL tem <b>${fmt(v.fatiaPct, 1)}%</b> desse potencial, em ${fmt(v.imoveis)} ${v.imoveis === 1 ? 'imóvel vinculado' : 'imóveis vinculados'} de ${fmt(v.produtoresComArea)} ${v.produtoresComArea === 1 ? 'produtor' : 'produtores'}.` : 'Nenhuma área do raio está vinculada a produtor do VAL ainda.')
  if (a.capacidadeT) partes.push(`Os armazéns da CONAB no raio guardam ${tCurto(a.capacidadeT)}, <b>${fmt(a.coberturaPct)}% da safra possível</b>${a.coberturaPct < 100 ? ': falta armazém, o que ajuda quem compra na colheita' : ': sobra armazém, a disputa pelo grão é maior'}.`)
  else partes.push('Não há armazém da CONAB com endereço no raio.')
  if (o.total) partes.push(`${fmt(o.total)} imóveis sem cliente somam ${potC(o.potencialT)}.`)
  return partes.join(' ')
}
function corpo(d) {
  const a = d.armazens, v = d.val, o = d.oportunidades, pot = d.potencialT.media || 0
  const maxFaixa = Math.max(1, ...d.faixas.map(f => f.potencialT))
  return `
    <div class="im-fm-kpis tres">
      <div><span>Potencial</span><b>${potC(pot)}</b><small>safra média · ano bom ${potC(d.potencialT.anoBom)}</small></div>
      <div><span>Lavoura est.</span><b>${haCurto(d.imoveis.lavouraHa)}</b><small>${d.mapeado.lavouraHa ? `${haCurto(d.mapeado.sojaHa)} de soja no MapBiomas` : `${haCurto(d.imoveis.areaHa)} de imóveis`}</small></div>
      <div><span>Imóveis</span><b>${fmt(d.imoveis.car)}</b><small>no CAR${d.imoveis.sigefSemCar ? ` + ${fmt(d.imoveis.sigefSemCar)} SIGEF` : ''}</small></div>
      <div class="${v.fatiaPct >= 20 ? 'bom' : ''}"><span>Fatia do VAL</span><b>${fmt(v.fatiaPct, 1)}%</b><small>${fmt(v.produtoresComArea)} produtores com área${v.produtoresComPino > v.produtoresComArea ? ` · ${fmt(v.produtoresComPino)} com pino` : ''}</small></div>
      <div class="${a.coberturaPct != null && a.coberturaPct < 100 ? 'atencao' : ''}"><span>Armazéns</span><b>${tCurto(a.capacidadeT)}</b><small>${a.coberturaPct != null ? `${fmt(a.coberturaPct)}% da safra · ` : ''}${fmt(a.unidades)} unidades</small></div>
      <div><span>Sem cliente</span><b>${fmt(o.total)}</b><small>${potC(o.potencialT)}</small></div>
    </div>
    <p class="im-raio-frase">${frase(d)}</p>
    <div class="im-raio-fatia" role="img" aria-label="Potencial no raio: ${fmt(v.fatiaPct, 1)}% com o VAL"><i style="flex:${v.potencialT};background:${COR.val}"></i><i style="flex:${Math.max(0, pot - v.potencialT)};background:#dfe8e4"></i></div>
    <p class="im-raio-leg"><i style="background:${COR.val}"></i>com o VAL ${potC(v.potencialT)} <i style="background:#dfe8e4"></i>sem cliente ${potC(Math.max(0, pot - v.potencialT))}</p>
    <section class="im-fm-sec"><h3>Por distância do centro</h3>
      <table class="im-raio-t"><thead><tr><th>Faixa</th><th>Potencial</th><th class="n">VAL</th><th class="n">Armazéns</th></tr></thead><tbody>
      ${d.faixas.map(f => `<tr><td>${f.deKm}–${f.ateKm} km</td><td><div class="im-raio-barra"><i style="width:${(f.potencialT / maxFaixa * 100).toFixed(1)}%"></i><span>${potC(f.potencialT)}</span></div></td><td class="n">${f.potencialT ? `${fmt(f.valPotencialT / f.potencialT * 100)}%` : '—'}</td><td class="n">${f.armazemT ? tCurto(f.armazemT) : '—'}</td></tr>`).join('')}
      </tbody></table></section>
    ${secaoProdutores(d)}
    <section class="im-fm-sec"><h3>Maiores áreas sem cliente</h3>
      ${o.itens.length ? `<ol class="im-raio-lista">${o.itens.slice(0, 12).map((x, i) => `<li><button type="button" data-raio-imovel="${esc(x.id)}"><i class="im-raio-n">${i + 1}</i><span><b>${esc(x.nome || (x.fonte === 'CAR' ? `CAR …${x.car.slice(-8)}` : 'Parcela SIGEF'))}</b><small>${esc(x.municipio)} · ${fmt(x.areaHa)} ha · ${fmt(x.km, 1)} km${x.risco !== 'ok' ? ` · <em class="${x.risco}">${x.risco === 'critico' ? 'risco crítico' : 'atenção'}</em>` : ''}</small></span><b>${potC(x.potencialT)}</b></button></li>`).join('')}</ol>` : '<p class="gf-mais-vazio">Todas as áreas do raio já têm cliente do VAL.</p>'}
    </section>
    <section class="im-fm-sec"><h3>Armazéns no raio (CONAB)</h3>
      ${a.empresas.length ? `<ul class="im-fm-lista">${a.empresas.slice(0, 8).map(e => `<li><span class="badge">${esc(e.dono)}</span><span>${esc(e.nome)}<small style="display:block;color:var(--val-muted)">${fmt(e.unidades)} ${e.unidades === 1 ? 'unidade' : 'unidades'} · ${fmt(e.km, 1)} km</small></span><b>${tCurto(e.capacidadeT)}</b></li>`).join('')}</ul>
        <p class="im-raio-nota">Cooperativas ${tCurto(a.porDono.coop || 0)} · empresas ${tCurto(a.porDono.priv || 0)} · oficiais ${tCurto(a.porDono.ofic || 0)}. Armazém de pessoa física não tem endereço na CONAB e fica de fora.</p>` : '<p class="gf-mais-vazio">Nenhum armazém da CONAB com endereço no raio.</p>'}
    </section>
    ${v.produtores.length ? `<section class="im-fm-sec"><h3>Clientes do VAL no raio</h3><ul class="im-fm-lista">${v.produtores.slice(0, 10).map(p => `<li><span class="badge" style="background:#e5efff;color:#1555b0">VAL</span><a href="#" data-detail="${esc(p.id)}">${esc(p.nome)}</a><b>${potC(p.potencialT)}</b></li>`).join('')}</ul></section>` : ''}
    <section class="im-fm-sec"><h3>Municípios</h3><ul class="im-fm-lista">${d.municipios.slice(0, 8).map(m => `<li><span class="badge">${fmt(m.imoveis)}</span><span>${esc(m.municipio)}${m.valPotencialT ? `<small style="display:block;color:var(--val-muted)">VAL ${fmt(m.valPotencialT / Math.max(1, m.potencialT) * 100)}%</small>` : ''}</span><b>${potC(m.potencialT)}</b></li>`).join('')}</ul></section>
    <div class="gf-acoes im-raio-acoes"><a class="btn primary" href="${relatorioUrl()}" target="_blank" rel="noopener">${ico('doc')}<span>Relatório para imprimir</span></a></div>
    <p class="im-raio-nota" style="margin:10px 18px 22px">Imóveis contados pelo centro. Lavoura e potencial são estimativas calibradas pelo IBGE (PAM) em cada município; parcela SIGEF dentro de CAR e CAR repetido não somam duas vezes.</p>`
}
// produtores com pino no raio: os da base (verde) e os clientes do VAL (azul), na lista e no mapa
function secaoProdutores(d) {
  const p = d.produtores; if (!p) return ''
  const cli = p.clientesVal || []
  return `<section class="im-fm-sec"><h3>Produtores no raio</h3>
    <p class="im-raio-nota" style="margin:0 0 8px">${fmt(p.total)} produtores da base com pino somam ${potC(p.potencialT)}; ${fmt(p.naoClientes)} ainda não são clientes (${potC(p.potencialNaoClientesT)}).${cli.length ? ` ${fmt(cli.length)} ${cli.length === 1 ? 'cliente do VAL' : 'clientes do VAL'} com pino ou área no raio.` : ''}</p>
    ${p.itens.length ? `<ol class="im-raio-lista">${p.itens.slice(0, 15).map(x => `<li><button type="button" data-raio-prod="${esc(x.id)}"><i class="im-raio-n prod${x.cliente ? ' cli' : ''}">${x.tipo === 'empresa' ? 'E' : 'P'}</i><span><b>${esc(x.nome)}</b><small>${esc(x.municipio)} · ${fmt(x.km, 1)} km a ${esc(x.rumo)}${x.areaHa ? ` · ${fmt(x.areaHa)} ha` : ''}${x.cliente ? ' · <em class="cli">cliente</em>' : ''}</small></span><b>${x.potencialT ? potC(x.potencialT) : '—'}</b></button></li>`).join('')}</ol>` : '<p class="gf-mais-vazio">Nenhum produtor da base com pino no raio.</p>'}
    ${cli.length ? `<ul class="im-fm-lista" style="margin-top:8px">${cli.slice(0, 10).map(c => `<li><span class="badge" style="background:#e5efff;color:#1555b0">VAL</span><a href="#" data-detail="${esc(c.id)}">${esc(c.nome)}</a><b>${fmt(c.km, 1)} km</b></li>`).join('')}</ul>` : ''}
    ${p.naoClientes || cli.length ? `<div class="gf-acoes im-raio-roteiro"><span>Roteiro de visitas (ordem mais curta, ida e volta):</span>
      ${p.naoClientes ? `<a class="btn small" href="${roteiroUrl({ nc: 1 })}" target="_blank" rel="noopener">10 maiores não clientes</a>` : ''}
      ${cli.length ? `<a class="btn small ghost" href="${roteiroUrl({ quem: 'clientes' })}" target="_blank" rel="noopener">Clientes do VAL mais perto</a>` : ''}</div>` : ''}
  </section>`
}
// roteiro de visitas em PDF a partir do centro do raio (o nome da unidade vai junto para o título)
const roteiroUrl = extra => esc(`/api/geo/val/arquivo?${new URLSearchParams({ formato: 'pdf', tipo: 'roteiro', lat: R.centro[0].toFixed(6), lng: R.centro[1].toFixed(6), km: String(R.km), paradas: '10', ...(R.nome ? { nome: R.nome } : {}), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)])) })}`)
const relatorioUrl = () => `/relatorio.html?raio=${R.centro[0].toFixed(6)},${R.centro[1].toFixed(6)},${R.km}${R.nome ? `&nome=${encodeURIComponent(R.nome)}` : ''}`

function desenharCirculo(d) {
  const map = V.state.map
  R.camada?.remove()
  R.camada = L.layerGroup().addTo(map)
  const c = L.latLng(R.centro[0], R.centro[1])
  const circ = L.circle(c, { radius: R.km * 1000, color: COR.circulo, weight: 3, dashArray: '8 6', fillColor: COR.circulo, fillOpacity: 0.06, interactive: false }).addTo(R.camada)
  for (const f of d?.faixas?.slice(0, -1) || []) L.circle(c, { radius: f.ateKm * 1000, color: '#ffffff', weight: 1.2, opacity: 0.75, dashArray: '3 6', fill: false, interactive: false }).addTo(R.camada)
  L.marker(c, { interactive: false, icon: L.divIcon({ className: 'im-raio-centro', html: `<span>${ico('alvo')}</span>`, iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(R.camada)
  for (const [i, x] of (d?.oportunidades?.itens || []).slice(0, 12).entries()) {
    if (!x.ponto) continue
    L.marker([x.ponto[1], x.ponto[0]], { icon: L.divIcon({ className: 'im-raio-num', html: String(i + 1), iconSize: [22, 22] }), title: `${x.nome || 'Sem nome'} · ${potC(x.potencialT)}` })
      .on('click', () => abrirImovel(x.id)).addTo(R.camada)
  }
  for (const x of d?.produtores?.itens || []) {
    if (!x.ponto) continue
    L.circleMarker([x.ponto[1], x.ponto[0]], { radius: 6, weight: 1.8, color: '#0b2b27', fillColor: x.cliente ? '#2d8cff' : '#c8f25e', fillOpacity: 0.95 })
      .bindTooltip(`<b>${esc(x.nome)}</b><span>${x.tipo === 'empresa' ? 'Empresa' : 'Pessoa'} · ${esc(x.municipio)} · ${fmt(x.km, 1)} km${x.potencialT ? ` · ~${potC(x.potencialT)}` : ''}${x.cliente ? ' · cliente VAL' : ''}</span>`, { className: 'im-tip', direction: 'top', offset: [0, -6] })
      .on('click', () => window.valPesquisa?.abrirProspecto(x.id, x, { voar: true })).addTo(R.camada)
  }
  for (const c of d?.produtores?.clientesVal || []) {
    if (!c.ponto) continue
    L.circleMarker([c.ponto[1], c.ponto[0]], { radius: 7, weight: 2, color: '#fff', fillColor: '#2d8cff', fillOpacity: 0.95 })
      .bindTooltip(`<b>${esc(c.nome)}</b><span>Cliente do VAL · ${fmt(c.km, 1)} km</span>`, { className: 'im-tip', direction: 'top', offset: [0, -6] })
      .on('click', () => V.showDetail(c.id)).addTo(R.camada)
  }
  // a gaveta cobre a direita (no celular, a parte de baixo): o círculo fica no resto do mapa
  const larga = innerWidth > 900
  if (!d) map.fitBounds(circ.getBounds(), { paddingTopLeft: [30, 70], paddingBottomRight: larga ? [470, 30] : [20, Math.round(innerHeight * 0.55)], maxZoom: 13 })
}
async function abrirImovel(id) {
  try {
    const fc = await V.api(`/api/geo/imoveis/${encodeURIComponent(id)}`)
    const p = fc.features?.[0]?.properties; if (p) window.valGeo?.mostrarImovel(p)
  } catch (e) { V.toast(e.message, true) }
}
function clique(e) {
  if (e.target.closest('[data-raio-fechar]')) return fechar()
  const k = e.target.closest('[data-raio-km]'); if (k) { R.km = Number(k.dataset.raioKm); return carregar() }
  if (e.target.closest('[data-raio-mover]')) return comecarMover()
  const im = e.target.closest('[data-raio-imovel]'); if (im) return abrirImovel(im.dataset.raioImovel)
  const pr = e.target.closest('[data-raio-prod]')
  if (pr) { const x = R.dados?.produtores?.itens.find(y => y.id === pr.dataset.raioProd); if (x) window.valPesquisa?.abrirProspecto(x.id, x, { voar: true }) }
}
// mudar o centro: o próximo clique no mapa vira o centro
function comecarMover() {
  const map = V.state.map
  R.mover = true; map.getContainer().classList.add('im-mirando')
  V.toast('Clique no mapa no novo centro do raio (Esc cancela).')
  setTimeout(() => map.once('click', ev => { if (!R.mover) return; pararMover(); R.centro = [ev.latlng.lat, ev.latlng.lng]; R.nome = ''; carregar() }), 50)
}
function pararMover() { R.mover = false; V.state.map?.getContainer().classList.remove('im-mirando') }
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  if (R.mover) { pararMover(); return }
  const el = document.getElementById('im-raio'); if (el && !el.hidden && !document.querySelector('.modal:not([hidden])')) fechar()
})
// unidade t/sc mudou: redesenha com os mesmos dados
window.addEventListener('geo:unidade', () => { const el = document.getElementById('im-raio'); if (R.dados && el && !el.hidden) { el.innerHTML = topo() + corpo(R.dados) } })

// ---------------------------------------------------------------------------------------------
// Unidades de referência: as do VAL e as de concorrentes. Ficam no mapa (losango verde = VAL, vermelho = concorrente);
// o clique abre o raio em volta. A VAL (IA) acha pelo nome: "produtores a 30 km da unidade de Santo Ângelo".
// ---------------------------------------------------------------------------------------------
const U = { camada: null, itens: [] }
const COR_UNIDADE = { val: ['#0b2b27', '#c8f25e'], concorrente: ['#7a1f1f', '#ff8a7a'] }
function iconeUnidade(u) {
  const [borda, fundo] = COR_UNIDADE[u.tipo] || COR_UNIDADE.val
  return L.divIcon({ className: 'raio-unidade', html: `<span style="background:${fundo};border-color:${borda}"></span><b>${esc(u.nome)}</b>`, iconSize: [18, 18], iconAnchor: [9, 9] })
}
async function carregarUnidades() {
  const map = V.state.map; if (!map) return
  try { U.itens = (await V.api('/api/geo/unidades')).itens || [] } catch { U.itens = [] }
  U.camada?.remove()
  if (!map.getPane('raioUnidades')) { map.createPane('raioUnidades'); map.getPane('raioUnidades').style.zIndex = 640 }
  U.camada = L.layerGroup().addTo(map)
  for (const u of U.itens) {
    const id = u.id.slice(2)
    L.marker([u.ponto[1], u.ponto[0]], { pane: 'raioUnidades', icon: iconeUnidade(u), title: `${u.nome} · ${u.rotulo}` })
      .bindPopup(() => {
        const el = document.createElement('div'); el.className = 'raio-unidade-pop'
        el.innerHTML = `<b>${esc(u.nome)}</b><small>${esc(u.rotulo)}${u.municipio ? ` · ${esc(u.municipio)}` : ''}</small>${u.obs ? `<p>${esc(u.obs)}</p>` : ''}
          <div class="raio-unidade-acoes">${RAIOS.map(k => `<button type="button" class="btn small" data-u-raio="${k}">${k} km</button>`).join('')}</div>
          <button type="button" class="btn small ghost danger" data-u-excluir>Excluir unidade</button>`
        el.addEventListener('click', async ev => {
          const k = ev.target.closest('[data-u-raio]'); if (k) { V.state.map.closePopup(); return abrir({ lat: u.ponto[1], lng: u.ponto[0], nome: u.nome, km: Number(k.dataset.uRaio) }) }
          if (ev.target.closest('[data-u-excluir]')) {
            if (!confirm(`Excluir a unidade "${u.nome}" do mapa?`)) return
            try { await V.api(`/api/geo/unidades/${encodeURIComponent(id)}`, { method: 'DELETE' }); V.state.map.closePopup(); V.toast('Unidade excluída.'); carregarUnidades() } catch (e2) { V.toast(e2.message, true) }
          }
        })
        return el
      }, { className: 'raio-unidade-popup' }).addTo(U.camada)
  }
}
// "Marcar unidade aqui" (clique direito no mapa): nome e se é do VAL ou de concorrente
function marcarUnidade({ lat, lng, municipio = '' }) {
  const map = V.state.map
  const el = document.createElement('form'); el.className = 'raio-unidade-form'
  el.innerHTML = `<b>Nova unidade</b>
    <label>Nome<input name="nome" required maxlength="80" placeholder="Ex.: Unidade Santo Ângelo, Cotrijal Ijuí"></label>
    <label>De quem<select name="tipo"><option value="val">Do VAL</option><option value="concorrente">Concorrente</option></select></label>
    <label>Observação<input name="obs" maxlength="300" placeholder="Opcional: capacidade, contato, horário"></label>
    <small>${lat.toFixed(5)}, ${lng.toFixed(5)}${municipio ? ` · ${esc(municipio)}` : ''}</small>
    <button type="submit" class="btn small primary">Salvar unidade</button>`
  el.addEventListener('submit', async ev => {
    ev.preventDefault()
    const f = new FormData(el)
    try {
      await V.api('/api/geo/unidades', { method: 'POST', body: { nome: f.get('nome'), tipo: f.get('tipo'), obs: f.get('obs'), lat, lng, municipio } })
      map.closePopup(); V.toast('Unidade salva. Clique nela para o raio de captação, ou pergunte à VAL pelos produtores em volta.')
      carregarUnidades()
    } catch (e) { V.toast(e.message, true) }
  })
  L.popup({ className: 'raio-unidade-popup', maxWidth: 280 }).setLatLng([lat, lng]).setContent(el).openOn(map)
  setTimeout(() => el.querySelector('input[name="nome"]')?.focus(), 60)
}
// o mapa nasce depois: espera ele existir para desenhar as unidades
;(function esperarMapa(n = 0) { if (V?.state?.map) carregarUnidades(); else if (n < 80) setTimeout(() => esperarMapa(n + 1), 250) })()

window.valRaio = { abrir, fechar, marcarUnidade, carregarUnidades }
