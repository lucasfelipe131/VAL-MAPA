// VAL Geomap — rastros de nomes com lugar (data/geo/rastros-nomes.tsv.gz, gerado por scripts/geo-rastros.mjs):
// estabelecimentos rurais do Censo 2022 (IBGE, CNEFE) com o nome que o recenseador anotou, fazendas do OpenStreetMap e
// estradas/localidades rurais com nome próprio. Cada rastro tem o ponto e os imóveis (CAR/SIGEF) em que ele cai.
// Aqui ficam a carga, o índice por palavra e a busca; a comparação de nomes vem de geo-inteligencia.js (injetada, para
// não haver import circular).
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

// Descrição de atividade não identifica ninguém ("cultivo de milho", "aviário", "sem nome", "propriedade rural")
export const ATIVIDADES_RASTRO = new Set(('cultivo cultivos cultura culturas criacao criacoes producao produtor produtora agricultura agricola agricolas pecuaria pecuarista ' +
  'aviario aviarios frango frangos galinha galinhas ovos poedeiras suinos suino porco porcos suinocultura bovinos bovino gado corte leite leiteira leiteiro leiteiros ' +
  'vaca vacas ovelha ovelhas ovinos caprinos cabras peixe peixes piscicultura apicultura mel abelhas fumo tabaco fumicultura milho soja trigo arroz feijao graos grao ' +
  'cereais hortigranjeiros horta hortas hortalicas hortifruti frutas fruticultura fruta uva uvas parreira parreiras parreiral vinhedo laranja laranjas citros erva mate ' +
  'eucalipto pinus reflorestamento silvicultura lavoura lavouras plantacao plantacoes plantio galpao galpoes deposito armazem armazens silo silos secador estabulo ' +
  'tambo chiqueiro pocilga estrebaria mangueira potreiro curral casa moradia residencia sem nome denominacao sn nao informado identificado propriedade propriedades ' +
  'estabelecimento estabelecimentos agropecuario rural rurais venda vendas comercio arrendamento arrendameto arrendada terras terra pequena pequeno grande mista ' +
  'familiar subsistencia consumo proprio criacoes animais animal maquinas maquinario maquinarios equipamentos insumos pastagem pastagens pasto campo campos mata ' +
  'plantas mudas viveiro flores estufa estufas escritorio unidade com para no na nos nas os as um uma uso misto diversos diversas outros outras atividade atividades ' +
  'producoes cana mandioca batata cebola alho morango pessego nozes noz pecan oliveira olivas oliveiras tomate leguminosas forrageiras silagem feno racao ' +
  'hortalica verduras legumes queijo queijaria vinicola vinho cantina agroindustria industria beneficiamento secagem estocagem guarda deposito ordenha sala ' +
  'paiol galinheiro aprisco coelhos codornas bufalos cavalos equinos equino haras peixes acude acudes acude tanque tanques lago barragem').split(' '))
// Palavras de tipo de lugar (estrada, linha, passo, arroio…): o nome próprio de estradas e localidades é o que sobra
export const PALAVRAS_LUGAR = new Set([...ATIVIDADES_RASTRO, ...('estrada estradas rua acesso entrada linha linhas rodovia travessao corredor avenida comunidade vila distrito ' +
  'localidade interior capela esquina passo geral principal vicinal municipal br rs ers km secao setor lado direito esquerdo picada travessa servidao caminho ramal beco ' +
  'colonia povoado lajeado rincao coxilha cerro arroio sanga capao alto baixo baixada costa vale serra morro sao santa santo nossa senhora bairro centro sede zona ' +
  'assentamento sitio loteamento parte trecho trevo margem ponte barra boca fundo fundos volta faxinal invernada potreiro chapada banhado ilha porto nova novo velha velho ' +
  'primeira segunda terceira quarta quinta sexta i ii iii iv v vi vii viii ix x').split(' ')])

const ROTULO = { c: 'Censo 2022 (IBGE)', o: 'OpenStreetMap', v: 'Estrada (Censo 2022)', l: 'Localidade (Censo 2022)' }
export const rotuloRastro = t => ROTULO[t] || t
const RARO = 60   // um sobrenome sozinho que aparece em até 60 rastros ainda aponta uma família

