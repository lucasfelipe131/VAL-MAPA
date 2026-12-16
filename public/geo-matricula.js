// VAL Geomap — leitura de matrícula com IA. Envia o PDF (ou as fotos) da certidão, acompanha a leitura e mostra o
// laudo: dono da área, ônus ativos com valores, enroscos e o cruzamento com a base (SIGEF, CAR, crédito, embargos).
// Entradas: botão "Matrícula" na busca, "Ler matrícula" no cartão do imóvel e "Ler" nos documentos do produtor.
const V = window.valMapa
const M = { status: null, timer: null, seq: 0, tecla: null }
const esc = s => (V ? V.esc(s) : String(s ?? ''))
const fmt = (v, d = 0) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d }))
const real = v => (v >= 1e6 ? `R$ ${fmt(v / 1e6, 2)} mi` : `R$ ${fmt(v, 2)}`)
const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
const tamanho = b => (b < 1048576 ? `${fmt(b / 1024)} KB` : `${fmt(b / 1048576, 1)} MB`)
const ico = n => window.valImersivo?.ICO?.[n] || ''
const SIT = { critico: ['Enrosco crítico', 'critico'], atencao: ['Pontos de atenção', 'atencao'], ok: ['Sem enrosco aparente', 'ok'] }
const NIVEL = { critico: 'Crítico', atencao: 'Atenção', info: 'Info' }
const ORIGEM = { regra: '', leitura: 'apontado na leitura', base: 'base do Geomap' }
const ACEITOS = ['pdf', 'jpg', 'jpeg', 'png', 'webp'], MAX_MB = 20

if (V) iniciar()
function iniciar() {
  const t = setInterval(() => {
    if (!document.querySelector('.im-busca')) return
    clearInterval(t); montarBotao()
  }, 400)
}
function montarBotao() {
  const caixa = document.querySelector('.im-busca')
  if (!caixa || caixa.querySelector('.mt-btn')) return
  const b = document.createElement('button')
  b.type = 'button'; b.className = 'im-ia-btn mt-btn'; b.title = 'Ler matrícula: dono, ônus e enroscos'; b.setAttribute('aria-label', 'Ler matrícula')
  b.innerHTML = '<svg class="geo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg><span>Matrícula</span>'
  b.onclick = () => abrir()
  const ia = caixa.querySelector('.ia-val-btn')
  if (ia) ia.after(b); else caixa.querySelector('kbd')?.before(b)
}

// --- janela -----------------------------------------------------------------------------------
function janela() {
  fechar()
  const d = document.createElement('div'); d.className = 'im-ajuda mt-dialogo'
  const card = document.createElement('div'); card.className = 'mt-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', 'Leitura de matrícula')
  card.innerHTML = `<button type="button" class="im-ajuda-x" data-mt-fechar aria-label="Fechar">${ico('fechar') || '×'}</button><div class="mt-corpo"></div>`
  d.append(card)
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-mt-fechar]')) fechar() })
  M.tecla = e => { if (e.key === 'Escape') { e.stopPropagation(); fechar() } }
  document.addEventListener('keydown', M.tecla, true)
  document.body.append(d)
  return card.querySelector('.mt-corpo')
}
function fechar() {
  clearTimeout(M.timer); M.seq++
  document.querySelector('.mt-dialogo')?.remove()
  if (M.tecla) document.removeEventListener('keydown', M.tecla, true); M.tecla = null
}
const corpo = () => document.querySelector('.mt-dialogo .mt-corpo')

