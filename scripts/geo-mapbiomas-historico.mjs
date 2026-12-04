// VAL Geomap — histórico do MapBiomas por imóvel e município: o que já era uso agropecuário em 2008 (área consolidada,
// Lei 12.651/2012) e a vegetação nativa convertida em uso agropecuário depois de 2008 e depois de 2020 (data de corte
// do regulamento europeu contra o desmatamento, EUDR).
//
//   node --max-old-space-size=4096 scripts/geo-mapbiomas-historico.mjs --2008 <mapa-2008.tif> [--2020 <mapa-2020.tif>]
//
// Os mapas são GeoTIFFs de cobertura do RS baixados na plataforma do MapBiomas (Downloads → Gerar mapa personalizado →
// Estado Rio Grande do Sul → Cobertura 30 m → um ano só), na mesma grade do mapa atual (data/geo/mapbiomas-rs.json,
// gerado por scripts/geo-mapbiomas.mjs). Cada pixel vira um byte com 8 marcas (uso em 2008, em 2020 e hoje) e cada
// imóvel recebe os hectares de cada combinação. Gera data/geo/mapbiomas-historico.tsv.gz: 1ª linha = cabeçalho JSON
// (campos, anos, municípios); depois "id TAB valores" na ordem de CAMPOS_HIST.
//
// É comparação de mapas anuais, não laudo: serve de indício para conferir no CAR, na autorização de supressão e em campo.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { fromFile } from 'geotiff'
import { LUT_MB } from '../server/geo-mapbiomas.js'
import { cadaImovel, contarNaGrade, haPorLinha, gravarTsv, filtrarVizinhanca } from './geo-grade.mjs'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirGeo = path.join(raiz, 'data', 'geo')
const args = process.argv.slice(2)
const arg = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null }
const tif2008 = arg('--2008'), tif2020 = arg('--2020')
if (!tif2008 || !fs.existsSync(tif2008) || (tif2020 && !fs.existsSync(tif2020))) {
  console.error('Uso: node scripts/geo-mapbiomas-historico.mjs --2008 <mapa-2008.tif> [--2020 <mapa-2020.tif>]'); process.exit(1)
}
const t0 = Date.now(), seg = () => `${Math.round((Date.now() - t0) / 1000)} s`

// marcas de cada pixel (classes do Geomap: 1 mata, 2 campo, 3–6 lavouras, 7 pastagem, 8 silvicultura, 9 mosaico)
// O uso de hoje ocupa 2 bits (H_A e H_B): nenhum = não agropecuário, só H_A = mosaico de usos, só H_B = pastagem
// plantada, os dois = lavoura ou silvicultura (abertura de fato).
const MATA08 = 1, NATIVA08 = 2, LAVOURA08 = 4, AGRO08 = 8, H_A = 16, MATA20 = 32, NATIVA20 = 64, H_B = 128
const HOJE_BITS = H_A | H_B
const agroHoje = c => (c & HOJE_BITS) !== 0                        // lavoura, silvicultura, pastagem plantada ou mosaico
const aberturaHoje = c => (c & HOJE_BITS) === HOJE_BITS            // lavoura ou silvicultura
const semMosaicoHoje = c => agroHoje(c) && (c & HOJE_BITS) !== H_A // lavoura, silvicultura ou pastagem plantada
const lut = marcas => { const t = new Uint8Array(256); for (let v = 0; v < 256; v++) t[v] = marcas[LUT_MB[v]] || 0; return t }
const LUT_2008 = lut({ 1: MATA08 | NATIVA08, 2: NATIVA08, 3: LAVOURA08 | AGRO08, 4: LAVOURA08 | AGRO08, 5: LAVOURA08 | AGRO08, 6: LAVOURA08 | AGRO08, 7: AGRO08, 8: AGRO08, 9: AGRO08 })
const LUT_2020 = lut({ 1: MATA20 | NATIVA20, 2: NATIVA20 })
const HOJE = new Uint8Array(13); for (let c = 3; c <= 9; c++) HOJE[c] = c === 7 ? H_B : c === 9 ? H_A : HOJE_BITS

