#!/usr/bin/env node
// VAL Geomap — construtor das bases de imóveis por estado no bucket do Railway.
//
// Roda num serviço próprio do projeto (o app com GEO_MODO=construtor, ver server.js), com as credenciais do bucket por
// referência (GEO_BUCKET_*: ENDPOINT, NOME, REGIAO, CHAVE, SEGREDO). Para cada UF: baixa o CAR e o SIGEF município por
// município, monta (scripts/geo-estado.mjs) numa pasta temporária, envia as partes para estados/<UF>/ e atualiza
// estados/indice.json. Estado que já está no índice é pulado (GEO_REFAZER=1 refaz todos; GEO_REFAZER=PR,SC refaz
// esses). Responde /live na porta do serviço enquanto trabalha (healthcheck do Railway) e /status com o andamento.
//
//   GEO_UFS=PR,MT,...       estados, na ordem (padrão: todos menos o RS, os de grão primeiro)
//   GEO_PARALELO=4          pedidos em paralelo no download
//   GEO_MEMORIA_MONTAR=8192 heap (MB) do processo que monta cada estado
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { configBucket, criarBucket } from '../server/s3.js'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TODAS = ['MS', 'PR', 'MT', 'GO', 'SC', 'SP', 'MG', 'BA', 'MA', 'TO', 'PI', 'RO', 'PA', 'AC', 'AM', 'RR', 'AP', 'CE', 'RN', 'PB', 'PE', 'AL', 'SE', 'ES', 'RJ', 'DF']
const ufs = String(process.env.GEO_UFS || TODAS.join(',')).split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
const refazer = String(process.env.GEO_REFAZER || ''), refazerTodos = refazer === '1'
const memoria = Number(process.env.GEO_MEMORIA_MONTAR || 8192)
const tmp = process.env.GEO_TMP || path.join(os.tmpdir(), 'geo-construtor')
const cfg = configBucket()
if (!cfg) { console.error('Construtor: faltam as variáveis GEO_BUCKET_* (endpoint, nome, chave e segredo do bucket).'); process.exit(1) }
const bucket = criarBucket(cfg)

const estado = { inicio: new Date().toISOString(), atual: null, etapa: null, feitos: [], pulados: [], falhas: [], fim: null }
const log = m => { console.log(`${new Date().toISOString().slice(11, 19)} ${m}`) }
// healthcheck e andamento
const porta = Number(process.env.PORT || 0)
if (porta) http.createServer((req, res) => {
  if (req.url === '/live') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok') }
  if (req.url === '/status') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(estado)) }
  res.writeHead(404); res.end()
}).listen(porta, () => log(`construtor ouvindo na porta ${porta} (/live, /status)`))

function rodar(args, nodeArgs = []) {
  return new Promise((ok, falha) => {
    const p = spawn(process.execPath, [...nodeArgs, path.join(raiz, 'scripts', 'geo-estado.mjs'), ...args], { cwd: raiz, stdio: ['ignore', 'pipe', 'pipe'] })
    const linhas = []
    const guardar = d => { for (const l of String(d).split('\n').filter(Boolean)) { linhas.push(l); if (linhas.length > 40) linhas.shift(); console.log(`  ${l}`) } }
    p.stdout.on('data', guardar); p.stderr.on('data', guardar)
    p.on('close', c => (c === 0 ? ok(linhas) : falha(new Error(`geo-estado.mjs ${args.join(' ')} saiu com ${c}: ${linhas.slice(-3).join(' | ')}`))))
  })
}
const cabecalho = arq => { const t = zlib.gunzipSync(fs.readFileSync(arq)).toString('utf8', 0, 4_000_000); return JSON.parse(t.slice(0, t.indexOf('\n'))) }

