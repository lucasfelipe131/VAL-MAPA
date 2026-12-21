// VAL Geomap — a parte pesada da divisão do CAR que não depende da base aberta: o contorno consertado, as parcelas SIGEF
// que cruzam o contorno, o rascunho (montarDivisao sem matrículas a encaixar) e o MapBiomas de cada peça. Num CAR de 30
// mil vértices isso leva uns 3 s de conta; numa worker thread (geo-divisao-worker.js) o servidor segue atendendo os
// outros pedidos enquanto isso. As tarefas recebem e devolvem só dados (os desenhos vão como o texto JSON da base; o
// raster, pela pasta); o motor junta a base e o banco. Sem a worker (não abriu, caiu três vezes ou foi desligada), a
// mesma tarefa roda aqui mesmo: o resultado é o mesmo.
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { montarDivisao, areaHaGeom, recortarNoContorno, impressaoDivisao } from './geo-divisao.js'
import { createRasterMB, usoMapBiomas, resumoAgricola, talhoesAgricultaveis, LAVOURA_MB } from './geo-mapbiomas.js'
import { repararPoligono } from './geo-qualidade.js'

export const partes = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
export const coordOk = c => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90
const anelOk = r => Array.isArray(r) && r.length >= 4 && r.every(coordOk)
export const geomOk = g => Boolean(g) && (g.type === 'Polygon' || g.type === 'MultiPolygon') && Array.isArray(g.coordinates) && partes(g).length > 0 && partes(g).every(p => Array.isArray(p) && p.length > 0 && p.every(anelOk))
// desenho para medir e recortar: bordas que se cruzam consertadas; sem conserto, o próprio
export const consertado = g => { try { return repararPoligono(g).geometria || g } catch { return g } }
export const marca = s => createHash('sha1').update(s).digest('hex').slice(0, 12)
const msg = e => e?.message || String(e)

// MapBiomas da parte de uma peça no CAR, para o mapa: o uso e as manchas de agricultável e de lavoura (blocos de
// talhoesAgricultaveis juntos num MultiPolygon)
export const MAPA_VAZIO = { uso: null, agricultavelGeom: null, lavouraGeom: null }
const juntar = ts => (ts.length ? { type: 'MultiPolygon', coordinates: ts.flatMap(t => t.geom.coordinates) } : null)
export function mapaDoDesenho(geom, areaHa, raster) {
  const u = usoMapBiomas(geom, raster, { areaHa })
  return u ? { uso: resumoAgricola(u.classes), agricultavelGeom: juntar(talhoesAgricultaveis(geom, raster, { areaHa })), lavouraGeom: juntar(talhoesAgricultaveis(geom, raster, { areaHa, classes: LAVOURA_MB, minHa: 0 })) } : { ...MAPA_VAZIO }
}
const rasters = new Map()   // pasta → raster aberto nesta linha (na worker, um por pasta)
const rasterDe = dir => { if (!rasters.has(dir)) rasters.set(dir, createRasterMB(dir)); return rasters.get(dir) }

export const TAREFAS = {
  // contorno do CAR consertado e as parcelas candidatas ({ id, txt }) que entram: as que cruzam o contorno com ≥ 1 ha
  // ou ≥ 5% da parcela. Cada parcela é recortada contra o contorno só na caixa dela (recortarNoContorno). Volta o
  // índice das que entram (com a marca do desenho), a impressão da base e as falhas para o log (parcela: índice).
  contexto({ carTxt, parcelas = [] }) {
    const bruto = carTxt ? JSON.parse(carTxt) : null, falhas = [], aceitas = []
    let geom = null
    try { geom = geomOk(bruto) ? repararPoligono(bruto).geometria : null } catch (e) { falhas.push({ mensagem: msg(e) }) }
    if (geom) {
      parcelas.forEach(({ txt }, i) => {
        const g0 = JSON.parse(txt)
        let area = 0, dentro = 0
        try {
          const g = consertado(g0)
          area = areaHaGeom(g)
          dentro = areaHaGeom(recortarNoContorno(g, geom))
        } catch (e) { falhas.push({ parcela: i, mensagem: msg(e) }); return }
        if (dentro > 0 && (dentro >= 1 || dentro >= 0.05 * area)) aceitas.push({ i, marca: marca(txt) })
      })
    }
    const ids = aceitas.map(a => `${parcelas[a.i].id}@${a.marca}`)
    return { geom, aceitas, falhas, impressao: impressaoDivisao(bruto, ids) }
  },
  // rascunho: a divisão só com as parcelas SIGEF ({ id, mats, cns, nome, txt }); sem matrícula a encaixar não há
  // vizinho a buscar nem ordem a pedir à IA
  rascunho({ car, carTxt, sigef = [] }) {
    return montarDivisao({ car: { ...car, geom: carTxt ? JSON.parse(carTxt) : null }, sigef: sigef.map(({ txt, ...s }) => ({ ...s, geom: JSON.parse(txt) })), pendentes: [], ordem: null, achar: null })
  },
  // MapBiomas das peças ({ geom, areaHa }) com o raster da pasta `dir`: { ok } ou { falha } por peça
  mapas({ dir, pecas = [] }) {
    const raster = rasterDe(dir)
    return pecas.map(p => { try { return { ok: mapaDoDesenho(p.geom, p.areaHa, raster) } } catch (e) { return { falha: msg(e) } } })
  }
}

