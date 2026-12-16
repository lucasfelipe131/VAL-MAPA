import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { perimetro, textoConfrontante, memorialSimples, memorialTecnico, memorial, corpoMemorialSimples, ESTILO_MEMORIAL } from '../server/geo-exportar.js'
import { areaHaGeom, confrontantesDaPeca } from '../server/geo-divisao.js'
import { resumoAgricola } from '../server/geo-mapbiomas.js'
import { memoriaisCarHtml, memoriaisCarZip, memoriaisCarTxt, CORES_MATRICULAS } from '../server/geo-memorial-car.js'

const ret = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] })
const S = -28.31, N = -28.30
const CAR = ret(-54.27, S, -54.26, N)
const P1 = ret(-54.27, S, -54.265, N)          // SIGEF, matrícula 1235
const P2 = ret(-54.265, S, -54.2625, N)        // proposta, matrículas 1234 e 1236
const P3_NO_CAR = ret(-54.2625, S, -54.2615, N) // desenhada, sem número
const P3_MAT = ret(-54.2625, S, -54.261, N)    // a matrícula inteira passa 0,05° do que cabe no CAR
const LIVRE = ret(-54.2615, S, -54.26, N)
const ha = g => Math.round(areaHaGeom(g) * 10000) / 10000

function montar() {
  const base = { cns: '012345', cartorio: 'Registro de Imóveis de Santo Ângelo', nome: '' }
  const pecas = [
    { ...base, id: 'sig-1', matriculas: ['1235'], nome: 'Fazenda Boa Vista', origem: 'sigef', conferir: false, motivos: [], areaCertidaoHa: 54, areaAlvoHa: 54, geomMatricula: P1, geomNoCar: P1, areaMatriculaHa: ha(P1), areaNoCarHa: ha(P1), foraDoCarHa: 0, proprietarios: [{ nome: 'Maria da Silva', fracao: '1/2', cpf: '123.456.789-09' }, 'João da Silva'] },
    { ...base, id: 'sem-num', matriculas: [], origem: 'desenhada', conferir: true, motivos: ['O desenho foi feito à mão na tela.', 'A área da certidão não bate com o desenho.'], areaCertidaoHa: 0, areaAlvoHa: 0, geomMatricula: P3_MAT, geomNoCar: P3_NO_CAR, areaMatriculaHa: ha(P3_MAT), areaNoCarHa: ha(P3_NO_CAR), foraDoCarHa: Math.round((ha(P3_MAT) - ha(P3_NO_CAR)) * 100) / 100 },
    { ...base, id: 'prop-1', matriculas: ['1234', '1236'], origem: 'proposta', conferir: true, motivos: ['A divisa entre as matrículas é uma proposta do VAL.'], areaCertidaoHa: 27, areaAlvoHa: 27, geomMatricula: P2, geomNoCar: P2, areaMatriculaHa: ha(P2), areaNoCarHa: ha(P2), foraDoCarHa: 0 }
  ]
  const divisao = { car: { id: 7, car: 'RS-4317608-AAAA', nome: 'Fazenda Três Marias', municipio: 'Santo Ângelo', areaHa: ha(CAR) }, pecas, fragmentos: [], livre: { geom: LIVRE, areaHa: ha(LIVRE) }, avisos: [], erros: ['erro técnico que não deve sair'], ordem: null }
  const itens = pecas.map((peca, i) => {
    const per = perimetro(peca.geomMatricula, { tolerancia: 0 })
    const conf = confrontantesDaPeca(per, peca, pecas)
    const talhoes = i === 0 ? [{ n: 1, areaHa: 12.5, lavouraHa: 10, centro: [-54.268, -28.305], geom: { type: 'MultiPolygon', coordinates: [ret(-54.269, -28.307, -54.267, -28.303).coordinates] } }] : []
    const agric = { ...resumoAgricola([{ id: 'soja', areaHa: 10 }, { id: 'pastagem', areaHa: 3 }, { id: 'mata', areaHa: 20 }]), geom: talhoes[0]?.geom || null }
    const im = { titulo: peca.nome || 'Sem nome', nome: peca.nome, fonte: peca.origem === 'sigef' ? 'SIGEF' : 'CAR', municipio: 'Santo Ângelo', car: 'RS-4317608-AAAA', areaHa: peca.areaMatriculaHa, cns: peca.cns, proprietarios: peca.proprietarios }
    return { peca, im, per, conf, opts: { confrontantes: conf, geradoEm: new Date('2026-12-15T12:00:00Z') }, uso: null, talhoes, agric }
  })
  return { divisao, itens }
}
const secoes = html => html.split('<section class="mat"').slice(1).map(s => s.split('</section>')[0])
const lerZip = buf => {   // nomes e conteúdo descomprimido (lê o diretório central)
  const out = {}
  let fim = buf.length - 22; while (buf.readUInt32LE(fim) !== 0x06054b50) fim--
  const n = buf.readUInt16LE(fim + 10); let p = buf.readUInt32LE(fim + 16)
  for (let i = 0; i < n; i++) {
    const comp = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42), nome = buf.toString('utf8', p + 46, p + 46 + nl)
    const lo = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28)
    out[nome] = zlib.inflateRawSync(buf.subarray(lo, lo + comp)); p += 46 + nl + el + cl
  }
  return out
}