const indice = (await bucket.lerJson('estados/indice.json')) || { v: 1, estados: {} }
for (const uf of ufs) {
  if (uf === 'RS') continue
  if (indice.estados[uf] && !refazerTodos && !refazer.split(',').includes(uf)) { estado.pulados.push(uf); log(`${uf}: já está no bucket (${indice.estados[uf].geradoEm.slice(0, 10)}), pulando`); continue }
  const pag = path.join(tmp, 'paginas', uf), saida = path.join(tmp, 'bases')
  estado.atual = uf
  try {
    const t0 = Date.now()
    estado.etapa = 'baixando'; log(`${uf}: baixando`)
    // o download retoma pelo município (marcas m-<código>.ok): se o processo cair, tenta de novo de onde parou
    for (let t = 1; ; t++) {
      try { await rodar([uf, '--baixar', pag]); break } catch (e) {
        if (t >= 6) throw e
        log(`${uf}: download parou (${e.message.slice(0, 160)}); retomando, tentativa ${t + 1}`)
        await new Promise(r => setTimeout(r, 30000 * t))
      }
    }
    estado.etapa = 'montando'; log(`${uf}: montando`)
    await rodar([uf, '--montar', pag, '--saida', saida], [`--max-old-space-size=${memoria}`])
    estado.etapa = 'enviando'
    const dir = path.join(saida, uf), arqs = fs.readdirSync(dir).filter(n => /^imoveis-.*\.ndjson\.gz$/.test(n)).sort()
    let car = 0, sigef = 0, municipios = 0, geradoEm = ''
    const arquivos = []
    for (const n of arqs) {
      const f = path.join(dir, n), cab = cabecalho(f), bytes = fs.statSync(f).size
      car += cab.contagem?.car || 0; sigef += cab.contagem?.sigef || 0; municipios += Object.keys(cab.municipios || {}).length; geradoEm = cab.geradoEm
      log(`${uf}: enviando ${n} (${(bytes / 1048576).toFixed(1)} MB)`)
      await bucket.gravar(`estados/${uf}/${n}`, fs.readFileSync(f), 'application/gzip')
      arquivos.push({ nome: n, bytes })
    }
    // partes velhas que não fazem mais parte do estado (quando o número de partes muda)
    for (const o of await bucket.listar(`estados/${uf}/`)) if (!arquivos.some(a => `estados/${uf}/${a.nome}` === o.chave)) await bucket.apagar(o.chave)
    // o índice é relido antes de gravar: outra rodada pode ter terminado outro estado
    const atual = (await bucket.lerJson('estados/indice.json')) || { v: 1, estados: {} }
    atual.estados[uf] = { geradoEm, car, sigef, municipios, arquivos, bytes: arquivos.reduce((s, a) => s + a.bytes, 0), minutos: Math.round((Date.now() - t0) / 60000) }
    atual.atualizadoEm = new Date().toISOString()
    await bucket.gravar('estados/indice.json', Buffer.from(JSON.stringify(atual)), 'application/json')
    indice.estados[uf] = atual.estados[uf]
    estado.feitos.push({ uf, car, sigef, mb: Math.round(atual.estados[uf].bytes / 1048576), minutos: atual.estados[uf].minutos })
    log(`${uf}: pronto (${car} CAR, ${sigef} SIGEF, ${arquivos.length} parte(s))`)
  } catch (e) {
    estado.falhas.push({ uf, erro: e.message.slice(0, 300) }); log(`${uf}: FALHOU ${e.message}`)
  } finally {
    fs.rmSync(pag, { recursive: true, force: true }); fs.rmSync(path.join(tmp, 'bases', uf), { recursive: true, force: true })
  }
}
estado.atual = null; estado.etapa = null; estado.fim = new Date().toISOString()
log(`fim: ${estado.feitos.length} montados, ${estado.pulados.length} já estavam no bucket, ${estado.falhas.length} falhas${estado.falhas.length ? ` (${estado.falhas.map(f => f.uf).join(', ')})` : ''}`)
// fica no ar só o tempo de alguém ler o /status; depois o serviço termina (sem reiniciar: saída 0)
setTimeout(() => process.exit(estado.falhas.length && !estado.feitos.length ? 1 : 0), 10 * 60 * 1000)