// abrir({ imovel, producerId, documentoId, nome, leituraId, divisao, aoEnviar, aoTerminar }): divisao = leitura pedida pela
// gaveta Matrículas do CAR (lê também o perímetro); aoEnviar(id) = a leitura foi aceita (a gaveta já a põe na lista, mesmo
// que a janela feche no meio); aoTerminar(m) = o laudo pronto mostra "Voltar às matrículas do CAR"
async function abrir(ctx = {}) {
  const el = janela()
  if (ctx.leituraId) return mostrarLeitura(ctx.leituraId, ctx)
  const produtor = ctx.producerId ? (V.state.data?.producers || []).find(p => p.id === ctx.producerId) : null
  el.innerHTML = `
    <span class="mt-eyebrow">Leitura de matrícula com IA</span>
    <h3 class="mt-titulo">Dono, ônus e enroscos da área</h3>
    ${ctx.imovel ? `<p class="mt-ctx">Imóvel: <b>${esc(window.valGeo?.rotulo?.(ctx.imovel) || ctx.imovel.nome || ctx.imovel.id)}</b> · ${esc(ctx.imovel.fonte)} · ${esc(ctx.imovel.municipio)}${ctx.imovel.matricula ? ` · matrícula ${esc(ctx.imovel.matricula.length > 40 ? `${ctx.imovel.matricula.slice(0, 40)}…` : ctx.imovel.matricula)}` : ''}</p>` : ''}
    ${produtor ? `<p class="mt-ctx">Produtor: <b>${esc(produtor.name)}</b> · ${esc(produtor.municipality || '')}</p>` : ''}
    ${ctx.divisao ? '<p class="mt-ctx">Para as matrículas do CAR: lê também o perímetro da certidão (coordenadas, rumos e confrontações) para encaixar a matrícula no mapa. Conta como uma leitura.</p>' : ''}
    <div class="mt-aviso-status" data-mt-status hidden></div>
    ${ctx.documentoId ? `<div class="mt-arq-doc"><b>${esc(ctx.nome || 'Documento')}</b><span>dos documentos do produtor</span></div>`
      : `<label class="mt-soltar" data-mt-soltar>
          <input type="file" data-mt-arquivos multiple accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*">
          <b>Escolha o PDF da certidão ou as fotos das páginas</b>
          <span>ou arraste aqui · PDF, JPG, PNG ou WEBP · até ${MAX_MB} MB somados</span>
        </label>
        <ul class="mt-lista-arq" data-mt-lista></ul>
        ${ctx.producerId ? '<label class="mt-check"><input type="checkbox" data-mt-salvar checked> Guardar o arquivo nos documentos do produtor</label>' : ''}`}
    <div class="mt-acoes"><button type="button" class="btn primary" data-mt-ler ${ctx.documentoId ? '' : 'disabled'}>Ler matrícula</button></div>
    <p class="mt-nota">A IA lê todos os atos da certidão (registros e averbações), quem é o dono hoje e os ônus com valores. Regras fixas marcam o que está ativo ou cancelado e apontam os enroscos, e o Geomap cruza com o SIGEF, o CAR, o crédito rural do Banco Central e os embargos do IBAMA. Leva de 1 a 3 minutos. CPF e documentos pessoais não são guardados.</p>
    <div class="mt-anteriores" data-mt-anteriores></div>`
  let arquivos = [], bloqueado = false
  const lista = el.querySelector('[data-mt-lista]'), btn = el.querySelector('[data-mt-ler]')
  const mostrarArquivos = () => {
    if (!lista) return
    const total = arquivos.reduce((s, f) => s + f.size, 0)
    lista.innerHTML = arquivos.map((f, i) => `<li><span>${esc(f.name)}</span><small>${tamanho(f.size)}</small><button type="button" class="btn ghost small" data-mt-tirar="${i}" aria-label="Tirar ${esc(f.name)}">×</button></li>`).join('')
      + (arquivos.length > 1 ? `<li class="mt-total"><span>${arquivos.length} arquivos, lidos nesta ordem</span><small>${tamanho(total)}</small></li>` : '')
    btn.disabled = !arquivos.length || bloqueado
  }
  const juntar = fs => {
    for (const f of fs) {
      const ext = (f.name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()
      if (!ACEITOS.includes(ext)) { V.toast(`${f.name}: use PDF, JPG, PNG ou WEBP.`, true); continue }
      arquivos.push(f)
    }
    arquivos = arquivos.slice(0, 12); mostrarArquivos()
  }
  el.querySelector('[data-mt-arquivos]')?.addEventListener('change', e => { juntar([...e.target.files]); e.target.value = '' })
  const zona = el.querySelector('[data-mt-soltar]')
  if (zona) {
    zona.addEventListener('dragover', e => { e.preventDefault(); zona.classList.add('sobre') })
    zona.addEventListener('dragleave', () => zona.classList.remove('sobre'))
    zona.addEventListener('drop', e => { e.preventDefault(); zona.classList.remove('sobre'); juntar([...e.dataTransfer.files]) })
  }
  el.addEventListener('click', e => {
    const t = e.target.closest('[data-mt-tirar]'); if (t) { arquivos.splice(Number(t.dataset.mtTirar), 1); mostrarArquivos(); return }
    const a = e.target.closest('[data-mt-abrir]'); if (a) { mostrarLeitura(a.dataset.mtAbrir, ctx); return }
  })
  btn.addEventListener('click', () => enviar(ctx, arquivos, el.querySelector('[data-mt-salvar]')?.checked !== false))
  // situação do serviço e leituras anteriores deste imóvel/produtor
  try {
    const q = new URLSearchParams(ctx.imovel ? { imovelId: ctx.imovel.id } : ctx.producerId ? { producerId: ctx.producerId } : {})
    const r = await V.api(`/api/geo/matriculas?${q}`)
    M.status = r.status
    if (!r.status?.disponivel || r.status.usadasHoje >= r.status.limiteDia) {
      const s = el.querySelector('[data-mt-status]'); s.hidden = false
      s.textContent = !r.status?.disponivel ? `Leitura indisponível: ${r.status?.motivo || 'serviço fora do ar'}` : `Limite de ${r.status.limiteDia} leituras por dia atingido. Amanhã libera de novo.`
      bloqueado = true; btn.disabled = true
    }
    const box = el.querySelector('[data-mt-anteriores]')
    if (r.itens.length && box) box.innerHTML = `<h4>Leituras ${ctx.imovel ? 'deste imóvel' : ctx.producerId ? 'deste produtor' : 'recentes'}</h4><ul>${r.itens.slice(0, 8).map(itemAnterior).join('')}</ul>`
  } catch (e) { const s = el.querySelector('[data-mt-status]'); if (s) { s.hidden = false; s.textContent = e.message } }
}
const itemAnterior = m => `<li><button type="button" data-mt-abrir="${esc(m.id)}">
  <span class="mt-sit ${m.status === 'pronto' ? SIT[m.situacao]?.[1] || '' : m.status}">${m.status === 'pronto' ? esc(SIT[m.situacao]?.[0] || '') : m.status === 'erro' ? 'Erro' : 'Lendo…'}</span>
  <b>${m.matricula ? `Matrícula ${esc(m.matricula)}` : esc(m.arquivos?.[0]?.nome || 'Leitura')}</b>
  <small>${esc([m.cartorio || m.municipio, new Date(m.createdAt).toLocaleDateString('pt-BR')].filter(Boolean).join(' · '))}</small></button></li>`

// lê os arquivos em base64 e manda; depois acompanha a leitura
const base64 = f => new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => falha(new Error(`Não deu para ler ${f.name}.`)); r.readAsDataURL(f) })
async function enviar(ctx, arquivos, salvar) {
  const el = corpo(); if (!el) return
  if (!ctx.documentoId) {
    if (!arquivos.length) return V.toast('Escolha o arquivo da matrícula.', true)
    if (arquivos.reduce((s, f) => s + f.size, 0) > MAX_MB * 1048576) return V.toast(`Os arquivos passam de ${MAX_MB} MB somados. Mande um PDF mais leve ou menos fotos.`, true)
  }
  const btn = el.querySelector('[data-mt-ler]'); btn.disabled = true; btn.textContent = 'Enviando…'
  let r
  try {
    const body = { imovelId: ctx.imovel?.id || '', producerId: ctx.producerId || '', salvar, ...(ctx.divisao ? { divisao: true } : {}) }
    if (ctx.documentoId) body.documentoId = ctx.documentoId
    else body.arquivos = await Promise.all(arquivos.map(async f => ({ nome: f.name, dados: await base64(f) })))
    r = await V.api('/api/geo/matriculas', { method: 'POST', body })
  } catch (e) { V.toast(e.message, true); btn.disabled = false; btn.textContent = 'Ler matrícula'; return }
  acompanhar(r.id, ctx)
  // quem abriu a janela (a gaveta do CAR) fica sabendo do envio; um erro dele não pode parecer falha do envio
  try { ctx.aoEnviar?.(r.id) } catch (e) { console.error('Leitura enviada, mas quem abriu a janela falhou ao receber:', e) }
}
function acompanhar(id, ctx) {
  const el = corpo(); if (!el) return
  const t0 = Date.now(), seq = ++M.seq
  el.innerHTML = `<span class="mt-eyebrow">Leitura de matrícula com IA</span><h3 class="mt-titulo">Lendo a certidão…</h3>
    <div class="mt-lendo"><span class="mt-giro" aria-hidden="true"></span><div><b data-mt-tempo>0 s</b><small>Lendo os atos, achando o dono e os ônus, depois cruzando com a base. Leva de 1 a 3 minutos; pode fechar a janela, a leitura continua e fica na lista.</small></div></div>`
  const passo = async () => {
    if (seq !== M.seq || !corpo()) return
    const tempo = corpo().querySelector('[data-mt-tempo]'); if (tempo) { const s = Math.round((Date.now() - t0) / 1000); tempo.textContent = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s` }
    try {
      const m = await V.api(`/api/geo/matriculas/${encodeURIComponent(id)}`)
      if (seq !== M.seq) return
      if (m.status === 'pronto' || m.status === 'erro') return renderizar(m, ctx)
    } catch (e) { if (seq === M.seq) return erro(e.message, ctx) }
    M.timer = setTimeout(passo, 3000)
  }
  M.timer = setTimeout(passo, 2000)
}
async function mostrarLeitura(id, ctx = {}) {
  const el = corpo() || janela()
  el.innerHTML = '<p class="im-fm-carregando">Abrindo a leitura…</p>'
  try {
    const m = await V.api(`/api/geo/matriculas/${encodeURIComponent(id)}`)
    if (m.status === 'lendo') return acompanhar(m.id, ctx)
    renderizar(m, ctx)
  } catch (e) { erro(e.message, ctx) }
}
const erro = (msg, ctx = {}) => { const el = corpo(); if (el) el.innerHTML = `<span class="mt-eyebrow">Leitura de matrícula</span><p class="im-fm-erro"><span>${esc(msg)}</span></p><div class="mt-acoes"><button type="button" class="btn" data-mt-nova>Nova leitura</button></div>`; ligarAcoes(null, ctx) }

// --- laudo ---------------------------------------------------------------------------------------
function renderizar(m, ctx) {
  const el = corpo(); if (!el) return
  if (m.status === 'erro') return erro(`A leitura falhou: ${m.erro || 'erro desconhecido'}`, ctx)
  el.innerHTML = (ctx.aoTerminar ? htmlVoltar(m) : '') + htmlLaudo(m)
  ligarAcoes(m, ctx)
}
// leitura pedida pela gaveta Matrículas do CAR: o que saiu do perímetro e a volta para a gaveta
const htmlVoltar = m => `<div class="mt-voltar"><span>${m.perimetro?.vertices?.length ? `Perímetro lido: ${fmt(m.perimetro.vertices.length)} vértices. A matrícula entra no mapa pelas coordenadas quando elas conferem com a área.` : esc(m.perimetroErro || 'Sem as coordenadas do perímetro: a matrícula entra na divisão do CAR pela área.')}</span><button type="button" class="btn primary" data-mt-voltar>Voltar às matrículas do CAR</button></div>`
export function htmlLaudo(m) {
  const l = m.laudo, im = l.imovel, [sitTxt, sitCls] = SIT[l.situacao] || SIT.ok
  const ativos = l.onus.ativos, canc = l.onus.cancelados
  const donos = l.proprietarios.length ? `<div class="mt-rolar"><table class="mt-tab"><thead><tr><th scope="col">Proprietário</th><th scope="col">Parte</th><th scope="col">Desde</th><th scope="col">Como adquiriu</th></tr></thead><tbody>
      ${l.proprietarios.map(p => `<tr><th scope="row">${esc(p.nome)}${p.tipo === 'espolio' ? ' <span class="mt-tag critico">espólio</span>' : p.tipo === 'empresa' ? ' <span class="mt-tag">empresa</span>' : ''}${p.conjuge ? `<small>cônjuge: ${esc(p.conjuge)}${p.regimeBens ? ` · ${esc(p.regimeBens)}` : ''}</small>` : ''}</th>
        <td>${esc(p.fracao || (p.percentual != null ? `${fmt(p.percentual, 2)}%` : '—'))}</td><td>${dataBr(p.dataAquisicao) || '—'}</td><td>${esc(p.formaAquisicao || '—')}${p.atoAquisicao ? ` <small>${esc(p.atoAquisicao)}${p.valorAquisicao ? ` · ${real(p.valorAquisicao)}` : ''}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="mt-vazio">O proprietário atual não foi identificado na leitura.</p>'
  const linhaOnus = o => `<tr class="${o.cancelado ? 'cancelado' : ''}"><th scope="row">${esc(o.rotulo)}${o.grau ? ` <small>${esc(o.grau)} grau</small>` : ''}${o.titulo ? `<small>${esc(o.titulo)}</small>` : ''}${o.processo ? `<small>processo ${esc(o.processo)}</small>` : ''}</th>
    <td>${esc(o.credor || '—')}${o.devedor ? `<small>devedor: ${esc(o.devedor)}</small>` : ''}</td><td class="num">${o.valor ? (o.emReais ? real(o.valor) : `${esc(o.moeda)} ${fmt(o.valor, 2)}`) : '—'}</td>
    <td>${esc(o.ato || '—')}${o.dataRegistro ? `<small>${dataBr(o.dataRegistro)}</small>` : ''}</td><td>${o.cancelado ? `cancelado${o.canceladoPor ? ` (${esc(o.canceladoPor)})` : ''}` : o.vencimento ? `${dataBr(o.vencimento)}${o.vencimento < new Date().toISOString().slice(0, 10) ? ' <span class="mt-tag atencao">vencido</span>' : ''}` : '—'}</td></tr>`
  const cabOnus = '<thead><tr><th scope="col">Ônus</th><th scope="col">Credor / a favor de</th><th scope="col" class="num">Valor</th><th scope="col">Registro</th><th scope="col">Vencimento</th></tr></thead>'
  const onusAtivos = ativos.length ? `<div class="mt-rolar"><table class="mt-tab">${cabOnus}<tbody>${ativos.map(linhaOnus).join('')}</tbody>
      ${l.onus.somaAtivaReais ? `<tfoot><tr><th scope="row" colspan="2">Dívidas e garantias ativas em reais</th><td class="num"><b>${real(l.onus.somaAtivaReais)}</b></td><td colspan="2"></td></tr></tfoot>` : ''}</table></div>`
    : '<p class="mt-vazio">Nenhum ônus ativo na matrícula.</p>'
  const enroscos = l.enroscos.length ? `<ul class="mt-enroscos">${l.enroscos.map(e => `<li class="${e.nivel}"><span class="mt-nivel">${NIVEL[e.nivel]}</span><p>${esc(e.texto)}${ORIGEM[e.origem] ? ` <small>${ORIGEM[e.origem]}</small>` : ''}</p></li>`).join('')}</ul>` : '<p class="mt-vazio">Nenhum enrosco apontado.</p>'
  const base = (m.imoveis || []).length ? `<div class="mt-imoveis">${m.imoveis.map(x => `<div class="mt-imovel">
      <div><span class="gf-fonte ${x.fonte === 'CAR' ? 'car' : 'sigef'}">${esc(x.fonte)}</span><b>${esc(x.nome || (x.fonte === 'CAR' ? `CAR …${String(x.car).slice(-8)}` : `Parcela ${x.parcela || x.id}`))}</b>
        <small>${esc(x.municipio)} · ${fmt(x.areaHa, 1)} ha${x.matricula ? ` · matrícula ${esc(x.matricula)}` : ''} · ${x.por === 'escolhido' ? 'imóvel escolhido' : 'mesmo número de matrícula'}</small></div>
      <ul>${x.risco?.nivel !== 'ok' ? `<li class="${x.risco.nivel}">Socioambiental: ${esc(x.risco.motivo || x.risco.nivel)}</li>` : '<li>Socioambiental: sem alerta</li>'}
        ${x.cobertura ? `<li>Uso do solo (MapBiomas ${esc(x.cobertura.ano)}): lavoura ${fmt(x.cobertura.lavoura || 0)} ha · mata nativa ${fmt(x.cobertura.mata || 0)} ha${x.cobertura.campo ? ` · campo ${fmt(x.cobertura.campo)} ha` : ''}</li>` : ''}
        ${x.historico ? `<li class="${x.historico.alerta ? 'atencao' : ''}">Histórico (MapBiomas): ${fmt(x.historico.agro2008Pct, 0)}% já era uso agropecuário em 2008 · nativa aberta depois ${fmt(x.historico.abertura2008Ha || 0, 1)} ha · mata convertida ${fmt(x.historico.mataConvertida2008Ha || 0, 1)} ha${x.historico.abertura2020Ha != null ? ` · depois de 2020 ${fmt(Math.max(x.historico.abertura2020Ha, x.historico.mataConvertida2020Ha || 0), 1)} ha` : ''}</li>` : ''}
        ${x.creditoAtivo ? `<li>Crédito rural em aberto: ${x.creditoAtivo.operacoes} operaç${x.creditoAtivo.operacoes === 1 ? 'ão' : 'ões'}, ${real(x.creditoAtivo.valor)} (${esc(x.creditoAtivo.bancos.join(', '))})</li>` : ''}</ul>
      <button type="button" class="btn small ghost" data-mt-mapa="${esc(x.id)}">Ver no mapa</button></div>`).join('')}</div>`
    : '<p class="mt-vazio">A matrícula não foi achada na base do Geomap (só as parcelas do SIGEF trazem matrícula).</p>'
  const dados = [['Cartório', im.cartorio], ['CNS', im.cns], ['Comarca', im.comarca], ['Município', [im.municipio, im.uf].filter(Boolean).join('/')], ['Denominação', im.denominacao], ['Área', im.areaTexto || (im.areaHa ? `${fmt(im.areaHa, 4)} ha` : '')],
    ['Código INCRA (CCIR)', im.codigoIncra], ['NIRF / CIB', im.nirf], ['CAR', im.car], ['Certificação INCRA (SIGEF)', im.certificacaoIncra || (im.georreferenciado ? 'georreferenciado' : 'não averbada')], ['Origem', im.matriculaOrigem], ['Certidão emitida em', dataBr(im.dataCertidao)],
    ['Leitura', `${l.legibilidade}${l.observacaoLeitura ? ` · ${l.observacaoLeitura}` : ''}`]].filter(([, v]) => v)
  return `
    <span class="mt-eyebrow">Laudo da matrícula · leitura de ${dataBr(m.updatedAt || m.createdAt)}</span>
    <div class="mt-topo"><h3 class="mt-titulo">${im.matricula ? `Matrícula ${esc(im.matricula)}` : 'Matrícula'}</h3><span class="mt-sit ${sitCls}">${sitTxt}</span></div>
    <p class="mt-ctx">${esc([im.cartorio, [im.municipio, im.uf].filter(Boolean).join('/'), im.denominacao].filter(Boolean).join(' · '))}</p>
    <p class="mt-resumo">${esc(l.resumo)}</p>
    <div class="mt-kpis">
      <div><span>Área na matrícula</span><b>${im.areaHa ? `${fmt(im.areaHa, 2)} ha` : '—'}</b></div>
      <div><span>Dono${l.proprietarios.length === 1 ? '' : 's'}</span><b>${fmt(l.proprietarios.length)}</b></div>
      <div><span>Ônus ativos</span><b>${fmt(ativos.length)}</b><small>${l.onus.somaAtivaReais ? real(l.onus.somaAtivaReais) : ''}</small></div>
      <div class="${sitCls}"><span>Enroscos</span><b>${fmt(l.contagem.critico)} · ${fmt(l.contagem.atencao)}</b><small>críticos · atenção</small></div>
    </div>
    <h4>Dono da área</h4>${donos}
    <h4>Ônus ativos</h4>${onusAtivos}
    ${m.garantia ? `<h4>Garantia</h4>${htmlGarantia(m.garantia)}` : ''}
    ${htmlCadastro(m.cadastro)}
    <h4>Enroscos</h4>${enroscos}
    <h4>Na base do Geomap</h4>${base}
    ${canc.length ? `<details class="mt-mais"><summary>Ônus cancelados (${canc.length})</summary><div class="mt-rolar"><table class="mt-tab">${cabOnus}<tbody>${canc.map(linhaOnus).join('')}</tbody></table></div></details>` : ''}
    <details class="mt-mais"><summary>Dados do imóvel</summary><dl class="mt-dados">${dados.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>
    <details class="mt-mais"><summary>Todos os atos (${l.atos.length})</summary><ol class="mt-atos">${l.atos.map(a => `<li><b>${esc(a.ato)}</b><span>${dataBr(a.data) || 's/ data'}</span><p>${esc(a.resumo)}${a.valor ? ` <small>${a.moeda && !/^r\$$/i.test(a.moeda) ? esc(a.moeda) : 'R$'} ${fmt(a.valor, 2)}</small>` : ''}</p></li>`).join('')}</ol></details>
    <p class="mt-nota">Leitura automática da certidão pela IA da VAL, com regras fixas e o cruzamento com a base pública. Confira na certidão de inteiro teor atualizada e com o jurídico antes de fechar negócio.</p>
    <div class="mt-acoes"><button type="button" class="btn" data-mt-imprimir>Imprimir / PDF</button><button type="button" class="btn ghost" data-mt-nova>Nova leitura</button><button type="button" class="btn ghost danger" data-mt-apagar>Apagar leitura</button></div>`
}
// --- garantia: terra nua pelo VTN × uso do solo, ônus que pesam, margem livre e o que impede ou pede cuidado ------
const VER_GAR = { apta: 'ok', ressalvas: 'atencao', inapta: 'critico' }
const reaisInt = v => (v == null ? '—' : `R$ ${fmt(v)}`)
export function htmlGarantia(g) {
  if (!g) return ''
  const v = g.valor, cls = VER_GAR[g.veredito] || ''
  const pontos = g.pontos.length ? `<ul class="mt-enroscos mt-gar-pontos">${g.pontos.map(p => `<li class="${p.nivel === 'bloqueio' ? 'critico' : 'atencao'}"><span class="mt-nivel">${p.nivel === 'bloqueio' ? 'Impede' : 'Ressalva'}</span><p>${esc(p.texto)}</p></li>`).join('')}</ul>`
    : '<p class="mt-vazio">Nada na matrícula impede a garantia.</p>'
  const como = v ? `<details class="mt-mais"><summary>Como a terra foi avaliada</summary><div class="mt-rolar"><table class="mt-tab"><thead><tr><th scope="col">Aptidão (VTN da Receita)</th><th scope="col" class="num">Hectares</th><th scope="col" class="num">R$/ha ${esc(v.ano || '')}</th><th scope="col" class="num">Valor</th></tr></thead>
      <tbody>${v.partes.map(p => `<tr><th scope="row">${esc(p.rotulo)}</th><td class="num">${fmt(p.ha, 2)}</td><td class="num">${fmt(p.reaisHa)}</td><td class="num">${reaisInt(p.reais)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">Terra nua</th><td class="num">${fmt(v.areaHa, 2)}</td><td class="num">${fmt(v.porHa)}</td><td class="num"><b>${reaisInt(v.reais)}</b></td></tr></tfoot></table></div>
      <p class="mt-cad-ajuda">Uso do solo do MapBiomas ${v.base === 'imovel' ? `do imóvel ligado (${esc(v.imovel)})` : `médio de ${esc(g.municipio || 'município')}, porque a matrícula não foi ligada a um imóvel da base`}, aplicado à área ${v.areaDaMatricula ? 'da matrícula' : 'do imóvel'}. A lavoura fica no terreno mais plano${v.relevo ? ' (declividade do Copernicus: boa até 8%, regular até 20%)' : ' (sem o relevo: toda como aptidão regular)'}. ${v.vizinhos ? `O município não informa o VTN à Receita: os valores são a média dos vizinhos que informam, pesada pela distância (${v.vizinhos.map(x => `${esc(x.municipio)}, ${fmt(x.km)} km`).join('; ')}).` : 'O VTN é o que o município informa à Receita para o ITR.'} É terra nua, sem benfeitorias, e costuma ficar abaixo do mercado.</p></details>`
    : '<p class="mt-vazio">Sem o VTN do município ou a área da matrícula: o valor da terra não foi estimado.</p>'
  return `<section class="mt-gar" data-mt-garantia>
    <div class="mt-gar-cab"><span class="mt-sit ${cls}">${esc(g.rotulo)}</span>
      <label class="mt-gar-ltv">Crédito até <select data-mt-ltv aria-label="Percentual do valor da terra que pode virar crédito">${[40, 50, 60, 70, 80].map(n => `<option value="${n}"${n === g.ltv ? ' selected' : ''}>${n}%</option>`).join('')}</select> do valor</label></div>
    <div class="mt-kpis">
      <div><span>Terra nua estimada</span><b>${v ? reaisInt(v.reais) : '—'}</b><small>${v ? `${reaisInt(v.porHa)}/ha · VTN ${esc(v.ano || '')}${v.vizinhos ? ' dos vizinhos' : ''}` : 'sem VTN'}</small></div>
      <div class="${g.comprometidoPct >= 60 ? 'atencao' : ''}"><span>Ônus que pesam</span><b>${reaisInt(g.comprometido)}</b><small>${g.comprometidoPct != null ? `${fmt(g.comprometidoPct, 1)}% do valor` : ''}${g.onus.somaVencida ? ` · ${reaisInt(g.onus.somaVencida)} vencidos sem baixa` : ''}</small></div>
      <div class="${g.veredito === 'inapta' ? 'critico' : ''}"><span>Margem livre</span><b>${g.veredito === 'inapta' ? 'não aceitar' : reaisInt(g.margem)}</b><small>${g.veredito !== 'inapta' && g.margemSeBaixar > g.margem ? `${reaisInt(g.margemSeBaixar)} com as baixas` : g.limite != null ? `limite ${reaisInt(g.limite)}` : ''}</small></div>
      <div><span>Próxima hipoteca</span><b>${g.proximoGrau ? `${g.proximoGrau}º grau` : '—'}</b><small>${g.proximoGrau > 1 ? 'credor anterior recebe antes' : g.proximoGrau ? 'sem hipoteca em vigor' : ''}</small></div>
    </div>
    ${pontos}${como}
    <p class="mt-cad-ajuda">Os ônus contam pelo valor registrado no ato, não pelo saldo devedor de hoje. É triagem: o aceite passa pelo laudo de avaliação e pelo jurídico, com a certidão atualizada.</p>
  </section>`
}

// --- pronto para o cadastro ----------------------------------------------------------------------
// os campos na ordem da tela do bem imóvel (abas Bem Imóvel e Ônus do Imóvel), cada um com botão de copiar; em cinza,
// o que a matrícula não diz (saldo devedor, contrato…)
const ICO_COPIAR = '<svg class="geo-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>'
function htmlCadastro(c) {
  if (!c) return ''
  const linha = x => `<div class="mt-cad-l${x.valor ? '' : ' falta'}"><span>${esc(x.campo)}</span><div><b>${x.valor ? esc(x.valor) : '—'}</b>${x.falta && !x.valor ? `<small>${esc(x.falta)}</small>` : x.nota ? `<small>${esc(x.nota)}</small>` : ''}</div>${x.valor ? `<button type="button" class="mt-copiar" data-mt-copiar="${esc(x.valor)}" title="Copiar ${esc(x.campo)}" aria-label="Copiar ${esc(x.campo)}">${ICO_COPIAR}</button>` : '<i></i>'}</div>`
  const bloco = (titulo, campos, chave, tag = '') => `<div class="mt-cad-bloco"><div class="mt-cad-cab"><b>${titulo}</b>${tag}<button type="button" class="btn small ghost" data-mt-copiar-bloco="${chave}">Copiar tudo</button></div>${campos.map(linha).join('')}</div>`
  const ativos = c.onus.map((o, i) => ({ o, i })).filter(x => x.o.ativo), baixados = c.onus.map((o, i) => ({ o, i })).filter(x => !x.o.ativo)
  const onusHtml = ({ o, i }) => bloco(`Ônus do Imóvel · ${esc(o.campos[0].valor || o.ato)}`, o.campos, `onus:${i}`, `<span class="mt-tag ${o.ativo ? 'atencao' : ''}">${o.ativo ? 'pendente' : 'baixado'}</span>`)
  return `<h4>Pronto para o cadastro</h4>
    <p class="mt-cad-ajuda">Os campos na ordem da tela do bem imóvel. Clique no ícone para copiar um valor ou em "Copiar tudo" para o bloco inteiro; em cinza, o que a matrícula não diz.</p>
    ${bloco('Bem Imóvel', c.bem, 'bem')}
    ${ativos.length ? ativos.map(onusHtml).join('') : '<p class="mt-vazio">Nenhum ônus pendente para cadastrar.</p>'}
    ${baixados.length ? `<details class="mt-mais"><summary>Ônus baixados (${baixados.length})</summary>${baixados.map(onusHtml).join('')}</details>` : ''}
    <div class="mt-acoes"><button type="button" class="btn small" data-mt-planilha>Planilha do cadastro (Excel)</button></div>`
}
async function copiar(txt, botao) {
  try { await navigator.clipboard.writeText(txt) } catch {
    const t = document.createElement('textarea'); t.value = txt; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.append(t); t.select()
    try { document.execCommand('copy') } catch { /* sem área de transferência */ } t.remove()
  }
  if (botao) { botao.classList.add('ok'); setTimeout(() => botao.classList.remove('ok'), 1200) }
  V.toast('Copiado.')
}
// planilha do cadastro: uma linha por ônus com as colunas da tela, e os dados do bem imóvel no começo de cada linha
// (CSV com ponto e vírgula e BOM, abre direto no Excel)
function baixarPlanilha(m) {
  const c = m.cadastro; if (!c) return
  const cel = v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const bemCols = c.bem.filter(x => ['Bem imóvel', 'Matrícula', 'Área (ha)', 'Município', 'Cartório'].includes(x.campo))
  const onusCols = c.onus[0]?.campos.map(x => x.campo) || ['Nr. registro', 'Tipo de documento', 'Tipo', 'Qtde. área', 'Valor registro', 'Saldo devedor', 'Tipo de gravame', 'Débitos com terceiro', 'Credor', 'Número do título', 'Data de vencimento', 'Status', 'Contrato', 'Observação']
  const linhas = [[...bemCols.map(x => x.campo), ...onusCols].map(cel).join(';')]
  for (const o of c.onus.length ? c.onus : [{ campos: [] }]) linhas.push([...bemCols.map(x => x.valor), ...onusCols.map(k => o.campos.find(x => x.campo === k)?.valor || '')].map(cel).join(';'))
  const blob = new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `cadastro-matricula-${String(m.laudo.imovel.matricula || '').replace(/\D/g, '') || 'sem-numero'}.csv`
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function ligarAcoes(m, ctx) {
  const el = corpo(); if (!el) return
  // outro percentual de crédito: recalcula a garantia no servidor e troca só o bloco
  el.onchange = async e => {
    const s = e.target.closest('[data-mt-ltv]'); if (!s || !m?.id) return
    s.disabled = true
    try {
      const n = await V.api(`/api/geo/matriculas/${encodeURIComponent(m.id)}?ltv=${encodeURIComponent(s.value)}`)
      m.garantia = n.garantia
      const box = el.querySelector('[data-mt-garantia]'); if (box && n.garantia) box.outerHTML = htmlGarantia(n.garantia)
    } catch (er) { V.toast(er.message, true); s.disabled = false }
  }
  el.onclick = async e => {
    const cp = e.target.closest('[data-mt-copiar]')
    if (cp) return copiar(cp.dataset.mtCopiar, cp)
    const cb = e.target.closest('[data-mt-copiar-bloco]')
    if (cb && m?.cadastro) {
      const k = cb.dataset.mtCopiarBloco, campos = k === 'bem' ? m.cadastro.bem : m.cadastro.onus[Number(k.split(':')[1])]?.campos || []
      return copiar(campos.filter(x => x.valor).map(x => `${x.campo}: ${x.valor}`).join('\n'), cb)
    }
    if (m && e.target.closest('[data-mt-planilha]')) return baixarPlanilha(m)
    if (m && ctx.aoTerminar && e.target.closest('[data-mt-voltar]')) { fechar(); ctx.aoTerminar(m); return }
    if (e.target.closest('[data-mt-nova]')) return abrir({ imovel: ctx.imovel, producerId: ctx.producerId || m?.producerId || '', divisao: ctx.divisao, aoEnviar: ctx.aoEnviar, aoTerminar: ctx.aoTerminar })
    if (m && e.target.closest('[data-mt-imprimir]')) return imprimir(m)
    if (m && e.target.closest('[data-mt-apagar]')) {
      if (!confirm('Apagar esta leitura? O laudo some da lista (o arquivo nos documentos do produtor fica).')) return
      try { await V.api(`/api/geo/matriculas/${encodeURIComponent(m.id)}`, { method: 'DELETE' }); V.toast('Leitura apagada.'); abrir({ imovel: ctx.imovel, producerId: ctx.producerId, divisao: ctx.divisao, aoEnviar: ctx.aoEnviar, aoTerminar: ctx.aoTerminar }) } catch (er) { V.toast(er.message, true) }
      return
    }
    const mapa = e.target.closest('[data-mt-mapa]')
    if (mapa) {
      try {
        const fc = await V.api(`/api/geo/imoveis/${encodeURIComponent(mapa.dataset.mtMapa)}`)
        const p = fc.features?.[0]?.properties; if (!p) throw new Error('Imóvel não encontrado.')
        fechar(); window.valGeo?.mostrarImovel(p)
      } catch (er) { V.toast(er.message, true) }
    }
  }
}
// página limpa para imprimir ou salvar em PDF
function imprimir(m) {
  const w = window.open('', '_blank'); if (!w) return V.toast('Libere as janelas do navegador para imprimir.', true)
  const css = `body{font:13px/1.45 Manrope,system-ui,sans-serif;color:#10231f;margin:28px}h3{margin:4px 0;font-size:20px}h4{margin:18px 0 6px;font-size:14px;border-bottom:1px solid #dce8e4;padding-bottom:4px}
    table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #edf2f0;vertical-align:top}small{display:block;color:#6c7f78;font-size:11px}.num{text-align:right}
    .mt-eyebrow{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6c7f78}.mt-sit,.mt-tag,.mt-nivel{font-size:11px;font-weight:700;text-transform:uppercase}.critico{color:#b42318}.atencao{color:#9a6a08}
    .mt-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.mt-kpis div{border:1px solid #dce8e4;border-radius:8px;padding:6px 8px}.mt-kpis span{display:block;font-size:10px;text-transform:uppercase;color:#6c7f78}
    ul{padding-left:18px}.mt-enroscos{list-style:none;padding:0}.mt-enroscos li{display:flex;gap:8px;padding:4px 0;border-bottom:1px solid #edf2f0}.mt-enroscos p{margin:0}details{margin-top:10px}details>summary{font-weight:700}
    .mt-acoes,button,.mt-gar-ltv{display:none}.mt-gar-cab{margin-bottom:6px}.ok{color:#05704f}.mt-cad-bloco{border:1px solid #dce8e4;border-radius:8px;padding:6px 8px;margin-bottom:8px;page-break-inside:avoid}.mt-cad-cab{display:flex;gap:8px;font-weight:700;border-bottom:1px solid #edf2f0;padding-bottom:4px}.mt-cad-l{display:grid;grid-template-columns:150px 1fr;gap:8px;padding:2px 0}.mt-cad-l>span{color:#6c7f78}.mt-cad-l i{display:none}.mt-cad-ajuda{color:#6c7f78;font-size:11px}.mt-imovel{border:1px solid #dce8e4;border-radius:8px;padding:8px;margin-bottom:6px}dl{display:grid;grid-template-columns:180px 1fr;gap:4px 10px}dd{margin:0}.mt-atos li{margin-bottom:4px}.mt-atos span{color:#6c7f78;margin:0 6px}.mt-atos p{display:inline}`
  w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Matrícula ${esc(m.laudo.imovel.matricula || '')} · VAL Geomap</title><style>${css}</style></head><body>${htmlLaudo(m)}</body></html>`)
  w.document.close(); w.document.querySelectorAll('details').forEach(d => { d.open = true })
  setTimeout(() => w.print(), 300)
}

window.valMatricula = { abrir, fechar }