// grade do mapa atual (classes do Geomap em blocos de 512 × 512)
const m = JSON.parse(fs.readFileSync(path.join(dirGeo, 'mapbiomas-rs.json'), 'utf8'))
const G = { W: m.largura, H: m.altura, x0: m.x0, y0: m.y0, dx: m.dx, dy: m.dy }
const R = Buffer.alloc(G.W * G.H)
const fds = m.arquivos.map(a => fs.openSync(path.join(dirGeo, a), 'r'))
for (let i = 0; i < m.blocos.length; i++) {
  const b = m.blocos[i]; if (!b) continue
  const z = Buffer.alloc(b[2]); fs.readSync(fds[b[0]], z, 0, b[2], b[1])
  const t = zlib.inflateRawSync(z), bx = i % m.colunas, by = Math.floor(i / m.colunas)
  for (let r = 0; r < m.bloco && by * m.bloco + r < G.H; r++) {
    const base = (by * m.bloco + r) * G.W + bx * m.bloco, len = Math.min(m.bloco, G.W - bx * m.bloco)
    for (let c = 0; c < len; c++) R[base + c] = HOJE[t[r * m.bloco + c]] || 0
  }
}
console.log(`mapa atual (${m.ano}) lido (${seg()})`)

// soma as marcas de um ano a partir do GeoTIFF do MapBiomas (mesma grade, conferida)
async function marcar(arquivo, ano, tabela) {
  const img = await (await fromFile(arquivo)).getImage()
  const [x0, , , y0] = img.getBoundingBox(), [dx] = img.getResolution()
  if (img.getWidth() !== G.W || img.getHeight() !== G.H || Math.abs(x0 - G.x0) > 1e-9 || Math.abs(y0 - G.y0) > 1e-9 || Math.abs(dx - G.dx) > 1e-12) {
    throw new Error(`${ano}: o GeoTIFF não está na grade do mapa atual (${img.getWidth()} × ${img.getHeight()}, origem ${x0}, ${y0}). Exporte o mesmo recorte (Estado RS, 30 m).`)
  }
  for (let y = 0; y < G.H; y += 512) {
    const y1 = Math.min(G.H, y + 512), [banda] = await img.readRasters({ window: [0, y, G.W, y1], samples: [0] })
    const base = y * G.W
    for (let i = 0; i < banda.length; i++) R[base + i] |= tabela[banda[i]]
    if ((y / 512) % 10 === 0) process.stdout.write(`\r  ${ano}: ${Math.round(y1 / G.H * 100)}%`)
  }
  console.log(`\r${ano} lido (${seg()})          `)
}
await marcar(tif2008, 2008, LUT_2008)
if (tif2020) await marcar(tif2020, 2020, LUT_2020)

// Filtro de vizinhança, um por período: o pixel convertido (nativo no ano de referência e agropecuário hoje) só conta se
// ao menos 4 dos 8 vizinhos também forem convertidos no mesmo período. Tira o ruído dos mapas anuais (faixas de 1 pixel
// na borda entre classes e pixels soltos) e mantém as aberturas de verdade (a borda reta de uma área aberta tem 5
// vizinhos convertidos). Primeiro 2008, que apaga o uso de hoje do pixel descartado (igual à versão só com 2008); depois
// 2020, que apaga só as marcas de 2020: a borda de uma abertura antiga não vira abertura recente.
const MIN_VIZINHOS = 4
const marcados = teste => { const t = new Uint8Array(256); for (let c = 0; c < 256; c++) t[c] = teste(c) ? 1 : 0; return t }
const filtrados08 = filtrarVizinhanca(R, G, marcados(c => (c & NATIVA08) && agroHoje(c)), MIN_VIZINHOS, ~HOJE_BITS & 255)
const filtrados20 = tif2020 ? filtrarVizinhanca(R, G, marcados(c => (c & NATIVA20) && agroHoje(c)), MIN_VIZINHOS, ~(MATA20 | NATIVA20) & 255) : 0
console.log(`filtro de vizinhança: ${(filtrados08 / 1e6).toFixed(1)} milhões de pixels convertidos depois de 2008${tif2020 ? ` e ${(filtrados20 / 1e6).toFixed(1)} milhões depois de 2020` : ''} descartados como ruído (${seg()})`)

