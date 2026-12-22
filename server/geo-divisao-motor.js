// VAL Geomap — divisão do CAR por matrícula no motor: junta a base (o CAR, as parcelas SIGEF que cruzam o contorno, os
// vizinhos), as leituras de certidão e o MapBiomas às funções puras (geo-divisao.js, geo-memorial-car.js) e atende as
// rotas /api/geo/divisao/:id. geo-inteligencia.js só liga as rotas; a base, o leitor e o raster chegam por injeção.
//
// O que vem da tela não é tomado como certo: áreas, "a conferir", área livre e cabeçalho do CAR são refeitos, o desenho
// SIGEF sai da base e a divisão a salvar é conferida contra o contorno do CAR de agora (peça fora do CAR ou peças
// sobrepostas → 422, nada salvo): geo-divisao-conferir.js. Mensagens técnicas (erros de recorte, falha da IA) vão para o
// log, nunca para a tela.
//
// O contorno consertado, as parcelas SIGEF que cruzam, o rascunho, o MapBiomas das peças e a conferência ao salvar são
// contas pesadas: rodam numa worker thread (geo-divisao-tarefas.js), para um CAR de 30 mil vértices não segurar o servidor
// por segundos. Aqui ficam o banco, a proposta com matrículas a encaixar e os cortes.
import Anthropic from '@anthropic-ai/sdk'
import { montarDivisao, pedidoOrdem, validarOrdem, createOrdenadorIA, aplicarCortes, ajustarCorte, areaHaGeom, recortar, tirar, unir, confrontantesDaPeca } from './geo-divisao.js'
import { abrirConta, reconstruir, derivar, foraMedida, dadosDaLeitura, coordOk, geomOk, caixa, cruzam, r4, texto, numero, listaDe, nomeDe, soDig, ehResto } from './geo-divisao-conferir.js'
import { trabalhadorPadrao, marca, mapaDoDesenho, MAPA_VAZIO } from './geo-divisao-tarefas.js'
import { memoriaisCarHtml, memoriaisCarZip, memoriaisCarTxt } from './geo-memorial-car.js'
import { usoMapBiomas, resumoAgricola, talhoesAgricultaveis, AGRICULTAVEL_MB } from './geo-mapbiomas.js'
import { perimetro, listaMatriculas } from './geo-exportar.js'
import { repararPoligono } from './geo-qualidade.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ORIGENS = ['sigef', 'certidao', 'proposta', 'desenhada']
const EIXOS = ['norte-sul', 'leste-oeste']
const MOTIVO_DESENHADA = 'Divisa ajustada à mão na tela; confira no satélite.'
const AVISO_IA_FALHOU = 'A VAL não respondeu; a ordem saiu pelas regras.'
const AVISO_IA_INVALIDA = 'A VAL sugeriu uma ordem que não fecha com as matrículas e os pedaços; a ordem saiu pelas regras.'
const AVISO_BASE_MUDOU = 'A base mudou desde que a divisão foi salva (contorno do CAR ou parcelas SIGEF): confira se as matrículas ainda batem ou refaça a divisão.'

const MOTIVO_RESTO = id => `Parte da parcela SIGEF ${id} que sobrou depois de separar as matrículas; a divisa interna não é certificada.`
const limpa = g => ({ type: g.type, coordinates: g.coordinates })
const ponto = p => (coordOk(p) ? [p[0], p[1]] : null)
const mesmoCorte = (c, d) => Boolean(d) && [0, 1].every(i => Math.abs(c.a[i] - d.a[i]) < 1e-12 && Math.abs(c.b[i] - d.b[i]) < 1e-12)
// agricultável completo do MapBiomas = as classes dele
const agricDe = classes => { const ps = classes.filter(c => AGRICULTAVEL_MB.includes(c.id)).flatMap(c => c.geom?.coordinates || []); return { geom: ps.length ? { type: 'MultiPolygon', coordinates: ps } : null, ...resumoAgricola(classes) } }

