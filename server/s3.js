// VAL Geomap — cliente mínimo de armazenamento S3 (bucket do Railway), sem dependências: assinatura AWS Signature
// Version 4 para GET, PUT, HEAD e listagem. Usado pela carga por estado (server/geo-estados.js) para baixar a base de
// cada estado e pelo construtor (scripts/geo-estados-bucket.mjs) para enviar.
//
// Variáveis (as do Railway quando o bucket é ligado ao serviço): GEO_BUCKET_ENDPOINT (ex.: https://t3.storageapi.dev),
// GEO_BUCKET_NOME, GEO_BUCKET_REGIAO (auto), GEO_BUCKET_CHAVE, GEO_BUCKET_SEGREDO. URL no estilo virtual-host
// (https://<bucket>.<endpoint>/<chave>), como o Railway usa; GEO_BUCKET_URL=caminho troca para https://<endpoint>/<bucket>/<chave>.
import { createHash, createHmac } from 'node:crypto'

const sha256 = d => createHash('sha256').update(d).digest('hex')
const hmac = (k, d) => createHmac('sha256', k).update(d).digest()
// codificação de caminho do S3: tudo fora de A-Z a-z 0-9 - _ . ~ vira %XX; a barra fica
const codifica = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

// Assina um pedido: devolve os cabeçalhos com Authorization, x-amz-date e x-amz-content-sha256
export function assinar({ metodo, host, caminho, consulta = {}, cabecalhos = {}, corpoHash = 'UNSIGNED-PAYLOAD', regiao, chave, segredo, agora = new Date(), servico = 's3' }) {
  const amzData = agora.toISOString().replace(/[-:]|\.\d{3}/g, ''), dia = amzData.slice(0, 8)
  const cab = { ...Object.fromEntries(Object.entries(cabecalhos).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host, 'x-amz-content-sha256': corpoHash, 'x-amz-date': amzData }
  const nomes = Object.keys(cab).sort()
  const qs = Object.keys(consulta).sort().map(k => `${codifica(k)}=${codifica(String(consulta[k]))}`).join('&')
  const canonico = [metodo, caminho.split('/').map(codifica).join('/'), qs, nomes.map(n => `${n}:${cab[n]}\n`).join(''), nomes.join(';'), corpoHash].join('\n')
  const escopo = `${dia}/${regiao}/${servico}/aws4_request`
  const texto = ['AWS4-HMAC-SHA256', amzData, escopo, sha256(canonico)].join('\n')
  const kAss = hmac(hmac(hmac(hmac(`AWS4${segredo}`, dia), regiao), servico), 'aws4_request')
  const assinatura = createHmac('sha256', kAss).update(texto).digest('hex')
  return { ...cab, authorization: `AWS4-HMAC-SHA256 Credential=${chave}/${escopo}, SignedHeaders=${nomes.join(';')}, Signature=${assinatura}` }
}

export function configBucket(env = process.env) {
  const endpoint = env.GEO_BUCKET_ENDPOINT, nome = env.GEO_BUCKET_NOME, chave = env.GEO_BUCKET_CHAVE, segredo = env.GEO_BUCKET_SEGREDO
  if (!endpoint || !nome || !chave || !segredo) return null
  return { endpoint: endpoint.replace(/\/+$/, ''), nome, regiao: env.GEO_BUCKET_REGIAO || 'auto', chave, segredo, estiloCaminho: env.GEO_BUCKET_URL === 'caminho' }
}

export function criarBucket(cfg, { fetchImpl = fetch } = {}) {
  const base = new URL(cfg.endpoint)
  const alvo = chaveObj => {
    const k = String(chaveObj || '').replace(/^\/+/, '')
    return cfg.estiloCaminho ? { host: base.host, caminho: `/${cfg.nome}/${k}` } : { host: `${cfg.nome}.${base.host}`, caminho: `/${k}` }
  }
  async function pedido(metodo, chaveObj, { consulta = {}, corpo = null, cabecalhos = {}, tempo = 600000 } = {}) {
    const { host, caminho } = alvo(chaveObj)
    const corpoHash = corpo ? sha256(corpo) : 'UNSIGNED-PAYLOAD'
    const cab = assinar({ metodo, host, caminho, consulta, cabecalhos, corpoHash, regiao: cfg.regiao, chave: cfg.chave, segredo: cfg.segredo })
    const qs = new URLSearchParams(consulta).toString()
    const url = `${base.protocol}//${host}${caminho.split('/').map(codifica).join('/')}${qs ? `?${qs}` : ''}`
    const { host: _, ...semHost } = cab
    return fetchImpl(url, { method: metodo, headers: semHost, body: corpo || undefined, signal: AbortSignal.timeout(tempo) })
  }
  const erro = async (r, o) => new Error(`bucket: ${o} respondeu ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
  return {
    async ler(chaveObj) { const r = await pedido('GET', chaveObj); if (r.status === 404) return null; if (!r.ok) throw await erro(r, `GET ${chaveObj}`); return Buffer.from(await r.arrayBuffer()) },
    async lerJson(chaveObj) { const b = await this.ler(chaveObj); return b ? JSON.parse(b.toString('utf8')) : null },
    async gravar(chaveObj, corpo, tipo = 'application/octet-stream') { const r = await pedido('PUT', chaveObj, { corpo, cabecalhos: { 'content-type': tipo } }); if (!r.ok) throw await erro(r, `PUT ${chaveObj}`); return true },
    async existe(chaveObj) { const r = await pedido('HEAD', chaveObj); return r.ok },
    async apagar(chaveObj) { const r = await pedido('DELETE', chaveObj); if (!r.ok && r.status !== 404) throw await erro(r, `DELETE ${chaveObj}`); return true },
    // baixa direto para um arquivo, sem guardar o objeto inteiro na memória
    async baixarPara(chaveObj, arquivo) {
      const r = await pedido('GET', chaveObj); if (!r.ok) throw await erro(r, `GET ${chaveObj}`)
      const { createWriteStream } = await import('node:fs'), { Readable } = await import('node:stream'), { pipeline } = await import('node:stream/promises')
      await pipeline(Readable.fromWeb(r.body), createWriteStream(`${arquivo}.tmp`))
      const { renameSync } = await import('node:fs'); renameSync(`${arquivo}.tmp`, arquivo)
      return true
    },
    async listar(prefixo) {
      const out = []; let token = ''
      for (let i = 0; i < 100; i++) {
        const r = await pedido('GET', '', { consulta: { 'list-type': '2', prefix: prefixo, ...(token ? { 'continuation-token': token } : {}) } })
        if (!r.ok) throw await erro(r, `LIST ${prefixo}`)
        const x = await r.text()
        for (const m of x.matchAll(/<Contents>[\s\S]*?<Key>([^<]+)<\/Key>[\s\S]*?<Size>(\d+)<\/Size>[\s\S]*?<\/Contents>/g)) out.push({ chave: m[1], bytes: Number(m[2]) })
        token = x.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] || ''
        if (!token) break
      }
      return out
    }
  }
}
