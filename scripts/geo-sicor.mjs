// VAL Geomap — crédito rural por imóvel (a camada "Crédito rural" do GeoMart vem daqui): microdados do SICOR,
// do Banco Central (www.bcb.gov.br/estabilidadefinanceira/tabelas-credito-rural-proagro).
//
//   node scripts/geo-sicor.mjs [anos...]      padrão: os 3 últimos anos de emissão
//
// Baixa os arquivos nacionais numa pasta temporária (val-geomap-sicor-bruto, centenas de MB cada) e grava só o RS:
//   data/geo/credito-imoveis.json.gz   operações por código do CAR (banco, finalidade, produto, programa, valor,
//                                      área financiada, emissão e vencimento)
//   data/geo/credito-glebas-N.ndjson.gz polígonos das glebas financiadas (o desenho no mapa), das operações em aberto
//                                      ou vencidas há menos de um ano, em arquivos de até ~85 MB
// O CPF/CNPJ do tomador, que vem no arquivo de propriedades do BCB, é descartado na leitura: não é gravado.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const destino = nome => path.join(raiz, 'data', 'geo', nome)
const B = 'https://www.bcb.gov.br/htms/sicor'
const hoje = new Date(), anosArg = process.argv.slice(2).filter(a => /^\d{4}$/.test(a)).map(Number)
const anos = anosArg.length ? anosArg : [hoje.getFullYear() - 2, hoje.getFullYear() - 1, hoje.getFullYear()]
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// Os arquivos do BCB vão primeiro para uma pasta temporária, com retomada (curl -C -): a conexão cai no meio dos
// arquivos grandes, e recomeçar 480 MB do zero a cada queda não termina. Depois são lidos do disco.
const cache = path.join((await import('node:os')).tmpdir(), 'val-geomap-sicor-bruto'); fs.mkdirSync(cache, { recursive: true })
const { spawnSync } = await import('node:child_process')
function baixar(url) {
  const arq = path.join(cache, path.basename(url))
  const tam = () => (fs.existsSync(arq) ? fs.statSync(arq).size : 0)
  // o tamanho no servidor diz se o arquivo do cache está completo (o BCB troca os arquivos todo mês)
  const cab = spawnSync('curl', ['-s', '-I', '-m', '60', url], { encoding: 'utf8' }).stdout || ''
  const total = Number((cab.match(/content-length:\s*(\d+)/i) || [])[1] || 0)
  if (total && tam() > total) fs.rmSync(arq)
  for (let t = 1; t <= 12 && !(total && tam() === total); t++) {
    const r = spawnSync('curl', ['-s', '-f', '-C', '-', '--retry', '5', '--retry-delay', '10', '-m', '3600', '-o', arq, url], { stdio: 'inherit' })
    if (r.status === 0 && !total) break
    if (!(total && tam() === total)) console.log(`  ${path.basename(url)}: ${Math.round(tam() / 1048576)} de ${Math.round(total / 1048576)} MB, continuando`)
  }
  if (total && tam() !== total) throw new Error(`${path.basename(url)}: download incompleto`)
  return arq
}
async function* linhas(url, { gz = true, encoding = 'latin1' } = {}) {
  let s = fs.createReadStream(baixar(url)); if (gz) s = s.pipe(zlib.createGunzip())
  s.setEncoding(encoding)
  // linhas na mão, pedaço por pedaço: o for-await no próprio fluxo segura a leitura enquanto processa
  // (o readline enfileira linhas sem limite e estoura a memória nos arquivos nacionais de GBs)
  let resto = ''
  for await (const pedaco of s) {
    const partes = (resto + pedaco).split('\n'); resto = partes.pop()
    for (const l of partes) yield l.endsWith('\r') ? l.slice(0, -1) : l
  }
  if (resto) yield resto
}
const campos = l => l.split(';').map(c => c.replace(/^"|"$/g, '').trim())
async function tabela(nome, chave, valor) {
  const t = {}; let cab = null
  for await (const l of linhas(`${B}/${nome}`, { gz: false })) {
    const c = campos(l); if (!cab) { cab = c.map(x => x.replace(/^#/, '')); continue }
    const o = Object.fromEntries(cab.map((k, i) => [k, c[i]])); t[o[chave]] = valor(o)
  }
  return t
}
const num = v => { const n = Number(String(v || '').replace(',', '.')); return Number.isFinite(n) ? n : 0 }
const data = v => (v && /^\d{2}\/\d{2}\/\d{4}$/.test(v) ? `${v.slice(6)}-${v.slice(3, 5)}-${v.slice(0, 2)}` : '')
const normCar = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '')

// tabelas de domínio
const bancos = await tabela('DadosBrutos/SICOR_LISTA_IFS.csv', 'CNPJ_IF', o => [o.NOME_IF, o.SEGMENTO_IF])
const empreendimentos = await tabela('Empreendimento.csv', 'CODIGO', o => [o.FINALIDADE, o.ATIVIDADE, o.MODALIDADE, o.PRODUTO])
const programas = await tabela('Programa.csv', 'CODIGO', o => o.DESCRICAO)
console.log(`tabelas: ${Object.keys(bancos).length} instituições, ${Object.keys(empreendimentos).length} empreendimentos, ${Object.keys(programas).length} programas (${seg()})`)

// 1) operações do RS nos anos pedidos
const ops = new Map()   // "ref|ordem" → [emissao, vencimento, cnpjIF, empreendimento, programa, valor, areaHa]
for (const ano of anos) {
  let cab = null, n = 0
  for await (const l of linhas(`${B}/DadosBrutos/SICOR_OPERACAO_BASICA_ESTADO_${ano}.gz`)) {
    const c = l.split(';'); if (!cab) { cab = Object.fromEntries(c.map((k, i) => [k.replace(/^#/, ''), i])); continue }
    if (c[cab.CD_ESTADO] !== 'RS') continue
    ops.set(`${c[cab.REF_BACEN]}|${c[cab.NU_ORDEM]}`, [data(c[cab.DT_EMISSAO]), data(c[cab.DT_VENCIMENTO]), c[cab.CNPJ_IF], c[cab.CD_EMPREENDIMENTO], c[cab.CD_PROGRAMA], Math.round(num(c[cab.VL_PARC_CREDITO])), Math.round(num(c[cab.VL_AREA_FINANC]) * 100) / 100])
    n++
  }
  console.log(`operações ${ano}: ${n} no RS (${seg()})`)
}
// 2) propriedades: operação → código do CAR (o CPF/CNPJ do tomador é ignorado)
const carDe = new Map()
{
  let cab = null, lidas = 0
  for await (const l of linhas(`${B}/DadosBrutos/SICOR_PROPRIEDADES.gz`)) {
    const c = l.split(';'); if (!cab) { cab = Object.fromEntries(c.map((k, i) => [k.replace(/^#/, ''), i])); continue }
    lidas++
    const k = `${c[cab.REF_BACEN]}|${c[cab.NU_ORDEM]}`; if (!ops.has(k)) continue
    const car = c[cab.CD_CAR]; if (car && car !== '-1') { const lista = carDe.get(k) || []; if (!lista.includes(car)) lista.push(car); carDe.set(k, lista) }
  }
  console.log(`propriedades: ${carDe.size} operações do RS com CAR (de ${lidas} linhas, ${seg()})`)
}
// 3) glebas (polígono da área financiada) das operações do RS: coordenadas com 5 casas, sem a altitude. Só das
//    operações em aberto ou vencidas há menos de um ano (o mapa mostra o que está financiado agora e a safra passada).
//    Vários arquivos de até ~85 MB (credito-glebas-1.ndjson.gz, -2, …): o GitHub recusa arquivo acima de 100 MB.
const corte = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)
for (const n of fs.readdirSync(path.join(raiz, 'data', 'geo'))) if (/^credito-glebas.*\.ndjson\.gz(\.tmp)?$/.test(n)) fs.rmSync(destino(n))
const partesG = []
let gz = null, arqG = null
function novaParte() {
  const nome = destino(`credito-glebas-${partesG.length + 1}.ndjson.gz`)
  gz = zlib.createGzip({ level: 9 }); arqG = fs.createWriteStream(`${nome}.tmp`); gz.pipe(arqG); partesG.push(nome)
}
async function fecharParte() { if (!gz) return; gz.end(); await new Promise(ok => arqG.on('close', ok)); gz = null }
novaParte()
let nGlebas = 0
const anel = t => t.split(',').map(p => p.trim().split(/\s+/).slice(0, 2).map(v => Math.round(Number(v) * 1e5) / 1e5)).filter(p => p.every(Number.isFinite))
function wktParaGeo(w) {
  const tipo = (w.match(/^\s*(MULTIPOLYGON|POLYGON)/i) || [])[1]?.toUpperCase(); if (!tipo) return null
  const corpo = w.slice(w.indexOf('('))
  const poligono = t => t.replace(/^\(+|\)+$/g, '').split(/\)\s*,\s*\(/).map(anel)
  return tipo === 'POLYGON' ? { type: 'Polygon', coordinates: poligono(corpo.slice(1, -1)) } : { type: 'MultiPolygon', coordinates: corpo.slice(1, -1).split(/\)\)\s*,\s*\(\(/).map(p => poligono(p)) }
}
for (const ano of anos) {
  let cab = null, n = 0
  try {
    for await (const l of linhas(`${B}/DadosBrutos/SICOR_GLEBAS_WKT_${ano}.gz`)) {
      if (!cab) { cab = Object.fromEntries(l.split(';').map((k, i) => [k.replace(/^#/, ''), i])); continue }
      const i1 = l.indexOf(';'), i2 = l.indexOf(';', i1 + 1), i3 = l.indexOf(';', i2 + 1)
      const k = `${l.slice(0, i1)}|${l.slice(i1 + 1, i2)}`, op = ops.get(k); if (!op || op[1] < corte) continue
      const g = wktParaGeo(l.slice(i3 + 1)); if (!g) continue
      const xs = g.coordinates.flat(g.type === 'Polygon' ? 1 : 2); if (!xs.length) continue
      let w = Infinity, s = Infinity, e = -Infinity, nn = -Infinity
      for (const [x, y] of xs) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > nn) nn = y }
      if (!gz.write(`${JSON.stringify({ k, b: [w, s, e, nn] })}\t${JSON.stringify(g)}\n`)) await new Promise(ok => gz.once('drain', ok))
      if (arqG.bytesWritten > 85 * 1048576) { await fecharParte(); novaParte() }
      n++; nGlebas++
    }
  } catch (e) { console.log(`glebas ${ano}: ${e.message}`) }
  console.log(`glebas ${ano}: ${n} do RS (${seg()})`)
}
await fecharParte()
for (const nome of partesG) fs.renameSync(`${nome}.tmp`, nome)

// 4) por CAR: as operações, mais recentes primeiro
const porCar = {}, semCar = { n: 0, valor: 0 }, usados = { b: new Set(), e: new Set(), p: new Set() }
for (const [k, o] of ops) {
  const cars = carDe.get(k)
  if (!cars) { semCar.n++; semCar.valor += o[5]; continue }
  usados.b.add(o[2]); usados.e.add(o[3]); usados.p.add(o[4])
  for (const car of cars) (porCar[normCar(car)] ||= []).push([...o, k])
}
for (const lista of Object.values(porCar)) lista.sort((a, b) => b[0].localeCompare(a[0]))
const pegar = (t, s) => Object.fromEntries([...s].filter(k => t[k]).map(k => [k, t[k]]))
const out = {
  fonte: `Banco Central, microdados do SICOR (operações, propriedades e glebas), emissões de ${anos.join(', ')}; CPF/CNPJ do tomador não é guardado`,
  geradoEm: new Date().toISOString(), anos, campos: ['emissao', 'vencimento', 'cnpjIF', 'empreendimento', 'programa', 'valorR$', 'areaFinanciadaHa', 'operacao'],
  bancos: pegar(bancos, usados.b), empreendimentos: pegar(empreendimentos, usados.e), programas: pegar(programas, usados.p),
  operacoesRS: ops.size, semCar, porCar
}
const saida = destino('credito-imoveis.json.gz')
fs.writeFileSync(`${saida}.tmp`, zlib.gzipSync(Buffer.from(JSON.stringify(out)), { level: 9 })); fs.renameSync(`${saida}.tmp`, saida)
console.log(`crédito por imóvel: ${Object.keys(porCar).length} CARs com operação, ${ops.size - semCar.n} de ${ops.size} operações ligadas a CAR; ${(fs.statSync(saida).size / 1048576).toFixed(1)} MB`)
console.log(`glebas: ${nGlebas} polígonos (em aberto ou vencidas desde ${corte}) em ${partesG.length} arquivo(s): ${partesG.map(n => `${(fs.statSync(n).size / 1048576).toFixed(1)} MB`).join(', ')} (${seg()})`)
