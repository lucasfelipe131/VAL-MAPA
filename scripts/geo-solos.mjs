// VAL Geomap — solos por imóvel e município (IBGE, mapa de solos 1:250.000).
//
//   node --max-old-space-size=4096 scripts/geo-solos.mjs <pasta com pedo_area.shp/.shx/.dbf> [--versao 2026]
//
// Baixar: https://geoftp.ibge.gov.br/informacoes_ambientais/pedologia/vetores/escala_250_mil/versao_2026/pedo_area.zip
// (Brasil todo, ~500 MB). O mapa é pintado na grade de 30 m do MapBiomas (data/geo/mapbiomas-rs.json) e cada imóvel
// recebe os hectares das unidades de solo (legenda do IBGE: ordem, subordem, grande grupo, textura, relevo,
// pedregosidade e rochosidade). Gera data/geo/solos-imoveis.tsv.gz (1ª linha: cabeçalho JSON com as legendas e os
// municípios; depois "id TAB legenda:ha,legenda:ha…", até 5 por imóvel).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cadaImovel, contarNaGrade, pintar, haPorLinha, gravarTsv } from './geo-grade.mjs'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirGeo = path.join(raiz, 'data', 'geo')
const args = process.argv.slice(2)
const pasta = args.find(a => !a.startsWith('--') && fs.existsSync(path.join(a, 'pedo_area.shp')))
if (!pasta) { console.error('Uso: node scripts/geo-solos.mjs <pasta com pedo_area.shp> [--versao 2026]'); process.exit(1) }
// sem --versao, indexOf dá -1 e args[0] seria a pasta: só lê o valor quando a opção existe
const iVersao = args.indexOf('--versao'), versao = (iVersao >= 0 && args[iVersao + 1]) || '2026'
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// grade do MapBiomas (mesma do raster de cobertura)
const m = JSON.parse(fs.readFileSync(path.join(dirGeo, 'mapbiomas-rs.json'), 'utf8'))
const G = { W: m.largura, H: m.altura, x0: m.x0, y0: m.y0, dx: m.dx, dy: m.dy }
const caixa = [G.x0, G.y0 - G.H * G.dy, G.x0 + G.W * G.dx, G.y0]

// --- leitura do shapefile (polígonos) e da tabela (dbf, UTF-8) ----------------------------------------
const fdShp = fs.openSync(path.join(pasta, 'pedo_area.shp'), 'r'), shx = fs.readFileSync(path.join(pasta, 'pedo_area.shx'))
const fdDbf = fs.openSync(path.join(pasta, 'pedo_area.dbf'), 'r')
const cab = Buffer.alloc(32); fs.readSync(fdDbf, cab, 0, 32, 0)
const nReg = cab.readUInt32LE(4), hl = cab.readUInt16LE(8), rl = cab.readUInt16LE(10)
const hb = Buffer.alloc(hl); fs.readSync(fdDbf, hb, 0, hl, 0)
const campos = []
for (let o = 32, pos = 1; o < hl - 1 && hb[o] !== 0x0d; o += 32) { const nome = hb.toString('latin1', o, o + 11).replace(/\0.*$/, ''); campos.push({ nome, pos, len: hb[o + 16] }); pos += hb[o + 16] }
const QUERO = ['cod_simbol', 'legenda', 'ordem', 'subordem', 'grande_gru', 'textura', 'relevo', 'pedregosid', 'rochosidad']
const registro = i => {
  const r = Buffer.alloc(rl); fs.readSync(fdDbf, r, 0, rl, hl + i * rl)
  const v = {}; for (const c of campos) if (QUERO.includes(c.nome)) v[c.nome] = r.toString('utf8', c.pos, c.pos + c.len).replace(/\s+/g, ' ').trim()
  return v
}
const nShp = (shx.length - 100) / 8
console.log(`IBGE pedologia: ${nShp} polígonos, ${nReg} registros na tabela`)