test('textoConfrontante imprime outra matrícula do mesmo CAR (simples e técnico)', () => {
  const x = { f: 'MAT', id: 'MAT:a', mats: ['1235'], cns: '1', mesmoCar: true }
  assert.equal(textoConfrontante(x), 'matrícula 1.235, do mesmo CAR')
  assert.equal(textoConfrontante(x, 'tecnico'), 'a matrícula nº 1.235, do mesmo imóvel no CAR')
  assert.equal(textoConfrontante({ ...x, mats: ['1234', '1236'] }), 'matrículas 1.234 e 1.236, do mesmo CAR')
  assert.match(textoConfrontante({ ...x, mats: [] }), /sem matrícula/)
})

test('memorial usa origemTexto, proprietarios e a área da matrícula quando vêm no im; sem eles, nada muda', () => {
  const per = perimetro(P1, { tolerancia: 0 })
  const im = { titulo: 'X', nome: 'X', fonte: 'CAR', municipio: 'Santo Ângelo', matricula: '1235' }
  const antes = memorialSimples(im, per), antesTec = memorialTecnico(im, per)
  assert.match(antes.registros.find(r => r[0] === 'Proprietário(s)')[1], /^_+$/)
  assert.match(antes.imovel, new RegExp(`Área de ${per.areaHa.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ha`))
  const novo = { ...im, areaHa: 40.5, origemTexto: 'O contorno é a proposta do VAL.', proprietarios: ['Ana', { nome: 'Beto', fracao: '1/2' }] }
  const s = memorialSimples(novo, per)
  assert.match(s.imovel, /Área de 40,5 ha/); assert.equal(s.glebas[0].areaHa, 40.5)
  assert.equal(s.registros.find(r => r[0] === 'Proprietário(s)')[1], 'Ana; Beto (1/2)')
  assert.equal(s.observacoes[0], 'O contorno é a proposta do VAL.')
  const t = memorialTecnico(novo, per)
  assert.match(t, /Proprietário\(s\): Ana; Beto \(1\/2\)/); assert.match(t, /Área: 40,5000 ha/); assert.match(t, /O contorno é a proposta do VAL\. Descrito automaticamente/)
  assert.match(t, /ART\/TRT/); assert.match(memorial(novo, per), /ART ou TRT/)
  assert.match(antesTec, /Proprietário\(s\): _+/)
})

