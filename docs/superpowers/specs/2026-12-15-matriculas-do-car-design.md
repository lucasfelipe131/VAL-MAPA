# Matrículas do CAR: divisão matrícula por matrícula e memoriais com croqui de satélite

Data: 2026-12-15 · Branch: `geomap-matriculas-do-car`

## Intenção

Um CAR costuma juntar várias matrículas do mesmo dono (ou da família). Cartório e banco trabalham **por matrícula**: a
CPR, a hipoteca, o penhor de safra e o cadastro do bem imóvel pedem a descrição de cada matrícula e onde fica a
lavoura dela. Hoje o Geomap só faz o memorial do imóvel inteiro (o CAR ou a parcela SIGEF), e o croqui é um desenho de
linhas sem imagem.

O pedido: dentro de um CAR, separar matrícula por matrícula com ajuda da IA, deixar tudo pronto para o memorial
descritivo de cada uma, com o **croqui sobre imagem de satélite** em destaque e a **área agricultável** de cada
matrícula.

## Metas

1. Num CAR, mostrar no satélite a área de cada matrícula, cada uma com uma cor e o número, e a lavoura dentro dela.
2. Cada pedaço diz de onde veio a divisa: SIGEF (certificado pelo INCRA), certidão lida pela IA com coordenadas,
   proposta da VAL ajustada pela pessoa, ou desenhada.
3. A parte do CAR sem matrícula conhecida aparece como "parte sem matrícula", com a área, até alguém resolver.
4. A IA lê a certidão: o perímetro (coordenadas, rumos e distâncias, confrontações por lado) além do que já lê hoje
   (dono, área, ônus).
5. Gerar, de uma vez, os memoriais de todas as matrículas do CAR: capa com croqui de satélite do CAR inteiro e quadro
   resumo; um memorial por matrícula com croqui de satélite próprio, descrição, vizinhos, uso da terra e área
   agricultável.
6. A divisão fica salva: abrir de novo mostra o que já foi feito.

## Fora do escopo (agora)

- IA "olhando" a imagem de satélite para achar cercas e estradas e traçar a divisa (visão computacional). A proposta
  usa área e confrontações; a pessoa ajusta a linha no satélite.
- Matrícula só com rumos e distâncias, sem coordenadas: a forma não é reconstruída e encaixada sozinha (fica para uma
  segunda etapa). Nesses casos a VAL propõe o corte pela área e pelas confrontações, como nas sem perímetro.
- Dividir parcela SIGEF ou imóvel fora de um CAR. A tela parte sempre de um CAR.
- Editar vértice a vértice o polígono de uma matrícula. O ajuste é pela linha de corte.

## O que não pode acontecer (anti-metas)

- Apresentar como certa uma divisa que a IA ou a pessoa propôs. Tudo que não veio do SIGEF nem de coordenadas da
  certidão sai marcado **"a conferir"** no mapa, na lista e no memorial impresso.
- Matrículas sobrepostas, ou a soma das matrículas passando da área do CAR.
- Mudar o desenho do SIGEF: ele manda; só é recortado pelo contorno do CAR.
- Perder o aviso de que o memorial não substitui levantamento de profissional habilitado (ART/TRT).
- Mostrar CPF, RG ou endereço de pessoa (a leitura já filtra; continua filtrando).

## Restrições

- Node 20, sem framework, poucas dependências (hoje só `@anthropic-ai/sdk` e `pg`). O mapa é Leaflet.
- O motor fica em `server/geo-inteligencia.js` (rotas `/api/geo/...`); funções puras de exportação em
  `server/geo-exportar.js`; leitura de matrícula em `server/geo-matricula.js`; uso do solo em
  `server/geo-mapbiomas.js` (raster de 30 m embarcado).
- Persistência por coleções JSONB (`server/store.js` + `database/schema.sql`, tabela `mapa_<coleção>`).
- IA: Claude (`claude-opus-5-5`, chave `ANTHROPIC_API_KEY`, limite diário de leituras). Sem a chave, a tela funciona com
  SIGEF e com a proposta por regras; só a leitura de certidão fica desligada.
- O projeto avisa sempre a fonte e o limite de cada dado; os textos são em português simples, como no resto do Geomap.
- Fluxo do repositório: uma branch e um PR por recurso, merge na `main`, deploy automático no Railway.

## Caminhos considerados