// carregar/naJanela/contemPonto: base do motor; leitor: leitura de matrícula (status); usoDoDesenho(geom, areaHa): uso do
// MapBiomas no formato do memorial; localDe(r): região e localidade do CAR para o memorial simples; trabalho: quem roda
// as contas pesadas (createTrabalhador; a worker do processo, se não vier)
export function createMotorDivisao({ carregar, naJanela, contemPonto, store, domainError, leitor, clienteIA = null, rasterMB = null, usoDoDesenho = null, localDe = null, nomeArquivo = s => s, log = console, prazoOrdemIAms = 45000, trabalho = trabalhadorPadrao() }) {
  // a ordem pela IA usa o mesmo cliente da leitura (ou a chave do servidor, como o leitor); não conta no limite diário
  // (prazo: a ordem inteira, resposta em stream incluída, em 45 s e sem nova tentativa; depois disso, a proposta sai
  // pelas regras com AVISO_IA_FALHOU)
  const ordenador = createOrdenadorIA({ cliente: clienteIA || (process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 45000, maxRetries: 0 }) : null), prazoMs: prazoOrdemIAms })
  const comRaster = () => Boolean(rasterMB?.disponivel())
  const registrar = (onde, e) => log.error(`Divisão do CAR ${onde}: ${e?.message || e}`)
  // recorte de desenho que veio da tela e quebra o polygon-clipping: 422 com texto simples, o técnico no log (a conta que
  // passou do prazo na worker não é culpa do desenho: pede para tentar de novo)
  const seguro = async (onde, fn) => {
    try { return await fn() } catch (e) {
      if (e?.statusCode) throw e
      registrar(onde, e); throw domainError(e?.prazo ? 'A conta desta divisão demorou demais. Tente de novo.' : 'A divisão enviada tem um desenho que não dá para recortar. Refaça a proposta.', 422)
    }
  }

  // --- base: o CAR (aberto por ele ou por uma parcela dele), o contorno e as parcelas SIGEF que cruzam -------------------
  function carDe(id) {
    const b = carregar(), r = b.porId.get(id)
    if (!r) throw domainError('Imóvel não encontrado.', 404)
    const car = r.f === 'CAR' ? r : b.porId.get(r.lk)?.f === 'CAR' ? b.porId.get(r.lk) : null
    if (!car) throw domainError('Abra a partir de um imóvel do CAR.', 422)
    return car
  }
  // contexto do CAR (guardado enquanto a base é a mesma; dois pedidos juntos esperam a mesma conta): o contorno (o texto
  // da base, `txt`), o contorno consertado, as parcelas SIGEF que cruzam e a impressão do que a divisão usa da base (o
  // contorno e cada parcela, com o desenho dela). O conserto e o recorte das parcelas rodam na worker (tarefa contexto).
  const contextos = new Map()
  function contexto(car) {
    const b = carregar(), guardado = contextos.get(car.id)
    if (guardado?.base === b) return guardado.pronto
    const item = { base: b, pronto: montarContexto(b, car) }
    item.pronto.catch(() => { if (contextos.get(car.id) === item) contextos.delete(car.id) })   // falhou: a próxima refaz
    if (contextos.size >= 50) contextos.delete(contextos.keys().next().value)
    contextos.set(car.id, item)
    return item.pronto
  }
  // candidatas: as parcelas ligadas ao CAR na base e as outras da grade na caixa dele (a ligação da base aponta para um
  // CAR só); a tarefa diz quais cruzam o contorno com ≥ 1 ha ou ≥ 5% da parcela. O desenho vai para a worker como texto:
  // na base ele é um pedaço do Buffer do arquivo inteiro, que a worker receberia copiado todo
  const textoDe = v => (v === undefined || v === null ? null : String(v))
  async function montarContexto(b, car) {
    const txt = textoDe(b.geom.get(car.id)) || null
    const ids = new Set([...(car.parcelas || []), ...naJanela(car.b, Infinity).itens.filter(x => x.f === 'SIGEF').map(x => x.id)])
    const cand = [...ids].map(id => ({ x: b.porId.get(id), txt: textoDe(b.geom.get(id)) })).filter(c => c.x?.f === 'SIGEF' && c.txt)
    const r = await trabalho.executar('contexto', { carTxt: txt, parcelas: cand.map(c => ({ id: c.x.parcela || c.x.id, txt: c.txt })) })
    for (const f of r.falhas) registrar(f.parcela === undefined ? car.id : `${car.id}, parcela ${cand[f.parcela].x.id}`, f.mensagem)
    const sigef = r.aceitas.map(({ i, marca }) => {
      const { x, txt } = cand[i]
      return { id: x.parcela || x.id, registro: x, mats: x.mats || [], cns: x.cns || '', nome: x.nome || '', geom: JSON.parse(txt), txt, marca }
    }).sort((a, c) => String(a.id).localeCompare(String(c.id)))
    return { base: b, r: car, txt, geom: r.geom, sigef, impressao: r.impressao }
  }
  // o contorno como veio da base (só a proposta com matrículas a encaixar, que monta aqui, usa)
  const brutoDe = ctx => (ctx.bruto ??= ctx.txt ? JSON.parse(ctx.txt) : null)
  // vizinho de um ponto, com a mesma escolha de confrontantesDe no motor (parcela SIGEF com nome, senão CAR, senão o que
  // houver), sem o próprio CAR, as parcelas dele, os CAR repetidos e as parcelas que entraram na divisão. É o `dentro` de
  // buscarPonto (mesma ordem), mas os próprios saem antes de abrir o desenho e cada desenho é aberto uma vez só: num CAR
  // de 30 mil vértices, abrir o desenho dele a cada ponto levava 34 s nas ~2 mil sondas da proposta.
  function acharDe(ctx) {
    const b = ctx.base, car = ctx.r, desenhos = new Map()
    const proprios = new Set([car.id, car.lk, ...(car.parcelas || []), ...(car.rep || []), ...ctx.sigef.map(s => s.registro.id)].filter(Boolean))
    const desenho = x => { if (!desenhos.has(x.id)) desenhos.set(x.id, JSON.parse(b.geom.get(x.id))); return desenhos.get(x.id) }
    const dado = x => { const y = x.gem ? b.porId.get(x.lk) || x : x; return { f: y.f, id: y.id, nome: y.nome || '', car: y.car || '', mat: y.mat || '', mats: y.mats || [] } }
    return (lng, lat) => {
      const achados = naJanela([lng, lat, lng, lat], 5000).itens.filter(x => !proprios.has(x.id) && !proprios.has(x.lk) && contemPonto(desenho(x), [lng, lat]))
      const x = achados.find(y => y.f === 'SIGEF' && y.nome) || achados.find(y => y.f === 'CAR' && !y.gem) || achados[0]
      return x ? dado(x) : null
    }
  }

  // --- leituras de certidão ---------------------------------------------------------------------------------------
  // o id vem da tela: só vai ao banco se tiver a forma de um id (no PostgreSQL, outro texto derrubaria a consulta)
  const leitura = async id => (UUID.test(String(id || '')) ? store.get('matriculas', String(id)) : null)
  // ligadas ao CAR: lidas a partir dele ou de uma parcela dele (imovelId), ou que acharam o CAR ou uma parcela dele na
  // base (imoveis[], a lista de imóveis achados pela matrícula, de leitura mandada de outro lugar). O banco filtra (índices
  // data->>'imovelId' e GIN em data->'imoveis') e devolve só as 60 mais novas, com os campos da lista
  const CAMPOS_LEITURA = ['status', 'laudo.imovel', 'perimetro.areaHa', 'perimetro.vertices.0', 'perimetroErro']
  async function leiturasDe(ctx) {
    const ids = [ctx.r.id, ...(ctx.r.parcelas || []), ...ctx.sigef.map(s => s.registro.id)]
    return (await store.findLinked('matriculas', ids, { field: 'imovelId', list: 'imoveis', limit: 60, fields: CAMPOS_LEITURA }))
      .map(m => {
        const im = m.laudo?.imovel || {}
        return { id: m.id, status: m.status, matricula: im.matricula || '', cns: im.cns || '', cartorio: im.cartorio || '', municipio: im.municipio || '', areaHa: numero(im.areaHa) || numero(m.perimetro?.areaHa),
          temPerimetro: Boolean(m.perimetro?.vertices?.length), perimetroErro: m.perimetroErro || '', lidaEm: m.createdAt || '' }
      })
  }
  const pronta = m => (m?.status === 'pronto' && m.laudo ? m : null)
  // matrícula a encaixar a partir da leitura
  async function daLeitura(leituraId, x) {
    const m = await leitura(leituraId)
    if (!m) throw domainError('Leitura de matrícula não encontrada.', 404)
    if (m.status === 'lendo') throw domainError('A leitura desta certidão ainda não terminou.', 422)
    if (!pronta(m)) throw domainError('A leitura desta certidão não deu certo; envie a certidão de novo.', 422)
    return dadosDaLeitura(m, x)
  }
  async function pendentesDe(lista) {
    if (!Array.isArray(lista)) throw domainError('Envie a lista de matrículas a encaixar.', 422)
    if (lista.length > 60) throw domainError('Até 60 matrículas por divisão.', 422)
    const out = []
    for (const [i, p] of lista.entries()) {
      if (!p || typeof p !== 'object') continue
      const x = { id: texto(p.id, 60) || `m${i + 1}`, matriculas: listaDe(p.matriculas ?? p.matricula), cns: texto(p.cns, 30), cartorio: texto(p.cartorio, 200),
        areaCertidaoHa: numero(p.areaHa ?? p.areaCertidaoHa), areaAlvoHa: numero(p.areaAlvoHa), dentroDe: texto(p.dentroDe, 200) || null }
      if (texto(p.leituraId)) Object.assign(x, await daLeitura(texto(p.leituraId, 100), x))
      out.push(x)
    }
    return out
  }

  // --- montagem: regras primeiro; com a IA ligada e matrículas a encaixar, a ordem dela e a montagem de novo --------
  // (sem matrícula a encaixar a proposta é o rascunho; com elas, a montagem busca os vizinhos na base e roda aqui)
  async function dividir(ctx, pendentes) {
    if (!pendentes.length) return rascunho(ctx)
    const car = { id: ctx.r.id, car: ctx.r.car, nome: ctx.r.nome, municipio: ctx.r.municipio, geom: brutoDe(ctx) }
    const entrada = { car, sigef: ctx.sigef, pendentes, achar: acharDe(ctx) }
    let d = montarDivisao({ ...entrada, ordem: null })
    const ids = new Set((d.ordem?.fragmentos || []).flatMap(f => f.ordem))
    if (ids.size && ordenador.disponivel) {
      const noPedido = pendentes.filter(p => ids.has(p.id))
      let aviso = AVISO_IA_INVALIDA
      try {
        const ordem = validarOrdem(await ordenador.ordenar(pedidoOrdem(d, noPedido)), d.fragmentos, noPedido)
        if (ordem) { d = montarDivisao({ ...entrada, ordem }); aviso = '' }
      } catch (e) { registrar(`${ctx.r.id} (ordem pela IA)`, e); aviso = AVISO_IA_FALHOU }
      if (aviso) d.avisos.push(aviso)
    }
    if (d.erros?.length) registrar(ctx.r.id, d.erros.join(' | '))
    return d
  }

  // rascunho com as parcelas SIGEF: depende só da base, monta na worker (tarefa rascunho) e fica guardado com o contexto
  // do CAR (não é alterado depois; dois pedidos juntos esperam a mesma conta)
  function rascunho(ctx) {
    ctx.rascunho ||= trabalho.executar('rascunho', { car: { id: ctx.r.id, car: ctx.r.car, nome: ctx.r.nome, municipio: ctx.r.municipio }, carTxt: ctx.txt, sigef: ctx.sigef.map(s => ({ id: s.id, mats: s.mats, cns: s.cns, nome: s.nome, txt: s.txt })) })
      .then(d => { if (d.erros?.length) registrar(ctx.r.id, d.erros.join(' | ')); return d }, e => { ctx.rascunho = null; throw e })
    return ctx.rascunho
  }

  // --- estado para a tela: a divisão sem os erros técnicos, com uso e manchas do MapBiomas por peça ------------------
  // (guardados pelo desenho e pela área da peça; os que faltam saem juntos da worker, tarefa mapas, quando o raster é
  // o de uma pasta; um raster sem pasta, injetado, conta aqui mesmo)
  const mapas = new Map()
  async function mapasDasPecas(pecas) {
    const chaves = pecas.map(p => (comRaster() && geomOk(p.geomNoCar) ? `${marca(JSON.stringify(p.geomNoCar))}|${p.areaNoCarHa}` : null))
    const achados = new Map(), faltam = new Map()   // chave → mapa; chave → peça
    for (const [i, k] of chaves.entries()) if (k && !achados.has(k) && !faltam.has(k)) { if (mapas.has(k)) achados.set(k, mapas.get(k)); else faltam.set(k, pecas[i]) }
    if (faltam.size) {
      const lista = [...faltam], pedido = lista.map(([, p]) => ({ geom: p.geomNoCar, areaHa: p.areaNoCarHa || null }))
      const res = rasterMB.dir ? await trabalho.executar('mapas', { dir: rasterMB.dir, pecas: pedido })
        : pedido.map(x => { try { return { ok: mapaDoDesenho(x.geom, x.areaHa, rasterMB) } } catch (e) { return { falha: e?.message || String(e) } } })
      lista.forEach(([k, p], i) => {
        if (res[i].falha) registrar(`peça ${p.id} (MapBiomas)`, res[i].falha)
        const m = res[i].ok || MAPA_VAZIO
        achados.set(k, m)
        if (mapas.size >= 300) mapas.delete(mapas.keys().next().value)
        mapas.set(k, m)
      })
    }
    return chaves.map(k => (k ? achados.get(k) : MAPA_VAZIO))
  }
  async function estadoDe(ctx, divisao, salvo = null) {
    const { erros, ...d } = divisao, pecas = d.pecas || [], [mps, leituras] = await Promise.all([mapasDasPecas(pecas), leiturasDe(ctx)])
    return {
      divisao: { ...d, pecas: pecas.map((p, i) => ({ ...p, ...mps[i] })) }, salva: Boolean(salvo), salvaEm: salvo?.salvoEm || null,
      baseMudou: Boolean(salvo) && salvo.impressao !== ctx.impressao, leituras, iaDisponivel: Boolean(leitor.status().disponivel)
    }
  }
  // só as divisões deste CAR (uma, normalmente): a tabela guarda os desenhos de todos os CAR divididos
  const salvaDe = async carId => (await store.findBy('divisoes', 'carId', carId)).sort((a, c) => String(c.salvoEm).localeCompare(String(a.salvoEm)))[0] || null

  // --- divisão que volta da tela: só os campos conhecidos, cada um no tipo certo -------------------------------------
  function pecaDoCliente(p) {
    if (!p || typeof p !== 'object' || !texto(p.id)) throw domainError('A divisão enviada tem uma peça sem identificação.', 422)
    const matriculas = listaDe(p.matriculas), nome = listaMatriculas(matriculas) || 'peça sem número'
    if (!ORIGENS.includes(p.origem)) throw domainError(`A ${nome} tem uma origem desconhecida.`, 422)
    if (!geomOk(p.geomNoCar)) throw domainError(`A ${nome} não tem um desenho válido.`, 422)
    const out = { id: texto(p.id, 200), matriculas, cns: texto(p.cns, 30), cartorio: texto(p.cartorio, 200), nome: texto(p.nome, 200), origem: p.origem, conferir: p.conferir === true,
      motivos: (Array.isArray(p.motivos) ? p.motivos : []).filter(m => typeof m === 'string').slice(0, 10).map(m => m.slice(0, 600)), areaCertidaoHa: numero(p.areaCertidaoHa), areaAlvoHa: numero(p.areaAlvoHa),
      geomMatricula: limpa(geomOk(p.geomMatricula) ? p.geomMatricula : p.geomNoCar), geomNoCar: limpa(p.geomNoCar), areaMatriculaHa: 0, areaNoCarHa: 0, foraDoCarHa: 0 }
    for (const k of ['parcelaId', 'leituraId', 'separadaDe']) if (texto(p[k])) out[k] = texto(p[k], 200)
    return out   // donos não vêm da tela: só da leitura guardada (reconstruir)
  }
  function corteDoCliente(c) {
    const a = ponto(c?.a), b = ponto(c?.b)
    if (!a || !b || (a[0] === b[0] && a[1] === b[1])) throw domainError('A divisão enviada tem um corte inválido.', 422)
    return { a, b }
  }
  function divisaoDoCliente(x, ctx) {
    if (!x || typeof x !== 'object' || !Array.isArray(x.pecas)) throw domainError('Envie a divisão.', 422)
    if (String(x.car?.id ?? '') !== String(ctx.r.id)) throw domainError('A divisão enviada é de outro CAR.', 422)
    if (!ctx.geom) throw domainError('O contorno deste CAR não tem um desenho que dê para dividir.', 422)
    if (x.pecas.length > 300) throw domainError('A divisão enviada tem peças demais.', 422)
    const pecas = x.pecas.map(pecaDoCliente)
    if (new Set(pecas.map(p => p.id)).size !== pecas.length) throw domainError('A divisão enviada repete uma peça.', 422)
    const fragmentos = (Array.isArray(x.fragmentos) ? x.fragmentos : []).slice(0, 200).map(f => {
      const geom = geomOk(f?.geom) ? limpa(f.geom) : null
      return { geom, areaHa: geom ? r4(areaHaGeom(geom)) : 0, pecas: (Array.isArray(f?.pecas) ? f.pecas : []).map(s => texto(s, 200)).filter(Boolean), cortes: (Array.isArray(f?.cortes) ? f.cortes : []).map(corteDoCliente),
        eixo: EIXOS.includes(f?.eixo) ? f.eixo : 'norte-sul', ...(texto(f?.separadaDe) ? { separadaDe: texto(f.separadaDe, 200) } : {}) }
    })
    const o = x.ordem && typeof x.ordem === 'object' ? x.ordem : null
    const ordem = o && {
      fragmentos: (Array.isArray(o.fragmentos) ? o.fragmentos : []).slice(0, 200).map(f => ({ fragmento: Number(f?.fragmento) || 0, eixo: EIXOS.includes(f?.eixo) ? f.eixo : 'norte-sul', ordem: (Array.isArray(f?.ordem) ? f.ordem : []).map(s => texto(s, 60)) })),
      justificativa: texto(o.justificativa, 600), fonte: o.fonte === 'ia' ? 'ia' : 'regras' }
    const avisos = (Array.isArray(x.avisos) ? x.avisos : []).filter(a => typeof a === 'string').slice(0, 60).map(a => a.slice(0, 600))
    return { car: null, pecas, fragmentos, livre: null, avisos, ordem }
  }
  // --- a conferência da divisão que volta (geo-divisao-conferir.js): o que ela usa da base e do banco, junto antes; a
  // parte de cada parcela SIGEF fora do CAR, medida uma vez, fica com o contexto -------------------------------------
  const inteirasDe = async ctx => (await rascunho(ctx)).pecas.filter(p => p.origem === 'sigef' && !p.separadaDe)
  async function dadosDaConta(d, ctx) {
    const leituras = new Map()
    for (const id of new Set(d.pecas.map(p => p.leituraId).filter(Boolean))) { const m = pronta(await leitura(id)); if (m) leituras.set(id, { id: m.id, laudo: m.laudo, perimetro: m.perimetro }) }
    return { car: { id: ctx.r.id, car: ctx.r.car, nome: ctx.r.nome, municipio: ctx.r.municipio }, geom: ctx.geom, parcelas: ctx.sigef.map(({ id, mats, txt, foraHa }) => ({ id, mats, txt, foraHa })), inteiras: await inteirasDe(ctx), leituras }
  }
  const guardarFora = (ctx, foraHa) => { for (const s of ctx.sigef) if (foraHa[s.id] !== undefined) s.foraHa = foraHa[s.id] }

  // --- cortes: refaz as peças de um pedaço com os cortes novos; peça que mudou vira "desenhada" ----------------------
  function refazerPedaco(d, fi, movidos, kAjuste, ctx, inteiras) {
    // o resto da parcela separada é deste pedaço mesmo quando não está na lista (nasceu num corte, ou o último fecha o pedaço)
    const f = d.fragmentos[fi], doPedaco = new Set([...f.pecas, ...(f.separadaDe ? [`${f.separadaDe}:resto`] : [])]), pecas = f.pecas.map(id => d.pecas.find(p => p.id === id) || null)
    if (pecas.some(p => p && !(p.origem === 'proposta' || p.origem === 'desenhada' || ehResto(p)))) throw domainError('A divisão enviada não bate com os pedaços do CAR. Refaça a proposta.', 422)
    // o pedaço preso ao contorno do CAR e sem as peças dos outros pedaços: nada passa a se sobrepor (só as que chegam
    // perto: peça fora da caixa do pedaço não muda nada no recorte)
    let geom = recortar(f.geom, ctx.geom)
    const cx = geom && caixa(geom), outras = geom ? d.pecas.filter(p => !doPedaco.has(p.id) && cruzam(caixa(p.geomNoCar), cx)).map(p => p.geomNoCar) : []
    if (geom && outras.length) geom = tirar(geom, ...outras)
    if (!geom) throw domainError('Este pedaço não está mais dentro do CAR. Refaça a proposta.', 422)
    const antes = f.cortes, novos = antes.map(c => ({ a: c.a, b: c.b }))
    for (const c of movidos) novos[c.k] = corteDoCliente(c)
    if (kAjuste !== null) {   // ajustar pela área: mesmo ângulo, a reta corre até a peça ter a área-alvo
      const p = pecas[kAjuste], alvo = numero(p?.areaAlvoHa) || numero(p?.areaCertidaoHa)
      if (!alvo) throw domainError('Esta matrícula não tem área para ajustar o corte.', 422)
      const c = ajustarCorte(geom, novos, kAjuste, alvo)
      if (c) novos[kAjuste] = c
    }
    // pecas[i] fica à esquerda do corte i; com tantas peças quanto cortes, o resto do pedaço fica livre. Num pedaço
    // separado de parcela SIGEF não há parte sem matrícula: a vaga sem peça e o resto do pedaço vão para o resto dela.
    const gs = aplicarCortes(geom, novos), mexidos = new Set(), restoId = f.separadaDe ? `${f.separadaDe}:resto` : null, sobra = []
    novos.forEach((c, k) => { if (!mesmoCorte(c, antes[k])) { mexidos.add(k); mexidos.add(k + 1) } })
    Object.assign(f, { geom, areaHa: r4(areaHaGeom(geom)), cortes: novos })
    if (restoId && pecas.length === novos.length && gs[novos.length]) sobra.push(gs[novos.length])
    pecas.forEach((p, i) => {
      if (restoId && (!p || p.id === restoId)) { if (gs[i]) sobra.push(gs[i]); return }
      if (!p) return   // matrícula que não tinha ficado com área: num pedaço da área livre, a área dela continua sem matrícula
      const g = gs[i]
      if (!g) { d.pecas = d.pecas.filter(x => x !== p); d.avisos.push(`A ${nomeDe(p)} ficou sem área no pedaço ${fi + 1}.`); return }
      const mudou = mexidos.has(i) || Math.abs(areaHaGeom(g) - areaHaGeom(p.geomNoCar)) > 1e-4
      Object.assign(p, { geomNoCar: g, geomMatricula: g })
      if (mudou) Object.assign(p, { origem: 'desenhada', motivos: [MOTIVO_DESENHADA, ...p.motivos.filter(m => m !== MOTIVO_DESENHADA && !/^Divisa proposta pela VAL/.test(m))] })
    })
    if (restoId) darAoResto(d, restoId, geom, sobra, inteiras)
  }
  // o resto da parcela separada: a parte dele noutros pedaços + o que sobra neste (refeito inteiro, nada se sobrepõe);
  // sem resto ainda, nasce como na montagem (as matrículas da parcela que nenhuma parte separada leva)
  function darAoResto(d, restoId, geomPedaco, sobra, inteiras) {
    const atual = d.pecas.find(p => p.id === restoId), partes = [atual ? tirar(atual.geomNoCar, geomPedaco) : null, ...sobra].filter(Boolean)
    const g = partes.length > 1 ? unir(...partes) : partes[0] || null
    if (atual) { if (g) Object.assign(atual, { geomNoCar: g, geomMatricula: g }); else d.pecas = d.pecas.filter(x => x !== atual); return }
    const s = g && inteiras.find(x => x.id === restoId.replace(/:resto$/, ''))
    if (!s) return
    const usadas = new Set(d.pecas.filter(p => p.separadaDe === s.id).flatMap(p => p.matriculas.map(soDig))), faltam = s.matriculas.filter(m => !usadas.has(soDig(m)))
    d.pecas.push({ id: restoId, matriculas: faltam.length ? faltam : s.matriculas, cns: s.cns, cartorio: '', nome: s.nome, origem: 'sigef', conferir: true, motivos: [MOTIVO_RESTO(s.parcelaId)],
      areaCertidaoHa: null, areaAlvoHa: null, geomMatricula: g, geomNoCar: g, areaMatriculaHa: 0, areaNoCarHa: 0, foraDoCarHa: 0, parcelaId: s.parcelaId, separadaDe: s.id })
  }

  // --- memoriais: um item por peça (desenho da matrícula, vizinhos, uso, talhões e agricultável) ----------------------
  async function itensDoMemorial(ctx, divisao, { estilo, saida, geradoEm }) {
    const achar = acharDe(ctx), itens = []
    let local = null   // região e localidade do CAR (memorial simples); sem a malha ou os rastros, fica sem
    if (estilo === 'simples' && localDe) try { local = await localDe(ctx.r) } catch (e) { registrar(`${ctx.r.id} (local)`, e) }
    for (const peca of divisao.pecas || []) {
      try {
        if (!geomOk(peca.geomMatricula)) { itens.push({ peca, per: null }); continue }
        // desenho com defeito (bordas que se cruzam): sai corrigido, com a nota, como na exportação de um imóvel
        const conserto = repararPoligono(peca.geomMatricula), geom = conserto.geometria || peca.geomMatricula
        // SIGEF e certidão: cada vértice é um marco, fica todo; parte do CAR: tira os alinhados (< 0,5 m)
        const per = perimetro(geom, { saida, tolerancia: peca.origem === 'sigef' || peca.origem === 'certidao' ? 0 : 0.5 })
        if (!per?.glebas?.length) { itens.push({ peca, per: null }); continue }
        let conf = null
        try { conf = confrontantesDaPeca(per, peca, divisao.pecas, achar) } catch (e) { registrar(`${ctx.r.id}, vizinhos da peça ${peca.id}`, e) }
        const uso = comRaster() && usoDoDesenho ? usoDoDesenho(geom, peca.areaMatriculaHa || null) : null
        const s = peca.origem === 'sigef' ? ctx.sigef.find(x => x.id === peca.parcelaId)?.registro : null
        const im = { titulo: peca.nome || '', nome: peca.nome || '', fonte: peca.origem === 'sigef' ? 'SIGEF' : 'CAR', municipio: ctx.r.municipio || '', car: ctx.r.car || '', parcela: s?.parcela || '', codigoIncra: s?.incra || '',
          situacaoSigef: s?.st || '', situacaoCar: ctx.r.st || '', dataCadastro: ctx.r.dc || '', usoSolo: uso, areaHa: peca.areaMatriculaHa, local,
          notas: conserto.corrigido ? [`O desenho desta matrícula tinha ${conserto.texto}; o memorial usa o desenho corrigido automaticamente. Confira com o produtor.`] : [] }
        const it = { peca, im, per, conf, opts: { saida, confrontantes: conf, geradoEm }, uso, talhoes: comRaster() ? talhoesAgricultaveis(geom, rasterMB, { areaHa: peca.areaMatriculaHa || null }) : [], agric: uso ? agricDe(uso.classes) : null }
        // a capa mostra o agricultável da parte dentro do CAR quando a matrícula passa do contorno
        if (peca.foraDoCarHa > 0 && comRaster()) { const u = usoMapBiomas(peca.geomNoCar, rasterMB, { areaHa: peca.areaNoCarHa || null }); if (u) it.agricNoCar = agricDe(u.classes) }
        itens.push(it)
      } catch (e) { registrar(`${ctx.r.id}, memorial da peça ${peca.id}`, e); itens.push({ peca, per: null }) }
    }
    return itens
  }

  // --- rotas --------------------------------------------------------------------------------------------------------
  return {
    // no servidor, depois de carregar a base: abre a worker antes da primeira divisão
    aquecer() { trabalho.aquecer?.() },
    // estado: a divisão salva; sem ela, o rascunho com as parcelas SIGEF
    async estado(id) {
      const ctx = await contexto(carDe(id)), salvo = await salvaDe(ctx.r.id)
      return estadoDe(ctx, salvo ? salvo.divisao : await rascunho(ctx), salvo)
    },
    // proposta com as matrículas a encaixar (não salva)
    async propor(id, body) {
      const ctx = await contexto(carDe(id)), pendentes = await pendentesDe(body?.pendentes ?? [])
      return estadoDe(ctx, await dividir(ctx, pendentes))
    },
    // cortes arrastados ({ fragmento, k, a, b }) e/ou ajuste pela área de um corte ({ fragmento, k })
    async cortes(id, body) {
      const ctx = await contexto(carDe(id)), d = divisaoDoCliente(body?.divisao, ctx)
      const movidos = Array.isArray(body?.cortes) ? body.cortes : [], aj = body?.ajustar && typeof body.ajustar === 'object' ? body.ajustar : null
      const existe = (fi, k) => Number.isInteger(fi) && Number.isInteger(k) && k >= 0 && k < (d.fragmentos[fi]?.cortes.length ?? 0)
      for (const c of movidos) if (!existe(c?.fragmento, c?.k) || !ponto(c.a) || !ponto(c.b)) throw domainError('O corte enviado não é válido.', 422)
      if (aj && !existe(aj.fragmento, aj.k)) throw domainError('O corte a ajustar não é válido.', 422)
      if (!movidos.length && !aj) throw domainError('Diga qual corte mudou.', 422)
      await seguro(`${ctx.r.id} (cortes)`, async () => {
        const conta = abrirConta(await dadosDaConta(d, ctx), registrar)
        reconstruir(d, conta)
        for (const fi of new Set([...movidos.map(c => c.fragmento), ...(aj ? [aj.fragmento] : [])])) refazerPedaco(d, fi, movidos.filter(c => c.fragmento === fi), aj?.fragmento === fi ? aj.k : null, ctx, conta.inteiras)
        derivar(d, conta)
        guardarFora(ctx, foraMedida(conta))
      })
      return estadoDe(ctx, d)
    },
    // salva a divisão refeita e conferida na worker (tarefa conferir; uma por CAR), com a impressão da base usada
    async salvar(id, body) {
      const ctx = await contexto(carDe(id)), divisao = divisaoDoCliente(body?.divisao, ctx)
      const d = await seguro(`${ctx.r.id} (salvar)`, async () => {
        // só o que a conferência usa vai para a worker: os pedaços (que podem ser o contorno inteiro) e a ordem ficam aqui
        const { pecas, avisos } = divisao, r = await trabalho.executar('conferir', { divisao: { pecas, avisos }, ...await dadosDaConta(divisao, ctx) })
        for (const f of r.falhas) registrar(f.onde, f.mensagem)
        if (r.recusa) throw domainError(r.recusa.mensagem, r.recusa.statusCode)
        guardarFora(ctx, r.foraHa)
        return { ...divisao, ...r.divisao }
      })
      const atual = await salvaDe(ctx.r.id)
      const registro = { carId: ctx.r.id, car: texto(ctx.r.car), divisao: { car: d.car, pecas: d.pecas, fragmentos: d.fragmentos, livre: d.livre, avisos: d.avisos, ordem: d.ordem }, impressao: ctx.impressao, salvoPor: '', salvoEm: new Date().toISOString() }
      const salvo = atual ? await store.update('divisoes', atual.id, registro) : await store.insert('divisoes', registro)
      return estadoDe(ctx, salvo.divisao, salvo)
    },
    async apagar(id) {
      const car = carDe(id)
      if (!await store.removeWhere('divisoes', 'carId', car.id)) throw domainError('Não há divisão salva deste CAR.', 404)
      return { removed: true }
    },
    // memoriais da divisão salva (senão do rascunho do SIGEF): ?formato=html|zip|txt&estilo=simples|tecnico&saida=norte…
    async enviarMemorial(response, id, sp) {
      const ctx = await contexto(carDe(id)), salvo = await salvaDe(ctx.r.id)
      const { erros, ...base } = salvo ? salvo.divisao : await rascunho(ctx)
      const divisao = { ...base, avisos: [...(base.avisos || []), ...(salvo && salvo.impressao !== ctx.impressao ? [AVISO_BASE_MUDOU] : [])] }
      const formato = ['html', 'zip', 'txt'].includes(sp.get('formato')) ? sp.get('formato') : 'html'
      const estilo = sp.get('estilo') === 'tecnico' ? 'tecnico' : 'simples', saida = ['norte', 'sul', 'leste', 'oeste'].includes(sp.get('saida')) ? sp.get('saida') : 'norte'
      const geradoEm = new Date(), itens = await itensDoMemorial(ctx, divisao, { estilo, saida, geradoEm }), pedido = { divisao, itens, estilo, geradoEm }
      let tipo = 'text/html; charset=utf-8', corpo
      if (formato === 'zip') { tipo = 'application/zip'; corpo = memoriaisCarZip(pedido) } else if (formato === 'txt') {
        const txts = memoriaisCarTxt(pedido)
        tipo = 'text/plain; charset=utf-8'
        corpo = `\ufeff${(txts.length ? txts.map(t => t.dados).join(`\n\n${'='.repeat(72)}\n\n`) : 'Nenhuma matrícula deste CAR tem desenho para o memorial.').replace(/\n/g, '\r\n')}`
      } else corpo = memoriaisCarHtml(pedido)
      const nome = `memoriais-${nomeArquivo(ctx.r.nome || ctx.r.car || 'car')}.${formato}`
      response.writeHead(200, { 'Content-Type': tipo, 'Content-Disposition': `${formato === 'html' ? 'inline' : 'attachment'}; filename="${nome}"; filename*=UTF-8''${encodeURIComponent(nome)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      response.end(corpo)
    }
  }
}
