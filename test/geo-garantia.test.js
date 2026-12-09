import test from 'node:test'
import assert from 'node:assert/strict'
import { analisarMatricula } from '../server/geo-matricula.js'
import { avaliarGarantia, somarGarantias, hectaresPorAptidao, valorDaTerra, vtnDaCategoria } from '../server/geo-garantia.js'

// leitura fictícia (nomes inventados), no formato da saída do Claude
const ato = (ato, data, tipo, resumo, valor = null) => ({ ato, data, tipo, resumo, valor, moeda: valor ? 'R$' : '', partes: [], cancelaAtos: [] })
const onus = o => ({ ato: '', tipo: 'outro', documento: '', descricao: '', credor: '', devedor: '', valor: null, moeda: 'R$', titulo: '', grau: '', areaHa: null, dataRegistro: '', vencimento: '', processo: '', cancelado: false, canceladoPor: '', ...o })
const dono = o => ({ nome: 'Fulano de Tal', tipo: 'pessoa', fracao: '', percentual: 100, conjuge: '', regimeBens: '', atoAquisicao: 'R-1', formaAquisicao: 'compra e venda', dataAquisicao: '2008-04-10', valorAquisicao: 0, ...o })
const HOJE = '2026-12-09'
const leitura = ({ onus: on = [], atos = [], donos = [dono()], imovel = {} } = {}) => analisarMatricula({ ehMatricula: true, legibilidade: 'boa', observacaoLeitura: '',
  imovel: { matricula: '6.919', cartorio: 'Registro de Imóveis de Exemplo', cns: '00.000-0', municipio: 'Santo Ângelo', uf: 'RS', descricao: 'Uma fração de campo e matos', rural: true, areaHa: 56.44, areaTexto: '56,44 ha', georreferenciado: true, encerrada: false, dataCertidao: '2026-12-01', ...imovel },
  atos, proprietarios: donos, onus: on, alertas: [] }, { hoje: HOJE })
const VTN = { ano: 2026, lavouraBoa: 15000, lavouraRegular: 12000, lavouraRestrita: 10000, pastagemPlantada: 9000, silviculturaOuPastagemNatural: 8000, preservacao: 5000, informadoPor: 'município' }
const USO = { base: 'imovel', grupos: { lavoura: 40, campo: 10, mata: 6.44 }, declividade: [20, 15, 10, 5, 4, 2.44], areaHa: 56.44, rotulo: 'SIGEF Fazenda Exemplo' }
const avaliar = (l, extra = {}) => avaliarGarantia({ laudo: l, vtn: VTN, uso: USO, hoje: HOJE, ...extra })

test('garantia: a lavoura fica no terreno mais plano e o VTN vale por aptidão', () => {
  // 40 ha de lavoura; 35 ha entre 0 e 8% (boa), 15 ha entre 8 e 20% (regular): 35 boa + 5 regular
  const h = hectaresPorAptidao(56.44, USO.grupos, USO.declividade)
  assert.deepEqual(Object.fromEntries(Object.entries(h).map(([k, v]) => [k, Math.round(v * 100) / 100])), { lavouraBoa: 35, lavouraRegular: 5, lavouraRestrita: 0, pastagemPlantada: 0, silviculturaOuPastagemNatural: 10, preservacao: 6.44 })
  // sem relevo: toda a lavoura como aptidão regular; grupos em outra escala viram proporção da área
  const s = hectaresPorAptidao(100, { lavoura: 600, pastagem: 200, mosaico: 100, mata: 100 })
  assert.deepEqual([s.lavouraBoa, s.lavouraRegular, s.pastagemPlantada, s.preservacao], [0, 60, 30, 10])
  // categoria que o município não informou: usa a vizinha
  assert.equal(vtnDaCategoria({ lavouraRegular: 11000 }, 'lavouraBoa'), 11000); assert.equal(vtnDaCategoria({}, 'preservacao'), 0)
  const v = valorDaTerra(56.44, USO.grupos, USO.declividade, VTN)
  assert.equal(v.reais, 35 * 15000 + 5 * 12000 + 10 * 8000 + Math.round(6.44 * 5000)); assert.equal(v.porHa, Math.round(v.reais / 56.44)); assert.equal(v.relevo, true)
  assert.equal(valorDaTerra(0, USO.grupos, null, VTN), null); assert.equal(valorDaTerra(10, {}, null, VTN), null); assert.equal(valorDaTerra(10, USO.grupos, null, null), null)
})

