import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resumoCultura, potencialMunicipio, carregarBrasil, resumoUFs, rankingMunicipios, acharMunicipio, ufDoCodigo, ufPorSigla, UFS } from '../server/geo-brasil.js'

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ANOS = [2021, 2022, 2023, 2024, 2025]
const perto = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`)

test('cultura: área do ano mais recente, rendimento médio com a seca, ano bom e pior ano', () => {
  // rendimentos 3, 1 (seca), 3,5, 4, 2 t/ha
  const linhas = [[100, 300], [100, 100], [100, 350], [100, 400], [120, 240]]
  const c = resumoCultura(linhas, 4)
  assert.equal(c.areaHa, 120)
  perto(c.rendMedio, (3 + 1 + 3.5 + 4 + 2) / 5)
  perto(c.rendBom, (4 + 3.5) / 2)
  perto(c.rendSeca, 1)
  assert.equal(c.anos, 5)
  assert.equal(resumoCultura(null, 4), null)
  assert.equal(resumoCultura([[null, null], [null, null]], 1), null)   // nunca plantada
})

test('safrinha e trigo são colheitas a mais sobre a terra de verão (não aumentam a lavoura de verão)', () => {
  const x = { n: 'Teste', c: {
    soja: ANOS.map(() => [1000, 3500]),     // 3,5 t/ha
    milho1: ANOS.map(() => [200, 1600]),     // 8 t/ha
    milho2: ANOS.map(() => [800, 4800]),     // 6 t/ha, depois da soja
    trigo: ANOS.map(() => [300, 900]),       // 3 t/ha, no inverno
    milho: ANOS.map(() => [1000, 6400]),     // total (não entra quando há 1ª e 2ª)
    cana: ANOS.map(() => [500, 40000])       // não é grão
  } }
  const p = potencialMunicipio(x, ANOS)
  assert.equal(p.anoRecente, 2025)
  assert.equal(p.veraoHa, 1200)              // soja + milho 1ª safra
  assert.equal(p.segundaSafraHa, 800)
  assert.equal(p.invernoHa, 300)
  assert.equal(p.mediaT, 3500 + 1600 + 4800 + 900)
  assert.equal(p.anoBomT, p.mediaT)          // anos iguais: ano bom = média
  perto(p.tHaMedia, (3500 + 1600 + 4800 + 900) / 1200)
  assert.deepEqual(Object.keys(p.culturas).sort(), ['milho1', 'milho2', 'soja', 'trigo'])
  assert.equal(p.principais[0].cultura, 'soja')
  assert.ok(p.principais.some(c => c.cultura === 'cana'), 'cana aparece entre as principais, mas fora do potencial')
})

test('sem a tabela de 1ª/2ª safra, o milho total conta como verão (como no modelo do RS)', () => {
  const p = potencialMunicipio({ n: 'X', c: { soja: ANOS.map(() => [100, 300]), milho: ANOS.map(() => [50, 400]) } }, ANOS)
  assert.equal(p.veraoHa, 150)
  assert.equal(p.mediaT, 300 + 400)
})

test('município sem dado nenhum: potencial zero, sem erro', () => {
  const p = potencialMunicipio({ n: 'Vazio', c: {} }, ANOS)
  assert.equal(p.mediaT, 0); assert.equal(p.veraoHa, 0); assert.equal(p.tHaMedia, 0)
})

test('UF pelo código IBGE e pela sigla; 27 UFs', () => {
  assert.equal(UFS.length, 27)
  assert.equal(ufDoCodigo('4318903').sigla, 'RS')
  assert.equal(ufDoCodigo('5107925').sigla, 'MT')
  assert.equal(ufPorSigla('go').nome, 'Goiás')
  assert.equal(ufDoCodigo('9999999'), null)
})

const arquivo = path.join(raiz, 'data', 'geo', 'brasil', 'pam-municipios.json.gz')
test('arquivo nacional: São Luiz Gonzaga bate com o modelo do RS e Sorriso tem safrinha', { skip: !fs.existsSync(arquivo) }, () => {
  const b = carregarBrasil(arquivo)
  assert.ok(b.municipios.size > 5500, `${b.municipios.size} municípios`)
  const slg = b.municipios.get('4318903')
  assert.equal(slg.uf, 'RS')
  assert.equal(slg.culturas.soja.tHaMedia, 1.81)    // o mesmo número do README (safra média com as secas)
  assert.equal(slg.culturas.soja.tHaAnoBom, 2.94)
  assert.equal(slg.segundaSafraHa, 0)
  const sorriso = b.municipios.get('5107925')
  assert.ok(sorriso.segundaSafraHa > 300000, 'Sorriso planta safrinha de milho depois da soja')
  assert.ok(sorriso.veraoHa < 930000, 'a terra de verão cabe no município (93 mil km²)')
  const ufs = resumoUFs(b, { ufsComBase: ['RS'] })
  assert.equal(ufs.length, 27)
  assert.equal(ufs.find(u => u.uf === 'RS').baseImoveis, true)
  assert.equal(ufs.find(u => u.uf === 'MT').baseImoveis, false)
  const top = rankingMunicipios(b, { limite: 3 })
  assert.equal(top.length, 3)
  assert.ok(top[0].mediaT >= top[1].mediaT && top[1].mediaT >= top[2].mediaT)
  assert.equal(top[0].culturas, undefined, 'o ranking não leva a lista de culturas')
  assert.ok(rankingMunicipios(b, { uf: 'pr', limite: 500 }).every(m => m.uf === 'PR'))
})

test('acha município pelo nome com UF; nome repetido sem UF pede escolha', { skip: !fs.existsSync(arquivo) }, () => {
  const b = carregarBrasil(arquivo)
  assert.equal(acharMunicipio(b, '5107925').municipio, 'Sorriso')
  assert.equal(acharMunicipio(b, 'sao luiz gonzaga').codigoIbge, '4318903')
  const amb = acharMunicipio(b, 'Bom Jesus')
  assert.equal(amb.ambiguo, true)
  assert.ok(amb.opcoes.length >= 3)
  assert.equal(acharMunicipio(b, 'Bom Jesus - RS').codigoIbge, '4302303')
  assert.equal(acharMunicipio(b, 'Bom Jesus', 'PI').uf, 'PI')
  assert.equal(acharMunicipio(b, 'Cidade Que Não Existe'), null)
})