test('corpoMemorialSimples aceita croqui e bloco extra', () => {
  const per = perimetro(P1, { tolerancia: 0 }), s = memorialSimples({ titulo: 'X', nome: 'X', fonte: 'CAR', municipio: 'Santo Ângelo' }, per)
  const corpo = corpoMemorialSimples(s, per, { croquiHtml: '<figure id="meu-croqui"></figure>', extraHtml: '<h2>Extra</h2>' })
  assert.match(corpo, /meu-croqui/); assert.match(corpo, /<h2>Extra<\/h2>/); assert.match(ESTILO_MEMORIAL, /body\{/)
})

test('memoriaisCarHtml: capa com quadro que fecha com o CAR e um memorial por matrícula em página nova', () => {
  const { divisao, itens } = montar()
  const html = memoriaisCarHtml({ divisao, itens, estilo: 'simples', geradoEm: new Date('2026-12-15T12:00:00Z') })
  assert.match(html, /^<!doctype html>/); assert.match(html, /@media print/); assert.match(html, /\.mat\{[^}]*break-before:page/)
  // capa
  const capa = html.split('<section class="mat"')[0]
  assert.match(capa, /class="capa"/); assert.match(capa, /Fazenda Três Marias/); assert.match(capa, /RS-4317608-AAAA/)
  assert.match(capa, /M 1\.235/); assert.match(capa, /M 1\.234 e 1\.236/); assert.match(capa, /Sem número 2/)
  assert.match(capa, /Parte sem matrícula/); assert.match(capa, /Registro de Imóveis de Santo Ângelo/)
  const linhas = capa.match(/<tr class="(?:peca|livre|total)"/g) || []
  assert.equal(linhas.length, 3 + 1 + 1, 'uma linha por peça, a parte sem matrícula e o total')
  const total = capa.match(/<tr class="total">(.*?)<\/tr>/s)[1], areaCar = divisao.car.areaHa.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  assert.ok(total.includes(areaCar), `total ${areaCar} em ${total}`)
  const soma = divisao.pecas.reduce((s, p) => s + p.areaNoCarHa, 0) + divisao.livre.areaHa
  assert.ok(Math.abs(soma - divisao.car.areaHa) < 0.05, 'a fixture fecha')
  assert.match(capa, /([\d.,]+) ha fora deste CAR/)
  assert.doesNotMatch(capa, /erro técnico/)
  // um <section class="mat"> por peça; croqui de satélite na capa e em cada uma
  const sec = secoes(html)
  assert.equal(sec.length, 3)
  assert.equal((html.match(/<figure class="croqui"/g) || []).length, 4)
  assert.ok((html.match(/World_Imagery\/MapServer\/tile\//g) || []).length >= 4)
  assert.match(html, /Imagem: Esri, Maxar, Earthstar Geographics/)
  // "a conferir" só onde pede; aviso de ART em todas
  assert.doesNotMatch(sec[0], /\ba conferir/i); assert.match(sec[1], /\ba conferir/i); assert.match(sec[2], /\ba conferir/i)
  assert.match(sec[1], /O desenho foi feito à mão na tela\./); assert.match(sec[2], /A divisa entre as matrículas é uma proposta do VAL\./)
  // origem da proposta com o mesmo texto da tela ("Proposta da VAL")
  assert.match(capa, /Proposta da VAL/); assert.doesNotMatch(html, /Proposta do VAL|uma proposta do VAL:/)
  for (const s of sec) assert.match(s, /ART ou TRT/)
  assert.doesNotMatch(html, /erro técnico/)
  // talhões e área agricultável da matrícula 1
  assert.match(sec[0], /T1/); assert.match(sec[0], /Talhões agricultáveis/); assert.match(sec[0], /Agricultável/)
  assert.doesNotMatch(sec[2], />T1</)
  // a matrícula 1 vê a vizinha do mesmo CAR; títulos com a primeira matrícula e as outras
  assert.match(sec[2], /matrícula 1\.235, do mesmo CAR/)
  assert.match(sec[2], /M 1\.234 e 1\.236/); assert.match(sec[1], /Sem número 2/)
  // a área impressa é a da matrícula (a peça sem número passa do CAR)
  const m = divisao.pecas[1].areaMatriculaHa.toLocaleString('pt-BR', { maximumFractionDigits: 1 })
  assert.ok(sec[1].includes(`${m} ha`), `área da matrícula ${m} em ${sec[1].slice(0, 400)}`)
  // proprietários: nomes sem CPF; em branco quando não há
  assert.match(sec[0], /Maria da Silva \(1\/2\); João da Silva/); assert.doesNotMatch(html, /123\.456\.789/)
  assert.match(sec[2], /Proprietário\(s\)<\/dt><dd>_+/)
})

test('memoriaisCarHtml no estilo técnico: "do mesmo imóvel no CAR" e o mesmo número de memoriais', () => {
  const { divisao, itens } = montar()
  const html = memoriaisCarHtml({ divisao, itens, estilo: 'tecnico', geradoEm: new Date('2026-12-15T12:00:00Z') })
  const sec = secoes(html)
  assert.equal(sec.length, 3)
  assert.match(sec[2], /a matrícula nº 1\.235, do mesmo imóvel no CAR/)
  assert.match(sec[0], /T1/); for (const s of sec) { assert.match(s, /ART\/TRT/); assert.match(s, /<figure class="croqui"/) }
  assert.doesNotMatch(sec[0], /\ba conferir/i)
})

test('memoriaisCarHtml sem peças: só a capa, sem quebrar', () => {
  const { divisao } = montar()
  const html = memoriaisCarHtml({ divisao: { ...divisao, pecas: [] }, itens: [] })
  assert.match(html, /class="capa"/); assert.equal(secoes(html).length, 0); assert.match(html, /Parte sem matrícula/)
})

test('CORES_MATRICULAS: paleta fixa e sem repetição', () => {
  assert.ok(CORES_MATRICULAS.length >= 8); assert.equal(new Set(CORES_MATRICULAS).size, CORES_MATRICULAS.length)
  assert.ok(CORES_MATRICULAS.every(c => /^#[0-9a-f]{6}$/i.test(c)))
})

test('memoriaisCarZip: KMZ do CAR, um TXT por peça (nomes sem colisão), Shapefile com duas camadas e GeoJSON', () => {
  const { divisao, itens } = montar()
  const arqs = lerZip(memoriaisCarZip({ divisao, itens }))
  assert.deepEqual(Object.keys(arqs).sort(), ['car-RS-4317608-AAAA.kmz', 'matricula-1234-1236.txt', 'matricula-1235.txt', 'matricula-sem-numero-2.txt', 'matriculas.geojson', 'matriculas.shp.zip'])
  const kmz = lerZip(arqs['car-RS-4317608-AAAA.kmz']), kml = kmz['doc.kml'].toString()
  for (const rotulo of ['M 1.235', 'M 1.234 e 1.236', 'Sem número 2']) assert.ok(kml.includes(`<Folder><name>${rotulo}`), rotulo)
  assert.match(kml, /Agricultável/); assert.match(kml, /T1/); assert.match(kml, /V-001/); assert.match(kml, /Perímetro/)
  assert.match(arqs['matricula-1235.txt'].toString(), /MEMORIAL DESCRITIVO/); assert.match(arqs['matricula-1235.txt'].toString(), /ART ou TRT/)
  assert.match(arqs['matricula-1234-1236.txt'].toString(), /matrícula 1\.235, do mesmo CAR/)
  const shp = lerZip(arqs['matriculas.shp.zip'])
  assert.deepEqual(Object.keys(shp).filter(n => n.endsWith('.shp')).sort(), ['agricultavel.shp', 'matriculas.shp'])
  assert.match(shp['matriculas.dbf'].toString('latin1'), /1\.235/); assert.ok(shp['matriculas.prj'].length > 20)
  const gj = JSON.parse(arqs['matriculas.geojson'].toString())
  assert.equal(gj.type, 'FeatureCollection')
  const camadas = new Set(gj.features.map(f => f.properties.camada)); for (const c of ['perimetro', 'agricultavel', 'talhao', 'vertice']) assert.ok(camadas.has(c), c)
  assert.equal(gj.features.filter(f => f.properties.camada === 'perimetro').length, 3)
})

test('memoriaisCarZip: duas peças sem número e nomes repetidos nunca colidem; estilo técnico no TXT', () => {
  const { divisao, itens } = montar()
  const dup = [itens[1], { ...itens[1], peca: { ...itens[1].peca, id: 'outra' } }, { ...itens[0], peca: { ...itens[0].peca, id: 'copia' } }, itens[0]]
  const nomes = Object.keys(lerZip(memoriaisCarZip({ divisao, itens: dup, estilo: 'tecnico' }))).filter(n => n.endsWith('.txt'))
  assert.equal(new Set(nomes).size, 4, nomes.join(', '))
  for (const n of ['matricula-sem-numero-2.txt', 'matricula-sem-numero-2-2.txt', 'matricula-1235.txt', 'matricula-1235-2.txt']) assert.ok(nomes.includes(n), n)
  assert.match(lerZip(memoriaisCarZip({ divisao, itens, estilo: 'tecnico' }))['matricula-1235.txt'].toString(), /Inicia-se a descrição/)
})

test('[fix] peça sem desenho: linha na capa com "sem desenho", sem memorial nem arquivos, e a nota na capa', () => {
  for (const quebrar of [it => ({ ...it, peca: { ...it.peca, geomMatricula: null } }), it => ({ ...it, per: undefined }), it => ({ ...it, per: { glebas: [], vertices: 0 } })]) {
    const { divisao, itens } = montar()
    const ruim = [quebrar(itens[0]), itens[1], itens[2]]
    const html = memoriaisCarHtml({ divisao, itens: ruim }), capa = html.split('<section class="mat"')[0]
    assert.equal(secoes(html).length, 2)
    assert.match(capa, /M 1\.235: sem desenho, não entrou nos memoriais\./); assert.match(capa, /sem desenho<\/td><td>sem desenho/)
    assert.equal((capa.match(/<tr class="peca"/g) || []).length, 3, 'a linha da peça continua na capa')
    const arqs = lerZip(memoriaisCarZip({ divisao, itens: ruim }))
    assert.ok(!('matricula-1235.txt' in arqs)); assert.ok('matricula-1234-1236.txt' in arqs)
    const gj = JSON.parse(arqs['matriculas.geojson'].toString())
    assert.equal(gj.features.filter(f => f.properties.camada === 'perimetro').length, 2)
    assert.ok(Object.keys(lerZip(arqs['matriculas.shp.zip'])).includes('matriculas.shp'))
  }
})

test('[fix] peça MultiPolygon (duas glebas): a seção mostra as duas e Shapefile e GeoJSON levam a peça', () => {
  const { divisao, itens } = montar()
  const multi = { type: 'MultiPolygon', coordinates: [P1.coordinates, ret(-54.2655, S, -54.2650, -28.305).coordinates] }
  const peca = { ...itens[0].peca, geomMatricula: multi }
  const per = perimetro(multi, { tolerancia: 0 })
  assert.equal(per.glebas.length, 2)
  const it = { ...itens[0], peca, per, conf: null, opts: {} }
  const html = memoriaisCarHtml({ divisao, itens: [it] })
  const sec = secoes(html)[0]
  assert.match(sec, /Gleba 1/); assert.match(sec, /Gleba 2/)
  const arqs = lerZip(memoriaisCarZip({ divisao, itens: [it] }))
  assert.equal(JSON.parse(arqs['matriculas.geojson'].toString()).features.find(f => f.properties.camada === 'perimetro').geometry.type, 'MultiPolygon')
  assert.ok(lerZip(arqs['matriculas.shp.zip'])['matriculas.shp'].length > 100)
})

test('[fix] a capa usa agricNoCar (mesma área da coluna "Área no CAR") e o memorial usa agric', () => {
  const { divisao, itens } = montar()
  const a = { ...itens[0].agric }, dentro = { ...a, agricultavelHa: 7.77, lavouraHa: 5.55 }
  const html = memoriaisCarHtml({ divisao, itens: [{ ...itens[0], agricNoCar: dentro }, itens[1], itens[2]] })
  const capa = html.split('<section class="mat"')[0], sec = secoes(html)[0]
  assert.match(capa, /<td>7,77<\/td><td>5,55<\/td>/); assert.equal(capa.split('<td>13,00</td>').length - 1, 2, 'só as outras duas peças mostram 13,00')
  assert.match(sec, /<td>13,00<\/td>/)
})

test('o resto de uma parcela SIGEF separada diz que é a parte que sobrou, a conferir, e não "sem alteração"', () => {
  const { divisao, itens } = montar()
  const resto = { ...divisao.pecas[0], id: 'sigef:9:resto', separadaDe: 'sigef:9', conferir: true, motivos: ['Parte da parcela SIGEF 9 que sobrou depois de separar as matrículas; a divisa interna não é certificada.'] }
  const d2 = { ...divisao, pecas: [resto, ...divisao.pecas.slice(1)] }, i2 = [{ ...itens[0], peca: resto }, ...itens.slice(1)]
  const html = memoriaisCarHtml({ divisao: d2, itens: i2, geradoEm: new Date('2026-12-15T12:00:00Z') }), sec = secoes(html)[0]
  const linha = html.split('<section class="mat"')[0].match(/<tr class="peca">.*?<\/tr>/)[0]
  assert.match(linha, /SIGEF, parte que sobrou \(a conferir\)/); assert.doesNotMatch(linha, /parcela certificada/)
  assert.doesNotMatch(sec, /sem alteração/); assert.match(sec, /sobrou depois de separar as outras matrículas/); assert.match(sec, /a conferir/)
  const txt = memoriaisCarTxt({ divisao: d2, itens: i2, estilo: 'tecnico', geradoEm: new Date('2026-12-15T12:00:00Z') })[0].dados
  assert.doesNotMatch(txt, /sem alteração/); assert.match(txt, /sobrou depois de separar as outras matrículas/)
  // a parcela SIGEF inteira continua "desenho inteiro e sem alteração"
  assert.match(secoes(memoriaisCarHtml({ divisao, itens, geradoEm: new Date('2026-12-15T12:00:00Z') }))[0], /desenho inteiro e sem alteração/)
})

test('certidão em SAD 69 ou Córrego Alegre: o memorial (HTML e TXT) diz que as coordenadas foram convertidas', () => {
  const { divisao, itens } = montar()
  const cert = { ...divisao.pecas[2], id: 'mat:c', origem: 'certidao', conferir: false, motivos: [], datumCertidao: 'sad69' }
  const d2 = { ...divisao, pecas: [divisao.pecas[0], divisao.pecas[1], cert] }, i2 = [itens[0], itens[1], { ...itens[2], peca: cert }]
  const nota = 'Coordenadas da certidão em SAD 69 convertidas para SIRGAS 2000 (IBGE, R.PR 1/2005).'
  for (const estilo of ['simples', 'tecnico']) {
    const sec = secoes(memoriaisCarHtml({ divisao: d2, itens: i2, estilo, geradoEm: new Date('2026-12-15T12:00:00Z') }))
    assert.ok(sec[2].includes(nota), estilo); assert.ok(!sec[0].includes('convertidas para SIRGAS') && !sec[1].includes('convertidas para SIRGAS'), estilo)
    const txt = memoriaisCarTxt({ divisao: d2, itens: i2, estilo, geradoEm: new Date('2026-12-15T12:00:00Z') })
    assert.ok(txt[2].dados.includes(nota), `TXT ${estilo}`); assert.ok(!txt[0].dados.includes('convertidas para SIRGAS'))
  }
  const corrego = { ...cert, datumCertidao: 'corrego' }
  assert.ok(memoriaisCarTxt({ divisao: { ...d2, pecas: [corrego] }, itens: [{ ...itens[2], peca: corrego }] })[0].dados.includes('Coordenadas da certidão em Córrego Alegre convertidas para SIRGAS 2000 (IBGE, R.PR 1/2005).'))
  // sem conversão (SIRGAS) ou peça que não é certidão: sem a nota
  const sirgas = { ...cert, datumCertidao: undefined }, prop = { ...divisao.pecas[2], datumCertidao: 'sad69' }
  for (const p of [sirgas, prop]) assert.ok(!memoriaisCarTxt({ divisao: { ...d2, pecas: [p] }, itens: [{ ...itens[2], peca: p }] })[0].dados.includes('convertidas para SIRGAS'), p.origem)
})

test('resto de parcela SIGEF que passa para fora do CAR: a origem não diz que todo o lado de fora é SIGEF', () => {
  const { divisao, itens } = montar()
  const motivo = 'A parcela SIGEF passa 43,53 ha para fora deste CAR; este memorial descreve só a parte dentro dele, e a borda do CAR não é certificada.'
  const resto = { ...divisao.pecas[0], id: 'sigef:9:resto', separadaDe: 'sigef:9', conferir: true, parcelaForaDoCarHa: 43.53, motivos: ['Parte da parcela SIGEF 9 que sobrou depois de separar as matrículas; a divisa interna não é certificada.', motivo] }
  const d2 = { ...divisao, pecas: [resto, ...divisao.pecas.slice(1)] }, i2 = [{ ...itens[0], peca: resto }, ...itens.slice(1)]
  const sec = secoes(memoriaisCarHtml({ divisao: d2, itens: i2, geradoEm: new Date('2026-12-15T12:00:00Z') }))[0]
  const txt = memoriaisCarTxt({ divisao: d2, itens: i2, estilo: 'tecnico', geradoEm: new Date('2026-12-15T12:00:00Z') })[0].dados
  for (const t of [sec, txt]) {
    assert.doesNotMatch(t, /o lado de fora vem do SIGEF, mas/); assert.match(t, /borda do CAR/); assert.match(t, /sobrou depois de separar as outras matrículas/)
    assert.ok(t.includes(motivo), 'o motivo sai no memorial')
  }
})

test('capa: "Matrículas" conta os números diferentes (só dígitos) e uma por peça sem número, como a gaveta', () => {
  const { divisao, itens } = montar()   // 1235 · sem número · 1234 e 1236
  const capa = h => h.split('<section class="mat"')[0].match(/<dt>Matrículas<\/dt><dd>(\d+)<\/dd>/)?.[1]
  assert.equal(capa(memoriaisCarHtml({ divisao, itens })), '4')
  // a mesma matrícula em duas peças (resto e parte separada, "1.235" e "01235") conta uma vez; duas sem número, duas
  const mais = [...divisao.pecas, { ...divisao.pecas[0], id: 'outra', matriculas: ['1.235', '01235'] }, { ...divisao.pecas[1], id: 'sem-2' }]
  assert.equal(capa(memoriaisCarHtml({ divisao: { ...divisao, pecas: mais }, itens })), '5')
})
