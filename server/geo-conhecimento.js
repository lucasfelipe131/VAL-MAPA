// Base de conhecimento da VAL: os conceitos que a equipe comercial usa no dia a dia (terra, crédito, garantias,
// regularização ambiental, EUDR, mercado de grãos, calendário) e o "como fazer" do próprio Geomap, cada um com a fonte.
// Roda no servidor, sem modelo de linguagem: a pergunta é comparada com os termos de cada verbete e o melhor responde.
// Texto curto e prático; lei e número citados são a referência para conferir, não parecer jurídico.

export const TEMAS = {
  fundiario: 'Terra e registro', credito: 'Crédito rural', garantia: 'Garantias', ambiental: 'Ambiental e EUDR',
  mercado: 'Mercado e produção', geomap: 'Como usar o Geomap'
}

export const CONHECIMENTO = [
  // ------------------------------------------------------------------ terra e registro
  { id: 'car', tema: 'fundiario', titulo: 'CAR (Cadastro Ambiental Rural)', termos: ['car', 'cadastro ambiental rural', 'sicar', 'recibo do car', 'car suspenso', 'car cancelado', 'car pendente', 'car ativo'],
    texto: 'Registro eletrônico, obrigatório e **autodeclarado** de todo imóvel rural, com o perímetro, a reserva legal, as APPs e o uso do solo. Serve para a regularização ambiental (PRA), e o banco só pode dar crédito rural a imóvel inscrito no CAR.\n- **Não prova propriedade** e a consulta pública não traz o nome do dono.\n- Situações: ativo, pendente (falta análise ou correção), suspenso ou cancelado. CAR suspenso ou cancelado trava crédito e pesa na EUDR.\n- No Geomap, cada CAR do RS é uma área com potencial, triagem socioambiental e o crédito do SICOR.',
    fonte: 'Lei 12.651/2012 (Código Florestal), arts. 29 e 78-A', veja: ['sigef', 'reserva-legal', 'dono-imovel'] },
  { id: 'sigef', tema: 'fundiario', titulo: 'SIGEF e georreferenciamento', termos: ['sigef', 'georreferenciamento', 'georreferenciado', 'certificacao do incra', 'parcela certificada', 'parcela sigef', 'geo do imovel'],
    texto: 'Sistema do INCRA que **certifica o georreferenciamento** do imóvel: os vértices medidos por profissional credenciado, sem sobreposição com as parcelas vizinhas.\n- A certificação é exigida para desmembrar, remembrar, parcelar e transferir imóvel rural (os prazos foram escalonados pelo tamanho do imóvel).\n- A parcela certificada traz o nome do detentor declarado: no Geomap, é a principal pista do nome do dono.',
    fonte: 'Lei 10.267/2001; Lei 6.015/1973, art. 176, §§ 3º e 4º; Decreto 4.449/2002', veja: ['car', 'matricula', 'dono-imovel'] },
  { id: 'ccir', tema: 'fundiario', titulo: 'CCIR (Certificado de Cadastro de Imóvel Rural)', termos: ['ccir', 'certificado de cadastro', 'sncr', 'cadastro do incra'],
    texto: 'Documento do INCRA (Sistema Nacional de Cadastro Rural) que mostra que o imóvel está cadastrado e com a taxa paga. **Não prova propriedade.**\n- Sem o CCIR, o cartório não registra venda, hipoteca, arrendamento ou desmembramento de imóvel rural.\n- Na análise de garantia, peça o CCIR do ano junto com a certidão da matrícula e o ITR.',
    fonte: 'Lei 4.947/1966, art. 22; Lei 5.868/1972', veja: ['matricula', 'itr-vtn', 'documentos-credito'] },
  { id: 'itr-vtn', tema: 'fundiario', titulo: 'ITR e VTN (valor da terra nua)', termos: ['itr', 'vtn', 'valor da terra nua', 'terra nua', 'ditr', 'valor da terra', 'preco da terra', 'quanto vale a terra'],
    texto: 'O **ITR** é o imposto federal anual sobre a terra nua do imóvel rural, declarado na DITR. O **VTN** é o valor por hectare da terra sem benfeitorias, lavouras ou matas.\n- Cada município informa à Receita o VTN por aptidão: lavoura boa, regular e restrita, pastagem plantada, silvicultura ou pastagem natural e preservação.\n- O Geomap usa o VTN 2026 na garantia da matrícula e no Panorama. Costuma ficar **abaixo do mercado**; quando o município não informa, usa a média dos vizinhos que informam.',
    fonte: 'Lei 9.393/1996; IN RFB 1.877/2019', veja: ['ltv', 'garantia-geomap'] },
  { id: 'matricula', tema: 'fundiario', titulo: 'Matrícula do imóvel', termos: ['matricula', 'certidao de matricula', 'certidao de onus', 'onus reais', 'registro de imoveis', 'cartorio de registro', 'averbacao', 'cns', 'r-1', 'av-1', 'baixa na matricula'],
    texto: 'É o registro do imóvel no **Cartório de Registro de Imóveis**: descrição, área, dono e todos os atos.\n- **R** (registro): compra e venda, hipoteca, cédula, penhora, alienação fiduciária. **AV** (averbação): baixa (cancelamento), casamento, georreferenciamento, reserva legal.\n- A certidão atualizada (em escritura, a de ônus reais com até 30 dias) é a prova de quem é o dono e do que pesa sobre o imóvel. O **CNS** é o código do cartório no CNJ.\n- No Geomap, o botão **Matrícula** lê a certidão e monta o laudo, a ficha "Pronto para o cadastro" e a garantia.',
    fonte: 'Lei 6.015/1973 (Registros Públicos); Lei 7.433/1985', veja: ['hipoteca', 'geomap-matricula', 'constricoes'] },
  { id: 'modulo-fiscal', tema: 'fundiario', titulo: 'Módulo fiscal e porte do imóvel', termos: ['modulo fiscal', 'modulos fiscais', 'porte do imovel', 'minifundio', 'pequena propriedade', 'media propriedade', 'grande propriedade', 'mf'],
    texto: 'O **módulo fiscal** é a área em hectares que o INCRA fixa para cada município. Ele define o porte do imóvel:\n- minifúndio: abaixo de 1 módulo; **pequena**: de 1 a 4; **média**: de 4 a 15; **grande**: acima de 15 módulos fiscais.\n- O porte muda regras do Código Florestal (até 4 módulos tem tratamento diferenciado) e entra no enquadramento do Pronaf.\n- No Geomap, o porte de cada área e de cada produtor sai dos módulos do município.',
    fonte: 'Lei 6.746/1979; Lei 8.629/1993, art. 4º', veja: ['pronaf-pronamp', 'reserva-legal'] },
  { id: 'reserva-legal', tema: 'fundiario', titulo: 'Reserva legal', termos: ['reserva legal', 'rl', 'compensacao de reserva', 'cra', 'cota de reserva'],
    texto: 'Parte do imóvel com vegetação nativa que precisa ser mantida: **20% da área no RS** (fora da Amazônia Legal).\n- Pode ser compensada (Cota de Reserva Ambiental, área em unidade de conservação, outra área no mesmo bioma).\n- Imóvel de até 4 módulos fiscais que tinha menos em 22/07/2008 fica com a vegetação que existia naquela data.\n- O registro no CAR substitui a averbação na matrícula.',
    fonte: 'Lei 12.651/2012, arts. 12, 18, 66 e 67', veja: ['app', 'car', 'consolidada'] },
  { id: 'app', tema: 'fundiario', titulo: 'APP (área de preservação permanente)', termos: ['app', 'area de preservacao permanente', 'mata ciliar', 'margem de rio', 'nascente', 'beira de rio'],
    texto: 'Faixas protegidas por lei mesmo dentro da propriedade privada, por exemplo:\n- margem de rio: 30 m para rio com menos de 10 m de largura (mais, nos rios largos); entorno de nascente: 50 m;\n- encostas com mais de 45° e topos de morro.\n- Em área rural consolidada até 22/07/2008 vale a recomposição reduzida, que depende do tamanho do imóvel.',
    fonte: 'Lei 12.651/2012, arts. 4º e 61-A', veja: ['reserva-legal', 'consolidada'] },
  { id: 'consolidada', tema: 'fundiario', titulo: 'Área rural consolidada (22/07/2008)', termos: ['area rural consolidada', 'area consolidada', 'consolidada', '22 de julho de 2008', '2008'],
    texto: 'Área ocupada com uso agropecuário, edificação ou benfeitoria **antes de 22/07/2008**: pode continuar em uso, com regras próprias de recomposição de APP e reserva legal.\n- O Geomap estima pelo MapBiomas de 2008 quanto de cada imóvel já era agropecuário naquele ano e o que foi aberto depois (o alerta "2008" no cartão).',
    fonte: 'Lei 12.651/2012, art. 3º, IV, e art. 61-A', veja: ['mapbiomas-prodes', 'app'] },
  { id: 'arrendamento', tema: 'fundiario', titulo: 'Arrendamento e parceria rural', termos: ['arrendamento', 'arrendatario', 'arrendar', 'parceria rural', 'parceiro', 'terra arrendada', 'contrato de arrendamento'],
    texto: 'No **arrendamento**, quem planta paga aluguel ao dono; na **parceria**, dono e produtor dividem a produção e os riscos.\n- Prazo mínimo de 3 anos para lavoura temporária e direito de preferência do arrendatário se a terra for vendida.\n- Para quem compra grão ou dá prazo: o vendedor é quem planta. Peça o contrato e veja se ele permite dar a safra em garantia; a terra do dono não garante a dívida do arrendatário.',
    fonte: 'Lei 4.504/1964 (Estatuto da Terra), arts. 92 a 96; Decreto 59.566/1966', veja: ['penhor-rural', 'cpr'] },
  { id: 'dono-imovel', tema: 'fundiario', titulo: 'Quem é o dono de uma área?', termos: ['dono', 'dono da area', 'dono do imovel', 'proprietario', 'quem e o dono', 'de quem e', 'nome do dono'],
    texto: 'O CAR **não publica o nome do dono**. As pistas que o Geomap junta:\n- nome da parcela no SIGEF; estabelecimento do Censo 2022 (nome anotado pelo recenseador); responsável por outorga de água (ANA); empresas do agro (CNPJ); matrículas já lidas.\n- São pistas, não prova: o nome pode ser do arrendatário ou de parente. Prova mesmo é a **certidão da matrícula**. Confirme com o produtor.',
    fonte: 'Geomap; Lei 6.015/1973', veja: ['matricula', 'sigef', 'geomap-vincular'] },

  // ------------------------------------------------------------------ crédito rural
  { id: 'credito-rural', tema: 'credito', titulo: 'Crédito rural, MCR e SICOR', termos: ['credito rural', 'mcr', 'manual de credito rural', 'sicor', 'custeio', 'investimento', 'comercializacao', 'financiamento rural', 'recursos controlados', 'recursos livres'],
    texto: 'Financiamento com regras do Banco Central (**Manual de Crédito Rural**) para **custeio** (a lavoura do ano), **investimento** (máquinas, armazém, irrigação, correção de solo), **comercialização** e industrialização, com recursos controlados (juros do Plano Safra) ou livres.\n- Cada operação vai para o **SICOR**; os microdados públicos ligam a operação ao CAR do imóvel financiado, sem identificar o tomador.\n- É daí que o Geomap tira o crédito vencendo por produtor. Vencimento é a data contratada: renegociação e pagamento antecipado não aparecem.',
    fonte: 'Lei 4.829/1965; Manual de Crédito Rural (Banco Central); SICOR', veja: ['plano-safra', 'pronaf-pronamp', 'cedula-rural'], experimente: 'Quem tem custeio de soja vencendo até junho em São Luiz Gonzaga?' },
  { id: 'plano-safra', tema: 'credito', titulo: 'Plano Safra', termos: ['plano safra', 'ano safra', 'juros do plano safra', 'taxa do plano safra'],
    texto: 'Pacote anual do governo federal com o volume e os juros do crédito rural controlado. É anunciado em junho/julho e vale de **1º de julho a 30 de junho** do ano seguinte; define limites e taxas do Pronaf, do Pronamp e dos demais produtores.',
    fonte: 'MAPA e MDA; resoluções do Conselho Monetário Nacional', veja: ['credito-rural', 'pronaf-pronamp'] },
  { id: 'pronaf-pronamp', tema: 'credito', titulo: 'Pronaf e Pronamp', termos: ['pronaf', 'pronamp', 'agricultura familiar', 'caf', 'dap', 'medio produtor'],
    texto: '- **Pronaf**: linha da agricultura familiar (com CAF, antiga DAP; até 4 módulos fiscais e renda dentro do limite do Plano Safra), com os menores juros.\n- **Pronamp**: linha do médio produtor, com teto de renda bruta anual definido no Plano Safra.\n- Os demais tomam crédito rural com os juros "empresariais". O programa de cada operação aparece no SICOR.',
    fonte: 'Lei 11.326/2006; Manual de Crédito Rural (capítulos do Pronaf e do Pronamp)', veja: ['plano-safra', 'modulo-fiscal'] },
  { id: 'cedula-rural', tema: 'credito', titulo: 'Cédulas de crédito rural (CRP, CRH, CRPH, NCR)', termos: ['cedula rural', 'cedula de credito rural', 'crp', 'crh', 'crph', 'ncr', 'nota de credito rural', 'cedula pignoraticia', 'cedula hipotecaria'],
    texto: 'Títulos do financiamento rural bancário:\n- **CRP** (pignoratícia, com penhor), **CRH** (hipotecária), **CRPH** (pignoratícia e hipotecária) e **NCR** (nota de crédito rural, sem garantia real).\n- São registradas no Cartório de Registro de Imóveis e ficam na matrícula até a baixa; a hipoteca cedular segue o grau de registro.',
    fonte: 'Decreto-Lei 167/1967', veja: ['hipoteca', 'penhor-rural', 'matricula'] },
  { id: 'cpr', tema: 'credito', titulo: 'CPR (Cédula de Produto Rural)', termos: ['cpr', 'cedula de produto rural', 'cpr fisica', 'cpr financeira', 'cpr verde', 'adiantamento de safra', 'venda antecipada'],
    texto: 'Título em que o produtor promete **entregar produto** (CPR **física**) ou **pagar o valor do produto em dinheiro** (CPR **financeira**).\n- É o instrumento do barter, do adiantamento de safra e da venda antecipada; pode levar garantia (hipoteca, penhor, alienação fiduciária).\n- Precisa ser registrada ou depositada em entidade autorizada pelo Banco Central; a garantia real também vai ao cartório de imóveis.\n- Na física, o risco é a entrega: veja o custeio bancário que vence antes da colheita e se a mesma safra já não está prometida.',
    fonte: 'Lei 8.929/1994, alterada pela Lei 13.986/2020', veja: ['barter', 'penhor-rural', 'hipoteca'] },
  { id: 'barter', tema: 'credito', titulo: 'Barter (troca de insumo por grão)', termos: ['barter', 'troca de insumo', 'troca por grao', 'troca de insumos', 'pagar em sacas', 'pagamento em grao'],
    texto: 'O produtor recebe o insumo agora (semente, fertilizante, defensivo) e paga em **sacas na colheita**, a um preço travado.\n- Normalmente é formalizado com **CPR física** e garantia (penhor da safra, hipoteca ou alienação fiduciária).\n- Cuidados: custeio bancário vencendo antes da colheita, área embargada (grão que não pode ser comprado), garantia já comprometida e a mesma safra prometida a outro comprador.\n- No Geomap, o **Agente de Crédito** junta o crédito em aberto, as garantias e os impedimentos do produtor.',
    fonte: 'Prática de mercado; Lei 8.929/1994', veja: ['cpr', 'agentes'], experimente: 'Posso fazer barter com o Costa Beber?' },
  { id: 'proagro-psr', tema: 'credito', titulo: 'Proagro e seguro rural (PSR)', termos: ['proagro', 'seguro rural', 'psr', 'subvencao ao premio', 'seguro agricola', 'proagro mais'],
    texto: '- **Proagro**: seguro público do custeio; cobre a parcela financiada quando há perda por clima, pragas ou doenças sem controle. Só vale para operação de crédito rural.\n- **PSR** (Programa de Subvenção ao Prêmio do Seguro Rural, do MAPA): o governo paga parte do prêmio do seguro privado.\n- Os dois exigem plantio dentro da janela do ZARC.',
    fonte: 'Lei 5.969/1973; Lei 10.823/2003; Manual de Crédito Rural', veja: ['zarc', 'credito-rural'] },
  { id: 'funrural', tema: 'credito', titulo: 'Funrural na compra de grão', termos: ['funrural', 'contribuicao previdenciaria', 'senar', 'retencao na compra', 'desconto do funrural'],
    texto: 'Contribuição previdenciária sobre a receita da venda da produção rural. Quando a empresa compra de **produtor pessoa física**, ela é a responsável por **reter e recolher** a contribuição (com o Senar) sobre o valor da nota.\n- O produtor pode optar por contribuir pela folha em vez da receita: peça a declaração de opção do ano.\n- As alíquotas mudam por lei; confira com o fiscal antes de fechar o preço líquido.',
    fonte: 'Lei 8.212/1991, arts. 25 e 30; Lei 13.606/2018', veja: ['saca'] },
  { id: 'documentos-credito', tema: 'credito', titulo: 'Documentos para dar prazo ou fazer barter', termos: ['documentos', 'documentacao', 'cadastro do produtor', 'o que pedir', 'quais documentos', 'documentos para credito', 'ficha cadastral'],
    texto: 'O pacote usual para venda a prazo, barter ou CPR com garantia:\n- certidão da matrícula atualizada (ônus reais), **CCIR** do ano e recibo do **ITR**; recibo do **CAR**;\n- inscrição estadual de produtor e documentos pessoais (e do cônjuge, se for dar imóvel em garantia);\n- contrato de arrendamento ou parceria quando a terra não é dele;\n- certidões negativas que a política de crédito da empresa pedir.\n- O Geomap ajuda: a leitura da matrícula sai com os campos prontos para o cadastro e com a garantia.',
    fonte: 'Prática de mercado; Lei 4.947/1966; Código Civil, art. 1.647', veja: ['matricula', 'ccir', 'garantia-geomap'] },

  // ------------------------------------------------------------------ garantias
  { id: 'hipoteca', tema: 'garantia', titulo: 'Hipoteca e grau da hipoteca', termos: ['hipoteca', 'hipotecas', 'segundo grau', 'primeiro grau', '2o grau', '1o grau', 'grau da hipoteca', 'hipotecar', 'hipoteca cedular', 'hipoteca vencida'],
    texto: 'Garantia real sobre o imóvel, registrada na matrícula: se a dívida não for paga, o credor executa e o imóvel vai a leilão.\n- O mesmo imóvel pode ter várias hipotecas: a de **2º grau** só recebe depois de paga a de 1º.\n- Hipoteca vencida continua na matrícula até a **baixa** (averbação do cancelamento); por isso o Geomap separa "vencida sem baixa".\n- Casado precisa da autorização do cônjuge para hipotecar, salvo no regime de separação absoluta de bens.',
    fonte: 'Código Civil, arts. 1.473 a 1.505 (grau: art. 1.476) e art. 1.647', veja: ['alienacao-fiduciaria', 'ltv', 'garantia-geomap'] },
  { id: 'alienacao-fiduciaria', tema: 'garantia', titulo: 'Alienação fiduciária de imóvel', termos: ['alienacao fiduciaria', 'fiduciaria', 'af', 'propriedade fiduciaria', 'consolidacao da propriedade'],
    texto: 'O produtor transfere a propriedade ao credor até quitar a dívida; se não pagar, a execução é **extrajudicial**, no cartório, e mais rápida que a da hipoteca.\n- Enquanto vigora, o imóvel não serve para outra garantia comum. Desde 2023 a lei admite a alienação fiduciária "superveniente", que só vale depois de extinta a primeira.',
    fonte: 'Lei 9.514/1997, arts. 22 a 27; Lei 14.711/2023', veja: ['hipoteca', 'garantia-geomap'] },
  { id: 'penhor-rural', tema: 'garantia', titulo: 'Penhor rural (agrícola e pecuário)', termos: ['penhor', 'penhor rural', 'penhor agricola', 'penhor de safra', 'penhor pecuario', 'penhor de maquinas', 'safra em garantia'],
    texto: 'Garantia sobre bens móveis do campo, que continuam com o produtor: **agrícola** (a safra futura ou colhida, máquinas e implementos) e **pecuário** (o rebanho).\n- É registrado no Cartório de Registro de Imóveis onde estão os bens.\n- Não pesa sobre a terra, mas a mesma safra não deve garantir duas dívidas: pergunte e veja as cédulas na matrícula.',
    fonte: 'Código Civil, arts. 1.438 a 1.446; Decreto-Lei 167/1967', veja: ['cpr', 'cedula-rural'] },
  { id: 'ltv', tema: 'garantia', titulo: 'LTV e margem livre de garantia', termos: ['ltv', 'loan to value', 'margem livre', 'margem de garantia', 'quanto da terra', 'percentual da garantia', 'cobertura da garantia'],
    texto: 'O **LTV** diz quanto do valor da garantia pode virar crédito. Com 60%, uma terra de R$ 1 milhão garante até R$ 600 mil; a **margem livre** é esse limite menos os ônus que já pesam (hipotecas, cédulas, alienação fiduciária, penhoras).\n- O Geomap usa 60% por padrão e deixa mudar de 10% a 100% na seção Garantia do laudo da matrícula (ou "garantias do Fulano com 70%").',
    fonte: 'Geomap (regra ajustável pela política de crédito)', veja: ['garantia-geomap', 'itr-vtn', 'hipoteca'], experimente: 'Garantias da carteira' },
  { id: 'constricoes', tema: 'garantia', titulo: 'Penhora, arresto, indisponibilidade e cláusulas', termos: ['penhora', 'arresto', 'sequestro', 'indisponibilidade', 'cnib', 'inalienabilidade', 'impenhorabilidade', 'usufruto', 'clausula de inalienabilidade', 'bloqueio judicial'],
    texto: '- **Penhora, arresto e sequestro**: bloqueios judiciais registrados na matrícula; o imóvel pode ir a leilão por outra dívida. Não aceite como garantia sem entender o processo e ver a baixa.\n- **Indisponibilidade** (Central Nacional de Indisponibilidade de Bens): impede vender ou onerar.\n- **Inalienabilidade/impenhorabilidade** (comuns em doação e herança) e **usufruto** impedem ou limitam a garantia.\n- O laudo da matrícula marca cada um como impedimento ou ressalva.',
    fonte: 'Código de Processo Civil, arts. 831 e seguintes; Provimento CNJ 39/2014; Código Civil, arts. 1.390 e 1.911', veja: ['matricula', 'garantia-geomap'] },
  { id: 'garantia-geomap', tema: 'garantia', titulo: 'Como o Geomap avalia a garantia da matrícula', termos: ['garantia', 'garantias', 'avaliar garantia', 'terra livre', 'imovel livre', 'apta', 'inapta', 'ressalvas', 'veredito da garantia'],
    texto: 'Pela matrícula lida: **terra nua** = área × VTN da Receita conforme o uso (a lavoura vai para as faixas mais planas do relevo), menos os **ônus que pesam** (pelo valor registrado, não pelo saldo de hoje), dentro do **LTV**.\n- Sai o parecer: **apta**, **com ressalvas** ou **para não aceitar agora**, com o que impede (penhora, alienação fiduciária, espólio, inalienabilidade…) e o grau da próxima hipoteca.\n- É triagem: o aceite passa por laudo de avaliação e jurídico, com a certidão atualizada.',
    fonte: 'Geomap; Código Civil; Lei 9.514/1997; IN RFB 1.877/2019', veja: ['ltv', 'itr-vtn', 'geomap-matricula'], experimente: 'Garantias da carteira' },

  // ------------------------------------------------------------------ ambiental e EUDR
  { id: 'eudr', tema: 'ambiental', titulo: 'EUDR (regulamento europeu contra o desmatamento)', termos: ['eudr', 'regulamento europeu', 'desmatamento zero', 'traces', 'due diligence', 'diligencia devida', 'uniao europeia', 'europa', 'data de corte', '2020'],
    texto: 'Para vender **soja, carne, café, cacau, dendê, borracha ou madeira** na União Europeia, o importador precisa provar que o produto não vem de área desmatada depois de **31/12/2020** e que cumpre a lei do país de origem.\n- Cada área de produção entra com a geolocalização (polígono acima de 4 ha) na declaração do sistema **TRACES**.\n- Aplicação: **30/12/2026** para empresas grandes e médias; micro e pequenas depois.\n- No Geomap: **Dossiê EUDR** no produtor e no cartão da área, e o **Agente Socioambiental** para a carteira toda.',
    fonte: 'Regulamento (UE) 2023/1115 e alterações de 2024 e 2025', veja: ['embargo', 'mapbiomas-prodes', 'geomap-eudr'], experimente: 'Checagem EUDR da carteira' },
  { id: 'embargo', tema: 'ambiental', titulo: 'Embargo do IBAMA', termos: ['embargo', 'embargos', 'embargada', 'embargado', 'area embargada', 'desembargo', 'termo de desembargo', 'lista do ibama', 'ibama'],
    texto: 'Medida que **proíbe a atividade na área** onde houve infração ambiental (desmatamento sem autorização, queimada…) até a regularização; fica numa lista pública.\n- **Comprar, intermediar ou transportar produto de área embargada também é infração**, e o crédito rural para a área é vedado.\n- O Geomap confere a lista ativa do IBAMA todo dia; quando o embargo sai da lista, peça o **termo de desembargo** antes de comprar.',
    fonte: 'Lei 9.605/1998; Decreto 6.514/2008, art. 54; Manual de Crédito Rural (impedimentos socioambientais)', veja: ['eudr', 'credito-rural'], experimente: 'Embargos em Cruz Alta' },
  { id: 'mapbiomas-prodes', tema: 'ambiental', titulo: 'MapBiomas e PRODES', termos: ['mapbiomas', 'prodes', 'inpe', 'satelite', 'supressao', 'desmatamento', 'cobertura do solo', 'uso da terra'],
    texto: '- **PRODES** (INPE): mapeia por satélite, todo ano, a supressão de vegetação nativa por bioma (no RS: Pampa e Mata Atlântica).\n- **MapBiomas**: mapa anual de cobertura e uso da terra a 30 m (Coleção 11, até 2025): mata, campo, soja, arroz, pastagem, silvicultura.\n- O Geomap usa o PRODES no risco socioambiental e o MapBiomas para separar mata de lavoura, estimar a lavoura do potencial e comparar 2008, 2020 e 2025.\n- São indícios de satélite: confira a autorização de supressão e o CAR. No Pampa, parte do PRODES é campo nativo, que não conta como floresta na EUDR.',
    fonte: 'INPE TerraBrasilis; MapBiomas Coleção 11', veja: ['eudr', 'consolidada'] },
  { id: 'uc-ti', tema: 'ambiental', titulo: 'Unidade de conservação e terra indígena', termos: ['unidade de conservacao', 'uc', 'terra indigena', 'ti', 'protecao integral', 'uso sustentavel', 'apa', 'parque'],
    texto: '- UC de **proteção integral** (parque, reserva biológica, estação ecológica) não admite agropecuária.\n- UC de **uso sustentável** (como a APA) admite, com as regras do plano de manejo.\n- Área sobreposta a **terra indígena** é crítica para compra e crédito.\n- O Geomap marca a sobreposição a partir de 1 ha.',
    fonte: 'Lei 9.985/2000 (SNUC); Constituição Federal, art. 231', veja: ['eudr', 'embargo'] },
  { id: 'outorga', tema: 'ambiental', titulo: 'Outorga de uso de água', termos: ['outorga', 'outorgas', 'uso da agua', 'captacao de agua', 'drh', 'sema', 'licenca de agua', 'barragem', 'acude'],
    texto: 'Autorização para captar água (rio, açude, poço) ou barrar curso de água, exigida para irrigação. No RS, a outorga é do Estado (SEMA/DRH); em rio federal, da ANA.\n- Pivô sem outorga válida é risco para o produtor (multa, corte da água) e sinal para conferir antes de financiar a irrigação.\n- O Geomap mostra as outorgas da ANA/SNIRH em cada imóvel e perto de cada pivô.',
    fonte: 'Lei 9.433/1997; Lei estadual 10.350/1994 (RS)', veja: ['pivo'] },

  // ------------------------------------------------------------------ mercado e produção
  { id: 'potencial', tema: 'mercado', titulo: 'Potencial de grãos do Geomap (safra média e ano bom)', termos: ['potencial', 'safra media', 'ano bom', 'potencial de graos', 'como e calculado o potencial', 'lavoura estimada', 'estimativa de producao'],
    texto: 'Toneladas de grão que a área tende a produzir:\n- **lavoura** = o que o MapBiomas vê de lavoura de grão no imóvel, calibrado pela lavoura de verão do IBGE no município;\n- **produtividade** = a do município no IBGE (PAM): soja e milho no verão, trigo no inverno.\n- **Safra média** usa a média dos anos recentes, com as secas; **ano bom**, a média dos 2 melhores anos.\n- **No Brasil todo** (municípios fora da base de imóveis), o potencial é do município: área do ano mais recente × rendimento médio, com o milho separado em 1ª e 2ª safra; a safrinha e o trigo somam sobre a terra de verão.\n- É estimativa para comparar e priorizar, não laudo de produção.',
    fonte: 'IBGE (PAM); MapBiomas; Geomap', veja: ['saca', 'pivo'] },
  { id: 'saca', tema: 'mercado', titulo: 'Saca, tonelada e produtividade', termos: ['saca', 'sacas', 'sc', 'sacas por hectare', 'sc/ha', 'tonelada', 'converter', 'quantas sacas', 't/ha'],
    texto: 'A saca de grão tem **60 kg**: 1 tonelada = **16,67 sacas**. Produtividade de 60 sc/ha = 3,6 t/ha.\n- No mapa, a chave **t/sc** troca a unidade de todos os números de potencial.',
    fonte: 'Geomap', veja: ['potencial', 'umidade'] },
  { id: 'umidade', tema: 'mercado', titulo: 'Umidade, impureza e descontos no recebimento', termos: ['umidade', 'impureza', 'desconto', 'descontos', 'classificacao', 'secagem', 'quebra', 'avariados', 'tabela de descontos'],
    texto: 'O grão é pago pelo peso descontado da umidade e da impureza acima do padrão.\n- Referência comercial mais usada: **14% de umidade** para soja e milho e 13% para o trigo; impureza tolerada de 1% na soja.\n- Acima disso entram os descontos da tabela da unidade e a secagem; avariados e ardidos seguem a classificação oficial do MAPA de cada produto.',
    fonte: 'MAPA (padrões oficiais de classificação: IN 11/2007 soja, IN 60/2011 milho, IN 38/2010 trigo)', veja: ['saca', 'armazenagem'] },
  { id: 'safrinha', tema: 'mercado', titulo: 'Milho de 2ª safra (safrinha)', termos: ['safrinha', 'segunda safra', '2a safra', '2 safra', 'milho safrinha', 'milho de segunda', 'milho segunda safra', 'duas safras', 'safra e safrinha'],
    texto: 'Milho semeado logo depois da colheita da soja, na **mesma terra**, no fim do verão; colhido no outono e no inverno.\n- É a maior parte do milho do Brasil: na PAM de 2025, **17,8 mi ha de 22,5 mi ha** de milho e **115 de 141 mi t** foram de 2ª safra.\n- Pesa em Mato Grosso, Paraná, Goiás e Mato Grosso do Sul; no RS quase não há (o milho é de verão e o inverno é do trigo).\n- No Geomap, fora do RS, a safrinha soma potencial **sobre a terra de verão** (soja + milho de 1ª safra), sem aumentar a área de lavoura; a janela de plantio de cada município é a do ZARC.',
    fonte: 'IBGE, PAM, tabela 839 (milho 1ª e 2ª safra); ZARC (MAPA)', veja: ['calendario', 'zarc', 'potencial'], experimente: 'Quais os municípios com mais safrinha no Paraná?' },
  { id: 'calendario', tema: 'mercado', titulo: 'Calendário das culturas', termos: ['calendario', 'quando planta', 'quando colhe', 'epoca de plantio', 'epoca de colheita', 'plantio', 'colheita', 'janela de plantio', 'quando se planta', 'quando se colhe'],
    texto: 'Varia por região e ano; a janela certa é a do ZARC. De modo geral:\n- **soja**: plantio de outubro a dezembro, colheita de março a maio;\n- **milho de verão**: plantio de agosto a outubro (no Noroeste começa cedo), colheita de janeiro a março;\n- **trigo** e cereais de inverno: plantio de maio a julho, colheita de outubro a dezembro.\n- **Fora do RS** (Centro-Oeste, Paraná, São Paulo, Minas, MATOPIBA): a soja vai de setembro a dezembro, depois do vazio sanitário de cada estado, com colheita de janeiro a abril; o **milho de 2ª safra** entra logo atrás, de janeiro a março, e é colhido de maio a agosto.\n- O custeio da soja costuma vencer depois da colheita (abril a junho): é a janela em que o produtor vende grão ou renegocia.',
    fonte: 'Embrapa; ZARC (MAPA)', veja: ['zarc', 'credito-rural'], experimente: 'Quem tem custeio de soja vencendo até junho em Ijuí?' },
  { id: 'zarc', tema: 'mercado', titulo: 'ZARC (zoneamento agrícola de risco climático)', termos: ['zarc', 'zoneamento agricola', 'zoneamento de risco', 'risco climatico', 'plantio certo'],
    texto: 'Estudo do MAPA com a Embrapa que diz, por **município, cultura, ciclo e tipo de solo**, as janelas de plantio com menor risco de perda por clima (20%, 30% ou 40% de risco).\n- Plantar fora da janela tira o Proagro e a subvenção do seguro.\n- Consulte no aplicativo Zarc Plantio Certo ou no painel do MAPA.',
    fonte: 'MAPA; Decreto 9.841/2019', veja: ['proagro-psr', 'calendario'] },
  { id: 'pivo', tema: 'mercado', titulo: 'Pivô central e irrigação', termos: ['pivo', 'pivos', 'pivo central', 'irrigacao', 'irrigado', 'lavoura irrigada'],
    texto: 'Irrigação por uma linha de torres que gira em volta de um ponto e desenha um círculo na lavoura. Com água garantida, o "ano bom" vira o normal e cabem milho de alta produtividade e trigo irrigado.\n- Precisa de **outorga** de água.\n- O Geomap junta os pivôs da ANA (até 2022) com os novos vistos no MapBiomas (2025), com o imóvel, o dono provável e a outorga perto. Pivô novo = produtor investindo.',
    fonte: 'ANA/Embrapa (pivôs centrais); MapBiomas (irrigação 2025)', veja: ['outorga', 'potencial'], experimente: 'Pivôs em Cruz Alta' },
  { id: 'armazenagem', tema: 'mercado', titulo: 'Armazenagem (CONAB/SICARM)', termos: ['armazem', 'armazens', 'armazenagem', 'silo', 'silos', 'conab', 'sicarm', 'capacidade estatica', 'unidade armazenadora'],
    texto: 'O cadastro nacional de unidades armazenadoras (CONAB/SICARM) traz cada armazém com a empresa, o município, o tipo e a **capacidade estática** (quanto cabe de uma vez; a unidade gira mais que isso numa safra).\n- O Geomap usa esse cadastro no mapa de armazéns (tecla A), na fatia de mercado e no raio de captação.\n- Armazém de pessoa física aparece sem nome: a CONAB publica "pessoa física".',
    fonte: 'CONAB (SICARM)', veja: ['fatia-mercado', 'geomap-raio'] },
  { id: 'fatia-mercado', tema: 'mercado', titulo: 'Fatia de mercado e concentração (HHI)', termos: ['fatia de mercado', 'market share', 'modelo de gravidade', 'huff', 'hhi', 'concentracao', 'herfindahl', 'quem domina', 'participacao de mercado'],
    texto: 'Cada pedaço de lavoura "manda" o grão para os armazéns num raio de 60 km, na proporção da **capacidade dividida pelo quadrado da distância** (modelo de gravidade de Huff). Somando, sai a fatia estimada de cada empresa por município ou região.\n- A **concentração (HHI)** soma os quadrados das fatias: abaixo de 1.500, mercado disputado; de 1.500 a 2.500, moderado; acima de 2.500, uma ou duas empresas dominam.\n- É estimativa para estratégia, não dado de entrega; não conta o armazém do próprio produtor.',
    fonte: 'Geomap; Huff (1963); índice Herfindahl-Hirschman', veja: ['armazenagem', 'agentes'], experimente: 'Quem domina o grão em São Luiz Gonzaga?' },

  // ------------------------------------------------------------------ como usar o Geomap
  { id: 'agentes', tema: 'geomap', titulo: 'Agentes da VAL', termos: ['agentes', 'agente', 'agentes da val', 'o que a val faz', 'o que voce faz', 'quais agentes'],
    texto: 'Cada agente junta várias consultas numa resposta só:\n- **Agente de Visita**: prepara a visita a um produtor (quem é, quem compra o grão dele, crédito, garantias, cuidados e pontos de conversa).\n- **Agente Comercial**: monta a semana de campo numa região, dia a dia, com rota.\n- **Agente de Crédito**: parecer para vender a prazo ou fazer barter.\n- **Agente Socioambiental**: EUDR, embargos e pendências da carteira, de um município ou de um produtor.\n- **Agente de Mercado**: diagnóstico e estratégia de uma região.\n- **Agente Consultor**: explica conceitos e como usar o Geomap.',
    fonte: 'Geomap', veja: ['barter', 'eudr', 'fatia-mercado'], experimente: 'Prepare a visita ao Costa Beber' },
  { id: 'geomap-vincular', tema: 'geomap', titulo: 'Como vincular áreas a um produtor', termos: ['vincular', 'vincular area', 'vincular areas', 'ligar area', 'como vinculo', 'areas do produtor', 'completar produtores', 'sugestoes de areas'],
    texto: 'Clique na área no mapa → **Vincular** e escolha o produtor (Ctrl+clique seleciona várias). No cadastro do produtor, **Sugestões de áreas** e **Completar produtores** trazem as pistas por nome e por pino.\n- Nada é vinculado sozinho: o pino do produtor costuma estar na casa ou na terra de outro.',
    fonte: 'Geomap', veja: ['dono-imovel', 'geomap-unidade'] },
  { id: 'geomap-unidade', tema: 'geomap', titulo: 'Como cadastrar uma unidade (nossa ou de concorrente)', termos: ['marcar unidade', 'cadastrar unidade', 'nossa unidade', 'unidade do val', 'cadastrar concorrente', 'marcar concorrente', 'nova unidade no mapa'],
    texto: 'Clique direito no mapa → **Marcar unidade aqui**, dê o nome e diga se é do VAL ou de concorrente.\n- A VAL passa a achar a unidade pelo nome ("produtores a 30 km da nossa unidade de X") e a carteira em risco mede a distância até ela.',
    fonte: 'Geomap', veja: ['geomap-raio', 'agentes'] },
  { id: 'geomap-matricula', tema: 'geomap', titulo: 'Como ler uma matrícula no Geomap', termos: ['ler matricula', 'ler a matricula', 'ler as matriculas', 'leio a matricula', 'leitura de matricula', 'leitura da matricula', 'enviar matricula', 'laudo da matricula', 'pronto para o cadastro', 'sap', 'botao matricula'],
    texto: 'Botão **Matrícula** na busca, no cartão do imóvel ou na ficha do produtor; envie o PDF ou as fotos da certidão.\n- Sai o laudo com o dono, os ônus ativos e cancelados e os "enroscos"; a ficha **Pronto para o cadastro** (campos do SAP, com copiar); e a **Garantia** (terra nua, ônus que pesam, margem livre e o que impede).',
    fonte: 'Geomap', veja: ['matricula', 'garantia-geomap'] },
  { id: 'geomap-matriculas-car', tema: 'geomap', titulo: 'Como dividir um CAR por matrícula e gerar os memoriais', termos: ['matriculas do car', 'matricula do car', 'dividir car', 'dividir o car', 'dividir car por matricula', 'memorial por matricula', 'memoriais por matricula', 'croqui', 'croqui de satelite', 'area agricultavel'],
    texto: 'No cartão do CAR → **Matrículas do CAR**. A gaveta divide o CAR em uma peça por matrícula: primeiro as parcelas SIGEF, depois as certidões lidas com coordenadas e, por fim, uma proposta cortada pela área que você ajusta na imagem de satélite.\n- **A conferir** marca a peça que não vem do SIGEF nem de certidão com coordenadas, e também a de certidão cujas coordenadas não dizem o sistema geodésico: confira a divisa no satélite antes de usar.\n- Salve a divisão e gere os memoriais, um por matrícula. A página HTML traz a capa e, de cada matrícula, o memorial com os confrontantes, o croqui sobre satélite e a área agricultável. O TXT traz só os memoriais em texto (com os confrontantes). O ZIP traz um TXT por matrícula e os desenhos em KMZ, Shapefile e GeoJSON, com os polígonos da área agricultável. Todo memorial precisa de responsável técnico (ART/TRT) antes do protocolo.',
    fonte: 'Geomap', veja: ['geomap-matricula', 'geomap-exportar'] },
  { id: 'geomap-eudr', tema: 'geomap', titulo: 'Como gerar o dossiê EUDR', termos: ['dossie eudr', 'gerar dossie', 'geojson', 'arquivo do traces', 'parecer eudr'],
    texto: 'No cadastro do produtor (**Dossiê EUDR**), no cartão da área (**EUDR**) ou na lista de resultados (**Dossiê EUDR das selecionadas**).\n- Sai o parecer por área (desmatamento, legalidade, geolocalização) e o GeoJSON para o TRACES, por padrão só com as áreas sem bloqueio.',
    fonte: 'Geomap; Regulamento (UE) 2023/1115', veja: ['eudr', 'embargo'] },
  { id: 'geomap-exportar', tema: 'geomap', titulo: 'Como exportar uma área (KMZ, Shapefile, memorial)', termos: ['exportar', 'kmz', 'kml', 'shapefile', 'shp', 'google earth', 'gpx', 'memorial descritivo', 'memorial', 'baixar a area', 'poligono'],
    texto: 'No cartão da área → **Exportar**: KMZ/KML (Google Earth), Shapefile, GeoJSON, GPX, CSV dos vértices e o **memorial descritivo** (simples ou técnico, em UTM SIRGAS 2000, com os confrontantes).',
    fonte: 'Geomap', veja: ['sigef'] },
  { id: 'geomap-raio', tema: 'geomap', titulo: 'Raio de captação', termos: ['raio de captacao', 'raio', 'captacao', 'area de influencia', 'quanto grao tem perto'],
    texto: 'Clique direito no mapa → **Raio de captação daqui**, ou clique num armazém (camada Armazéns, tecla A).\n- Mostra o grão no raio, a fatia do VAL, os armazéns e quanto da safra cabe neles, as faixas de distância e os produtores sem cliente; o relatório sai em PDF.',
    fonte: 'Geomap', veja: ['armazenagem', 'fatia-mercado'], experimente: 'Quanto grão há a 30 km de Santo Ângelo?' },
  { id: 'geomap-panorama', tema: 'geomap', titulo: 'Panorama (RS e Brasil) e ficha do município', termos: ['panorama', 'mapa do rs', 'mapa do brasil', 'outro estado', 'outros estados', 'ficha do municipio', 'municipios do rs', 'mapa de calor', 'choropleth'],
    texto: 'O **Panorama** pinta os municípios do estado escolhido na legenda (ou os 27 estados, em "Brasil"). No RS, com a base de imóveis, dá para pintar por potencial, alertas, armazém, valor da terra, carteira ou mercado (líder, disputa ou a fatia de uma empresa); nos outros estados, por potencial do IBGE com a safrinha e por carteira.\n- Clique num município para a **ficha**: culturas, crédito, chuva, relevo, embargos, armazéns e os atalhos para radar, mercado e pivôs (fora do RS, a parte nacional).\n- A busca acha município de qualquer estado e troca o panorama sozinha.',
    fonte: 'Geomap', veja: ['fatia-mercado'] },
  { id: 'geomap-carteira', tema: 'geomap', titulo: 'Painel da carteira', termos: ['painel da carteira', 'painel', 'carteira toda', 'todos os clientes', 'pendencias da carteira'],
    texto: 'Atalho no painel do mapa: todos os clientes com áreas, potencial, EUDR, crédito em aberto e pendências, com filtros, mapa e CSV. Para a lista do que resolver primeiro, peça ao **Agente Socioambiental** "pendências da carteira".',
    fonte: 'Geomap', veja: ['agentes', 'eudr'] },
  { id: 'geomap-dados', tema: 'geomap', titulo: 'De onde vêm e de quando são os dados', termos: ['fonte dos dados', 'de onde vem os dados', 'base de dados', 'atualizacao', 'dados atualizados'],
    texto: 'Pergunte "**de quando são os dados**": a VAL lista cada base com a fonte e a data (CAR/SIGEF, SICOR, MapBiomas, CONAB, IBGE, IBAMA ao vivo…). A mesma lista fica na ajuda do mapa (tecla **?**).',
    fonte: 'Geomap', veja: ['mapbiomas-prodes', 'credito-rural'] }
]

