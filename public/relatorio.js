// VAL Geomap — relatórios para imprimir ou salvar em PDF.
//   /relatorio.html?produtor=<id>     ficha do produtor: áreas, potencial, porte, socioambiental, histórico, documentos
//   /relatorio.html?municipio=<nome>  município: potencial, mercado, porte dos imóveis, carteira, oportunidades, alertas
//   /relatorio.html?eudr=<produtor>   dossiê EUDR: parecer por área e o arquivo GeoJSON para o TRACES
//   /relatorio.html?eudr=areas&ids=a,b  dossiê EUDR de áreas avulsas (card do imóvel, seleção no mapa)
const $ = s => document.querySelector(s)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmt = (v, d = 0) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d }))
const dataBr = s => { if (!s) return '—'; const d = new Date(s); return Number.isNaN(+d) ? String(s) : d.toLocaleDateString('pt-BR') }
const dataHora = s => new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
const NIVEL = { critico: 'Crítico', atencao: 'Atenção', ok: 'Sem alerta' }
const COR_NIVEL = { critico: '#d92d20', atencao: '#e5a528', ok: '#00c896' }
const selo = n => `<span class="selo ${esc(n || 'ok')}">${NIVEL[n || 'ok']}</span>`
const CATEG = { matricula: 'Matrícula', car: 'CAR', kml: 'KML / mapa', laudo: 'Laudo', contrato: 'Contrato', outro: 'Outro' }
const RESULTADO = { positive: 'Positivo', neutral: 'Neutro', negative: 'Negativo' }
const PORTES = [['minifundio', 'Minifúndio (< 1 MF)'], ['pequeno', 'Pequeno (1 a 4 MF)'], ['medio', 'Médio (4 a 15 MF)'], ['grande', 'Grande (> 15 MF)'], ['sem', 'Sem módulo no CAR']]
const params = new URLSearchParams(location.search)
let rot = {}

async function api(caminho) {
  const r = await fetch(caminho, { credentials: 'same-origin' })
  const corpo = r.headers.get('content-type')?.includes('json') ? await r.json() : null
  if (!r.ok) throw Object.assign(new Error(corpo?.error || `Erro ${r.status}`), { status: r.status })
  return corpo
}
const aviso = (texto, erro) => { $('#relatorio').innerHTML = `<p class="aviso${erro ? ' erro' : ''}">${texto}</p>`; $('#estado').textContent = '' }
const pronto = () => { $('#estado').textContent = 'Pronto para imprimir. Na janela de impressão, escolha “Salvar como PDF” para gerar o arquivo.'; $('#imprimir').disabled = false }
$('#imprimir').onclick = () => window.print()

async function iniciar() {
  try {
    const s = await api('/api/session')
    if (s.protected && !s.authenticated) return aviso('Entre no <a href="/">VAL Geomap</a> com a senha e abra o relatório de novo.', true)
    const boot = await api('/api/bootstrap')
    for (const g of ['commodities', 'relationships', 'intentStatuses', 'interactionKinds', 'priceUnits']) rot[g] = Object.fromEntries((boot.catalog?.[g] || []).map(i => [i.value, i.label]))
    if (params.get('raio')) await relatorioRaio(params.get('raio'), params.get('nome') || '')
    else if (params.has('carteira')) await painelCarteira()
    else if (params.get('eudr')) await dossieEudr(params.get('eudr'), params.get('ids'))
    else if (params.get('produtor')) await relatorioProdutor(params.get('produtor'), boot)
    else if (params.get('municipio')) await relatorioMunicipio(params.get('municipio'))
    else aviso('Abra o relatório pelo cadastro do produtor ou pelo painel do mapa do VAL Geomap.')
  } catch (e) { aviso(esc(e.message), true) }
}

// ---------------------------------------------------------------------------------------------
// Peças comuns
// ---------------------------------------------------------------------------------------------
const cabecalho = (tipo, titulo, meta) => `<header class="cabecalho">
  <div class="marca"><img class="simbolo" src="/brand/val-symbol-official.png" alt=""><img class="palavra" src="/brand/val-wordmark-only-official.png" alt="VAL"><span>Geomap</span></div>
  <div class="titulo"><div class="tipo">${esc(tipo)}</div><h1>${esc(titulo)}</h1><div class="meta">${meta.filter(Boolean).map(m => `<span>${esc(m)}</span>`).join('')}</div></div></header>`
const kpi = (rotulo, valor, detalhe, html, classe = '') => `<div class="kpi ${classe}"><div class="rot">${esc(rotulo)}</div><div class="val">${html ? valor : esc(valor)}</div><div class="det">${esc(detalhe || '')}</div></div>`
function rodape(base, extra = []) {
  const fontes = [...(base?.fontes || []), ...(base?.camadas?.fontes || [])].filter(f => f && !/Gerado por ferramentas/.test(f))
  return `<footer class="rodape">
    <p><b>Fontes:</b></p><ul>${fontes.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
    <p>Base de imóveis de ${dataBr(base?.geradoEm)}${base?.camadas ? `; camadas socioambientais de ${dataBr(base.camadas.geradoEm)}` : ''}. Região: ${esc(base?.regiao || '')}.</p>
    <p>Lavoura e potencial são estimativas: área do CAR calibrada pela lavoura de verão do IBGE no município e rendimentos do PAM 2021–2025: o potencial é o da safra média (com as secas); ano bom = média dos 2 melhores anos. A análise socioambiental é uma triagem automática com dados públicos; não substitui a análise documental nem a consulta às listas oficiais no dia da negociação.</p>
    ${extra.map(t => `<p>${t}</p>`).join('')}
    <p>Gerado pelo VAL Geomap em ${dataHora(new Date())}.</p></footer>`
}
// lista longa de matrículas (imóvel com várias glebas): as 4 primeiras e quantas faltam
const matriculas = s => { const l = String(s || '').split(/\s*[;,]\s*/).filter(Boolean); return !l.length ? '—' : l.length <= 4 ? l.join('; ') : `${l.slice(0, 4).join('; ')} +${l.length - 4}` }
const rotuloImovel = i => i.nome || (i.car ? `CAR ${i.car}` : i.parcela ? `Parcela SIGEF ${i.parcela.slice(0, 8)}…` : i.id)
function blocoMotivos(motivos) {
  if (!motivos.length) return '<p class="nota">Nenhum apontamento nas camadas consultadas.</p>'
  return `<ul class="motivos">${motivos.map(m => `<li>${selo(m.nivel)}<div>${esc(m.texto)}<small>${m.imovel ? `${esc(m.imovel)} · ` : ''}fonte: ${esc(m.fonte)}</small></div></li>`).join('')}</ul>`
}
async function aguardarMapa(camadaFundo) {
  // espera os ladrilhos carregarem (para a impressão sair com o mapa), com limite de tempo
  await new Promise(ok => { let feito = false; const fim = () => { if (!feito) { feito = true; ok() } }; camadaFundo.once('load', fim); setTimeout(fim, 7000) })
}
function novoMapa() {
  // mapa de relatório: a roda do mouse rola a página, não dá zoom
  const mapa = L.map('mapa', { zoomControl: false, attributionControl: true, zoomSnap: 0.25, fadeAnimation: false, zoomAnimation: false, scrollWheelZoom: false })
  const fundo = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics' }).addTo(mapa)
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, opacity: 0.8 }).addTo(mapa)
  return { mapa, fundo }
}
const numero = (n, classe = '') => L.divIcon({ className: `rotulo-num ${classe}`, html: String(n), iconSize: [22, 22] })