test('garantia: o exemplo da tela (CPR com hipoteca vencida sem baixa) e a margem', () => {
  const l = leitura({ atos: [ato('R-7', '2022-01-20', 'hipoteca', 'Hipoteca cedular de primeiro grau em garantia da CPR ao Banco do Brasil', 300000)],
    onus: [onus({ ato: 'R-7', tipo: 'hipoteca', documento: 'CPR', credor: 'Banco do Brasil S.A', valor: 300000, titulo: '22/00001-1', grau: '1º', vencimento: '2023-01-15' })],
    donos: [dono({ conjuge: 'Beltrana de Tal', regimeBens: 'comunhão parcial de bens' })] })
  const g = avaliar(l)
  assert.equal(g.veredito, 'ressalvas'); assert.equal(g.rotulo, 'Aceitar com ressalvas')
  assert.equal(g.valor.reais, 697200); assert.equal(g.valor.base, 'imovel'); assert.equal(g.valor.areaDaMatricula, true)
  assert.equal(g.onus.somaVigente, 0); assert.equal(g.onus.somaVencida, 300000); assert.equal(g.comprometido, 300000); assert.equal(g.comprometidoPct, 43)
  assert.equal(g.limite, Math.round(697200 * 0.6)); assert.equal(g.margem, 418320 - 300000); assert.equal(g.margemSeBaixar, 418320)
  assert.equal(g.proximoGrau, 2)
  const txt = g.pontos.map(p => `${p.nivel}|${p.tema}|${p.texto}`).join('\n')
  assert.match(txt, /^ressalva\|grau\|Já tem 1 hipoteca sem baixa na matrícula: uma nova seria de 2º grau \(Código Civil, art\. 1\.476\)/m)
  assert.match(txt, /^ressalva\|baixa\|1 ônus vencido sem baixa \(R\$ 300\.000: R-7 venc\. 15\/01\/2023\)/m)
  assert.match(txt, /^ressalva\|conjuge\|Fulano de Tal é casado\(a\) \(comunhão parcial de bens\): o cônjuge assina/m)
  assert.doesNotMatch(txt, /certidao|cedula/, 'certidão de 8 dias e CPR (não cédula rural) não geram aviso')
  assert.match(g.resumo, /^Terra nua estimada em R\$ 697\.200 \(56,44 ha × VTN 2026 da Receita\); ônus que pesam: R\$ 300\.000 \(43%\), dos quais R\$ 300\.000 vencidos sem baixa; margem até 60%: R\$ 118\.320\. Aceitar com ressalvas \(3 ressalvas\)\.$/)
  // outro percentual de crédito
  assert.equal(avaliar(l, { ltv: 80 }).margem, Math.round(697200 * 0.8) - 300000); assert.equal(avaliar(l, { ltv: 5 }).ltv, 10, 'percentual fica entre 10 e 100')
})

test('garantia: o que impede (alienação fiduciária, penhora, inalienabilidade, espólio, promessa)', () => {
  const af = avaliar(leitura({ onus: [onus({ ato: 'R-3', tipo: 'alienacao_fiduciaria', credor: 'Banco Alfa', valor: 200000, vencimento: '2030-01-01' })] }))
  assert.equal(af.veredito, 'inapta'); assert.equal(af.proximoGrau, null); assert.match(af.pontos[0].texto, /^Alienação fiduciária \(R-3, Banco Alfa\): o imóvel é do credor até a quitação.*Lei 14\.711\/2023/)
  assert.equal(af.onus.somaVigente, 200000)
  const pen = avaliar(leitura({ onus: [onus({ ato: 'R-4', tipo: 'penhora', credor: 'Cooperativa Gama', valor: 80000, processo: '5001234-56.2026.8.21.0029' })] }))
  assert.equal(pen.veredito, 'inapta'); assert.match(pen.pontos[0].texto, /^Penhora ativa \(R-4, Cooperativa Gama\), processo 5001234-56\.2026\.8\.21\.0029: a área responde por dívida em juízo/)
  const inal = avaliar(leitura({ atos: [ato('AV-2', '2010-01-01', 'clausula_restritiva', 'Doação com cláusula de inalienabilidade vitalícia')], onus: [onus({ ato: 'AV-2', tipo: 'clausula_restritiva' })] }))
  assert.equal(inal.veredito, 'inapta'); assert.match(inal.pontos[0].texto, /^Cláusula de inalienabilidade \(AV-2\): bem que não pode ser vendido não pode ser hipotecado/)
  const outraClausula = avaliar(leitura({ onus: [onus({ ato: 'AV-2', tipo: 'clausula_restritiva', descricao: 'Cláusula de incomunicabilidade' })] }))
  assert.equal(outraClausula.veredito, 'ressalvas'); assert.match(outraClausula.pontos[0].texto, /^Cláusula de incomunicabilidade \(AV-2\): peça análise jurídica/)
  const esp = avaliar(leitura({ donos: [dono({ nome: 'Espólio de Rosa Teste', tipo: 'espolio', percentual: 50 }), dono({ percentual: 50 })] }))
  assert.equal(esp.veredito, 'inapta'); assert.match(esp.pontos.map(p => p.texto).join(' '), /Espólio de Rosa Teste faleceu.*Condomínio de 2 donos: a área inteira só vai em garantia com todos assinando/)
  assert.equal(avaliar(leitura({ onus: [onus({ ato: 'R-5', tipo: 'promessa_venda', credor: 'Comprador X', valor: 500000 })] })).veredito, 'inapta')
  assert.equal(avaliar(leitura({ imovel: { encerrada: true } })).veredito, 'inapta')
  // usufruto e arrendamento pedem cuidado, não impedem; ônus sem valor avisa que a margem pode ser menor
  const us = avaliar(leitura({ onus: [onus({ ato: 'R-2', tipo: 'usufruto', credor: 'Maria Teste' }), onus({ ato: 'R-6', tipo: 'arrendamento', credor: 'Arrendatário Y', vencimento: '2029-06-30' }), onus({ ato: 'R-8', tipo: 'hipoteca', credor: 'Banco Beta', grau: '2º' })] }))
  assert.equal(us.veredito, 'ressalvas'); assert.equal(us.proximoGrau, 3, 'hipoteca de 2º grau em vigor: a próxima é de 3º')
  const t = us.pontos.map(p => p.texto).join('\n')
  assert.match(t, /Usufruto de Maria Teste \(R-2\): sem o usufrutuário, a garantia pega só a nua-propriedade/); assert.match(t, /Arrendamento ou parceria registrado \(R-6, Arrendatário Y\) até 30\/06\/2029: o contrato continua valendo/)
  assert.match(t, /1 ônus sem valor no ato \(R-8\): a margem pode ser menor/)
})

