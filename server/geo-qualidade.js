// VAL Geomap — qualidade dos dados da base de imóveis. Funções puras, usadas na carga da base e nas exportações:
//   nomeHumano         nome do registro legível: caixa alta vira "Título", nome que não identifica nada ("GLEBA A",
//                      "CHÁCARA", "IMÓVEL RURAL") some; no CAR sai o "- Parte 1" herdado da parcela do SIGEF
//   marcarRepetidos    CAR com o mesmo polígono de outro (recadastro sem cancelar o antigo): o mais recente fica como
//                      principal e o repetido passa a contar como ele (não soma duas vezes no município)
//   repararPoligono    polígono com ponta dobrada, bordas que se encostam ou se cruzam vira um ou mais polígonos simples
// Levantamento de 05/12/2026 na base do RS (795.495 registros): 72% dos nomes do SIGEF com sufixo de parcela, 12,5% em
// caixa alta, 1.297 sem nome útil; 805 CAR repetidos (39 mil ha); 1.368 polígonos com defeito (509 encostam num
// vértice, 244 com ponta dobrada, 595 com bordas que se cruzam).

// ---------------------------------------------------------------------------------------------
// Nomes
// ---------------------------------------------------------------------------------------------
const MINUSCULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'na', 'no', 'nas', 'nos', 'a', 'o', 'as', 'os', 'com', 'por', 'para', 'sob', 'sobre', 'del', 'di', 'du', 'van', 'von'])
const ROMANOS = /^(i{1,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xv)$/
const SIGLAS = new Set(['rs', 'sc', 'pr', 'br', 'ers', 'car', 'sigef', 'incra', 'cnpj', 'cpf'])
// acentos que o cadastro em caixa alta perdeu, nas palavras mais comuns de nomes de lugar e de fazenda no RS
const ACENTOS = Object.fromEntries(('sao:são rincao:rincão capao:capão joao:joão jose:josé conceicao:conceição estancia:estância sitio:sítio chacara:chácara ' +
  'agua:água aguas:águas colonia:colônia antonio:antônio sebastiao:sebastião tres:três lourenco:lourenço angelo:ângelo esperanca:esperança uniao:união ' +
  'pinhao:pinhão varzea:várzea missoes:missões imovel:imóvel area:área assuncao:assunção gloria:glória vitoria:vitória ines:inês ' +
  'familia:família agropecuaria:agropecuária marcia:márcia patricia:patrícia lucia:lúcia cecilia:cecília irmaos:irmãos tome:tomé ' +
  'lazaro:lázaro barbara:bárbara monica:mônica veronica:verônica mae:mãe ceu:céu paraiso:paraíso jacui:jacuí ijui:ijuí camaqua:camaquã ' +
  // nomes de empresa (armazéns da CONAB, CNPJ)
  'armazem:armazém armazens:armazéns industria:indústria comercio:comércio agricola:agrícola agricolas:agrícolas triticola:tritícola graos:grãos ' +
  'servicos:serviços exportacao:exportação importacao:importação producao:produção logistica:logística alimenticios:alimentícios agroindustria:agroindústria').split(' ').map(p => p.split(':')))
// "SÍTIO DOS BARTH" → "Sítio dos Barth"; "RINCAO DOS PINTOS" → "Rincão dos Pintos"; "d'ávila" → "D'Ávila";
// numerais romanos e siglas ficam em maiúsculas
export function caixaTitulo(s) {
  let primeira = true
  return String(s ?? '').toLowerCase().replace(/[\p{L}\p{N}ºª°'’]+/gu, (w, pos, str) => {
    const era = primeira; primeira = false
    if (ROMANOS.test(w) || SIGLAS.has(w) || (w.length === 1 && str[pos + 1] === '.')) return w.toUpperCase()   // inicial: "S."
    w = ACENTOS[w] || w
    if (!era && MINUSCULAS.has(w)) return w
    return w.replace(/(^|['’])(\p{L})/gu, (m, a, l) => a + l.toUpperCase())
  }).replace(/\bS\/a\b/g, 'S/A').replace(/\bS\.\s?a\b\.?(?=$|\s-\s)/g, 'S.A.').replace(/ - (\p{Ll})/gu, (m, l) => ` - ${l.toUpperCase()}`)
}
// sufixo de parcela: "- Parte 1", "- PARCELA 03", "– Gleba B", "- Área Remanescente"
const SUFIXO = /\s+-\s+(parte|parcela|gleba|lote|[aá]rea|fra[cç][aã]o|remanescente|quinh[aã]o)\b.*$/i
// o que sobra sem identificar o lugar: só o tipo do imóvel e/ou um código curto
const GENERICO = /^(s\/?n|sem (nome|denomina[cç][aã]o)|im[oó]vel( rural)?|propriedade( rural)?|fazenda|s[ií]tio|ch[aá]cara|est[aâ]ncia|granja|gleba|parcela|lote|[aá]rea( rural)?|parte|terreno|campo|remanescente)?(\s*(n[º°o.]?\s*)?(\d{1,5}[a-z]?|[a-z]))?$/i
const temLetraOuNumero = s => /[\p{L}\p{N}]/u.test(s)
const SEM_NOME = /^(s\/?n[º°o.]?|sem (nome|denomina[cç][aã]o|identifica[cç][aã]o)|n[aã]o (informado|consta|denominad[oa]))(\s*(n[º°o.]?\s*)?(\d{1,5}[a-z]?|[ivxl]{1,4}|[a-z]))?$/i
// a base repete muito os mesmos nomes ("Sem Denominação - Parcela 1" aparece milhares de vezes): guarda o resultado
const memoNome = new Map()
export function nomeHumano(nome, { tirarSufixo = false } = {}) {
  const chave = `${tirarSufixo ? 1 : 0}${nome ?? ''}`
  const ja = memoNome.get(chave); if (ja !== undefined) return ja
  const v = calcNome(nome, tirarSufixo)
  if (memoNome.size > 300000) memoNome.clear()
  memoNome.set(chave, v)
  return v
}
// Texto UTF-8 lido como Latin-1 na origem ("ProduÃ§Ã£o", "AgrÃ­cola", "MunicÃ­pio"): cada par Ã/Â + byte de
// continuação (U+0080–U+00BF) é exatamente um caractere de U+0080 a U+00FF e volta sem perda. O resto do texto fica
// como está (um "Ã" de verdade, como em "CAPÃO", não é seguido por esses bytes).
const RE_MOJIBAKE = /[ÂÃ][\u0080-¿]/g
export function consertarMojibake(s) {
  if (typeof s !== 'string' || !s.includes('Ã') && !s.includes('Â')) return s
  return s.replace(RE_MOJIBAKE, m => String.fromCharCode(((m.charCodeAt(0) & 0x1f) << 6) | (m.charCodeAt(1) & 0x3f)))
}
function calcNome(nome, tirarSufixo) {
  let s = consertarMojibake(String(nome ?? '')).replace(/[\u0000-\u001f]/g, ' ').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\s*[-–—]\s+|\s+[-–—]\s*/g, ' - ').replace(/^[-–—\s.,;]+|[-–—\s.,;]+$/g, '')
  if (!temLetraOuNumero(s)) return ''
  // cada trecho separado por " - " é tratado à parte: "LAGOAS - Parcela 1" tem o nome em caixa alta e o sufixo não;
  // trecho repetido ("CHAPADA - CHAPADA") fica uma vez só
  const trechos = []
  for (let t of s.split(' - ')) {
    const up = t.toUpperCase(), lo = t.toLowerCase()   // só caixa alta ou só caixa baixa (e com letra) vira título
    if (up !== lo && (t === up || t === lo)) t = caixaTitulo(t)
    if (t && !trechos.some(x => x.toLowerCase() === t.toLowerCase())) trechos.push(t)
  }
  // trecho que só marca a falta do nome ("Sem denominação I", "S/N") sai; se só havia isso, o registro fica sem nome
  const uteis = trechos.filter(t => !SEM_NOME.test(t.trim()))
  if (!uteis.length) return ''
  s = uteis.join(' - ')
  const semSufixo = s.replace(SUFIXO, '').trim()
  if (!semSufixo || GENERICO.test(semSufixo)) return ''
  return tirarSufixo ? semSufixo : s
}

// ---------------------------------------------------------------------------------------------
// CAR repetido: mesmo polígono, cadastro diferente
// ---------------------------------------------------------------------------------------------
const igual = (a, b) => Boolean(a && b) && (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : String(a) === String(b))
// imoveis: registros da base; geom: id → geometria (Buffer ou texto). Marca o repetido com gem = 1 e lk = principal
// (o cadastro mais recente: o antigo costuma ser o que ficou sem cancelar). Parcelas SIGEF ligadas ao repetido passam
// para o principal. Devolve quantos foram marcados.
// chave numérica da caixa e da área (texto para 675 mil CAR é lento); colisão é resolvida comparando a geometria
const chaveCaixa = r => {
  let h = Math.imul(Math.round((r.a || 0) * 100), 0x9e3779b1)
  for (const v of r.b) h = Math.imul(h ^ Math.round(v * 1e5), 0x85ebca6b) ^ (h >>> 13)
  return h
}
export function marcarRepetidos(imoveis, geom) {
  const grupos = new Map()
  for (const r of imoveis) {
    if (r.f !== 'CAR' || !r.b) continue
    const k = chaveCaixa(r), l = grupos.get(k)
    if (l === undefined) grupos.set(k, r)
    else if (Array.isArray(l)) l.push(r)
    else grupos.set(k, [l, r])
  }
  const troca = new Map()
  for (const l of grupos.values()) {
    if (!Array.isArray(l)) continue
    const usados = new Set()
    for (let i = 0; i < l.length; i++) {
      if (usados.has(i)) continue
      const iguais = [l[i]]
      for (let j = i + 1; j < l.length; j++) if (!usados.has(j) && igual(geom.get(l[i].id), geom.get(l[j].id))) { iguais.push(l[j]); usados.add(j) }
      if (iguais.length < 2) continue
      iguais.sort((a, b) => String(b.dc || '').localeCompare(String(a.dc || '')) || String(a.car || a.id).localeCompare(String(b.car || b.id)))
      const [principal, ...outros] = iguais
      for (const x of outros) { x.lk = principal.id; x.gem = 1; troca.set(x.id, principal.id) }
    }
  }
  if (troca.size) for (const r of imoveis) if (r.f !== 'CAR' && r.lk && troca.has(r.lk)) r.lk = troca.get(r.lk)
  return troca.size
}

// ---------------------------------------------------------------------------------------------
// Polígonos: conserto de ponta dobrada, pinça (anel que encosta em si num vértice) e bordas que se cruzam
// ---------------------------------------------------------------------------------------------
// Trabalha em micrograus inteiros (6ª casa decimal, ~0,1 m): as contas de cruzamento ficam exatas. O anel é cortado
// nos pontos de encontro em laços simples; laço dentro de outro maior (torção ou sobreposição do desenho) e lasca
// menor que 100 m² saem, com a área informada.
const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
const mesmo = (p, q) => p[0] === q[0] && p[1] === q[1]
const area2 = pts => { let s = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]); return s }   // > 0 = anti-horário
const m2Micro = (pts, lat) => Math.abs(area2(pts)) / 2 * 1e-12 * 111320 * Math.cos(lat * Math.PI / 180) * 110574
const entre = (p, q, r) => Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1])
function anelMicro(anel) {
  const pts = []
  for (const [x, y] of anel || []) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const p = [Math.round(x * 1e6), Math.round(y * 1e6)]
    if (!pts.length || !mesmo(pts[pts.length - 1], p)) pts.push(p)
  }
  while (pts.length > 1 && mesmo(pts[0], pts[pts.length - 1])) pts.pop()
  return pts
}
// tira vértice repetido em sequência e ponta dobrada (ida e volta na mesma reta); conta as pontas
function limparPontas(p, conta) {
  let mudou = true
  while (mudou && p.length >= 3) {
    mudou = false
    for (let i = 0; i < p.length && p.length >= 3; i++) {
      const n = p.length, a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n]
      if (mesmo(a, b)) { p.splice(i, 1); i--; mudou = true; continue }
      if (orient(a, b, c) === 0 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) <= 0) { p.splice(i, 1); i--; mudou = true; conta.ponta++ }
    }
  }
  return p
}
// primeiro defeito do anel: vértice repetido (pinça), vértice encostado no meio de um lado, ou dois lados que se cruzam
function defeito(p) {
  const n = p.length, vistos = new Map()
  for (let i = 0; i < n; i++) { const k = `${p[i][0]},${p[i][1]}`; if (vistos.has(k)) return { tipo: 'pinca', i: vistos.get(k), j: i }; vistos.set(k, i) }
  const seg = []
  for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; seg.push({ i, a, b, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) }) }
  seg.sort((s, t) => s.x0 - t.x0)
  for (let k = 0; k < n; k++) {
    const s = seg[k]
    for (let m = k + 1; m < n && seg[m].x0 <= s.x1; m++) {
      const t = seg[m], d = Math.abs(s.i - t.i)
      if (d === 1 || d === n - 1 || t.y0 > s.y1 || t.y1 < s.y0) continue
      const o1 = orient(s.a, s.b, t.a), o2 = orient(s.a, s.b, t.b), o3 = orient(t.a, t.b, s.a), o4 = orient(t.a, t.b, s.b)
      if (o1 && o2 && o3 && o4 && o1 !== o2 && o3 !== o4) {
        // cruzamento próprio: ponto de encontro arredondado ao micrograu
        const [x1, y1] = s.a, [x2, y2] = s.b, [x3, y3] = t.a, [x4, y4] = t.b
        const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4), u = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
        const X = [Math.round(x1 + u * (x2 - x1)), Math.round(y1 + u * (y2 - y1))]
        const [i, j] = s.i < t.i ? [s.i, t.i] : [t.i, s.i]
        return { tipo: 'cruza', i, j, X }
      }
      // encosta: um vértice de um lado cai em cima do outro lado
      for (const [v, lado] of [[s.a, t], [s.b, t], [t.a, s], [t.b, s]]) {
        if (orient(lado.a, v, lado.b) === 0 && entre(lado.a, v, lado.b) && !mesmo(v, lado.a) && !mesmo(v, lado.b)) return { tipo: 'encosta', lado: lado.i, v }
      }
    }
  }
  return null
}
// anel (micrograus, aberto) → laços simples
function lacos(anel, conta, limite = 4000) {
  const fila = [anel.slice()], prontos = []
  let passos = 0
  while (fila.length) {
    if (++passos > limite) return null
    const p = limparPontas(fila.pop(), conta)
    if (p.length < 3) continue
    const d = defeito(p)
    if (!d) { prontos.push(p); continue }
    if (d.tipo === 'pinca') { conta.pinca++; fila.push(p.slice(d.i, d.j), [...p.slice(d.j), ...p.slice(0, d.i)]) }
    else if (d.tipo === 'encosta') { p.splice(d.lado + 1, 0, d.v.slice()); fila.push(p) }   // vira pinça no passo seguinte
    else { conta.cruza++; fila.push([d.X, ...p.slice(d.i + 1, d.j + 1)], [d.X, ...p.slice(d.j + 1), ...p.slice(0, d.i + 1)]) }
  }
  return prontos
}
function dentro(pt, anel) {
  let d = false
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
    const [xi, yi] = anel[i], [xj, yj] = anel[j]
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) d = !d
  }
  return d
}
const poligonos = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [])
const LASCA_M2 = 100
// geom GeoJSON → { geometria, corrigido, problemas: {ponta, pinca, cruza}, partes, removidoHa, texto }. Polígono sem
// defeito volta igual (corrigido = false). Sem conserto possível, geometria = null.
export function repararPoligono(geom) {
  const ps = poligonos(geom)
  if (!ps.length) return { geometria: null, corrigido: false, problemas: null, partes: 0, removidoHa: 0, texto: '' }
  const conta = { ponta: 0, pinca: 0, cruza: 0 }
  let lat = 0, nLat = 0
  for (const p of ps) for (const q of p[0] || []) { lat += q[1]; nLat++ }
  lat = nLat ? lat / nLat : 0
  const partes = [], furos = []
  let removidoM2 = 0
  for (const p of ps) {
    const ls = lacos(anelMicro(p[0]), conta)
    if (!ls) return { geometria: null, corrigido: false, problemas: conta, partes: 0, removidoHa: 0, texto: 'polígono complexo demais para corrigir automaticamente' }
    partes.push(...ls)
    for (const h of p.slice(1)) { const f = anelMicro(h); if (f.length >= 3) furos.push(f) }
  }
  if (!conta.ponta && !conta.pinca && !conta.cruza) return { geometria: geom, corrigido: false, problemas: conta, partes: ps.length, removidoHa: 0, texto: '' }
  // do maior para o menor: laço dentro de um laço já aceito sai (torção ou sobreposição); lasca sai
  partes.sort((a, b) => Math.abs(area2(b)) - Math.abs(area2(a)))
  const aceitas = []
  for (const l of partes) {
    const m2 = m2Micro(l, lat)
    const pontoTeste = l.find(v => !aceitas.some(a => a.some(w => mesmo(v, w)))) || l[0]
    if (m2 < LASCA_M2 || aceitas.some(a => dentro(pontoTeste, a))) { removidoM2 += m2; continue }
    aceitas.push(area2(l) < 0 ? l.slice().reverse() : l)   // anel externo anti-horário (RFC 7946)
  }
  if (!aceitas.length) return { geometria: null, corrigido: false, problemas: conta, partes: 0, removidoHa: 0, texto: 'o desenho não tem área depois do conserto' }
  const fechar = l => [...l, l[0]].map(([x, y]) => [x / 1e6, y / 1e6])
  // furos do registro ficam na parte que os contém
  const coords = aceitas.map(a => [fechar(a), ...furos.filter(f => dentro(f[0], a)).map(f => fechar(area2(f) > 0 ? f.slice().reverse() : f))])
  const geometria = coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords }
  const o = []
  if (conta.cruza) o.push(conta.cruza === 1 ? 'bordas que se cruzam' : `${conta.cruza} cruzamentos de bordas`)
  if (conta.pinca) o.push(conta.pinca === 1 ? 'borda que encosta em outra' : `${conta.pinca} bordas que encostam em outras`)
  if (conta.ponta) o.push(conta.ponta === 1 ? 'uma ponta dobrada' : `${conta.ponta} pontas dobradas`)
  const removidoHa = Math.round(removidoM2 / 100) / 100
  return { geometria, corrigido: true, problemas: conta, partes: aceitas.length, removidoHa, texto: o.join(', ') }
}