1. **Só o SIGEF.** Recorta as parcelas SIGEF dentro do CAR; o resto fica "sem matrícula". 100% confiável, mas não
   resolve os CAR com matrícula sem georreferenciamento, que são justamente os que precisam de ajuda.
2. **IA lê a certidão (escolhido pelo usuário).** SIGEF primeiro; depois a IA lê a certidão de cada matrícula que
   falta: se houver coordenadas, a matrícula entra sozinha; se não, a VAL propõe a divisão do resto pela área e pelas
   confrontações, e a pessoa ajusta a linha no satélite. Cobre tudo, com o que não é certificado marcado "a conferir".
3. **IA olha a imagem de satélite e divide por cercas/estradas.** Descartado agora: impreciso e difícil de auditar
   para um documento que vai a cartório.

## Como funciona (o que a pessoa vê)

### Entrada

- No cartão de um imóvel **CAR**: botão **Matrículas do CAR**. No cartão de uma parcela SIGEF que está dentro de um CAR,
  o mesmo botão abre o CAR dela.
- Abre uma gaveta lateral (mesmo padrão da gaveta do raio de captação, `public/geo-raio.js`), o mapa troca para o
  satélite e aproxima o CAR.

### No mapa

- Contorno do CAR em amarelo.
- Cada matrícula pintada de uma cor (paleta fixa), com o rótulo "M 6.919" no meio.
- Dentro de cada uma, a área agricultável hachurada (lavoura mais forte, o resto do agricultável mais claro).
- Parte sem matrícula: cinza listrado.
- Pedaço "a conferir": borda tracejada.
- Linha de corte proposta: linha branca com duas alças arrastáveis nas pontas.

### Na gaveta

- Cabeçalho: CAR, município, área do CAR, quantas matrículas, área sem matrícula.
- Uma linha por matrícula: número, cartório (CNS), origem (SIGEF · Certidão com coordenadas · Proposta da VAL ·
  Desenhada), área no CAR, área da certidão (quando houver) e a diferença, área agricultável, lavoura, mata, água, e o
  selo "a conferir" quando cabe.
- **Ler certidão**: o mesmo envio de PDF/fotos da leitura de matrícula que já existe, ligado a este CAR. Uma leitura
  dispara as duas extrações (laudo de hoje + perímetro); conta como **uma** leitura no limite diário.
- **Adicionar matrícula sem certidão**: número, cartório e área (ha). Vai para a proposta como as outras.
- **Propor divisão**: a VAL encaixa as matrículas que faltam (veja abaixo) e desenha as linhas de corte.
- Arrastar uma alça recalcula as áreas na hora (servidor). **Ajustar pela área** mantém o ângulo da linha e corre a
  linha até a área bater com a da certidão.
- **Salvar divisão** e **Gerar memoriais** (página para imprimir/PDF e ZIP de arquivos).

## Regras de montagem da divisão

O que os dados dizem (base do RS de 08/12/2026): dos 677 mil CAR, **68 mil têm alguma parcela SIGEF dentro** (19 mil
com duas ou mais), e **17,8 mil das 121 mil parcelas SIGEF trazem mais de uma matrícula no mesmo polígono**. Ou seja:
na maioria dos CAR a divisão depende da certidão lida e da proposta; e separar uma parcela SIGEF com várias matrículas
é caso comum, não exceção.

**Duas áreas por matrícula.** Cada matrícula tem o **desenho da matrícula** (o que vai para o memorial dela) e a **parte
dentro deste CAR** (o que vai para a capa e para a conta que fecha com a área do CAR). Para SIGEF e certidão com
coordenadas, o desenho da matrícula é o certificado/lido inteiro, sem recorte pelo CAR (o CAR é declarado pelo dono e
não pode mudar uma divisa certificada); a gaveta e a capa mostram "x ha fora deste CAR" quando a matrícula passa do
contorno. Para proposta e desenhada, as duas são a mesma (o pedaço recortado). Uma matrícula pode ter mais de uma
parte: o memorial já descreve glebas separadas.

Ordem de prioridade (a parte dentro do CAR de um pedaço nunca invade a do anterior):