const semAcento = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const normal = s => ` ${semAcento(s).replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()} `
// palavras que não ajudam a achar o verbete
const VAZIAS = new Set(('o a os as um uma de do da dos das e em no na nos nas que qual quais quando como para pra por com sem se ser sao e eh ' +
  'me te voce vc val explique explica explicar significa significado quer dizer diferenca entre funciona serve fazer faco faz isso isto esse essa ' +
  'sobre mais menos muito pouco tem ter ha onde porque pq quem').split(' '))
const palavras = s => normal(s).trim().split(' ').filter(w => w.length > 1 && !VAZIAS.has(w))

// índice: os termos normalizados de cada verbete e as palavras do título
const indexar = e => ({ e, termos: e.termos.map(normal), titulo: new Set(palavras(e.titulo)) })
const INDICE = CONHECIMENTO.map(indexar)
export const porId = new Map(CONHECIMENTO.map(e => [e.id, e]))

// conceitos ensinados pela equipe (server/geo-aprendizado.js): entram na busca junto com os da base e, no empate,
// vêm primeiro (o verbete da base aparece em "Veja também")
let EQUIPE = []
const dataBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '')
export function definirVerbetesDaEquipe(lista = []) {
  EQUIPE = lista.filter(v => v && v.titulo && v.texto).map(v => {
    const quando = v.data ? ` em ${dataBr(v.data)}` : ''
    return indexar({ id: `equipe:${v.id}`, tema: 'equipe', titulo: v.titulo, termos: (v.termos?.length ? v.termos : [v.titulo]).map(String), texto: v.texto,
      fonte: v.fonte && v.fonte !== 'Equipe' ? `${v.fonte} (ensinado pela equipe${quando})` : `ensinado pela equipe${quando}`, veja: [] })
  })
  return EQUIPE.length
}
export const verbetesDaEquipe = () => EQUIPE.map(x => x.e)

