// VAL Geomap — baixa de novo o CAR (GeoServer do SICAR) e o SIGEF (Geoportal do INCRA) do RS, lote a lote, para refazer
// a base de imóveis (data/geo/imoveis-<lote>.ndjson.gz) com os dados do dia.
//
//   node scripts/geo-imoveis-baixar.mjs <pasta> [lote ...]
//
// Os lotes (municípios, região e mercado) vêm do cabeçalho dos arquivos atuais: grava <pasta>/lote-<lote>.json e as
// páginas em <pasta>/paginas/<lote>/{car,sigef}/p-NNNN.json (1.000 registros cada, ~7 s; retoma o que faltar).
// Depois, para cada lote (ver o README, "Atualização dos dados"):
//   node ferramentas/recortar-imoveis.js --municipios lista.json --consolidada RS_AREA_CONSOLIDADA.csv --saida <lote>.js <pasta>/paginas/<lote>/car <pasta>/paginas/<lote>/sigef
//   node scripts/geo-build.mjs --imoveis <lote>.js --mercado mercado.json --regiao "<região>" --saida <saida>
//   node scripts/geo-camadas.mjs --base <saida> --cache <cache do lote> --saida camadas.json.gz
//   node scripts/geo-build.mjs ... --camadas camadas.json.gz --saida data/geo/imoveis-<lote>.ndjson.gz
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dirGeo = path.join(raiz, 'data', 'geo')
const [pasta, ...pedidos] = process.argv.slice(2)
if (!pasta) { console.error('Uso: node scripts/geo-imoveis-baixar.mjs <pasta> [lote ...]'); process.exit(1) }
fs.mkdirSync(pasta, { recursive: true })
const PAG = 1000, PARALELO = 3
const FONTES = {
  car: { base: 'https://geoserver.car.gov.br/geoserver/sicar/wfs', camada: 'sicar:sicar_imoveis_rs', campo: 'cod_municipio_ibge', ordem: 'cod_imovel' },
  sigef: { base: 'https://geoportal.incra.gov.br/geoserver/ows', camada: 'geonode:sigef_geo', campo: 'municipio_id', ordem: 'parcela_codigo' }
}

// lotes: municípios, região e mercado do cabeçalho de cada arquivo atual
const lotes = []
for (const f of fs.readdirSync(dirGeo).filter(f => /^imoveis-.*\.ndjson\.gz$/.test(f)).sort()) {
  const lote = f.replace(/^imoveis-|\.ndjson\.gz$/g, '')
  if (pedidos.length && !pedidos.includes(lote)) continue
  const txt = zlib.gunzipSync(fs.readFileSync(path.join(dirGeo, f))).toString('utf8', 0, 4_000_000)
  const cab = JSON.parse(txt.slice(0, txt.indexOf('\n')))
  fs.writeFileSync(path.join(pasta, `lote-${lote}.json`), JSON.stringify({ lote, regiao: cab.regiao, municipios: cab.municipios, mercado: cab.mercado }))
  lotes.push({ lote, cods: Object.keys(cab.municipios) })
}

const url = (f, cods, extra) => `${f.base}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${f.camada}&srsName=EPSG:4326&CQL_FILTER=${encodeURIComponent(`${f.campo} IN (${cods.join(',')})`)}${extra}`
async function pedir(u, tentativas = 8) {
  for (let t = 1; t <= tentativas; t++) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(300000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return await r.text()
    } catch (e) { console.log(`    tentativa ${t}: ${e.message}`); await new Promise(s => setTimeout(s, 5000 * t)) }
  }
  throw new Error(`falhou ${u}`)
}
for (const { lote, cods } of lotes) {
  for (const [nome, f] of Object.entries(FONTES)) {
    const dir = path.join(pasta, 'paginas', lote, nome); fs.mkdirSync(dir, { recursive: true })
    const total = Number((await pedir(url(f, cods, '&resultType=hits'))).match(/numberMatched="(\d+)"/)?.[1] || 0)
    const n = Math.ceil(total / PAG), feitas = new Set(fs.readdirSync(dir)), faltam = []
    for (let k = 0; k < n; k++) if (!feitas.has(`p-${String(k).padStart(4, '0')}.json`)) faltam.push(k)
    console.log(`${lote} ${nome}: ${total} registros, ${n} páginas, faltam ${faltam.length}`)
    const t0 = Date.now(); let ok = 0
    const trabalhador = async () => {
      while (faltam.length) {
        const k = faltam.shift()
        const txt = await pedir(url(f, cods, `&outputFormat=application/json&count=${PAG}&startIndex=${k * PAG}&sortBy=${f.ordem}`))
        if (!Array.isArray(JSON.parse(txt).features)) throw new Error('página sem features')
        const arq = path.join(dir, `p-${String(k).padStart(4, '0')}.json`)
        fs.writeFileSync(`${arq}.tmp`, txt); fs.renameSync(`${arq}.tmp`, arq)
        if (++ok % 20 === 0) console.log(`  ${lote} ${nome}: ${ok} páginas (${Math.round((Date.now() - t0) / 1000)} s)`)
      }
    }
    await Promise.all(Array.from({ length: PARALELO }, trabalhador))
  }
}
console.log('fim')