1. **SIGEF**: as parcelas ligadas ao CAR na base (`r.parcelas`, com `mat`, `cns`, `nome`) **e qualquer outra parcela
   SIGEF que cruze o contorno do CAR** com 1 ha ou 5% da parcela (a ligação da base aponta só para um CAR). Parcela
   com várias matrículas entra como **um pedaço com várias matrículas** ("M 1.234 e 1.235"), porque o SIGEF não
   separa; o botão **Separar** divide esse pedaço com as certidões (coordenadas ou proposta, como abaixo, usando o
   pedaço SIGEF no lugar da área livre). As partes separadas ficam "a conferir"; o contorno de fora continua o do
   SIGEF.
2. **Certidão com coordenadas**: polígono pelas coordenadas lidas. Aceito se a área do polígono inteiro ficar a até 10%
   da área da certidão e se pelo menos 50% dele cair sobre o CAR. Se falhar, vira proposta, com o aviso do porquê.
   Coordenadas sem sistema geodésico informado: usadas como SIRGAS 2000, mas o pedaço sai "a conferir", com o motivo.
3. **Proposta da VAL**: as matrículas que faltam dividem a área livre por cortes retos:
   - A área-alvo de cada uma é a **área neste CAR**, que começa igual à área da certidão e pode ser corrigida na gaveta
     (matrícula que continua no CAR vizinho, ou dividida entre CAR da família).
   - A área livre pode estar em pedaços separados (fragmentos). A IA recebe, em texto, cada fragmento (área e quem faz
     divisa com cada lado: vizinhos da base com nome e matrícula, e as matrículas já encaixadas) e as matrículas
     pendentes (área-alvo e confrontações por lado, tiradas da certidão). Devolve, para cada fragmento, quais matrículas
     ficam nele, o eixo (norte-sul ou leste-oeste) e a ordem ao longo dele, com uma frase de justificativa.
   - Sem a chave da IA, ou se ela falhar: matrículas vão para o fragmento cuja área mais se aproxima (as maiores
     primeiro); eixo = o lado mais comprido do fragmento; ordem pelas confrontações lidas (quem diz "ao sul com a
     matrícula X" fica ao norte de X) e, sem pista, pela ordem da lista.
   - Os cortes são perpendiculares ao eixo e cada um é posicionado (busca binária) para que a área bata com a
     área-alvo. A última do fragmento fica com o resto dele.
   - Se as áreas-alvo somarem mais que a área livre, são reduzidas na proporção e o aviso diz quanto faltou; se somarem
     menos, sobra "parte sem matrícula".
4. **Desenhada**: o que a pessoa ajustou arrastando as linhas. Continua "a conferir".

Matrículas sempre marcadas "a conferir": proposta, desenhada, parte separada de SIGEF e coordenada sem sistema
geodésico. Certas: SIGEF e certidão com coordenadas que passou no teste.

**Leituras antigas** de matrícula ligadas ao CAR (ao imóvel ou a uma parcela dele) entram com número, cartório, área e
donos, mas não têm perímetro nem confrontações: para isso é preciso mandar a certidão de novo pela gaveta (ou ler o
documento já guardado no produtor), o que conta como uma leitura.

**Divisão salva e base que muda.** A divisão guarda uma impressão do contorno do CAR e a lista das parcelas SIGEF
usadas. Se, ao abrir, o CAR ou as parcelas mudaram (base nova), a gaveta avisa "a base mudou desde que a divisão foi
salva" e oferece refazer; nunca recalcula sozinha.

## Leitura do perímetro na certidão (IA)

Chamada separada da leitura de hoje, com esquema pequeno próprio (o esquema atual já está no limite de tamanho da
gramática), feita em paralelo quando a leitura vem da tela Matrículas do CAR. Campos:

- sistema geodésico (SIRGAS 2000, SAD 69, Córrego Alegre ou vazio), projeção (UTM ou geográficas), fuso e meridiano
  central;
- vértices: nome e coordenadas como escritas (N/E em metros, ou latitude/longitude em texto);
- lados: de/até, azimute ou rumo, distância em metros, confrontante;
- confrontações por direção (norte, sul, leste, oeste…): com quem, matrícula do vizinho se disser, extensão;
- área em hectares e descrição do ponto inicial.

No servidor: UTM → lat/long no fuso lido (sem fuso, o do centro do CAR); coordenadas em texto (graus, minutos e
segundos) convertidas; SAD 69 e Córrego Alegre levados ao SIRGAS 2000 pelos parâmetros de translação do IBGE. O
resultado fica junto da leitura (`mapa_matriculas`, campo `perimetro`).

## Área agricultável

Pelo MapBiomas já embarcado, recortado em cada matrícula:

- **Lavoura**: soja, arroz, outras temporárias e perenes.
- **Agricultável**: lavoura + mosaico de usos + pastagem plantada (área já aberta para agricultura).
- Silvicultura, mata, campo nativo, água e outros aparecem à parte.
- **Talhões agricultáveis**: blocos contínuos de agricultável com 1 ha ou mais, numerados (T1, T2…), cada um com área e
  coordenada central. O polígono completo do agricultável vai nos arquivos (KMZ, Shapefile, GeoJSON).

## Memoriais (o que sai)

Página para imprimir ou salvar em PDF, uma por CAR:

1. **Capa do CAR**: croqui de satélite com todas as matrículas coloridas e numeradas, quadro resumo (matrícula,
   cartório, origem, área, área da certidão, agricultável, lavoura, a conferir) e os totais, que fecham com a área do
   CAR.
2. **Um memorial por matrícula** (nova página cada):
   - croqui de satélite grande da matrícula: perímetro, vértices numerados, V-001 destacado, talhões agricultáveis
     hachurados e numerados, matrículas vizinhas do mesmo CAR em contorno fino, norte, escala e crédito da imagem;
   - o texto no estilo escolhido (simples ou técnico, os dois que já existem). Os vizinhos incluem as outras
     matrículas do mesmo CAR ("confronta com a matrícula 1.235, do mesmo CAR"); os lados na borda do CAR usam a busca
     de confrontantes de hoje;
   - uso da terra, área agricultável e quadro de talhões;
   - quadro de vértices;
   - proprietários (da certidão lida, quando houver; senão em branco para preencher);
   - observações, com a origem da divisa, o "a conferir" quando cabe e o aviso de ART/TRT.

Arquivos (ZIP): um KMZ do CAR com uma pasta por matrícula (perímetro, agricultável, talhões e vértices); o memorial de
cada matrícula em TXT; Shapefile com a camada de matrículas e a de agricultável; GeoJSON com tudo.

O croqui de satélite é montado no servidor como HTML estático: os ladrilhos (tiles) da imagem Esri World Imagery (a
mesma que o mapa já usa) em `<img>` posicionados, com o desenho em SVG por cima. Sem JavaScript, imprime direto.

## Dados e rotas

- Coleção nova `divisoes` (tabela `mapa_divisoes`): `carId`, `car`, pedaços (matrículas, cartório, origem, leitura
  ou parcela de origem, área-alvo, geometria, a conferir), cortes (linhas), quem salvou e quando.
- Rotas novas (prefixo `/api/geo/divisao/:carId`): ver o estado (salvo ou rascunho a partir do SIGEF), propor,
  recalcular cortes, salvar, apagar, memorial (`formato=html|zip|txt`, `estilo`, `saida`).
- A leitura de certidão continua em `/api/geo/matriculas`, com um campo a mais dizendo que é da divisão do CAR.
- Recorte de polígonos: biblioteca `polygon-clipping` (MIT, só JavaScript) no servidor.

## Decisões tomadas depois da revisão (chamadas minhas, para o usuário conferir)

1. Memorial de matrícula SIGEF ou com coordenadas usa o desenho inteiro; a capa usa a parte dentro do CAR.
2. "Área neste CAR" separada da área da certidão, editável, usada como alvo da proposta.
3. Matrícula pode ter mais de uma parte; a IA distribui as matrículas pelos fragmentos da área livre.
4. Coordenada sem sistema geodésico: SIRGAS 2000, sempre "a conferir".
5. Divisão salva não se refaz sozinha; avisa quando a base mudou.
6. Leituras antigas entram sem perímetro; o perímetro pede nova leitura.
7. Parcela SIGEF com várias matrículas: um pedaço por padrão, com **Separar**.
8. Entram todas as parcelas SIGEF que cruzam o CAR, não só as ligadas a ele na base.

## Deixado para quem constrói

- Paleta de cores das matrículas, textos dos botões e avisos, layout exato da gaveta e da página.
- Zoom do croqui (o maior que caiba, com margem), quantos vértices rotular quando são muitos.
- Detalhes da busca binária dos cortes e tolerâncias numéricas.
- Como a VAL (respostas sem modelo) passa a responder "matrículas do CAR X" — pode ficar para depois.
