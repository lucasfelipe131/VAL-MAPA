// VAL Geomap — arquivos de lista para baixar: planilha do Excel (.xlsx de verdade, sem biblioteca), CSV e página para
// imprimir ou salvar em PDF. Usados pela VAL (assistente) para as listas de produtores com matrículas e coordenadas.
import { zip } from './geo-exportar.js'

const xml = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
const letra = n => { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }

// colunas: [{ titulo, chave, tipo?: 'numero'|'texto'|'link', largura? }]; linhas: objetos (secao: true = linha de título).
// Uma aba ({ titulo, colunas, linhas }) ou várias ({ abas: [{ titulo, colunas, linhas }] }).
export function planilhaXlsx({ titulo = 'Lista', colunas, linhas, abas }) {
  const lista = (abas?.length ? abas : [{ titulo, colunas, linhas }]).map((a, i) => ({ ...a, nome: nomeDeAba(a.titulo, i) }))
  const nomes = new Set(); for (const a of lista) { let n = a.nome, k = 2; while (nomes.has(n.toLowerCase())) n = `${a.nome.slice(0, 28)} ${k++}`; a.nome = n; nomes.add(n.toLowerCase()) }
  const folhas = lista.map(a => ({ nome: a.nome, xml: folha(a.colunas, a.linhas), filtro: a.linhas.length && !a.linhas.some(l => l.secao) ? `$A$1:$${letra(a.colunas.length - 1)}$${a.linhas.length + 1}` : '' }))
  const n = folhas.length
  const arquivos = [
    { nome: '[Content_Types].xml', dados: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${folhas.map((f, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { nome: '_rels/.rels', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { nome: 'xl/workbook.xml', dados: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${folhas.map((f, i) => `<sheet name="${xml(f.nome)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${folhas.some(f => f.filtro) ? `<definedNames>${folhas.map((f, i) => f.filtro ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(f.nome.replace(/'/g, "''"))}'!${f.filtro}</definedName>` : '').join('')}</definedNames>` : ''}</workbook>` },
    { nome: 'xl/_rels/workbook.xml.rels', dados: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${folhas.map((f, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    // estilos: 0 normal, 1 cabeçalho (negrito, fundo verde-claro), 2 número com separador de milhar e até 6 casas
    { nome: 'xl/styles.xml', dados: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.######"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE3F6EF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>' },
    ...folhas.map((f, i) => ({ nome: `xl/worksheets/sheet${i + 1}.xml`, dados: f.xml }))
  ]
  return zip(arquivos)
}
const nomeDeAba = (t, i) => String(t || '').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || `Aba ${i + 1}`
function folha(colunas, linhas) {
  const ncol = colunas.length, nlin = linhas.length + 1
  const celula = (v, c, r, estilo = 0) => {
    const ref = `${letra(c)}${r}`
    if (v === null || v === undefined || v === '') return ''
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${estilo ? ` s="${estilo}"` : ''}><v>${v}</v></c>`
    return `<c r="${ref}" t="inlineStr"${estilo ? ` s="${estilo}"` : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`
  }
  const cab = `<row r="1">${colunas.map((c, i) => celula(c.titulo, i, 1, 1)).join('')}</row>`
  const corpo = linhas.map((l, k) => `<row r="${k + 2}">${colunas.map((c, i) => {
    const v = l[c.chave]
    if (l.secao) return celula(v, i, k + 2, 1)
    return celula(c.tipo === 'numero' && v !== '' && v != null ? Number(v) : v, i, k + 2, c.tipo === 'numero' || (typeof v === 'number' && !Number.isInteger(v)) ? 2 : 0)
  }).join('')}</row>`).join('')
  const larguras = `<cols>${colunas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.largura || Math.min(48, Math.max(10, c.titulo.length + 2))}" customWidth="1"/>`).join('')}</cols>`
  const filtro = linhas.length && !linhas.some(l => l.secao) ? `<autoFilter ref="A1:${letra(ncol - 1)}${nlin}"/>` : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${larguras}<sheetData>${cab}${corpo}</sheetData>${filtro}</worksheet>`
}

// CSV no padrão do Excel em português: ponto e vírgula, vírgula decimal e BOM
export function planilhaCsv({ colunas, linhas }) {
  const cel = (v, c) => {
    if (v === null || v === undefined) return ''
    let s = c.tipo === 'numero' && typeof v === 'number' ? String(v).replace('.', ',') : String(v)
    if (c.tipo !== 'numero' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`   // texto que o Excel leria como fórmula
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return `﻿${[colunas.map(c => cel(c.titulo, {})).join(';'), ...linhas.map(l => colunas.map(c => cel(l[c.chave], c)).join(';'))].join('\r\n')}\r\n`
}

// página para imprimir ou salvar em PDF (A4 deitado), com resumo, tabela e notas
// kpis: [[rótulo, valor]] em destaque; secoes: [{ titulo, pares?: [[rótulo, valor]], itens?: [texto], tom?: 'alerta'|'ok' }] antes da tabela
export function paginaPdf({ titulo, subtitulo = '', resumo = '', kpis = [], secoes = [], tituloTabela = '', colunas = [], linhas = [], notas = [], emitido = new Date() }) {
  const num = v => (typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 6 }) : xml(v ?? ''))
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xml(titulo)} · VAL Geomap</title>
<style>@page{size:A4 landscape;margin:9mm}body{font:11.5px/1.45 Arial,Helvetica,sans-serif;color:#1c2421;margin:18px auto;max-width:1180px;padding:0 16px}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;border-bottom:2px solid #0b6247;padding-bottom:8px;margin-bottom:10px}h1{font-size:18px;margin:0;color:#0b2b27}.sub{color:#5b6b66;font-size:12.5px;margin-top:2px}
.marca{font-weight:800;color:#0b6247;white-space:nowrap}.resumo{background:#f3f8f6;border:1px solid #dce8e4;border-radius:8px;padding:8px 10px;margin:0 0 10px;font-size:12.5px}
table{width:100%;border-collapse:collapse}th{font-size:9.5px;text-transform:uppercase;letter-spacing:.04em;color:#5b6b66;text-align:left;border-bottom:1.5px solid #1c2421;padding:4px 5px;vertical-align:bottom}
table{font-size:10.5px}td{border-bottom:1px solid #eef3f1;padding:3px 5px;vertical-align:top;overflow-wrap:anywhere}td.n,th.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td.cod{font:9.5px/1.35 Consolas,'Courier New',monospace;word-break:break-all;color:#33413d}td.nw{white-space:nowrap}tr.novo td{border-top:1.5px solid #c9d8d2}tr.novo td:first-child{font-weight:700;color:#0b2b27}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;margin:0 0 10px}.kpis div{border:1px solid #dce8e4;border-radius:8px;padding:6px 9px}.kpis span{display:block;color:#5b6b66;font-size:10px;text-transform:uppercase;letter-spacing:.04em}.kpis b{font-size:15px;color:#0b2b27}
.secoes{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:8px;margin:0 0 12px}.secao{border:1px solid #dce8e4;border-radius:8px;padding:7px 10px;break-inside:avoid}.secao h2{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#0b6247;margin:0 0 4px}.secao.alerta{border-color:#e7b7a8;background:#fdf5f2}.secao.alerta h2{color:#a3361b}
.secao dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:0}.secao dt{color:#5b6b66}.secao dd{margin:0;font-weight:600}.secao ul{margin:0;padding-left:16px}.secao li{margin:1px 0}.secao .links{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0}.secao .links a{border:1px solid #bcd3ca;border-radius:6px;padding:3px 8px;text-decoration:none;font-weight:700}td.anot{min-width:180px;border-bottom:1px solid #9fb3ab}h2.tab{font-size:12px;margin:4px 0 4px;color:#0b2b27}
a{color:#0b6247}.notas{color:#5b6b66;font-size:10.5px;margin-top:10px}.acoes{text-align:center;margin:0 0 12px}.acoes button{font:700 13px Arial;padding:8px 16px;border:0;border-radius:8px;background:#0b6247;color:#fff;cursor:pointer}
@media print{.acoes{display:none}.secoes{grid-template-columns:repeat(3,1fr)}body{margin:0;max-width:none;padding:0}thead{display:table-header-group}tr{break-inside:avoid}a{text-decoration:none}}</style></head><body>
<div class="acoes"><button onclick="print()">Imprimir ou salvar em PDF</button></div>
<header><div><h1>${xml(titulo)}</h1>${subtitulo ? `<div class="sub">${xml(subtitulo)}</div>` : ''}</div><div class="marca">VAL Geomap · ${xml(emitido.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }))}</div></header>
${resumo ? `<p class="resumo">${xml(resumo)}</p>` : ''}
${kpis.length ? `<div class="kpis">${kpis.map(([r, v]) => `<div><span>${xml(r)}</span><b>${num(v)}</b></div>`).join('')}</div>` : ''}
${secoes.length ? `<div class="secoes">${secoes.map(s => `<section class="secao${s.tom === 'alerta' ? ' alerta' : ''}"><h2>${xml(s.titulo)}</h2>${s.pares?.length ? `<dl>${s.pares.map(([r, v]) => `<dt>${xml(r)}</dt><dd>${num(v)}</dd>`).join('')}</dl>` : ''}${s.itens?.length ? `<ul>${s.itens.map(i => `<li>${xml(i)}</li>`).join('')}</ul>` : ''}${s.links?.length ? `<p class="links">${s.links.filter(l => /^(https:\/\/|\/api\/geo\/)/.test(l.url || '')).map(l => `<a href="${xml(l.url)}" target="_blank" rel="noopener">${xml(l.rotulo)}</a>`).join('')}</p>` : ''}</section>`).join('')}</div>` : ''}
${colunas.length ? `${tituloTabela ? `<h2 class="tab">${xml(tituloTabela)}</h2>` : ''}<table><thead><tr>${colunas.map(c => `<th${c.tipo === 'numero' ? ' class="n"' : ''}>${xml(c.titulo)}</th>`).join('')}</tr></thead>
<tbody>${linhas.map(l => `<tr${l.novo ? ' class="novo"' : ''}>${colunas.map(c => { const v = l[c.chave]; return c.tipo === 'link' && v ? `<td><a href="${xml(v)}">mapa</a></td>` : `<td${c.tipo === 'numero' ? ' class="n"' : c.classe ? ` class="${c.classe}"` : ''}>${num(v)}</td>` }).join('')}</tr>`).join('')}</tbody></table>` : ''}
<div class="notas">${notas.map(n => `<p>${xml(n)}</p>`).join('')}</div></body></html>`
}

// A resposta da VAL (um agente ou qualquer pergunta) numa página A4 retrato para imprimir ou salvar em PDF: o mesmo
// Markdown simples da tela (#### título, listas, **negrito**), sem as marcações de mapa, com os arquivos e os links
// de navegação no fim. Tudo escapado; só links do próprio Geomap ou do Google Maps.
export function paginaBriefing({ titulo = 'Resposta da VAL', pergunta = '', texto = '', arquivos = [], navegacao = [], emitido = new Date() }) {
  const inline = s => xml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  const linhas = String(texto).replace(/\s*\[\[[imepvu]:[^\]\s|]{1,80}\]\]/g, '').split('\n'), out = []
  let lista = null
  const fecha = () => { if (lista) { out.push(`<${lista.t}>${lista.itens.map(x => `<li>${inline(x)}</li>`).join('')}</${lista.t}>`); lista = null } }
  for (const l of linhas) {
    const t = l.trim(), ul = t.match(/^[-*•]\s+(.*)$/), ol = t.match(/^\d+[.)]\s+(.*)$/)
    if (ul || ol) { const tp = ul ? 'ul' : 'ol'; if (lista && lista.t !== tp) fecha(); (lista ||= { t: tp, itens: [] }).itens.push((ul || ol)[1]); continue }
    fecha()
    if (!t) continue
    const h = t.match(/^#{1,4}\s+(.*)$/)
    out.push(h ? `<h2>${inline(h[1])}</h2>` : `<p>${inline(t)}</p>`)
  }
  fecha()
  const seguro = u => /^(\/api\/geo\/|\/relatorio\.html|https:\/\/www\.google\.com\/maps\/)/.test(String(u || ''))
  const links = [...arquivos, ...navegacao].filter(a => seguro(a.url))
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xml(titulo)} · VAL Geomap</title>
<style>@page{size:A4;margin:12mm}body{font:12.5px/1.5 Arial,Helvetica,sans-serif;color:#1c2421;margin:18px auto;max-width:820px;padding:0 16px}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;border-bottom:2px solid #0b6247;padding-bottom:8px;margin-bottom:12px}h1{font-size:19px;margin:0;color:#0b2b27}
.pergunta{color:#5b6b66;font-size:12.5px;margin-top:3px}.marca{font-weight:800;color:#0b6247;white-space:nowrap;font-size:12px}
h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#0b6247;margin:14px 0 4px;border-bottom:1px solid #dce8e4;padding-bottom:2px}
p{margin:4px 0}ul,ol{margin:4px 0;padding-left:20px}li{margin:2px 0}b{color:#0b2b27}
.links{margin-top:14px;border-top:1px solid #dce8e4;padding-top:8px;display:flex;flex-wrap:wrap;gap:6px}.links a{border:1px solid #bcd3ca;border-radius:6px;padding:3px 8px;text-decoration:none;font-weight:700;color:#0b6247;font-size:11.5px}
.acoes{text-align:center;margin:0 0 12px}.acoes button{font:700 13px Arial;padding:8px 16px;border:0;border-radius:8px;background:#0b6247;color:#fff;cursor:pointer}
.notas{color:#5b6b66;font-size:10.5px;margin-top:12px}@media print{.acoes{display:none}body{margin:0;max-width:none;padding:0}h2{break-after:avoid}li{break-inside:avoid}a{text-decoration:none}}</style></head><body>
<div class="acoes"><button onclick="print()">Imprimir ou salvar em PDF</button></div>
<header><div><h1>${xml(titulo)}</h1>${pergunta ? `<div class="pergunta">Pedido: “${xml(pergunta)}”</div>` : ''}</div><div class="marca">VAL Geomap · ${xml(emitido.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }))}</div></header>
${out.join('\n')}
${links.length ? `<div class="links">${links.map(a => `<a href="${xml(a.url)}" target="_blank" rel="noopener">${xml(a.rotulo)}</a>`).join('')}</div>` : ''}
<div class="notas"><p>Gerado pela VAL com a base do Geomap (cadastros públicos, Banco Central, IBGE, CONAB, MapBiomas, IBAMA). Nomes de donos são pistas; mercado e potencial são estimativas. Confirme com o produtor antes de decidir.</p></div></body></html>`
}