// ---------------------------------------------------------------------------------------------
// Relatório do produtor
// ---------------------------------------------------------------------------------------------
async function relatorioProdutor(id, boot) {
  const d = await api(`/api/geo/relatorio/produtor?producerId=${encodeURIComponent(id)}`)
  const p = d.produtor, sc = (boot.scored || []).find(s => s.producerId === id), pot = d.potencial, sa = d.socioambiental
  const areas = d.vinculos.filter(v => v.imovel).map((v, i) => ({ ...v.imovel, n: i + 1 }))
  document.title = `${p.name} · Relatório do produtor · VAL Geomap`
  $('#relatorio').innerHTML = `
    ${cabecalho('Relatório do produtor', p.name, [p.municipality ? `${p.municipality}${p.uf ? '/' + p.uf : ''}` : '', p.consultant ? `Consultor: ${p.consultant}` : '', `Emitido em ${dataHora(d.geradoEm)}`])}
    <section class="kpis">
      ${kpi('Áreas vinculadas', fmt(d.imoveisContados), `${fmt(pot.areaHa)} ha no registro`)}
      ${kpi('Lavoura estimada', `${fmt(pot.lavouraHa)} ha`, 'calibrada pelo IBGE')}
      ${kpi('Potencial na safra média', `${fmt(pot.media)} t`, `ano bom: ${fmt(pot.anoBom)} t`)}
      ${kpi('Porte', d.porte ? d.porte.rotulo : '—', d.porte ? `${fmt(d.porte.modulos, 1)} módulos fiscais` : 'sem áreas vinculadas')}
      ${kpi('Socioambiental', selo(sa.nivel), sa.imoveisAnalisados ? `${sa.motivos.length} apontamento${sa.motivos.length === 1 ? '' : 's'} em ${sa.imoveisAnalisados} área${sa.imoveisAnalisados === 1 ? '' : 's'}` : 'sem áreas para analisar', true, sa.imoveisAnalisados ? `nivel-${sa.nivel}` : '')}
    </section>
    <section><p class="resumo">${resumoProdutor(p, d, sc)}</p></section>
    ${areas.length ? `<section><h2>Áreas no CAR e no SIGEF</h2><div class="mapa" id="mapa"></div><div class="tabela-rolavel">${tabelaAreas(areas)}</div></section>`
      : '<section><h2>Áreas</h2><p class="nota">Nenhuma área vinculada. Vincule as áreas no VAL Geomap (Completar produtores, ou busca por nome e matrícula) para o relatório trazer mapa, potencial e análise socioambiental.</p></section>'}
    <section class="duas">
      <div><h2>Potencial de grãos</h2>${tabelaPotencial(pot, d.municipio)}</div>
      <div><h2>Cadastro comercial</h2>${fichaComercial(p, sc, d.porte)}</div>
    </section>
    <section><h2>Análise socioambiental</h2>${sa.imoveisAnalisados ? `<p>Resultado: ${selo(sa.nivel)} nas ${sa.imoveisAnalisados} área${sa.imoveisAnalisados === 1 ? '' : 's'} vinculada${sa.imoveisAnalisados === 1 ? '' : 's'}. Camadas cruzadas: desmatamento e supressão de vegetação nativa (INPE PRODES, desde 2009), terras indígenas, unidades de conservação e embargos (IBAMA, ICMBio).</p>${blocoMotivos(sa.motivos)}` : '<p class="nota">Sem áreas vinculadas para analisar.</p>'}</section>
    <section><h2>Histórico comercial</h2>${historico(d.interacoes, d.intencoes)}</section>
    <section><h2>Documentos anexados</h2>${documentos(d.documentos)}</section>
    ${rodape(d.base)}`
  if (areas.length) await mapaProdutor(areas)
  pronto()
}
// resumo executivo em uma frase corrida, com os números que importam para a negociação
function resumoProdutor(p, d, sc) {
  const pot = d.potencial, sa = d.socioambiental
  if (!d.imoveisContados) return `<b>${esc(p.name)}</b> ainda não tem áreas vinculadas no VAL Geomap. ${sc ? `Prioridade comercial: ${esc(sc.priority?.label || '')} (score ${fmt(sc.score)}/100).` : ''} Vincule as áreas (Completar produtores ou busca por nome e matrícula) para calcular lavoura, potencial e análise socioambiental.`
  const principal = sa.motivos[0]
  return `<b>${esc(p.name)}</b> tem ${d.imoveisContados} área${d.imoveisContados === 1 ? '' : 's'} vinculada${d.imoveisContados === 1 ? '' : 's'} (${fmt(pot.areaHa)} ha no registro), com <b>${fmt(pot.lavouraHa)} ha de lavoura estimada</b> e potencial de <b>${fmt(pot.media)} t na safra média</b> (${fmt(pot.anoBom)} t em ano bom). `
    + (d.porte ? `Porte: ${esc(d.porte.rotulo.toLowerCase())}, ${fmt(d.porte.modulos, 1)} módulos fiscais. ` : '')
    + (sa.nivel === 'ok' ? 'Triagem socioambiental <b>sem alerta</b> nas camadas consultadas.' : `Triagem socioambiental <b>${NIVEL[sa.nivel].toLowerCase()}</b>${principal ? `: ${esc(principal.texto.charAt(0).toLowerCase() + principal.texto.slice(1))}` : ''}${sa.motivos.length > 1 ? ` (e mais ${sa.motivos.length - 1})` : ''}.`)
    + (sc ? ` Prioridade comercial: ${esc(sc.priority?.label || '')}, score ${fmt(sc.score)}/100.` : '')
}
function tabelaAreas(areas) {
  const s = areas.filter(i => (!i.dentroDoCar || !areas.some(o => o.id === i.dentroDoCar)) && (!i.repeteCar || !areas.some(o => o.id === i.repeteCar))).reduce((t, i) => ({ a: t.a + (i.areaHa || 0), l: t.l + (i.lavouraHa || 0), p: t.p + (i.potencialT?.media || 0) }), { a: 0, l: 0, p: 0 })
  return `<table class="t-areas"><thead><tr><th>#</th><th>Imóvel</th><th>Município</th><th class="n">Área (ha)</th><th class="n">Lavoura (ha)</th><th class="n">Potencial (t)</th><th>Matrícula · cartório</th><th>CAR</th><th class="n">MF</th><th>Socioamb.</th></tr></thead>
    <tbody>${areas.map(i => `<tr><td><span class="num">${i.n}</span></td>
      <td><b>${esc(rotuloImovel(i))}</b><small>${esc(i.fonte)}${i.dentroDoCar ? ' · parcela dentro de um CAR' : ''}${i.car && i.nome ? ` · ${esc(i.car)}` : ''}</small></td>
      <td>${esc(i.municipio)}</td><td class="n">${fmt(i.areaHa, 1)}</td><td class="n">${fmt(i.lavouraHa, 1)}</td><td class="n">${fmt(i.potencialT?.media)}</td>
      <td>${esc(matriculas(i.matricula))}${i.cns ? `<small>CNS ${esc(String(i.cns).split(/[;,]/)[0])}</small>` : ''}</td>
      <td>${esc(i.situacao || '—')}</td><td class="n">${fmt(i.modulosFiscais, 1)}</td><td>${selo(i.socioambiental?.nivel)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td></td><td colspan="2" title="Parcela SIGEF dentro de um CAR também vinculado não soma duas vezes">Total</td><td class="n">${fmt(s.a)}</td><td class="n">${fmt(s.l)}</td><td class="n">${fmt(s.p)}</td><td colspan="4"></td></tr></tfoot></table>`
}
function tabelaPotencial(pot, mun) {
  const m = mun?.mercado
  const maior = Math.max(1, pot.soja || 0, pot.milho || 0, pot.trigo || 0)
  const linha = (c, nome) => `<tr><td>${nome}</td><td class="n">${fmt(pot[c])}</td><td style="width:28%"><span class="barra-cult" style="width:${((pot[c] || 0) / maior * 100).toFixed(1)}%"></span></td><td class="n">${m ? `${fmt(m[c]?.bom, 2)} / ${fmt(m[c]?.med, 2)} / ${fmt(m[c]?.seca, 2)}` : '—'}</td></tr>`
  return `<table><thead><tr><th>Cultura</th><th class="n">Ano bom (t)</th><th></th><th class="n">Rend. bom / médio / pior (t/ha)</th></tr></thead>
    <tbody>${linha('soja', 'Soja (verão)')}${linha('milho', 'Milho (verão)')}${linha('trigo', 'Trigo (inverno)')}</tbody>
    <tfoot><tr><td>Total</td><td class="n">${fmt(pot.media)}</td><td></td><td class="n">ano bom: ${fmt(pot.anoBom)} t</td></tr></tfoot></table>
    <p class="nota">Mix de culturas e rendimentos de ${esc(mun?.nome || 'município')} no IBGE (PAM 2021–2025)${mun?.moduloFiscalHa ? `; módulo fiscal de ${fmt(mun.moduloFiscalHa)} ha` : ''}.</p>`
}
function fichaComercial(p, sc, porte) {
  const linhas = [
    ['Relacionamento', rot.relationships?.[p.relationship] || p.relationship],
    ['Prioridade', sc ? `${sc.priority?.label || ''} · score ${fmt(sc.score)}/100` : ''],
    ['Próxima ação', sc?.nextAction],
    ['Culturas', (p.cultures || []).map(c => rot.commodities?.[c] || c).join(', ')],
    ['Safra', p.season],
    ['Área cadastrada', p.areaHa != null ? `${fmt(p.areaHa)} ha` : ''],
    ['Volume estimado', p.estimatedVolumeT != null ? `${fmt(p.estimatedVolumeT)} ${p.volumeUnit === 'sc' ? 'sc' : 't'}` : ''],
    ['Produtividade', p.productivityScHa != null ? `${fmt(p.productivityScHa)} sc/ha` : ''],
    ['Armazenagem', p.storageCapacityT != null ? `${fmt(p.storageCapacityT)} t` : ''],
    ['Frete', p.freight],
    ['Porte e crédito', porte ? `${porte.rotulo} · ${porte.credito}` : ''],
    ['Telefone', p.phone],
    ['Último contato', p.lastContactAt ? dataBr(p.lastContactAt) : ''],
    ['Observações', p.notes ? String(p.notes).slice(0, 400) : '']
  ].filter(([, v]) => v !== undefined && v !== null && v !== '')
  return `<dl class="ficha">${linhas.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
}
function historico(inter, intents) {
  const ti = inter.length ? `<h3>Interações (${inter.length})</h3><table><thead><tr><th>Data</th><th>Tipo</th><th>Resultado</th><th>Anotação</th></tr></thead><tbody>${inter.slice(0, 15).map(x => `<tr><td>${dataBr(x.occurredAt)}</td><td>${esc(rot.interactionKinds?.[x.kind] || x.kind)}</td><td>${esc(RESULTADO[x.outcome] || '')}</td><td>${esc(String(x.notes || '').slice(0, 220))}</td></tr>`).join('')}</tbody></table>` : '<p class="nota">Nenhuma interação registrada.</p>'
  const tn = intents.length ? `<h3>Intenções comerciais (${intents.length})</h3><table><thead><tr><th>Cultura</th><th>Direção</th><th class="n">Volume (t)</th><th class="n">Preço-alvo</th><th>Situação</th><th>Registro</th></tr></thead><tbody>${intents.slice(0, 15).map(x => `<tr><td>${esc(rot.commodities?.[x.commodity] || x.commodity)}</td><td>${x.direction === 'buy' ? 'Compra' : 'Venda'}</td><td class="n">${fmt(x.volumeT)}</td><td class="n">${x.targetPrice ? `${fmt(x.targetPrice, 2)} ${esc(rot.priceUnits?.[x.priceUnit] || x.priceUnit || '')}` : '—'}</td><td>${esc(rot.intentStatuses?.[x.status] || x.status)}</td><td>${dataBr(x.observedAt || x.createdAt)}</td></tr>`).join('')}</tbody></table>` : '<p class="nota">Nenhuma intenção comercial registrada.</p>'
  return ti + tn
}
function documentos(docs) {
  if (!docs.length) return '<p class="nota">Nenhum documento anexado. Anexe matrícula, KML ou laudos no cadastro do produtor, na seção Documentos.</p>'
  return `<table><thead><tr><th>Arquivo</th><th>Tipo</th><th>Descrição</th><th>Anexado em</th><th class="n">Tamanho</th></tr></thead><tbody>${docs.map(x => `<tr><td><a href="/api/geo/documentos/${encodeURIComponent(x.id)}">${esc(x.nome)}</a></td><td>${esc(CATEG[x.categoria] || x.categoria)}</td><td>${esc(x.descricao || '')}</td><td>${dataBr(x.createdAt)}</td><td class="n">${x.size < 1024 ? `${x.size} B` : x.size < 1048576 ? `${fmt(x.size / 1024)} KB` : `${fmt(x.size / 1048576, 1)} MB`}</td></tr>`).join('')}</tbody></table>`
}
async function mapaProdutor(areas) {
  const { mapa, fundo } = novoMapa()
  const grupo = L.featureGroup().addTo(mapa)
  for (const a of areas) {
    try {
      const fc = await api(`/api/geo/imoveis/${encodeURIComponent(a.id)}`)
      const f = fc.features.find(x => x.id === a.id) || fc.features[0]
      const cor = COR_NIVEL[a.socioambiental?.nivel || 'ok']
      L.geoJSON(f, { style: { color: cor, weight: 2.5, fillColor: cor, fillOpacity: 0.22, dashArray: a.dentroDoCar ? '4 3' : null } }).addTo(grupo)
    } catch { /* imóvel fora da base atual */ }
    L.marker([a.ponto[1], a.ponto[0]], { icon: numero(a.n) }).addTo(grupo)
  }
  if (grupo.getLayers().length) mapa.fitBounds(grupo.getBounds(), { padding: [24, 24], maxZoom: 15 })
  await aguardarMapa(fundo)
}

// ---------------------------------------------------------------------------------------------
// Relatório do município
// ---------------------------------------------------------------------------------------------
async function relatorioMunicipio(nome) {
  const d = await api(`/api/geo/relatorio/municipio?municipio=${encodeURIComponent(nome)}`)
  const m = d.municipio, i = d.imoveis, c = d.cobertura, sa = d.socioambiental
  document.title = `${m.nome} · Relatório do município · VAL Geomap`
  const oport = d.oportunidades.map((x, k) => ({ ...x, n: k + 1 }))
  $('#relatorio').innerHTML = `
    ${cabecalho('Relatório do município', `${m.nome}/RS`, [`Código IBGE ${m.codigoIbge}`, m.moduloFiscalHa ? `Módulo fiscal: ${fmt(m.moduloFiscalHa)} ha` : '', `Emitido em ${dataHora(d.geradoEm)}`])}
    <section class="kpis">
      ${kpi('Imóveis no CAR', fmt(i.car), `${fmt(i.areaCarHa)} ha declarados`)}
      ${kpi('Parcelas SIGEF', fmt(i.sigef), `${fmt(i.carComNome)} CAR com nome do SIGEF`)}
      ${kpi('Lavoura de verão', `${fmt(i.lavouraHa)} ha`, 'IBGE PAM 2025')}
      ${kpi('Potencial de grãos', `${fmt(i.potencialMediaT)} t`, `safra média · ano bom: ${fmt(i.potencialAnoBomT)} t`)}
      ${kpi('Cobertura VAL', `${fmt(c.percentual, 1)}%`, `${fmt(c.imoveisVinculados)} imóveis · ${fmt(c.potencialMediaT ?? c.potencialAnoBomT)} t`)}
    </section>
    <section><p class="resumo">${resumoMunicipio(d, oport)}</p></section>
    <section><h2>Mercado: IBGE e Banco Central</h2>${tabelaMercado(m.mercado)}</section>
    <section><h2>Porte dos imóveis (Lei 8.629/93)</h2>${tabelaPortes(d.portes)}</section>
    <section><h2>Mapa</h2><div class="mapa" id="mapa"></div><p class="nota">Números em laranja: os maiores imóveis sem produtor do VAL (tabela a seguir). Contorno: limite municipal do IBGE.</p></section>
    <section><h2>Maiores oportunidades: imóveis sem produtor do VAL</h2><div class="tabela-rolavel">${tabelaOportunidades(oport)}</div></section>
    <section><h2>Carteira do VAL no município</h2><div class="tabela-rolavel">${tabelaCarteira(d.carteira)}</div></section>
    <section><h2>Análise socioambiental</h2><p>${selo('critico')} ${fmt(sa.critico)} imóveis &nbsp; ${selo('atencao')} ${fmt(sa.atencao)} imóveis, de ${fmt(i.car)} no CAR. Os maiores com apontamento:</p><div class="tabela-rolavel">${tabelaAlertas(sa.imoveis)}</div></section>
    ${rodape(d.base)}`
  await mapaMunicipio(d, oport)
  pronto()
}
function resumoMunicipio(d, oport) {
  const m = d.municipio, i = d.imoveis, c = d.cobertura, sa = d.socioambiental
  const lavOp = oport.reduce((s, x) => s + (x.lavouraHa || 0), 0), potOp = oport.reduce((s, x) => s + (x.potencialT?.media || 0), 0)
  return `<b>${esc(m.nome)}</b> tem ${fmt(i.car)} imóveis no CAR (${fmt(i.areaCarHa)} ha declarados) e <b>${fmt(i.lavouraHa)} ha de lavoura de verão</b> no IBGE, com potencial de <b>${fmt(i.potencialMediaT)} t na safra média</b> (${fmt(i.potencialAnoBomT)} t em ano bom). `
    + `O VAL cobre <b>${fmt(c.percentual, 1)}%</b> desse potencial com ${fmt(c.imoveisVinculados)} imóve${c.imoveisVinculados === 1 ? 'l vinculado' : 'is vinculados'}. `
    + (oport.length ? `Os ${oport.length} maiores imóveis sem produtor do VAL somam ${fmt(lavOp)} ha de lavoura e ${fmt(potOp)} t na safra média. ` : '')
    + `A triagem socioambiental aponta ${fmt(sa.critico)} imóve${sa.critico === 1 ? 'l crítico' : 'is críticos'} e ${fmt(sa.atencao)} com atenção.`
}
function tabelaMercado(m) {
  if (!m) return '<p class="nota">Sem dados de mercado.</p>'
  const ha = x => (x?.ha == null ? '—' : fmt(x.ha)), rs = x => (x?.rsha ? `R$ ${fmt(x.rsha)}` : '—')
  const linha = (c, nome) => `<tr><td>${nome}</td><td class="n">${fmt(m[c]?.area)}</td><td class="n">${fmt(m[c]?.bom, 2)} / ${fmt(m[c]?.med, 2)} / ${fmt(m[c]?.seca, 2)}</td>
    <td class="n">${ha(m[c]?.custeio2425)}</td><td class="n">${rs(m[c]?.custeio2425)}</td><td class="n">${ha(m[c]?.custeio2526)}</td><td class="n">${rs(m[c]?.custeio2526)}</td></tr>`
  return `<table><thead><tr><th>Cultura</th><th class="n">Área 2025 (ha)</th><th class="n">Rend. bom / médio / pior (t/ha)</th><th class="n">Custeio 24/25 (ha)</th><th class="n">R$/ha</th><th class="n">Custeio 25/26 (ha)</th><th class="n">R$/ha</th></tr></thead>
    <tbody>${linha('soja', 'Soja')}${linha('milho', 'Milho')}${linha('trigo', 'Trigo')}</tbody></table>
    <p class="nota">Produção possível: ${fmt(m.potMed)} t na safra média e ${fmt(m.potBom)} t em ano bom (IBGE PAM 2021–2025). Custeio: crédito rural contratado (Banco Central, SICOR).</p>`
}
function tabelaPortes(portes) {
  const total = Object.values(portes).reduce((s, v) => s + v.areaHa, 0) || 1
  const linhas = PORTES.filter(([k]) => portes[k]).map(([k, nome]) => { const v = portes[k]; const pct = v.areaHa / total * 100; return `<tr><td>${nome}</td><td class="n">${fmt(v.imoveis)}</td><td class="n">${fmt(v.areaHa)}</td><td class="n">${fmt(pct, 0)}%</td><td style="width:30%"><div class="barra" style="width:${pct.toFixed(1)}%"></div></td></tr>` }).join('')
  return `<table><thead><tr><th>Porte</th><th class="n">Imóveis</th><th class="n">Área (ha)</th><th class="n">% área</th><th></th></tr></thead><tbody>${linhas}</tbody></table>
    <p class="nota">MF = módulos fiscais do CAR. Pequeno: perfil Pronaf; médio: perfil Pronamp (ambos dependem também da renda bruta).</p>`
}
function tabelaOportunidades(lista) {
  if (!lista.length) return '<p class="nota">Todos os imóveis do CAR já têm produtor do VAL vinculado.</p>'
  return `<table><thead><tr><th>#</th><th>Imóvel</th><th class="n">Área (ha)</th><th class="n">Lavoura (ha)</th><th class="n">Potencial (t)</th><th>Matrícula</th><th>Porte</th><th>Socioamb.</th></tr></thead>
    <tbody>${lista.map(x => `<tr><td><span class="num" style="background:#e5a528;color:#2b1d00">${x.n}</span></td><td><b>${esc(x.nome || 'Sem nome no registro')}</b><small>${esc(x.car)}</small></td><td class="n">${fmt(x.areaHa)}</td><td class="n">${fmt(x.lavouraHa)}</td><td class="n">${fmt(x.potencialT?.media)}</td><td>${esc(matriculas(x.matricula))}</td><td>${esc(x.porte?.rotulo || '—')}</td><td>${selo(x.socioambiental?.nivel)}</td></tr>`).join('')}</tbody></table>`
}
function tabelaCarteira(lista) {
  if (!lista.length) return '<p class="nota">Nenhum produtor do VAL cadastrado no município.</p>'
  return `<table><thead><tr><th>Produtor</th><th>Relacionamento</th><th>Consultor</th><th class="n">Área (ha)</th><th class="n">Volume</th><th>Áreas no CAR/SIGEF</th></tr></thead>
    <tbody>${lista.map(x => `<tr><td><b>${esc(x.nome)}</b>${x.municipio ? `<small>${esc(x.municipio)}</small>` : ''}</td><td>${esc(rot.relationships?.[x.relacionamento] || x.relacionamento || '—')}</td><td>${esc(x.consultor || '—')}</td><td class="n">${fmt(x.areaHa)}</td><td class="n">${x.volume != null ? `${fmt(x.volume)} ${x.unidade === 'sc' ? 'sc' : 't'}` : '—'}</td><td>${x.comArea ? 'vinculadas' : 'sem vínculo'}</td></tr>`).join('')}</tbody></table>`
}
function tabelaAlertas(lista) {
  if (!lista.length) return '<p class="nota">Nenhum imóvel com apontamento.</p>'
  return `<table><thead><tr><th>Imóvel</th><th class="n">Área (ha)</th><th>Nível</th><th>Principal apontamento</th></tr></thead>
    <tbody>${lista.map(x => `<tr><td><b>${esc(x.nome || 'Sem nome no registro')}</b><small>${esc(x.car || x.parcela)}</small></td><td class="n">${fmt(x.areaHa)}</td><td>${selo(x.socioambiental?.nivel)}</td><td>${esc(x.socioambiental?.motivos?.[0]?.texto || '')}${x.socioambiental?.motivos?.length > 1 ? `<small>e mais ${x.socioambiental.motivos.length - 1}</small>` : ''}</td></tr>`).join('')}</tbody></table>`
}
async function mapaMunicipio(d, oport) {
  const { mapa, fundo } = novoMapa()
  const grupo = L.featureGroup().addTo(mapa)
  try {
    const malha = await api('/api/malhas/RS')
    const f = malha.features.find(x => String(x.properties.code) === String(d.municipio.codigoIbge))
    if (f) L.geoJSON(f, { style: { color: '#c8f25e', weight: 2.5, fill: false } }).addTo(grupo)
  } catch { /* sem malha: fica só com os pontos */ }
  for (const x of d.socioambiental.imoveis.filter(x => x.socioambiental?.nivel === 'critico')) L.circleMarker([x.ponto[1], x.ponto[0]], { radius: 4, color: '#fff', weight: 1, fillColor: COR_NIVEL.critico, fillOpacity: 1 }).addTo(grupo)
  for (const x of oport) L.marker([x.ponto[1], x.ponto[0]], { icon: numero(x.n, 'oport') }).addTo(grupo)
  if (grupo.getLayers().length) mapa.fitBounds(grupo.getBounds(), { padding: [16, 16] })
  await aguardarMapa(fundo)
}

// ---------------------------------------------------------------------------------------------
// Dossiê EUDR: parecer por área (art. 3º e 9º do Regulamento (UE) 2023/1115) e o GeoJSON para o TRACES
// ---------------------------------------------------------------------------------------------
const NIVEL_EUDR = { bloqueio: 'Bloqueio', conferir: 'Conferir', ok: 'Sem impedimento' }
const CLASSE_EUDR = { bloqueio: 'critico', conferir: 'atencao', ok: 'ok' }
const COR_EUDR = { bloqueio: COR_NIVEL.critico, conferir: COR_NIVEL.atencao, ok: COR_NIVEL.ok }
const seloEudr = n => `<span class="selo ${CLASSE_EUDR[n] || 'ok'}">${NIVEL_EUDR[n] || n}</span>`
const plural = (n, um, varios) => `${fmt(n)} ${n === 1 ? um : varios}`
async function dossieEudr(alvo, ids) {
  const q = alvo === 'areas' ? `ids=${encodeURIComponent(ids || '')}` : `producerId=${encodeURIComponent(alvo)}`
  let d
  try { d = await api(`/api/geo/eudr?${q}`) } catch (e) { return aviso(esc(e.message), true) }
  const t = d.totais, ref = d.referencia, arq = d.arquivo
  const titulo = d.produtor ? d.produtor.nome : t.areas === 1 ? d.areas[0].titulo : `${t.areas} áreas selecionadas`
  document.title = `${titulo} · Dossiê EUDR · VAL Geomap`
  const areas = d.areas.map((a, i) => ({ ...a, n: i + 1 }))
  const kb = b => (b < 1048576 ? `${fmt(b / 1024)} KB` : `${fmt(b / 1048576, 1)} MB`)
  const baixar = (incluir, nome) => `/api/geo/eudr?${q}&formato=geojson${incluir ? '&incluir=todas' : ''}${nome ? '' : '&nome=0'}`
  $('#relatorio').innerHTML = `
    ${cabecalho('Dossiê EUDR · diligência devida', titulo, [d.produtor?.municipio ? `${d.produtor.municipio}${d.produtor.uf ? '/' + d.produtor.uf : ''}` : '', `Data de corte: ${dataBr(ref.corte + 'T12:00')}`, `Emitido em ${dataHora(d.geradoEm)}`])}
    <section class="kpis">
      ${kpi('Áreas analisadas', fmt(t.areas), `${fmt(t.areaHa)} ha no registro`)}
      ${kpi('Sem impedimento', fmt(t.ok), 'nas bases públicas', false, t.ok ? 'nivel-ok' : '')}
      ${kpi('Conferir', fmt(t.conferir), 'pedem documento ou imagem', false, t.conferir ? 'nivel-atencao' : '')}
      ${kpi('Bloqueio', fmt(t.bloqueio), 'resolver antes de declarar', false, t.bloqueio ? 'nivel-critico' : '')}
      ${kpi('Arquivo TRACES', plural(arq.areas, 'área', 'áreas'), `${fmt(arq.areaHa)} ha · ${kb(arq.bytes)}`)}
    </section>
    <section><p class="resumo">${resumoEudr(d, titulo)}</p></section>
    <section class="eudr-arquivo"><h2>Arquivo para o sistema da UE (TRACES)</h2>
      <p>GeoJSON no formato do sistema de informação da EUDR: polígono de cada área de produção em WGS 84, com 6 casas decimais, sem buracos e com as propriedades <code>ProducerName</code>, <code>ProducerCountry</code> (BR), <code>ProductionPlace</code> e <code>Area</code> (ha). Na declaração de diligência devida (DDS), envie o arquivo no campo de geolocalização.</p>
      <div class="eudr-botoes">
        <a class="botao" id="eudr-baixar" href="${esc(baixar(false, true))}" download>Baixar GeoJSON · ${plural(arq.areas, 'área sem bloqueio', 'áreas sem bloqueio')}</a>
        ${t.bloqueio ? `<a class="botao sec" id="eudr-todas" href="${esc(baixar(true, true))}" download>Baixar com todas as ${fmt(t.areas)} áreas</a>` : ''}
        ${d.produtor ? '<label class="eudr-nome"><input type="checkbox" id="eudr-com-nome" checked> levar o nome do produtor no arquivo</label>' : ''}
      </div>
      ${arq.acimaDoLimite ? `<p class="aviso-linha critico">O arquivo tem ${kb(arq.bytes)}, acima do limite de 25 MB por declaração: divida as áreas em mais de uma declaração.</p>` : ''}
      <p class="nota">Por padrão o arquivo leva as áreas sem bloqueio; as que pedem conferência entram e devem ser checadas antes do envio. ${esc(ref.arquivo)}.</p>
    </section>
    <section><h2>Áreas no mapa</h2><div class="mapa" id="mapa"></div>
      <p class="nota eudr-legenda"><i style="background:${COR_EUDR.ok}"></i>sem impedimento <i style="background:${COR_EUDR.conferir}"></i>conferir <i style="background:${COR_EUDR.bloqueio}"></i>bloqueio</p></section>
    <section><h2>Parecer por área</h2>${areas.map(blocoAreaEudr).join('')}</section>
    <section><h2>Referência e limites</h2>
      <dl class="ficha">
        <dt>Regulamento</dt><dd>${esc(ref.regulamento)}</dd>
        <dt>Data de corte</dt><dd>${dataBr(ref.corte + 'T12:00')}: produto de área desmatada depois dessa data não pode entrar no mercado da UE (art. 3º, a)</dd>
        <dt>Aplicação</dt><dd>${dataBr(ref.aplicacao.grandesEMedias + 'T12:00')} para empresas grandes e médias; ${dataBr(ref.aplicacao.microEPequenas + 'T12:00')} para micro e pequenas</dd>
        <dt>Risco do país</dt><dd>${esc(ref.riscoPais.pais)}: risco ${esc(ref.riscoPais.nivel)} (${esc(ref.riscoPais.fonte)})</dd>
        <dt>Desmatamento</dt><dd>INPE PRODES (supressão por ano, Mata Atlântica e Pampa) e comparação dos mapas do MapBiomas${d.fontes.historico ? ` (${esc(d.fontes.historico)})` : ''}</dd>
        <dt>Legislação</dt><dd>Embargos do IBAMA e do ICMBio, terras indígenas (FUNAI), unidades de conservação (CNUC), situação do CAR (SICAR) e supressão depois de 22/07/2008, que pede autorização (Lei 12.651/2012)${d.fontes.embargos ? `. Embargos do IBAMA conferidos na lista ativa de ${dataHora(d.fontes.embargos.consultadoEm)}` : ''}</dd>
      </dl>
      <p class="nota">É triagem com bases públicas, não certificação: a diligência devida e a declaração continuam sendo do operador. Não cobre direitos trabalhistas, tributários e contratuais, nem a consulta a povos e comunidades tradicionais; confira com documentos. Imagem de satélite recente e a autorização de supressão resolvem a maior parte dos itens "conferir".</p>
    </section>
    ${rodape({ fontes: d.fontes.imoveis, camadas: d.fontes.camadas, geradoEm: d.fontes.base, regiao: 'Rio Grande do Sul' })}`
  const nome = $('#eudr-com-nome')
  if (nome) nome.onchange = () => { $('#eudr-baixar').href = baixar(false, nome.checked); if ($('#eudr-todas')) $('#eudr-todas').href = baixar(true, nome.checked) }
  await mapaEudr(areas)
  pronto()
}
function resumoEudr(d, titulo) {
  const t = d.totais, arq = d.arquivo
  const partes = [t.ok && `<b>${plural(t.ok, 'sem impedimento', 'sem impedimento')}</b> nas bases públicas`, t.conferir && `<b>${fmt(t.conferir)} pede${t.conferir === 1 ? '' : 'm'} conferência</b>`, t.bloqueio && `<b>${fmt(t.bloqueio)} com bloqueio</b>`].filter(Boolean)
  const bloq = d.areas.find(a => a.nivel === 'bloqueio')
  const motivo = bloq ? bloq.criterios.flatMap(c => c.itens).find(i => i.status === 'bloqueio') : null
  const um = { ok: '<b>não tem impedimento</b> nas bases públicas', conferir: '<b>pede conferência</b>', bloqueio: '<b>tem bloqueio</b>' }
  const inicio = d.produtor ? `<b>${esc(titulo)}</b>: ` : ''
  return (t.areas === 1 ? `${inicio}${d.produtor ? 'a' : 'A'} área analisada (${fmt(t.areaHa)} ha) ${um[d.areas[0].nivel]}.`
    : `${inicio}${d.produtor ? 'd' : 'D'}as ${plural(t.areas, 'área analisada', 'áreas analisadas')} (${fmt(t.areaHa)} ha), ${partes.join(', ')}.`)
    + (motivo ? ` Principal bloqueio, em ${esc(bloq.titulo)}: ${esc(motivo.texto.charAt(0).toLowerCase() + motivo.texto.slice(1))}.` : '')
    + ` O arquivo para o TRACES leva ${plural(arq.areas, 'área', 'áreas')} (${fmt(arq.areaHa)} ha).`
}
function blocoAreaEudr(a) {
  return `<article class="eudr-area ${CLASSE_EUDR[a.nivel]}">
    <header><span class="num">${a.n}</span><div><b>${esc(a.titulo)}</b><small>${esc(a.fonte)} · ${esc(a.municipio)} · ${fmt(a.areaHa, 1)} ha${a.car ? ` · CAR ${esc(a.car)}${a.situacaoCar ? ` (${esc(a.situacaoCar.toLowerCase())})` : ''}` : ''}${a.matricula ? ` · mat. ${esc(matriculas(a.matricula))}` : ''}</small></div>${seloEudr(a.nivel)}</header>
    ${a.criterios.map(c => `<div class="eudr-crit"><div class="eudr-crit-tit">${seloEudr(c.status)}<b>${esc(c.titulo)}</b><small>${esc(c.artigo)}</small></div>
      <ul>${c.itens.map(i => `<li class="${CLASSE_EUDR[i.status]}">${esc(i.texto)}<small>fonte: ${esc(i.fonte)}</small></li>`).join('')}</ul></div>`).join('')}
  </article>`
}
async function mapaEudr(areas) {
  const { mapa, fundo } = novoMapa()
  const grupo = L.featureGroup().addTo(mapa)
  for (const a of areas) {
    if (a.geometria) L.geoJSON(a.geometria, { style: { color: COR_EUDR[a.nivel], weight: 2.5, fillColor: COR_EUDR[a.nivel], fillOpacity: 0.2 } }).addTo(grupo)
    if (a.ponto) L.marker([a.ponto[1], a.ponto[0]], { icon: numero(a.n) }).addTo(grupo)
  }
  if (grupo.getLayers().length) mapa.fitBounds(grupo.getBounds(), { padding: [24, 24], maxZoom: 15 })
  await aguardarMapa(fundo)
}

// ---------------------------------------------------------------------------------------------
// Painel da carteira: todos os produtores do VAL, com filtros, mapa e planilha
// ---------------------------------------------------------------------------------------------
const NIVEL_EUDR_PROD = { bloqueio: 'Bloqueio', conferir: 'Conferir', ok: 'Pronto', 'sem-areas': 'Sem áreas' }
const seloEudrProd = n => (n === 'sem-areas' ? '<span class="selo neutro">Sem áreas</span>' : `<span class="selo ${CLASSE_EUDR[n]}">${NIVEL_EUDR_PROD[n]}</span>`)
const ORDEM_EUDR = { bloqueio: 3, conferir: 2, 'sem-areas': 1, ok: 0 }
const ORDEM_SA = { critico: 2, atencao: 1, ok: 0 }
const NIVEL_PEND = { critico: 2, atencao: 1, info: 0 }
const COR_SEM_AREA = '#b8c6c1'
const reaisCurto = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 1)} mi` : v >= 1e3 ? `R$ ${fmt(v / 1e3)} mil` : `R$ ${fmt(v)}`)
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const pendReal = x => x.pendencias.filter(p => p.nivel !== 'info')

async function painelCarteira() {
  const d = await api('/api/geo/carteira')
  const t = d.totais, itens = d.itens.map((x, i) => ({ ...x, ordem: i }))
  document.title = 'Painel da carteira · VAL Geomap'
  if (!itens.length) return aviso('Nenhum produtor cadastrado no VAL ainda. Cadastre os produtores e vincule as áreas no mapa para montar o painel.')
  $('#relatorio').classList.add('larga')
  const ordena = l => [...new Set(l.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const muns = ordena(itens.map(x => x.municipio)), consultores = ordena(itens.map(x => x.consultor))
  const pe = t.eudr.produtores
  $('#relatorio').innerHTML = `
    ${cabecalho('Painel da carteira', 'Carteira do VAL', [plural(t.produtores, 'produtor', 'produtores'), `Data de corte da EUDR: ${dataBr(d.referencia.eudr.corte + 'T12:00')}`, `Emitido em ${dataHora(d.geradoEm)}`])}
    <section class="kpis kpis-6">
      ${kpi('Produtores', fmt(t.produtores), `${fmt(t.comAreas)} com áreas · ${fmt(t.semAreas)} sem`)}
      ${kpi('Área vinculada', `${fmt(t.areaHa)} ha`, `${plural(t.areas, 'área', 'áreas')} · lavoura ${fmt(t.lavouraHa)} ha`)}
      ${kpi('Potencial de grãos', `${fmt(t.potencialMediaT)} t`, `safra média · ano bom ${fmt(t.potencialAnoBomT)} t`)}
      ${kpi('Prontos para a EUDR', fmt(pe.ok), `${fmt(pe.conferir)} conferir · ${fmt(pe.bloqueio)} bloqueio`, false, pe.bloqueio ? 'nivel-critico' : pe.conferir ? 'nivel-atencao' : pe.ok ? 'nivel-ok' : '')}
      ${kpi('Pendência crítica', fmt(t.pendencias.critico), `${plural(t.pendencias.atencao, 'outro pede', 'outros pedem')} atenção`, false, t.pendencias.critico ? 'nivel-critico' : '')}
      ${kpi('Crédito rural em aberto', reaisCurto(t.credito.valor), `${plural(t.credito.produtores, 'produtor', 'produtores')} · SICOR`)}
    </section>
    <section><p class="resumo">${resumoCarteira(t)}</p>${barraEudr(t)}</section>
    <section class="cart-filtros" aria-label="Filtros do painel">
      <label>Produtor<input type="search" id="cf-q" placeholder="Nome" autocomplete="off"></label>
      <label>Município<select id="cf-mun"><option value="">Todos</option>${muns.map(m => `<option>${esc(m)}</option>`).join('')}</select></label>
      <label>EUDR<select id="cf-eudr"><option value="">Todos</option><option value="bloqueio">Bloqueio</option><option value="conferir">Conferir</option><option value="ok">Pronto</option><option value="sem-areas">Sem áreas</option></select></label>
      <label>Pendências<select id="cf-pend"><option value="">Todas</option><option value="critico">Com pendência crítica</option><option value="alguma">Com alguma pendência</option><option value="nenhuma">Sem pendência</option></select></label>
      ${consultores.length ? `<label>Consultor<select id="cf-cons"><option value="">Todos</option>${consultores.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>` : ''}
      <button type="button" class="botao" id="cf-csv">Baixar planilha (CSV)</button>
      <span class="cf-conta" id="cf-conta" aria-live="polite"></span>
    </section>
    <section><h2>Produtores</h2><div class="tabela-rolavel"><table class="t-carteira"><thead><tr>
      <th data-ord="nome">Produtor</th><th class="n" data-ord="areaHa">Áreas</th><th class="n" data-ord="lavouraHa">Lavoura (ha)</th><th class="n" data-ord="potencial">Potencial (t)</th>
      <th data-ord="socio">Socioamb.</th><th data-ord="eudr">EUDR</th><th class="n" data-ord="credito">Crédito em aberto</th><th data-ord="pend">Pendências</th><th class="acoes">Abrir</th>
    </tr></thead><tbody id="cf-corpo"></tbody></table></div>
    <p class="nota">Áreas: as vinculadas no mapa, sem contar duas vezes a parcela SIGEF dentro do CAR vinculado; embaixo, a área declarada no cadastro. Potencial em toneladas na safra média, com o ano bom embaixo. Clique no título de uma coluna para ordenar.</p></section>
    <section><h2>Áreas no mapa</h2><div class="mapa" id="mapa"></div>
      <p class="nota eudr-legenda"><i style="background:${COR_EUDR.ok}"></i>sem impedimento <i style="background:${COR_EUDR.conferir}"></i>conferir <i style="background:${COR_EUDR.bloqueio}"></i>bloqueio na EUDR · cada ponto é uma área vinculada; o mapa segue os filtros.</p></section>
    <section><h2>Por município do cadastro</h2><div class="tabela-rolavel">${tabelaMunicipiosCarteira(t.porMunicipio)}</div></section>
    <section><h2>Como ler o painel</h2><dl class="ficha">
      <dt>EUDR</dt><dd>Parecer de cada área pelas regras do dossiê EUDR (desmatamento depois de ${dataBr(d.referencia.eudr.corte + 'T12:00')}, legislação e geolocalização). O produtor fica com o pior nível das áreas: <b>pronto</b> quando nenhuma área tem impedimento nas bases públicas. "A conferir" pede imagem recente, a autorização de supressão ou a regularização do CAR; o dossiê EUDR do produtor mostra o motivo de cada área.</dd>
      <dt>Socioamb.</dt><dd>Triagem socioambiental do pior imóvel: embargos, terras indígenas, unidades de conservação e supressão de vegetação (PRODES).${d.base.embargos ? ` Embargos do IBAMA conferidos na lista ativa de ${dataHora(d.base.embargos.consultadoEm)}.` : ''}</dd>
      <dt>Pendências</dt><dd>Sem áreas vinculadas; áreas com bloqueio ou a conferir na EUDR; CAR cancelado, suspenso ou pendente; área vinculada abaixo de ${fmt(d.referencia.coberturaDeclarada.falta * 100)}% da declarada (faltam áreas) ou acima de ${fmt(d.referencia.coberturaDeclarada.sobra * 100)}% (vínculo a conferir). Em cinza, só informação.</dd>
      <dt>Crédito</dt><dd>Operações de crédito rural com vencimento à frente nos CAR das áreas vinculadas (Banco Central, SICOR), contadas uma vez por CAR.</dd>
    </dl><p class="nota">É uma triagem com bases públicas para priorizar o trabalho da equipe; não substitui a análise documental nem a diligência devida de cada compra.</p></section>
    ${rodape(d.base, [d.base.historico ? `Histórico de uso: ${esc(d.base.historico)}.` : '', d.base.credito ? `Crédito rural: ${esc(d.base.credito)}.` : ''].filter(Boolean))}`

  // estado da tabela: filtros e ordenação; o mapa acompanha
  const est = { ord: 'pend', dir: -1 }
  const valor = {
    nome: x => semAcento(x.nome), areaHa: x => x.areaHa, lavouraHa: x => x.lavouraHa, potencial: x => x.potencial.media,
    socio: x => (x.areas ? ORDEM_SA[x.socioambiental.nivel] : -1), eudr: x => ORDEM_EUDR[x.eudr.nivel], credito: x => x.credito?.valor || 0,
    pend: x => -x.ordem   // a ordem do servidor: pendência mais grave e maior potencial primeiro
  }
  const filtrados = () => {
    const q = semAcento($('#cf-q').value.trim()), mun = $('#cf-mun').value, eu = $('#cf-eudr').value, pend = $('#cf-pend').value, cons = $('#cf-cons')?.value || ''
    return itens.filter(x => (!q || semAcento(x.nome).includes(q)) && (!mun || x.municipio === mun) && (!eu || x.eudr.nivel === eu) && (!cons || x.consultor === cons)
      && (!pend || (pend === 'critico' ? x.pendencias.some(p => p.nivel === 'critico') : pend === 'alguma' ? pendReal(x).length > 0 : pendReal(x).length === 0)))
  }
  const { mapa, fundo } = novoMapa(), pontos = L.featureGroup().addTo(mapa)
  let lista = itens
  const desenhar = (enquadrar = true) => {
    lista = filtrados()
    const f = valor[est.ord]
    lista.sort((a, b) => { const va = f(a), vb = f(b); return (va < vb ? -1 : va > vb ? 1 : 0) * est.dir || a.ordem - b.ordem })
    $('#cf-corpo').innerHTML = lista.length ? lista.map(linhaCarteira).join('') : '<tr><td colspan="9" class="vazio">Nenhum produtor com esses filtros.</td></tr>'
    $('#cf-conta').textContent = lista.length === itens.length ? `${plural(itens.length, 'produtor', 'produtores')}` : `Mostrando ${fmt(lista.length)} de ${fmt(itens.length)}`
    document.querySelectorAll('.t-carteira th[data-ord]').forEach(th => th.setAttribute('aria-sort', th.dataset.ord === est.ord && est.ord !== 'pend' ? (est.dir > 0 ? 'ascending' : 'descending') : 'none'))
    pontos.clearLayers()
    for (const x of lista) for (const p of x.pontos) {
      L.circleMarker([p.ponto[1], p.ponto[0]], { radius: 6, weight: 2, color: '#fff', fillColor: COR_EUDR[p.nivel], fillOpacity: 0.95 })
        .bindPopup(`<b>${esc(x.nome)}</b><br>${esc(p.titulo)} · ${fmt(p.areaHa, 1)} ha<br>EUDR: ${esc(NIVEL_EUDR[p.nivel])}`).addTo(pontos)
    }
    if (enquadrar && pontos.getLayers().length) mapa.fitBounds(pontos.getBounds(), { padding: [24, 24], maxZoom: 13 })
    else if (enquadrar) mapa.setView([-29.7, -53.5], 6)
  }
  for (const id of ['#cf-q', '#cf-mun', '#cf-eudr', '#cf-pend', '#cf-cons']) { const el = $(id); if (el) el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', () => desenhar()) }
  document.querySelectorAll('.t-carteira th[data-ord]').forEach(th => {
    th.tabIndex = 0
    const ordenar = () => { const k = th.dataset.ord; est.dir = est.ord === k ? -est.dir : k === 'nome' ? 1 : -1; est.ord = k; desenhar(false) }
    th.onclick = ordenar; th.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ordenar() } }
  })
  $('#cf-csv').onclick = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csvCarteira(lista)], { type: 'text/csv;charset=utf-8' }))
    a.download = `carteira-val-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }
  desenhar()
  await aguardarMapa(fundo)
  pronto()
}
function resumoCarteira(t) {
  const pe = t.eudr.produtores
  const eudr = [pe.ok && `<b>${plural(pe.ok, 'está pronto', 'estão prontos')}</b>`, pe.conferir && `${fmt(pe.conferir)} pede${pe.conferir === 1 ? '' : 'm'} conferência`, pe.bloqueio && `<b>${fmt(pe.bloqueio)} com bloqueio</b>`].filter(Boolean)
  return `A carteira tem <b>${plural(t.produtores, 'produtor', 'produtores')}</b>; ${t.comAreas === t.produtores ? 'todos' : fmt(t.comAreas)} com áreas vinculadas, que somam ${fmt(t.areaHa)} ha e <b>${fmt(t.potencialMediaT)} t de potencial na safra média</b>. `
    + (t.comAreas ? `Para a EUDR, ${eudr.join(', ')}${t.semAreas ? `; ${plural(t.semAreas, 'produtor ainda não tem', 'produtores ainda não têm')} área para avaliar` : ''}. ` : `${t.semAreas === 1 ? 'Ele ainda não tem' : 'Nenhum tem ainda'} área vinculada: vincule as áreas no mapa para ver potencial, triagem e EUDR. `)
    + (t.pendencias.critico ? `<b>${plural(t.pendencias.critico, 'produtor tem', 'produtores têm')} pendência crítica</b>. ` : 'Nenhum produtor tem pendência crítica. ')
    + (t.credito.produtores ? `Há ${reaisCurto(t.credito.valor)} de crédito rural em aberto nas áreas de ${plural(t.credito.produtores, 'produtor', 'produtores')}.` : '')
}
function barraEudr(t) {
  const p = t.eudr.produtores
  const partes = [['Pronto', p.ok, COR_EUDR.ok], ['Conferir', p.conferir, COR_EUDR.conferir], ['Bloqueio', p.bloqueio, COR_EUDR.bloqueio], ['Sem áreas', p.semAreas, COR_SEM_AREA]].filter(x => x[1])
  const rotulo = partes.map(([r, n]) => `${r}: ${n}`).join(', ')
  return `<div class="cart-barra" role="img" aria-label="Produtores por situação na EUDR. ${esc(rotulo)}">${partes.map(([r, n, cor]) => `<span style="flex:${n};background:${cor}" title="${esc(r)}: ${n}"></span>`).join('')}</div>
    <p class="nota eudr-legenda">${partes.map(([r, n, cor]) => `<i style="background:${cor}"></i>${esc(r)}: ${plural(n, 'produtor', 'produtores')}`).join(' ')}</p>`
}
function linhaCarteira(x) {
  const rel = rot.relationships?.[x.relacionamento] || ''
  const sub = [x.municipio, x.consultor && `consultor ${x.consultor}`, rel].filter(Boolean).join(' · ')
  const decl = x.areaDeclaradaHa != null ? `declarada ${fmt(x.areaDeclaradaHa)} ha` : ''
  const areas = x.areas ? `${fmt(x.areaHa)} ha<small>${plural(x.areas, 'área', 'áreas')}${decl ? ` · ${decl}` : ''}</small>` : `—<small>${decl || 'sem vínculo'}</small>`
  const contas = [x.eudr.ok && `${x.eudr.ok} ok`, x.eudr.conferir && `${x.eudr.conferir} conferir`, x.eudr.bloqueio && `${x.eudr.bloqueio} bloqueio`].filter(Boolean).join(' · ')
  const eu = x.areas ? `${seloEudrProd(x.eudr.nivel)}<small>${contas}</small>` : seloEudrProd('sem-areas')
  const cred = x.credito ? `${reaisCurto(x.credito.valor)}<small>${plural(x.credito.operacoes, 'operação', 'operações')} · ${esc(x.credito.bancos.join(', '))}</small>` : '—'
  const pend = x.pendencias.length ? `<ul class="pend">${x.pendencias.map(p => `<li class="${p.nivel}">${esc(p.texto)}</li>`).join('')}</ul>` : '<span class="ok-txt">Nada pendente</span>'
  const acoes = [x.areas && `<a href="/relatorio.html?eudr=${encodeURIComponent(x.id)}" target="_blank" rel="noopener">Dossiê EUDR</a>`, `<a href="/relatorio.html?produtor=${encodeURIComponent(x.id)}" target="_blank" rel="noopener">Relatório</a>`].filter(Boolean).join('')
  return `<tr><td><b>${esc(x.nome)}</b><small>${esc(sub)}</small></td><td class="n">${areas}</td><td class="n">${x.areas ? fmt(x.lavouraHa) : '—'}</td>
    <td class="n">${x.areas ? `${fmt(x.potencial.media)}<small>ano bom ${fmt(x.potencial.anoBom)}</small>` : '—'}</td>
    <td>${x.areas ? selo(x.socioambiental.nivel) : '—'}</td><td>${eu}</td><td class="n">${cred}</td><td class="t-pend">${pend}</td><td class="acoes">${acoes}</td></tr>`
}
function tabelaMunicipiosCarteira(lista) {
  return `<table><thead><tr><th>Município</th><th class="n">Produtores</th><th class="n">Com áreas</th><th class="n">Área vinculada (ha)</th><th class="n">Lavoura (ha)</th><th class="n">Potencial (t)</th><th class="n">EUDR conferir</th><th class="n">EUDR bloqueio</th><th class="n">Pendência crítica</th></tr></thead>
    <tbody>${lista.map(m => `<tr><td><b>${esc(m.municipio)}</b></td><td class="n">${fmt(m.produtores)}</td><td class="n">${fmt(m.comAreas)}</td><td class="n">${fmt(m.areaHa)}</td><td class="n">${fmt(m.lavouraHa)}</td><td class="n">${fmt(m.potencialMediaT ?? m.potencialAnoBomT)}</td><td class="n">${m.conferir ? fmt(m.conferir) : '—'}</td><td class="n">${m.bloqueio ? fmt(m.bloqueio) : '—'}</td><td class="n">${m.pendenciasCriticas ? fmt(m.pendenciasCriticas) : '—'}</td></tr>`).join('')}</tbody></table>`
}
// planilha no padrão do Excel em português: ponto e vírgula, vírgula decimal e BOM para os acentos
function csvCarteira(lista) {
  const num = (v, d = 2) => (v === null || v === undefined || v === '' ? '' : String(Math.round(v * 10 ** d) / 10 ** d).replace('.', ','))
  const cel = v => {
    let s = String(v ?? '')
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = `'${s}`   // texto que o Excel leria como fórmula
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const cab = ['Produtor', 'Município', 'UF', 'Consultor', 'Relacionamento', 'Áreas vinculadas', 'Área vinculada (ha)', 'Área declarada (ha)', 'Lavoura (ha)', 'Potencial safra média (t)', 'Potencial ano bom (t)',
    'Socioambiental', 'EUDR', 'Áreas EUDR sem impedimento', 'Áreas EUDR conferir', 'Áreas EUDR bloqueio', 'Área sem bloqueio EUDR (ha)', 'Áreas com alerta MapBiomas', 'Áreas com CAR cancelado, suspenso ou pendente',
    'Crédito em aberto (R$)', 'Operações em aberto', 'Bancos', 'Pendências']
  const linhas = lista.map(x => [x.nome, x.municipio, x.uf, x.consultor, rot.relationships?.[x.relacionamento] || x.relacionamento, x.areas, num(x.areaHa), num(x.areaDeclaradaHa), num(x.lavouraHa), num(x.potencial.media, 1), num(x.potencial.anoBom, 1),
    x.areas ? NIVEL[x.socioambiental.nivel] : '', NIVEL_EUDR_PROD[x.eudr.nivel], x.eudr.ok, x.eudr.conferir, x.eudr.bloqueio, num(x.eudr.areaLivreHa), x.historico.areasComAlerta, x.carProblema,
    x.credito ? num(x.credito.valor, 0) : '', x.credito?.operacoes || '', x.credito ? x.credito.bancos.join(', ') : '', x.pendencias.map(p => p.texto).join(' | ')])
  return '﻿' + [cab, ...linhas].map(l => l.map(cel).join(';')).join('\r\n')
}

// ---------------------------------------------------------------------------------------------
// Raio de captação (folha para imprimir): ?raio=lat,lng,km[&nome=…]
// ---------------------------------------------------------------------------------------------
const tCurtoR = t => (t >= 1e6 ? `${fmt(t / 1e6, 1)} mi t` : t >= 1e3 ? `${fmt(t / 1e3, t >= 1e4 ? 0 : 1)} mil t` : `${fmt(t)} t`)
async function relatorioRaio(param, nome) {
  const [lat, lng, km] = String(param || '').split(',').map(Number)
  if (![lat, lng].every(Number.isFinite)) return aviso('Abra o raio de captação pelo mapa do VAL Geomap (clique direito no mapa ou clique num armazém).', true)
  let d
  try { d = await api(`/api/geo/raio?lat=${lat}&lng=${lng}&km=${km || 30}${nome ? `&nome=${encodeURIComponent(nome)}` : ''}`) } catch (e) { return aviso(esc(e.message), true) }
  const titulo = d.nome || (d.municipios[0] ? `Perto de ${d.municipios[0].municipio}` : 'Ponto escolhido')
  document.title = `${titulo} · Raio de captação · VAL Geomap`
  const a = d.armazens, v = d.val, o = d.oportunidades, pot = d.potencialT.media || 0
  const op = o.itens.map((x, i) => ({ ...x, n: i + 1 }))
  $('#relatorio').innerHTML = `
    ${cabecalho(`Raio de captação · ${d.km} km`, titulo, [`Centro ${lat.toFixed(5)}, ${lng.toFixed(5)}`, `Emitido em ${dataHora(d.geradoEm)}`])}
    <section class="kpis kpis-6">
      ${kpi('Potencial de grãos', tCurtoR(pot), `safra média · ano bom ${tCurtoR(d.potencialT.anoBom)}`)}
      ${kpi('Lavoura estimada', `${fmt(d.imoveis.lavouraHa)} ha`, d.mapeado.lavouraHa ? `${fmt(d.mapeado.sojaHa)} ha de soja (MapBiomas)` : '')}
      ${kpi('Imóveis no CAR', fmt(d.imoveis.car), `${fmt(d.imoveis.areaHa)} ha${d.imoveis.sigefSemCar ? ` · +${fmt(d.imoveis.sigefSemCar)} SIGEF` : ''}`)}
      ${kpi('Fatia do VAL', `${fmt(v.fatiaPct, 1)}%`, `${tCurtoR(v.potencialT)} · ${plural(v.produtoresComArea, 'produtor', 'produtores')}`, false, v.fatiaPct >= 20 ? 'nivel-ok' : '')}
      ${kpi('Armazéns (CONAB)', tCurtoR(a.capacidadeT), a.coberturaPct != null ? `${fmt(a.coberturaPct)}% da safra · ${fmt(a.unidades)} unidades` : `${fmt(a.unidades)} unidades`, false, a.coberturaPct != null && a.coberturaPct < 100 ? 'nivel-atencao' : '')}
      ${kpi('Sem cliente', fmt(o.total), `imóveis · ${tCurtoR(o.potencialT)}`)}
    </section>
    <section><p class="resumo">${resumoRaio(d)}</p>
      <div class="cart-barra" role="img" aria-label="Potencial no raio: ${fmt(v.fatiaPct, 1)}% com o VAL"><span style="flex:${v.potencialT || 0};background:#2d8cff"></span><span style="flex:${Math.max(0, pot - v.potencialT)};background:#cfdcd7"></span></div>
      <p class="nota eudr-legenda"><i style="background:#2d8cff"></i>com o VAL ${tCurtoR(v.potencialT)} <i style="background:#cfdcd7"></i>sem cliente ${tCurtoR(Math.max(0, pot - v.potencialT))}</p></section>
    <section><h2>Mapa</h2><div class="mapa" id="mapa"></div><p class="nota">Círculo: o raio de ${d.km} km, com anéis a cada ${d.passoKm} km. Números em laranja: as maiores áreas sem cliente. Pontos verdes: produtores da base; azuis: clientes do VAL. Pontos roxos: armazéns da CONAB.</p></section>
    <section><h2>Por distância do centro</h2><table><thead><tr><th>Faixa</th><th class="n">Imóveis</th><th class="n">Lavoura (ha)</th><th class="n">Potencial (t)</th><th class="n">Com o VAL</th><th class="n">Armazéns (t)</th><th class="n">Armazém ÷ safra</th></tr></thead>
      <tbody>${d.faixas.map(f => `<tr><td>${f.deKm}–${f.ateKm} km</td><td class="n">${fmt(f.imoveis)}</td><td class="n">${fmt(f.lavouraHa)}</td><td class="n">${fmt(f.potencialT)}</td><td class="n">${f.potencialT ? `${fmt(f.valPotencialT / f.potencialT * 100, 1)}%` : '—'}</td><td class="n">${f.armazemT ? fmt(f.armazemT) : '—'}</td><td class="n">${f.potencialT && f.armazemT ? `${fmt(f.armazemT / f.potencialT * 100)}%` : '—'}</td></tr>`).join('')}</tbody></table></section>
    ${d.produtores ? `<section><h2>Produtores no raio</h2><p class="nota">${fmt(d.produtores.total)} produtores da base com pino (nome de área no SIGEF, armazém, CNPJ do agro ou outorga de água) somam ${tCurtoR(d.produtores.potencialT)}; ${fmt(d.produtores.naoClientes)} ainda não são clientes (${tCurtoR(d.produtores.potencialNaoClientesT)}). Nomes são pistas de cadastros públicos: confirme com o produtor.</p>
      <div class="tabela-rolavel"><table><thead><tr><th>Produtor</th><th>Município</th><th class="n">Distância</th><th>Rumo</th><th class="n">Área (ha)</th><th class="n">Potencial (t)</th><th>Cliente</th></tr></thead>
      <tbody>${d.produtores.itens.slice(0, 40).map(x => `<tr><td><b>${esc(x.nome)}</b><small>${x.tipo === 'empresa' ? 'empresa' : 'pessoa'}</small></td><td>${esc(x.municipio)}</td><td class="n">${fmt(x.km, 1)} km</td><td>${esc(x.rumo)}</td><td class="n">${x.areaHa ? fmt(x.areaHa) : '—'}</td><td class="n">${x.potencialT ? fmt(x.potencialT) : '—'}</td><td>${x.cliente ? esc(x.cliente) : '—'}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
    <section><h2>Maiores áreas sem cliente do VAL</h2><div class="tabela-rolavel">${op.length ? `<table><thead><tr><th>#</th><th>Imóvel</th><th>Município</th><th class="n">Distância</th><th class="n">Área (ha)</th><th class="n">Lavoura (ha)</th><th class="n">Potencial (t)</th><th>Porte</th><th>Socioamb.</th></tr></thead>
      <tbody>${op.map(x => `<tr><td><span class="num" style="background:#e5a528;color:#2b1d00">${x.n}</span></td><td><b>${esc(x.nome || 'Sem nome no registro')}</b><small>${esc(x.car || x.fonte)}</small></td><td>${esc(x.municipio)}</td><td class="n">${fmt(x.km, 1)} km</td><td class="n">${fmt(x.areaHa)}</td><td class="n">${fmt(x.lavouraHa)}</td><td class="n">${fmt(x.potencialT)}</td><td>${esc(x.porte || '—')}</td><td>${selo(x.risco)}</td></tr>`).join('')}</tbody></table>` : '<p class="nota">Todas as áreas do raio já têm cliente do VAL.</p>'}</div></section>
    <section><h2>Armazéns no raio (CONAB)</h2>${a.empresas.length ? `<table><thead><tr><th>Armazenador</th><th>Tipo</th><th class="n">Unidades</th><th class="n">Capacidade (t)</th><th class="n">Mais perto</th></tr></thead>
      <tbody>${a.empresas.map(e => `<tr><td><b>${esc(e.nome)}</b></td><td>${esc(e.dono)}</td><td class="n">${fmt(e.unidades)}</td><td class="n">${fmt(e.capacidadeT)}</td><td class="n">${fmt(e.km, 1)} km</td></tr>`).join('')}</tbody></table>
      <p class="nota">Cooperativas ${tCurtoR(a.porDono.coop || 0)} · empresas ${tCurtoR(a.porDono.priv || 0)} · oficiais ${tCurtoR(a.porDono.ofic || 0)} · granel ${tCurtoR(a.granelT)}. Armazém de pessoa física não tem endereço na CONAB e fica fora do raio.</p>` : '<p class="nota">Nenhum armazém da CONAB com endereço no raio.</p>'}</section>
    ${v.produtores.length ? `<section><h2>Clientes do VAL no raio</h2><table><thead><tr><th>Produtor</th><th class="n">Áreas no raio</th><th class="n">Potencial (t)</th><th class="n">Distância</th></tr></thead><tbody>${v.produtores.map(p => `<tr><td><b>${esc(p.nome)}</b></td><td class="n">${fmt(p.areas)}</td><td class="n">${fmt(p.potencialT)}</td><td class="n">${fmt(p.km, 1)} km</td></tr>`).join('')}</tbody></table></section>` : ''}
    <section><h2>Municípios</h2><table><thead><tr><th>Município</th><th class="n">Imóveis no raio</th><th class="n">Potencial (t)</th><th class="n">Com o VAL</th></tr></thead><tbody>${d.municipios.map(m => `<tr><td><b>${esc(m.municipio)}</b></td><td class="n">${fmt(m.imoveis)}</td><td class="n">${fmt(m.potencialT)}</td><td class="n">${m.potencialT ? `${fmt(m.valPotencialT / m.potencialT * 100, 1)}%` : '—'}</td></tr>`).join('')}</tbody></table></section>
    ${rodape(d.base, ['Imóveis contados pelo centro do polígono; parcela SIGEF dentro de CAR e CAR repetido não somam duas vezes. Potencial na safra média = lavoura estimada × rendimento médio do IBGE no município em 2021–2025, com as secas.', d.base.armazens ? `Armazéns: ${esc(d.base.armazens)}.` : ''].filter(Boolean))}`
  const { mapa, fundo } = novoMapa(), c = L.latLng(lat, lng)
  mapa.fitBounds(c.toBounds(d.km * 2000), { padding: [12, 12] })   // a caixa do círculo, sem depender do mapa já desenhado
  L.circle(c, { radius: d.km * 1000, color: '#0b6247', weight: 2.5, dashArray: '8 6', fillColor: '#c8f25e', fillOpacity: 0.08 }).addTo(mapa)
  for (const f of d.faixas.slice(0, -1)) L.circle(c, { radius: f.ateKm * 1000, color: '#ffffff', weight: 1.2, dashArray: '3 6', fill: false }).addTo(mapa)
  L.circleMarker(c, { radius: 6, color: '#fff', weight: 2, fillColor: '#0b2b27', fillOpacity: 1 }).addTo(mapa)
  for (const e of a.empresas) L.circleMarker([e.ponto[1], e.ponto[0]], { radius: 4 + Math.min(8, Math.sqrt(e.capacidadeT) / 40), color: '#fff', weight: 1, fillColor: '#7a57bf', fillOpacity: 0.9 }).addTo(mapa)
  for (const x of d.produtores?.itens || []) if (x.ponto) L.circleMarker([x.ponto[1], x.ponto[0]], { radius: 4, color: '#0b2b27', weight: 1, fillColor: x.cliente ? '#2d8cff' : '#c8f25e', fillOpacity: 0.95 }).addTo(mapa)
  for (const c of d.produtores?.clientesVal || []) if (c.ponto) L.circleMarker([c.ponto[1], c.ponto[0]], { radius: 5, color: '#fff', weight: 1.5, fillColor: '#2d8cff', fillOpacity: 1 }).addTo(mapa)
  for (const x of op) if (x.ponto) L.marker([x.ponto[1], x.ponto[0]], { icon: numero(x.n, 'oport') }).addTo(mapa)
  await aguardarMapa(fundo)
  pronto()
}
function resumoRaio(d) {
  const a = d.armazens, v = d.val, o = d.oportunidades
  return `Num raio de <b>${d.km} km</b> há ${fmt(d.imoveis.car)} imóveis no CAR, com <b>${fmt(d.imoveis.lavouraHa)} ha</b> de lavoura estimada e <b>${tCurtoR(d.potencialT.media)}</b> de potencial na safra média. `
    + (v.imoveis ? `O VAL tem <b>${fmt(v.fatiaPct, 1)}%</b> desse potencial, em ${plural(v.imoveis, 'imóvel vinculado', 'imóveis vinculados')} de ${plural(v.produtoresComArea, 'produtor', 'produtores')}. ` : 'Nenhuma área do raio está vinculada a produtor do VAL. ')
    + (a.capacidadeT ? `Os armazéns da CONAB no raio guardam ${tCurtoR(a.capacidadeT)}, <b>${fmt(a.coberturaPct)}% da safra possível</b>${a.coberturaPct < 100 ? ' (falta armazém: quem tem onde guardar compra na colheita)' : ' (sobra armazém: a disputa pelo grão é maior)'}. ` : 'Não há armazém da CONAB com endereço no raio. ')
    + (o.total ? `${plural(o.total, 'imóvel sem cliente soma', 'imóveis sem cliente somam')} ${tCurtoR(o.potencialT)}.` : '')
}

iniciar()