// legendas do RS: a chave é a legenda do IBGE (ex.: "LVdf - Latossolo Vermelho Distroférrico")
const legendas = [], porChave = new Map()
const R = new Uint8Array(G.W * G.H)
let usados = 0
for (let i = 0; i < nShp; i++) {
  const off = shx.readUInt32BE(100 + i * 8) * 2, len = shx.readUInt32BE(104 + i * 8) * 2
  const h = Buffer.alloc(44); fs.readSync(fdShp, h, 0, 44, off + 8)
  if (h.readInt32LE(0) !== 5) continue
  const [xmin, ymin, xmax, ymax] = [h.readDoubleLE(4), h.readDoubleLE(12), h.readDoubleLE(20), h.readDoubleLE(28)]
  if (xmax < caixa[0] || xmin > caixa[2] || ymax < caixa[1] || ymin > caixa[3]) continue
  const b = Buffer.alloc(len); fs.readSync(fdShp, b, 0, len, off + 8)
  const nParts = b.readInt32LE(36), nPts = b.readInt32LE(40), ptsOff = 44 + nParts * 4
  const aneis = []
  for (let k = 0; k < nParts; k++) {
    const ini = b.readInt32LE(44 + k * 4), fim = k + 1 < nParts ? b.readInt32LE(44 + (k + 1) * 4) : nPts
    const anel = []; for (let p = ini; p < fim; p++) anel.push([b.readDoubleLE(ptsOff + p * 16), b.readDoubleLE(ptsOff + p * 16 + 8)])
    aneis.push(anel)
  }
  const a = registro(i), chave = a.legenda || a.cod_simbol || 'sem legenda'
  let idx = porChave.get(chave)
  if (idx === undefined) {
    if (legendas.length >= 254) idx = 255   // não deve acontecer no RS; se acontecer, cai em "outras"
    else { legendas.push({ cod: a.cod_simbol, nome: chave.replace(/^\S+\s*-\s*/, ''), ordem: a.ordem, subordem: a.subordem, grupo: a.grande_gru, votos: {} }); idx = legendas.length }
    porChave.set(chave, idx)
  }
  // textura, relevo, pedregosidade e rochosidade variam entre as manchas da mesma unidade: fica o valor mais comum
  if (idx <= legendas.length) { const v = legendas[idx - 1].votos; for (const k of ['textura', 'relevo', 'pedregosid', 'rochosidad']) { v[k] ||= {}; v[k][a[k] || ''] = (v[k][a[k] || ''] || 0) + 1 } }
  pintar(R, G, aneis, idx)
  if (++usados % 2000 === 0) process.stdout.write(`\r  ${usados} polígonos no RS`)
}
const maisComum = m => Object.entries(m || {}).sort((x, y) => y[1] - x[1])[0]?.[0] || ''
for (const l of legendas) { const v = l.votos; Object.assign(l, { textura: maisComum(v.textura), relevo: maisComum(v.relevo), pedregosidade: maisComum(v.pedregosid), rochosidade: maisComum(v.rochosidad) }); delete l.votos }
console.log(`\r${usados} polígonos pintados, ${legendas.length} legendas (${seg()})`)

// --- contagem por imóvel e por município ---------------------------------------------------------------
const haLinha = haPorLinha(G), peso = r => haLinha[r]
const compacto = soma => { const pares = []; for (let k = 1; k < soma.length; k++) if (soma[k] >= 0.05) pares.push([k, soma[k]]); pares.sort((a, b) => b[1] - a[1]); return pares.slice(0, 5).map(([k, ha]) => `${k}:${Math.round(ha * 10) / 10}`).join(',') }
const linhas = []
const n = cadaImovel(dirGeo, (props, g) => { const c = compacto(contarNaGrade(R, G, JSON.parse(g), 256, peso)); if (c) linhas.push(`${props.id}\t${c}`) })
console.log(`imóveis: ${n} lidos, ${linhas.length} com solo (${seg()})`)
const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
const municipios = {}
for (const f of malha.features) {
  const soma = contarNaGrade(R, G, f.geometry, 256, peso), pares = []
  for (let k = 1; k < 256; k++) if (soma[k] >= 1) pares.push([k, Math.round(soma[k])])
  municipios[f.properties.code] = pares.sort((a, b) => b[1] - a[1]).slice(0, 12)
}
const fonte = `IBGE, mapa de solos 1:250.000 (BDiA, versão ${versao})`
const tam = gravarTsv(path.join(dirGeo, 'solos-imoveis.tsv.gz'), { fonte, versao, legendas, municipios, geradoEm: new Date().toISOString() }, linhas)
console.log(`gravado data/geo/solos-imoveis.tsv.gz (${(tam / 1048576).toFixed(1)} MB, ${seg()})`)