test('garantia: matrícula limpa, cédula rural, certidão velha, base e soma do produtor', () => {
  const limpa = avaliar(leitura())
  assert.equal(limpa.veredito, 'apta'); assert.equal(limpa.pontos.length, 0); assert.equal(limpa.margem, limpa.limite); assert.equal(limpa.proximoGrau, 1); assert.match(limpa.resumo, /nenhum ônus com valor pesando; margem até 60%/)
  // cédula rural com hipoteca (vigente): conta no grau e avisa da anuência para vender (DL 167/1967)
  const ced = avaliar(leitura({ atos: [ato('R-4', '2024-06-01', 'cedula_credito', 'Cédula rural hipotecária ao Banco Beta', 400000)], onus: [onus({ ato: 'R-4', tipo: 'cedula_credito', credor: 'Banco Beta', valor: 400000, titulo: 'CRH 40/00123', vencimento: '2028-06-30' })],
    imovel: { dataCertidao: '2026-09-01' } }))
  assert.equal(ced.proximoGrau, 2); assert.equal(ced.onus.somaVigente, 400000); assert.equal(ced.margem, 18320)
  assert.match(ced.pontos.map(p => p.texto).join('\n'), /Decreto-Lei 167\/1967, art\. 59[\s\S]*Certidão de 01\/09\/2026, com 99 dias/)
  // cédula com penhor (não hipoteca): não conta no grau
  const penhor = avaliar(leitura({ atos: [ato('R-4', '2024-06-01', 'cedula_credito', 'Cédula rural pignoratícia, penhor da safra', 100000)], onus: [onus({ ato: 'R-4', tipo: 'cedula_credito', credor: 'Banco Beta', valor: 100000, vencimento: '2027-05-30' })] }))
  assert.equal(penhor.proximoGrau, 1)
  // ônus maior que a terra: sem margem
  const cheio = avaliar(leitura({ onus: [onus({ ato: 'R-9', tipo: 'hipoteca', credor: 'Banco Z', valor: 900000, vencimento: '2031-01-01' })] }))
  assert.equal(cheio.margem, 0); assert.match(cheio.pontos.map(p => p.texto).join(' '), /Os ônus somam R\$ 900\.000, mais que a terra nua estimada \(R\$ 697\.200\): não sobra margem/)
  // sem imóvel ligado: uso médio do município; sem VTN: sem valor, mas com o parecer
  assert.equal(avaliar(leitura(), { uso: { ...USO, base: 'municipio', areaHa: 0 } }).valor.base, 'municipio')
  // município que não informa o VTN: o motor manda a média dos vizinhos, e o resumo diz isso
  const viz = avaliar(leitura(), { vtn: { ...VTN, informadoPor: 'estimado pelos vizinhos', vizinhos: [{ municipio: 'Vizinho A', km: 18 }] } })
  assert.deepEqual(viz.valor.vizinhos, [{ municipio: 'Vizinho A', km: 18 }]); assert.match(viz.resumo, /VTN 2026 dos municípios vizinhos, porque o município não informa à Receita/)
  assert.equal(limpa.valor.vizinhos, null)
  const semVtn = avaliar(leitura(), { vtn: null })
  assert.equal(semVtn.valor, null); assert.equal(semVtn.margem, null); assert.equal(semVtn.veredito, 'apta'); assert.match(semVtn.resumo, /^Sem o VTN do município ou a área/)
  assert.equal(avaliarGarantia({ laudo: null }), null)
  // soma: a margem só conta as matrículas que podem ir em garantia
  const af = avaliar(leitura({ onus: [onus({ ato: 'R-3', tipo: 'alienacao_fiduciaria', credor: 'Banco Alfa', valor: 200000 })] }))
  const s = somarGarantias([limpa, ced, af, null])
  assert.deepEqual([s.matriculas, s.apta, s.ressalvas, s.inapta], [3, 1, 1, 1])
  assert.equal(s.valor, 697200 * 3); assert.equal(s.comprometido, 600000); assert.equal(s.margem, limpa.margem + ced.margem); assert.equal(s.valorUtil, 697200 * 2); assert.equal(s.areaHa, 169.32)
})
