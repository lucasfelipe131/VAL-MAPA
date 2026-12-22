// VAL Geomap — dados municipais do Brasil inteiro (5.570 municípios), embarcados com a base.
// A base de imóveis (CAR/SIGEF) continua por estado; estes arquivos são o "conhecimento municipal" nacional:
// potencial de grãos do IBGE, culturas e limites dos municípios de todas as UFs.
//
//   node scripts/geo-brasil.mjs --pam      Produção Agrícola Municipal do IBGE, 2021–2025, todos os municípios
//                                          (tabela 5457: lavouras; tabela 839: milho 1ª e 2ª safra), pela API de
//                                          agregados (servicodados.ibge.gov.br). ~2 min. Rodar de novo quando o IBGE
//                                          publicar um ano novo da PAM (setembro/outubro).
//   node scripts/geo-brasil.mjs --malhas   limite dos municípios de cada UF (IBGE, malhas v3, qualidade intermediária)
//                                          em data/malhas/<UF>.json, no mesmo formato do RS.json. Não refaz o que já existe.
import fs from 'node:fs'
import zlib from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mergeMesh } from '../server/malhas.js'
import { UFS, CULTURAS_PAM } from '../server/geo-brasil.js'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const IBGE = 'https://servicodados.ibge.gov.br/api'
const args = process.argv.slice(2)
const espera = ms => new Promise(r => setTimeout(r, ms))
async function buscar(url, tentativas = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'VAL-Geomap/1.0 (dados municipais)', Accept: 'application/json' }, signal: AbortSignal.timeout(120_000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return await r.json()
    } catch (e) {
      if (i >= tentativas) throw new Error(`${url}: ${e.message}`)
      await espera(3000 * i)
    }
  }
}
const gravar = (f, conteudo) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, conteudo); fs.renameSync(`${f}.tmp`, f) }

if (args.includes('--pam')) {
  // anos: os 5 mais recentes que a tabela 5457 já publicou
  const meta = await buscar(`${IBGE}/v3/agregados/5457/metadados`)
  const fim = Number(meta.periodicidade.fim), anos = [fim - 4, fim - 3, fim - 2, fim - 1, fim]
  const porCodigo = Object.fromEntries(CULTURAS_PAM.map(c => [c.codigo, c]))
  const m = {}
  const juntar = (res, chaveDe) => {
    for (const v of res) {
      const campo = v.id === '214' ? 1 : 0   // 0 = área plantada (ha), 1 = produção (t)
      for (const r of v.resultados) {
        const cat = Number(Object.keys(r.classificacoes[0].categoria)[0]), chave = chaveDe(cat)
        if (!chave) continue
        for (const s of r.series) {
          const x = (m[s.localidade.id] ||= { n: s.localidade.nome.replace(/ - [A-Z]{2}$/, ''), c: {} })
          for (const [ano, val] of Object.entries(s.serie)) {
            const num = /^-?\d+(\.\d+)?$/.test(String(val)) ? Number(val) : null   // "-", "...", "X" = sem dado
            if (num == null) continue
            const linha = (x.c[chave] ||= anos.map(() => [null, null]))
            linha[anos.indexOf(Number(ano))][campo] = num
          }
        }
      }
    }
  }
  const lista5457 = CULTURAS_PAM.filter(c => c.tabela === 5457).map(c => c.codigo).join(',')
  for (const uf of UFS) {
    const t0 = Date.now()
    for (const v of ['8331', '214']) juntar(await buscar(`${IBGE}/v3/agregados/5457/periodos/${anos.join('|')}/variaveis/${v}?localidades=N6[N3[${uf.codigo}]]&classificacao=782[${lista5457}]`), c => porCodigo[c]?.chave)
    for (const v of ['109', '214']) juntar(await buscar(`${IBGE}/v3/agregados/839/periodos/${anos.join('|')}/variaveis/${v}?localidades=N6[N3[${uf.codigo}]]&classificacao=81[114253,114254]`), c => porCodigo[c]?.chave)
    console.log(`${uf.sigla}: ${Object.keys(m).length} municípios até aqui (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
  }
  const saida = path.join(raiz, 'data', 'geo', 'brasil', 'pam-municipios.json.gz')
  const dados = { fonte: 'IBGE, Produção Agrícola Municipal (tabelas 5457 e 839), API de agregados', data: new Date().toISOString().slice(0, 10), referencia: `${anos[0]}–${anos[4]}`, anos, campos: ['areaPlantadaHa', 'producaoT'], culturas: CULTURAS_PAM.map(c => c.chave), municipios: m }
  gravar(saida, zlib.gzipSync(JSON.stringify(dados), { level: 9 }))
  console.log(`PAM: ${Object.keys(m).length} municípios, ${anos[0]}–${anos[4]} → ${path.relative(raiz, saida)} (${(fs.statSync(saida).size / 1e6).toFixed(1)} MB)`)
}

if (args.includes('--malhas')) {
  const dir = path.join(raiz, 'data', 'malhas')
  const arred = g => JSON.parse(JSON.stringify(g, (k, v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v)))   // ~11 m, como o RS.json
  for (const uf of UFS) {
    const f = path.join(dir, `${uf.sigla}.json`)
    if (fs.existsSync(f)) { console.log(`${uf.sigla}: já existe`); continue }
    const [malha, nomes] = await Promise.all([
      buscar(`${IBGE}/v3/malhas/estados/${uf.codigo}?intrarregiao=municipio&qualidade=intermediaria&formato=application/vnd.geo%2Bjson`),
      buscar(`${IBGE}/v1/localidades/estados/${uf.codigo}/municipios`)
    ])
    const d = mergeMesh(uf.sigla, { features: malha.features.map(x => ({ ...x, geometry: arred(x.geometry) })) }, nomes)
    d.source = 'IBGE (API de malhas v3, qualidade intermediária) + nomes da API de localidades v1'
    gravar(f, JSON.stringify(d))
    console.log(`${uf.sigla}: ${d.features.length} municípios (${(fs.statSync(f).size / 1e6).toFixed(2)} MB)`)
  }
}

if (!args.some(a => ['--pam', '--malhas'].includes(a))) console.log('Use --pam e/ou --malhas (veja o cabeçalho do arquivo).')
