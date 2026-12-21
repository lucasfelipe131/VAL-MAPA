// VAL Geomap — divisão do CAR por matrícula no motor: junta a base (o CAR, as parcelas SIGEF que cruzam o contorno, os
// vizinhos), as leituras de certidão e o MapBiomas às funções puras (geo-divisao.js, geo-memorial-car.js) e atende as
// rotas /api/geo/divisao/:id. geo-inteligencia.js só liga as rotas; a base, o leitor e o raster chegam por injeção.
//
// O que vem da tela não é tomado como certo: áreas, "a conferir", área livre e cabeçalho do CAR são refeitos aqui, o
// desenho SIGEF sai da base e a divisão a salvar é conferida contra o contorno do CAR de agora (peça fora do CAR ou peças
// sobrepostas → 422, nada salvo). Mensagens técnicas (erros de recorte, falha da IA) vão para o log, nunca para a tela.
//
// O contorno consertado, as parcelas SIGEF que cruzam, o rascunho e o MapBiomas das peças são contas pesadas que só
// dependem da base: rodam numa worker thread (geo-divisao-tarefas.js), para um CAR de 30 mil vértices não segurar o
// servidor por segundos. A proposta com matrículas a encaixar, os cortes e o salvar seguem aqui.
import Anthropic from '@anthropic-ai/sdk'
import { montarDivisao, pedidoOrdem, validarOrdem, createOrdenadorIA, aplicarCortes, ajustarCorte, areaHaGeom, recortar, tirar, unir, tirarDoContorno, confrontantesDaPeca, coordenadasDaCertidao, outroCartorio, cnsTexto, motivoParcelaFora, MOTIVO_PARCELA_FORA } from './geo-divisao.js'
import { trabalhadorPadrao, partes, coordOk, geomOk, consertado, marca, mapaDoDesenho, MAPA_VAZIO } from './geo-divisao-tarefas.js'
import { memoriaisCarHtml, memoriaisCarZip, memoriaisCarTxt } from './geo-memorial-car.js'
import { usoMapBiomas, resumoAgricola, talhoesAgricultaveis, AGRICULTAVEL_MB } from './geo-mapbiomas.js'
import { perimetro, listaMatriculas } from './geo-exportar.js'
import { repararPoligono } from './geo-qualidade.js'

const LASCA_HA = 0.01, FORA_MAX = 0.005   // sobreposição tolerada (ha); parte de uma peça que pode cair fora do CAR
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ORIGENS = ['sigef', 'certidao', 'proposta', 'desenhada']
const EIXOS = ['norte-sul', 'leste-oeste']
const MOTIVO_DESENHADA = 'Divisa ajustada à mão na tela; confira no satélite.'
const MOTIVO_CONFERIR = 'A divisa não vem do SIGEF nem das coordenadas da certidão; confira no satélite.'
const AVISO_IA_FALHOU = 'A VAL não respondeu; a ordem saiu pelas regras.'
const AVISO_IA_INVALIDA = 'A VAL sugeriu uma ordem que não fecha com as matrículas e os pedaços; a ordem saiu pelas regras.'
const AVISO_BASE_MUDOU = 'A base mudou desde que a divisão foi salva (contorno do CAR ou parcelas SIGEF): confira se as matrículas ainda batem ou refaça a divisão.'