// Campos gravados por imóvel/município, em hectares de pixels (o servidor ajusta à área declarada pelo campo "total"):
//   agro2008 / lavoura2008 / nativa2008  uso em 2008 (agro = lavoura, pastagem plantada, silvicultura ou mosaico)
//   mataConv2008     mata nativa em 2008 que hoje tem uso agropecuário (qualquer um)
//   mataConv2020     mata nativa em 2020 que hoje é lavoura, silvicultura ou pastagem plantada. Fica de fora o mosaico de
//                    usos: em 5 anos, mata → mosaico é quase sempre a borda do fragmento oscilando entre os mapas anuais
//                    (no RS foi 62% da mata "convertida" depois de 2020)
//   nativaConv*      vegetação nativa (mata ou campo) no ano de referência que hoje é lavoura ou silvicultura
//   nativaPastagem2008  nativa em 2008 que hoje aparece como pastagem plantada ou mosaico: no Pampa muitas vezes é o
//                    mesmo campo pastejado classificado de outro jeito, por isso fica só como informação
const CAMPOS_HIST = ['agro2008', 'lavoura2008', 'nativa2008', 'mataConv2008', 'nativaConv2008', 'mataConv2020', 'nativaConv2020', 'nativaPastagem2008', 'total']
const regra = [
  c => c & AGRO08, c => c & LAVOURA08, c => c & NATIVA08,
  c => (c & MATA08) && agroHoje(c), c => (c & NATIVA08) && aberturaHoje(c),
  c => (c & MATA20) && semMosaicoHoje(c), c => (c & NATIVA20) && aberturaHoje(c),
  c => (c & NATIVA08) && agroHoje(c) && !aberturaHoje(c), () => true
]
const resumir = soma => {
  const v = new Float64Array(CAMPOS_HIST.length)
  for (let c = 0; c < 256; c++) if (soma[c] > 0) for (let k = 0; k < regra.length; k++) if (regra[k](c)) v[k] += soma[c]
  return v
}
const haLinha = haPorLinha(G), peso = r => haLinha[r]
const sem2020 = k => (k === 5 || k === 6) && !tif2020   // sem o mapa de 2020 esses campos ficam vazios
const fmt = v => [...v].map((x, k) => (sem2020(k) ? '' : String(Math.round(x * 10) / 10))).join(',')
const linhas = []
const n = cadaImovel(dirGeo, (props, g) => { const v = resumir(contarNaGrade(R, G, JSON.parse(g), 256, peso)); if (v[8] > 0) linhas.push(`${props.id}\t${fmt(v)}`) })
console.log(`imóveis: ${n} lidos, ${linhas.length} com histórico (${seg()})`)
const malha = JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'malhas', 'RS.json'), 'utf8'))
const municipios = {}
for (const f of malha.features) municipios[f.properties.code] = [...resumir(contarNaGrade(R, G, f.geometry, 256, peso))].map((x, k) => (sem2020(k) ? null : Math.round(x)))
const anos = { base: 2008, corte: tif2020 ? 2020 : null, atual: m.ano }
const fonte = `MapBiomas, Coleção ${m.colecao}, cobertura e uso da terra ${[2008, tif2020 && 2020, m.ano].filter(Boolean).join(', ')} (30 m), comparação dos mapas anuais`
const tam = gravarTsv(path.join(dirGeo, 'mapbiomas-historico.tsv.gz'), { fonte, anos, colecao: m.colecao, campos: CAMPOS_HIST, filtro: `pixel convertido com ao menos ${MIN_VIZINHOS} dos 8 vizinhos convertidos no mesmo período`, mata2020: 'lavoura, silvicultura ou pastagem plantada hoje (sem mosaico de usos)', municipios, geradoEm: new Date().toISOString() }, linhas)
console.log(`gravado data/geo/mapbiomas-historico.tsv.gz (${(tam / 1048576).toFixed(1)} MB, ${seg()})`)