// pergunta → verbetes do mais ao menos parecido. Termo inteiro na frase vale muito (mais palavras, mais peso);
// palavra do título vale pouco. score ≥ 10 = algum termo apareceu inteiro.
export function buscarConhecimento(pergunta, { limite = 3 } = {}) {
  const q = normal(pergunta), ws = new Set(palavras(pergunta))
  // "como faço…" pede o passo a passo do Geomap
  const comoFaz = /\bcomo (?:faco|faz|fazer|consigo|posso|eu|gero|gerar|abro|abrir|exporto|exportar|vinculo|cadastro|marco|leio|uso|usar)\b/.test(q)
  return [...INDICE, ...EQUIPE].map(({ e, termos, titulo }) => {
    let s = 0
    for (const t of termos) if (q.includes(t)) s = Math.max(s, 10 * t.trim().split(' ').length + t.length / 10)
    for (const w of ws) if (titulo.has(w)) s += 1
    if (comoFaz && s > 0 && e.tema === 'geomap') s += 5
    if (s >= 10 && e.tema === 'equipe') s += 1
    return { e, score: Math.round(s * 10) / 10 }
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limite)
}

// a resposta pronta do Agente Consultor, ou null quando nenhum verbete bate de verdade
export function respostaConhecimento(pergunta, { minimo = 10 } = {}) {
  const achados = buscarConhecimento(pergunta, { limite: 4 })
  if (!achados.length || achados[0].score < minimo) return null
  const e = achados[0].e
  // "diferença entre X e Y" com dois verbetes fortes: os dois
  const segundo = /\bdiferenca\b|\bversus\b|\bvs\b|\bou\b/.test(normal(pergunta)) && achados[1]?.score >= minimo && achados[1].e.id !== e.id ? achados[1].e : null
  const bloco = x => [`**${x.titulo}**`, '', x.texto, '', `Fonte: ${x.fonte}.`]
  const L = [...bloco(e), ...(segundo ? ['', ...bloco(segundo)] : [])]
  const veja = [...new Set([...(e.veja || []), ...achados.slice(1).map(a => a.e.id)])].filter(id => id !== e.id && id !== segundo?.id).map(id => porId.get(id)).filter(Boolean).slice(0, 3)
  if (veja.length) L.push('', `Veja também: ${veja.map(x => `“${x.titulo}”`).join(' · ')} (é só perguntar).`)
  const exp = e.experimente || segundo?.experimente
  if (exp) L.push('', `Experimente na VAL: “${exp}”.`)
  L.push('', 'É um resumo para o dia a dia: para decidir um caso, confira a norma e fale com o jurídico ou o crédito.')
  return { texto: L.join('\n'), ids: [e.id, ...(segundo ? [segundo.id] : [])], score: achados[0].score }
}

// lista dos verbetes por tema (pedido "glossário" / "o que você sabe")
export function glossario() {
  const L = ['**O que a VAL explica** (pergunte "o que é …", "como funciona …" ou "qual a diferença entre … e …"):', '']
  for (const [k, rot] of Object.entries(TEMAS)) L.push(`- **${rot}**: ${CONHECIMENTO.filter(e => e.tema === k).map(e => e.titulo.replace(/\s*\(.*\)$/, '')).join(' · ')}`)
  if (EQUIPE.length) L.push(`- **Ensinados pela equipe**: ${EQUIPE.map(x => x.e.titulo).join(' · ')}`)
  return L.join('\n')
}