export function createRastros({ dataDir, tokensNome, compararNome, casarPalavra, somNome }) {
  let base = null
  // Carga sob demanda. Guarda em listas paralelas (mais leve que um objeto por rastro) e o índice palavra → rastros.
  function carregar() {
    if (base !== null) return base
    try {
      const buf = zlib.gunzipSync(fs.readFileSync(path.join(dataDir, 'rastros-nomes.tsv.gz'))).toString('utf8')
      let fim = buf.indexOf('\n'); if (fim < 0) fim = buf.length
      const meta = JSON.parse(buf.slice(0, fim))
      const b = { meta, tipo: [], nome: [], mun: [], lat: [], lng: [], det: [], ids: [], tok: [], porToken: new Map(), porSom: new Map() }
      for (const l of buf.slice(fim + 1).split('\n')) {
        if (!l) continue
        const c = l.split('\t'), i = b.tipo.length
        const tok = tokensNome(c[1]).filter(t => !(c[0] === 'v' || c[0] === 'l' ? PALAVRAS_LUGAR : ATIVIDADES_RASTRO).has(t))
        if (!tok.length) continue
        b.tipo.push(c[0]); b.nome.push(c[1]); b.mun.push(c[2]); b.lat.push(Number(c[3])); b.lng.push(Number(c[4])); b.det.push(c[5] || ''); b.ids.push(c[6] || ''); b.tok.push(tok)
        for (const w of new Set(tok)) { let x = b.porToken.get(w); if (!x) b.porToken.set(w, (x = [])); x.push(i) }
      }
      for (const w of b.porToken.keys()) { const s = somNome(w); let x = b.porSom.get(s); if (!x) b.porSom.set(s, (x = [])); x.push(w) }
      b.total = b.tipo.length
      base = b
    } catch { base = false }
    return base
  }
  // Busca: mesma régua da busca por nome do registro (nome, parecido, parcial, sobrenome). Estrada e localidade só com
  // todas as palavras (é nome de lugar, não de gente). `cod` (município) só ordena.
  function buscar(texto, { cod = '', limite = 400, fazenda = false } = {}) {
    const b = carregar(); if (!b) return { itens: [], total: 0 }
    const q = tokensNome(texto).filter(t => !ATIVIDADES_RASTRO.has(t)); if (!q.length) return { itens: [], total: 0 }
    const cand = new Set()
    for (const w of q) {
      for (const [x, lista] of b.porToken) if (x[0] === w[0] && casarPalavra(w, x)) for (const i of lista) cand.add(i)
      for (const x of b.porSom.get(somNome(w)) || []) for (const i of b.porToken.get(x)) cand.add(i)
    }
    const ultimo = q[q.length - 1], ultimoRaro = (b.porToken.get(ultimo)?.length || 0) <= RARO
    const achados = []
    for (const i of cand) {
      const c = compararNome(q, b.tok[i]); if (!c.s) continue
      const n = c.casou.filter(Boolean).length, todas = n === q.length, primeiro = c.casou[0] > 0, lugar = b.tipo[i] === 'v' || b.tipo[i] === 'l'
      let relacao = null
      if (todas) relacao = q.length === 1 && !ultimoRaro && !lugar && !fazenda ? 'sobrenome' : c.aproximado ? 'parecido' : 'nome'
      else if (lugar) relacao = null
      else if (c.s >= 0.66 && n >= 2 && c.casou.some(v => v === 1)) relacao = primeiro ? 'parcial' : 'sobrenome'
      else if (q.length >= 2 && !primeiro && ultimoRaro && b.tok[i].includes(ultimo)) relacao = 'sobrenome'
      if (relacao) achados.push({ i, s: c.s, relacao, noMunicipio: !cod || b.mun[i] === cod })
    }
    const ORD = { nome: 0, parecido: 1, parcial: 2, sobrenome: 3 }
    achados.sort((x, y) => ORD[x.relacao] - ORD[y.relacao] || (y.noMunicipio - x.noMunicipio) || y.s - x.s)
    return { itens: achados.slice(0, limite).map(a => item(b, a)), total: achados.length }
  }
  const item = (b, a) => ({ tipo: b.tipo[a.i], fonte: rotuloRastro(b.tipo[a.i]), nome: b.nome[a.i], mun: b.mun[a.i], ponto: [b.lng[a.i], b.lat[a.i]], detalhe: detalhe(b.tipo[a.i], b.det[a.i]),
    imoveis: b.ids[a.i] ? b.ids[a.i].split(',') : [], relacao: a.relacao, s: a.s, noMunicipio: a.noMunicipio })
  // estrada/localidade: "12 estabelecimentos em 3,4 km"; censo: localidade · estrada; OSM: tipo
  function detalhe(tipo, d) {
    if (tipo === 'v' || tipo === 'l') { const [n, km] = d.split('|'); return `${n} estabelecimentos rurais${Number(km) > 0 ? ` em ${String(km).replace('.', ',')} km` : ''}` }
    if (tipo === 'o') return d === 'farm' || d === 'farmyard' ? 'fazenda no mapa' : ''
    return d
  }
  // o lugar com nome próprio (localidade ou estrada do Censo) mais perto de um ponto, até raioKm: referência de acesso
  // para o memorial. Devolve o nome, a distância e o rumo do ponto até o lugar.
  function perto(lng, lat, { tipo = 'l', raioKm = 8 } = {}) {
    const b = carregar(); if (!b || !Number.isFinite(lng) || !Number.isFinite(lat)) return null
    const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57
    let melhor = -1, dMin = raioKm
    for (let i = 0; i < b.total; i++) {
      if (b.tipo[i] !== tipo) continue
      const dx = (b.lng[i] - lng) * kx, dy = (b.lat[i] - lat) * ky
      if (Math.abs(dx) > dMin || Math.abs(dy) > dMin) continue
      const d = Math.hypot(dx, dy); if (d < dMin) { dMin = d; melhor = i }
    }
    if (melhor < 0) return null
    const dx = (b.lng[melhor] - lng) * kx, dy = (b.lat[melhor] - lat) * ky
    return { nome: b.nome[melhor], km: Math.round(dMin * 10) / 10, azimute: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, mun: b.mun[melhor] }
  }
  return { carregar, buscar, perto, info: () => { const b = carregar(); return b ? { ...b.meta, total: b.total } : null } }
}