const r4 = v => Math.round(v * 1e4) / 1e4
const texto = (v, max = 300) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max))
const numero = v => { const t = texto(v), n = typeof v === 'number' ? v : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); return Number.isFinite(n) && n > 0 ? n : null }   // "1.234,5" → 1234,5
const listaDe = v => (Array.isArray(v) ? v : typeof v === 'string' || typeof v === 'number' ? String(v).split(/\s*[;,]\s*/) : []).map(x => texto(x, 40)).filter(Boolean).slice(0, 20)
const fmtHa = v => `${(Math.round(v * 100) / 100).toLocaleString('pt-BR')} ha`
const nomeDe = p => listaMatriculas(p.matriculas) || 'peça sem número'
const daLista = mats => { const t = listaMatriculas(mats); return `${t.startsWith('matrículas') ? 'das' : 'da'} ${t}` }   // "da matrícula 1", "das matrículas 1 e 2"
const MOTIVO_RESTO = id => `Parte da parcela SIGEF ${id} que sobrou depois de separar as matrículas; a divisa interna não é certificada.`
const soDig = v => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '')
const ehResto = p => /:resto$/.test(p.id)
const limpa = g => ({ type: g.type, coordinates: g.coordinates })
const ponto = p => (coordOk(p) ? [p[0], p[1]] : null)
const mesmoCorte = (c, d) => Boolean(d) && [0, 1].every(i => Math.abs(c.a[i] - d.a[i]) < 1e-12 && Math.abs(c.b[i] - d.b[i]) < 1e-12)
const caixa = g => { const c = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of partes(g)) for (const [x, y] of p[0]) { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (x > c[2]) c[2] = x; if (y > c[3]) c[3] = y } return c }
const cruzam = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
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
  // recorte de desenho que veio da tela e quebra o polygon-clipping: 422 com texto simples, o técnico no log
  const seguro = async (onde, fn) => {
    try { return await fn() } catch (e) {
      if (e?.statusCode) throw e
      registrar(onde, e); throw domainError('A divisão enviada tem um desenho que não dá para recortar. Refaça a proposta.', 422)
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
  // o que a certidão lida diz da matrícula: número, cartório, área e donos; o perímetro, quando foi lido
  function dadosDaLeitura(m, x = {}) {
    const im = m.laudo.imovel || {}, per = Array.isArray(m.perimetro?.vertices) ? m.perimetro : null
    return { leituraId: m.id, matriculas: im.matricula ? [texto(im.matricula, 40)] : x.matriculas || [], cns: texto(im.cns, 30) || x.cns || '', cartorio: texto(im.cartorio, 200) || x.cartorio || '',
      areaCertidaoHa: numero(im.areaHa) || numero(per?.areaHa) || x.areaCertidaoHa || null, proprietarios: donosDe(m), perimetro: per, confrontacoes: per?.confrontacoes || [] }
  }
  const donosDe = m => (m.laudo.proprietarios || []).filter(d => d?.nome).map(d => ({ nome: d.nome, fracao: d.fracao || '' }))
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
  // quanto da parcela SIGEF (o desenho certificado, consertado para medir) fica fora do CAR: só da base, guardado
  const foraDaParcela = (ctx, id) => { const s = ctx.sigef.find(x => x.id === id); return s ? (s.foraHa ??= r4(areaHaGeom(tirarDoContorno(consertado(s.geom), ctx.geom)))) : 0 }
  // Uma peça só sai certa se o servidor a refez agora: a SIGEF inteira a partir do rascunho (a base), a certidão a partir
  // da leitura guardada, com a mesma conferência da montagem (coordenadasDaCertidao). Parte separada de parcela SIGEF
  // tem de caber nela e sai a conferir; o resto que veio da tela é proposta ou desenhada, a conferir. Donos só da
  // leitura guardada que se liga à peça (veja `liga`).
  async function reconstruir(d, ctx) {
    const inteiras = (await rascunho(ctx)).pecas.filter(p => p.origem === 'sigef' && !p.separadaDe)
    const lidas = new Map(), lida = async id => { if (!lidas.has(id)) lidas.set(id, pronta(await leitura(id))); return lidas.get(id) }
    const avisos = new Set(d.avisos)
    // a leitura se liga à peça quando o número bate (na SIGEF inteira, todas as matrículas da parcela, como na montagem)
    // e, com o CNS dos dois lados, o cartório também: mesmo número em outro cartório é outra matrícula, não se liga e avisa
    const liga = (m, mats, cns, todas = false) => {
      const im = m?.laudo.imovel || {}, lidos = listaDe(im.matricula).map(soDig).filter(Boolean), nossos = mats.map(soDig)
      if (!m || !lidos.length || !lidos.every(x => nossos.includes(x)) || (todas && lidos.length !== nossos.length)) return false
      if (!outroCartorio(im.cns, cns)) return true
      avisos.add(`A leitura ${daLista(listaDe(im.matricula))} é de outro cartório (CNS ${cnsTexto(im.cns)}); não foi ligada à peça ${daLista(mats)} (CNS ${cnsTexto(cns)}).`)
      return false
    }
    const usadas = new Set(), certidoes = []
    for (const [i, p] of d.pecas.entries()) {
      const m = p.leituraId ? await lida(p.leituraId) : null
      if (p.origem === 'sigef' && !p.separadaDe && !ehResto(p)) {   // SIGEF inteira: número, nome, cartório (CNS) e desenhos da base
        const s = inteiras.find(x => x.parcelaId === p.parcelaId)
        if (!s) throw domainError(`A ${nomeDe(p)} diz vir de uma parcela SIGEF que não está neste CAR. Refaça a divisão.`, 422)
        if (usadas.has(s.parcelaId)) throw domainError(`A parcela SIGEF ${s.parcelaId} aparece em mais de uma peça. Refaça a divisão.`, 422)
        usadas.add(s.parcelaId)
        const l = liga(m, s.matriculas, s.cns, true) ? dadosDaLeitura(m, p) : null   // leitura da mesma matrícula: cartório, área e donos dela
        d.pecas[i] = { ...s, cartorio: l?.cartorio || p.cartorio, areaCertidaoHa: l?.areaCertidaoHa || p.areaCertidaoHa, areaAlvoHa: p.areaAlvoHa, ...(l ? { leituraId: l.leituraId, proprietarios: l.proprietarios } : {}) }
        continue
      }
      if (p.separadaDe || ehResto(p)) {   // parte separada (e o resto) de uma parcela SIGEF: dentro dela
        const s = ctx.sigef.find(x => `sigef:${x.id}` === p.separadaDe)
        if (!s || (p.origem === 'sigef' && p.parcelaId !== s.id)) throw domainError(`A ${nomeDe(p)} diz ser parte de uma parcela SIGEF que não está neste CAR. Refaça a divisão.`, 422)
        // só o resto da parcela segue como SIGEF (e recortado: o desenho dele é a parte no CAR, em derivar)
        if (p.origem === 'sigef' && !ehResto(p)) throw domainError(`A ${nomeDe(p)} está marcada como SIGEF, mas é parte separada da parcela; só o que sobra dela segue como SIGEF. Refaça a divisão.`, 422)
        // o resto só existe ao lado de alguma matrícula separada da parcela, e com números dela
        const daParcela = (s.mats || []).map(soDig), seus = p.matriculas.map(soDig)
        if (ehResto(p) && (!d.pecas.some(q => q !== p && q.separadaDe === p.separadaDe && !ehResto(q)) || !seus.length || !seus.every(m => daParcela.includes(m))))
          throw domainError(`O que sobra da parcela SIGEF ${s.id} só fica como peça ao lado de matrículas separadas dela, e com os números dela. Refaça a divisão.`, 422)
        const fora = areaHaGeom(tirar(p.geomNoCar, consertado(s.geom)))
        if (fora > FORA_MAX * areaHaGeom(p.geomNoCar)) throw domainError(`A ${nomeDe(p)} passa ${fmtHa(fora)} para fora da parcela SIGEF de que foi separada. Refaça a divisão.`, 422)
      }
      if (p.origem === 'certidao') {
        if (!p.leituraId) throw domainError(`A ${nomeDe(p)} diz vir das coordenadas da certidão, mas a leitura dela não veio junto. Refaça a divisão.`, 422)
        certidoes.push({ i, p, m, dono: p.separadaDe ? inteiras.find(x => x.id === p.separadaDe) : null })
        continue
      }
      Object.assign(p, { conferir: true }, liga(m, p.matriculas, p.cns) ? { proprietarios: donosDe(m) } : {})   // proposta, desenhada, partes separadas
    }
    // certidões: o desenho refeito pela leitura e conferido como na montagem (maior primeiro, sem as SIGEF inteiras e as
    // certidões já postas); a parte no CAR é a do servidor. Não passa (ou sem leitura com coordenadas): vira proposta.
    for (const c of certidoes) {
      try { c.r = c.m && (!c.p.separadaDe || c.dono) ? coordenadasDaCertidao(dadosDaLeitura(c.m), ctx.geom, c.dono) : null } catch (e) { registrar(`${ctx.r.id}, certidão ${c.p.id}`, e); c.r = null }
    }
    const postas = []
    for (const c of certidoes.filter(x => x.r?.geom).sort((a, b) => b.r.area - a.r.area)) {
      const dentro = recortar(c.r.geom, c.dono ? c.dono.geomNoCar : ctx.geom), cx = dentro && caixa(dentro)
      const fixas = dentro ? [...inteiras.filter(x => x !== c.dono).map(x => x.geomNoCar), ...postas].filter(g => cruzam(caixa(g), cx)) : []
      const noCar = dentro && fixas.length ? tirar(dentro, ...fixas) : dentro
      if (!noCar) { c.r = { recusa: 'O desenho das coordenadas cai sobre matrículas já encaixadas.' }; continue }
      postas.push(noCar)
      const { perimetro: _p, confrontacoes: _c, ...dl } = dadosDaLeitura(c.m)
      d.pecas[c.i] = { ...c.p, ...dl, nome: '', origem: 'certidao', geomNoCar: noCar, geomMatricula: c.dono ? recortar(c.r.geom, consertado(c.dono.geomMatricula)) || noCar : c.r.lido,
        motivos: c.r.motivos, conferir: Boolean(c.dono) || c.r.motivos.length > 0, ...(c.r.convertidoDe ? { datumCertidao: c.r.convertidoDe } : {}) }
    }
    for (const c of certidoes) {
      if (c.r?.geom) continue
      const { perimetro: _p, confrontacoes: _c, ...dl } = c.m ? dadosDaLeitura(c.m, c.p) : {}
      d.pecas[c.i] = { ...c.p, ...dl, origem: 'proposta', conferir: true, geomMatricula: c.p.geomNoCar,
        motivos: [c.r?.recusa || (c.m ? 'A leitura desta certidão não tem coordenadas que deem para usar.' : 'A leitura desta certidão não está mais guardada.'), 'A divisa entra como proposta; confira no satélite.'] }
    }
    if (new Set(d.pecas.map(p => p.id)).size !== d.pecas.length) throw domainError('A divisão enviada repete uma peça.', 422)
    d.avisos = [...avisos]
  }
  // nenhuma parcela SIGEF do CAR sai da divisão salva: fica inteira, ou separada em partes (com o resto) que a cobrem
  async function conferirParcelas(d, ctx) {
    for (const s of (await rascunho(ctx)).pecas.filter(p => p.origem === 'sigef' && !p.separadaDe)) {
      if (d.pecas.some(p => p.origem === 'sigef' && !p.separadaDe && p.parcelaId === s.parcelaId)) continue
      const partes = d.pecas.filter(p => p.separadaDe === s.id).map(p => p.geomNoCar)
      const falta = partes.length ? areaHaGeom(tirar(s.geomNoCar, ...partes)) : s.areaNoCarHa
      if (falta > Math.max(LASCA_HA, FORA_MAX * s.areaNoCarHa)) throw domainError('As parcelas do SIGEF deste CAR não podem sair da divisão.', 422)
    }
  }
  // refaz no servidor as contas: áreas, desenho da matrícula das partes recortadas, área livre e cabeçalho do CAR
  function derivar(d, ctx) {
    for (const p of d.pecas) {
      const solta = ehResto(p) || p.origem === 'proposta' || p.origem === 'desenhada'   // desenho = a parte no CAR
      if (solta) p.geomMatricula = p.geomNoCar
      const calculo = solta ? p.geomNoCar : consertado(p.geomMatricula)
      p.areaNoCarHa = r4(areaHaGeom(p.geomNoCar))
      p.areaMatriculaHa = solta ? p.areaNoCarHa : r4(areaHaGeom(calculo))
      p.foraDoCarHa = solta ? 0 : p.origem === 'sigef' ? foraDaParcela(ctx, p.parcelaId) : r4(areaHaGeom(tirar(calculo, ctx.geom)))
      if (solta || p.separadaDe) p.conferir = true
      // parcela separada que passa para fora do CAR: o motivo (com a área de fora) e o campo saem da base, nunca da tela;
      // a parte que vem da certidão não leva (o desenho dela é o da certidão, veja motivoParcelaFora)
      p.motivos = p.motivos.filter(m => !MOTIVO_PARCELA_FORA.test(m)); delete p.parcelaForaDoCarHa
      if (p.conferir && !p.motivos.length) p.motivos = [MOTIVO_CONFERIR]
      const foraParcela = p.separadaDe && p.origem !== 'certidao' ? foraDaParcela(ctx, String(p.separadaDe).replace(/^sigef:/, '')) : 0
      if (foraParcela > LASCA_HA) { p.motivos.push(motivoParcelaFora(foraParcela)); p.parcelaForaDoCarHa = foraParcela }
    }
    const ocupado = d.pecas.map(p => p.geomNoCar), livre = ocupado.length ? tirar(ctx.geom, ...ocupado) : ctx.geom
    d.livre = { geom: livre, areaHa: r4(areaHaGeom(livre)) }
    d.car = { id: ctx.r.id, car: texto(ctx.r.car), nome: texto(ctx.r.nome), municipio: texto(ctx.r.municipio), areaHa: r4(areaHaGeom(ctx.geom)) }
  }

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

  // --- a divisão a salvar (já refeita): cada peça dentro do CAR (até 0,5% dela fora) e nenhuma sobreposição acima de
  // 0,01 ha ------------------------------------------------------------------------------------------------------
  function conferirDesenhos(d, ctx) {
    for (const p of d.pecas) {
      const area = areaHaGeom(p.geomNoCar), nome = nomeDe(p)
      if (area < LASCA_HA) throw domainError(`A ${nome} ficou sem área. Refaça a divisão.`, 422)
      const fora = areaHaGeom(tirarDoContorno(p.geomNoCar, ctx.geom))
      if (fora > FORA_MAX * area) throw domainError(`A ${nome} passa ${fmtHa(fora)} para fora do contorno do CAR. Refaça a divisão.`, 422)
    }
    const caixas = d.pecas.map(p => caixa(p.geomNoCar))
    for (let i = 0; i < d.pecas.length; i++) for (let j = i + 1; j < d.pecas.length; j++) {
      if (!cruzam(caixas[i], caixas[j])) continue
      const junto = areaHaGeom(recortar(d.pecas[i].geomNoCar, d.pecas[j].geomNoCar))
      if (junto > LASCA_HA) throw domainError(`A ${nomeDe(d.pecas[i])} e a ${nomeDe(d.pecas[j])} se sobrepõem em ${fmtHa(junto)}. Refaça a divisão.`, 422)
    }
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
        await reconstruir(d, ctx)
        const inteiras = (await rascunho(ctx)).pecas.filter(p => p.origem === 'sigef' && !p.separadaDe)
        for (const fi of new Set([...movidos.map(c => c.fragmento), ...(aj ? [aj.fragmento] : [])])) refazerPedaco(d, fi, movidos.filter(c => c.fragmento === fi), aj?.fragmento === fi ? aj.k : null, ctx, inteiras)
        derivar(d, ctx)
      })
      return estadoDe(ctx, d)
    },
    // salva a divisão conferida no servidor (uma por CAR), com a impressão da base usada
    async salvar(id, body) {
      const ctx = await contexto(carDe(id)), d = divisaoDoCliente(body?.divisao, ctx)
      await seguro(`${ctx.r.id} (salvar)`, async () => { await reconstruir(d, ctx); await conferirParcelas(d, ctx); conferirDesenhos(d, ctx); derivar(d, ctx) })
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