// Fila das tarefas numa worker só (as contas são uma de cada vez; o servidor fica livre). A worker abre no primeiro
// pedido e não segura o processo parado (unref enquanto não há tarefa). Tarefa que fica numa worker que acabou (caiu,
// passou do prazo, foi fechada) roda aqui. Depois de três quedas, tudo roda aqui. Tarefa que passa de `prazoMs`
// encerra a worker e falha com `prazo: true` (a próxima tarefa abre outra worker).
export function createTrabalhador({ arquivo = new URL('./geo-divisao-worker.js', import.meta.url), usarWorker = true, prazoMs = 120000, log = console } = {}) {
  let worker = null, quedas = usarWorker ? 0 : 3, seq = 0
  const fila = new Map()   // id → { tarefa, dados, resolve, reject, timer, w }
  const registrar = texto => log.error(`Divisão do CAR (worker): ${texto}`)
  const aqui = (tarefa, dados) => TAREFAS[tarefa](dados)
  function tirar(id) {
    const t = fila.get(id)
    if (!t) return null
    fila.delete(id); clearTimeout(t.timer)
    if (![...fila.values()].some(x => x.w === t.w)) t.w.unref()
    return t
  }
  function rodarAqui(t) { try { t.resolve(aqui(t.tarefa, t.dados)) } catch (e) { t.reject(e) } }
  function abrir() {
    if (worker || quedas >= 3) return worker
    let w
    try { w = new Worker(arquivo) } catch (e) { quedas++; registrar(`não abriu: ${msg(e)}`); return null }
    w.unref()
    w.on('message', ({ id, ok, erro }) => {
      const t = tirar(id)
      if (!t) return
      if (erro) t.reject(Object.assign(new Error(erro.message), { stack: erro.stack || erro.message })); else t.resolve(ok)
    })
    w.on('error', e => registrar(`parou: ${msg(e)}`))   // depois vem o exit
    w.on('exit', code => {
      if (worker === w) { worker = null; quedas++; registrar(`saiu (código ${code})${quedas >= 3 ? '; as contas seguem no servidor' : ''}`) }
      for (const [id, t] of [...fila]) if (t.w === w) rodarAqui(tirar(id))
    })
    worker = w
    return w
  }
  return {
    executar(tarefa, dados) {
      if (!TAREFAS[tarefa]) return Promise.reject(new Error(`Tarefa desconhecida: ${tarefa}`))
      return new Promise((resolve, reject) => {
        const w = abrir()
        if (!w) return rodarAqui({ tarefa, dados, resolve, reject })
        const id = ++seq
        const timer = setTimeout(() => {
          const t = tirar(id)
          if (!t) return
          t.reject(Object.assign(new Error(`A tarefa ${tarefa} passou de ${prazoMs} ms.`), { prazo: true }))
          if (worker === w) { worker = null; registrar(`a tarefa ${tarefa} passou de ${prazoMs} ms; a worker foi encerrada`) }
          w.terminate().catch(() => {})
        }, prazoMs)
        timer.unref?.()
        fila.set(id, { tarefa, dados, resolve, reject, timer, w })
        w.ref()
        try { w.postMessage({ id, tarefa, dados }) } catch { rodarAqui(tirar(id)) }   // dado que não passa para a worker
      })
    },
    // no servidor, depois de carregar a base: a worker abre (e carrega os módulos) antes do primeiro pedido
    aquecer() { abrir() },
    // para os testes: encerra a worker (as tarefas dela rodam aqui; a próxima abre outra)
    async fechar() { const w = worker; worker = null; if (w) await w.terminate() }
  }
}

let padrao = null
export const trabalhadorPadrao = () => (padrao ||= createTrabalhador())
