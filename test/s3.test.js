import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assinar, configBucket, criarBucket } from '../server/s3.js'

test('assinatura SigV4 confere com o exemplo "GET Object" da documentação da AWS', () => {
  const cab = assinar({
    metodo: 'GET', host: 'examplebucket.s3.amazonaws.com', caminho: '/test.txt', cabecalhos: { Range: 'bytes=0-9' },
    corpoHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', regiao: 'us-east-1',
    chave: 'AKIAIOSFODNN7EXAMPLE', segredo: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', agora: new Date('2013-05-24T00:00:00Z')
  })
  assert.equal(cab['x-amz-date'], '20130524T000000Z')
  assert.match(cab.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/)
  assert.match(cab.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/)
})

test('configBucket exige endpoint, nome, chave e segredo; região padrão auto', () => {
  assert.equal(configBucket({ GEO_BUCKET_ENDPOINT: 'https://t3.storageapi.dev' }), null)
  const c = configBucket({ GEO_BUCKET_ENDPOINT: 'https://t3.storageapi.dev/', GEO_BUCKET_NOME: 'b-1', GEO_BUCKET_CHAVE: 'k', GEO_BUCKET_SEGREDO: 's' })
  assert.deepEqual(c, { endpoint: 'https://t3.storageapi.dev', nome: 'b-1', regiao: 'auto', chave: 'k', segredo: 's', estiloCaminho: false })
})

test('criarBucket: URL virtual-host, 404 vira null, listagem com continuação', async () => {
  const pedidos = []
  const fetchImpl = async (url, op) => {
    pedidos.push({ url, metodo: op.method, auth: op.headers.authorization })
    const u = new URL(url)
    if (u.pathname === '/estados/indice.json') return new Response('{"v":1}', { status: 200 })
    if (u.searchParams.get('list-type') === '2') {
      const seg = u.searchParams.get('continuation-token')
      const corpo = seg
        ? '<ListBucketResult><Contents><Key>estados/PR/b.gz</Key><Size>20</Size></Contents></ListBucketResult>'
        : '<ListBucketResult><Contents><Key>estados/PR/a.gz</Key><Size>10</Size></Contents><NextContinuationToken>t1</NextContinuationToken></ListBucketResult>'
      return new Response(corpo, { status: 200 })
    }
    return new Response('nao', { status: 404 })
  }
  const b = criarBucket({ endpoint: 'https://t3.storageapi.dev', nome: 'geo-x', regiao: 'auto', chave: 'k', segredo: 's' }, { fetchImpl })
  assert.deepEqual(await b.lerJson('estados/indice.json'), { v: 1 })
  assert.equal(await b.ler('estados/falta.json'), null)
  assert.deepEqual(await b.listar('estados/PR/'), [{ chave: 'estados/PR/a.gz', bytes: 10 }, { chave: 'estados/PR/b.gz', bytes: 20 }])
  assert.ok(pedidos.every(p => new URL(p.url).host === 'geo-x.t3.storageapi.dev'))
  assert.ok(pedidos.every(p => /^AWS4-HMAC-SHA256 Credential=k\/\d{8}\/auto\/s3\/aws4_request/.test(p.auth)))
  await assert.rejects(b.gravar('x', Buffer.from('a')), /PUT x respondeu 404/)
})
