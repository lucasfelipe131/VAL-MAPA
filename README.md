# VAL Geomap

Mapeamento geográfico de produtores com viés de decisão comercial, levantamento de dados para apresentações e gráficos de acompanhamento. Derivado da base da **VAL Grãos (SOG)**: reaproveita a marca oficial da VAL (ativo original em `public/brand`) e a regra de priorização explicável (`sog-rules-v1` → `mapa-rules-v1`), em um ambiente simples e independente.

## O que faz

- **Mapa**: base OpenStreetMap ou satélite (Esri World Imagery, com ou sem nomes), produtores georreferenciados, cor por prioridade e tamanho por volume potencial. Filtros por cultura, UF, relacionamento, prioridade e busca. Agrupamento por município. **Planejar rota**: clique no mapa, escolha um raio e veja quem está ao alcance, ordenado por score.
- **Produtores**: cadastro com **mini-mapa** (clique, arraste o marcador ou use o GPS do aparelho para marcar a propriedade), volumes em toneladas ou sacas, região, safra, produtividade (sc/ha) e frete (CIF/FOB). Importação em lote por **Excel (.xlsx) ou CSV** com detecção automática do cabeçalho e valores padrão para colunas ausentes, exportação CSV, geocodificação por município e dados de exemplo.
- **Decisão**: ranking com score 0–100 e explicação (potencial 30 + relacionamento 25 + mercado e preço 30 + janela 15), próxima ação sugerida, intenções comerciais com ciclo de estados e cotações por praça.
- **Acompanhamento**: KPIs e gráficos (potencial por UF, volume por cultura, carteira por prioridade, interações por mês, funil de relacionamento, intenções por estado), todos com download em PNG.
- **Apresentação**: dashboard com **filtros** (UF, região, município, cultura, consultor, prioridade, safra), **mapa** dos produtores filtrados, potencial por região e município (t e sacas), gráficos e prioridades da semana, pronto para imprimir ou salvar em PDF, com resumo em texto para colar em slides.

O score é uma ordenação heurística e auditável, não uma probabilidade de compra. Nenhuma negociação é executada automaticamente.

## Motor geo: imóveis rurais (CAR e SIGEF)

Módulo independente (`server/geo-inteligencia.js` + `public/geo-inteligencia.js`), que não altera cadastro, score nem as outras telas:

- **Busca pelo nome do produtor**, mesmo sem cadastro no VAL. Procura o nome no registro do imóvel (o SIGEF traz o nome da área, que muitas vezes é o do dono), sem acento e palavra a palavra, em **toda a base**: o município escolhido só põe as áreas dele primeiro, porque o produtor pode ter terra no vizinho. Aceita **grafia parecida** ("Franscisco" acha "Francisco") e ignora "família", "grupo", "filho" e afins. Cada resultado diz a relação: **nome completo**, **nome parecido**, **parcial** ou **mesmo sobrenome** (parente ou área da família, para conferir). Um sobrenome sozinho só entra quando é raro na base. As áreas recebem **pins** no mapa.
- **Completar produtores**: lista os produtores do VAL com a melhor pista de área de cada um. No cadastro do produtor, a seção **Sugestões de áreas** mostra o que bate pelo nome e o que está **no ponto do cadastro** (e perto dele), com "Ver" e "Vincular". Nada é vinculado sem clique: o ponto pode estar na sede ou na área de outro dono.
- **Busca por matrícula** com município, porque o número se repete entre cartórios. Entende "12.345", "R.6-0986", "AV-2/986" e listas.
- **Vínculo de áreas a produtores** (coleção `geo_links`), ou **cadastro de produtor novo** a partir das áreas selecionadas, com o ponto na maior área, a lavoura estimada e o potencial.
- **Potencial por área** calibrado pelo IBGE.
  - **Lavoura estimada:** a lavoura de grão que o satélite mostra no imóvel (MapBiomas: soja, lavouras temporárias e metade do mosaico de usos) × o fator do município (lavoura de verão do IBGE ÷ soma do que a imagem mostra nos imóveis, de 0 a 1,3), sem passar da área consolidada.
  - **Áreas que não produzem grão:** mata, campo nativo, pastagem, silvicultura, água, área urbana, arroz irrigado e lavoura perene não têm potencial.
  - **Sem o satélite** (imóvel fora do recorte ou base sem o arquivo): área consolidada × fator do município, como antes.
  - **Potencial** = lavoura × soja, milho e trigo na proporção plantada no município (PAM 2021–2025).
  - **Número principal:** a **safra média**, com as secas (no RS, 26% abaixo do ano bom; soja em São Luiz Gonzaga 1,81 contra 2,94 t/ha). O "ano bom" (média dos 2 melhores anos) aparece ao lado quando ajuda.
  - **Onde vale a safra média:**
    - produtores da base: listas, cartões, filtro "acima de N t", raio, roteiro, plano de ação e arquivos;
    - raio de captação: potencial, fatia do VAL, faixas, municípios, oportunidades e quanto cabe nos armazéns;
    - ficha do produtor e do município, Panorama do RS e relatórios;
    - volume levado ao cadastro do produtor.
  - **Exceção, os pivôs:** com água garantida, o ano bom é o normal.
  - **Parcela SIGEF dentro de um CAR:** não soma duas vezes e, sozinha, conta a lavoura vista nela.
  - **Antes (área consolidada × fator):** os 281 mil imóveis com menos de 5% de lavoura na imagem levavam 1,29 milhão de ha de "lavoura", e as lavouras de verdade ficavam com menos que o real. Agora levam 319 mil ha (o resto é o mosaico de usos das propriedades pequenas). O total de cada município continua fechando com o IBGE.
- **Camada de imóveis** da janela do mapa (a partir do zoom 11): laranja sem produtor, azul vinculado, tracejado para parcela SIGEF dentro de um CAR.
- No detalhe do produtor, a seção **Áreas no CAR/SIGEF** mostra as áreas vinculadas e o potencial delas, com "Usar no cadastro" para gravar área e volume.
- **Análise socioambiental** (triagem para compra de grãos): cada imóvel é cruzado com desmatamento e supressão de vegetação nativa do INPE (PRODES Pampa e Mata Atlântica, desde 2009), terras indígenas, unidades de conservação e embargos do IBAMA e do ICMBio. Resultado: **crítico** (embargo ativo, terra indígena ou UC de proteção integral acima de 1 ha, supressão depois de 31/12/2020, a data de corte do EUDR), **atenção** (supressão entre 2009 e 2020, UC de uso sustentável, embargo já desembargado, CAR suspenso) ou **sem alerta**, sempre com o motivo, a área e a fonte. No mapa, imóvel crítico tem contorno vermelho. É triagem com dados públicos: não substitui a análise documental.
- **Porte** pela Lei 8.629/93, somando os módulos fiscais das áreas: minifúndio, pequeno (perfil Pronaf), médio (perfil Pronamp) ou grande. O enquadramento no crédito também depende da renda bruta.
- **Relatórios** para imprimir ou salvar em PDF (`/relatorio.html`): o **do produtor** (no cadastro dele) traz mapa das áreas, matrículas e cartório, situação do CAR, lavoura e potencial por cultura, porte, análise socioambiental, cadastro comercial com prioridade, histórico e documentos. O **do município** (no painel do mapa) traz potencial e mercado (IBGE e custeio do SICOR), porte dos imóveis, cobertura da carteira do VAL, os maiores imóveis sem produtor e os alertas socioambientais.
- **Documentos** no cadastro do produtor: matrícula, KML do GeoMart, laudos, contratos (PDF, KML/KMZ, imagens, Office, CSV, TXT, ZIP, até 10 MB). Ficam na tabela `mapa_documents` (arquivo em `bytea`), saem sempre como download e são apagados junto com o produtor ou no "APAGAR TUDO".

### Atualização dos dados (8 de dezembro de 2026)

`GET /api/geo/fontes` lista cada base com a fonte, a data em que foi baixada (`data`), o período (`referencia`) e o tamanho (`detalhe`). Lê o cabeçalho dos arquivos (dos `.tsv.gz` grandes, só a 1ª linha) e o que já está carregado, como os embargos ao vivo e o crédito. A VAL responde "de quando são os dados?" e "os dados estão atualizados?" com essa lista, que também aparece na ajuda do mapa (tecla **?**).

| Base | Fonte e data dos dados | Como refazer |
| --- | --- | --- |
| Imóveis (CAR e SIGEF) | SICAR e INCRA em 08/12/2026: 676.835 CARs e 120.956 parcelas SIGEF (antes 675.797 e 119.698, de 17/11) | ver abaixo |
| Camadas socioambientais | INPE PRODES, TIs e UCs, ICMBio e embargos do IBAMA de 08/12/2026, por lote | `geo-camadas.mjs` (dentro da reconstrução) |
| Tabelas por imóvel | MapBiomas 2008, 2020 e 2025, Copernicus DEM, solos do IBGE, CNEFE 2022 e OSM, recalculados para a base nova | `geo-mapbiomas`, `geo-mapbiomas-historico`, `geo-relevo`, `geo-solos`, `geo-rastros` |
| Pivôs centrais | ANA/Embrapa até 2019, ANA/INPE 2022 e MapBiomas 2025 | `geo-pivos.mjs` |
| Crédito rural por imóvel | microdados do SICOR publicados pelo Banco Central em 06/12/2026 (emissões de 2024 a 2026) | `geo-sicor.mjs` |
| Crédito por município | Matriz do SICOR até novembro de 2026 | `geo-municipios.mjs --credito` |
| Armazéns | CONAB/SICARM de 06/12/2026 | `geo-estrutura.mjs --armazens` e `geo-nomes.mjs --conab` |
| Embargos (nomes) | IBAMA, CSV de 08/12/2026 | `geo-nomes.mjs --embargos` |
| Outorgas de água | ANA/SNIRH em 08/12/2026 | `geo-nomes.mjs --outorgas` |
| Já eram as mais novas | CNPJ edição 2026-11 (a de dezembro ainda não saiu), PAM e PPM 2025, VTN 2026, Censo Agro 2017, MapBiomas Coleção 11 | — |

**Refazer a base de imóveis** (cerca de 1 h 30 para o RS inteiro):
1. Baixar as páginas do CAR e do SIGEF. Cerca de 800 páginas de 1.000 registros, 3 em paralelo, uns 40 minutos; os lotes saem do cabeçalho dos arquivos atuais:
   `node scripts/geo-imoveis-baixar.mjs <pasta>`
2. Para cada lote, em sequência (o PC tem 7,8 GB de RAM):
   - recorte com área consolidada e cruzamento SIGEF × CAR (`ferramentas/recortar-imoveis.js` do mapa 3D, `--municipios` e `--consolidada`);
   - `geo-build.mjs`;
   - `geo-camadas.mjs` com cache próprio do lote, porque o cache é por nome de camada e não por área;
   - `geo-build.mjs --camadas`.
   O INPE responde 503 às vezes, e o `geo-camadas` repete a consulta; pode parecer parado por até 20 minutos.
3. Recalcular as tabelas por imóvel, que usam o id do imóvel: MapBiomas, histórico, relevo, solos e rastros.

### Mapa imersivo (`public/geo-imersivo.js`)

- **Mapa em tela cheia** com o painel flutuante, que esconde e mostra pela aba na borda ou pela tecla **P**. No celular, o painel vira uma gaveta que sobe de baixo.
- **Busca única** sobre o mapa (tecla **/** ou **Ctrl+K**): produtor do VAL, município, nome no registro do imóvel (CAR/SIGEF), matrícula ou coordenada. O mapa voa até o resultado e abre a ficha.
- **Panorama do RS**: os 497 municípios pintados pelo potencial de grãos (IBGE), pela parcela de imóveis do CAR com alerta crítico ou pela carteira do VAL. Passar o mouse mostra os números; clicar voa até o município e abre a **ficha do município** (abaixo). De perto (zoom 11+) o panorama vira só contorno e a legenda recolhe.
- **Ficha do imóvel** ao clicar num imóvel: área, lavoura, potencial por cultura, matrícula, porte, motivos socioambientais e quem está vinculado, com **Vincular** direto, **Novo produtor**, **Aproximar** e o relatório do município. **Ctrl + clique** seleciona vários de uma vez para o painel.
- **Camadas** num controle só, com miniaturas de mapa, satélite e híbrido (tecla **S**) e as chaves do panorama (**E**), dos imóveis rurais (**I**), dos produtores e dos limites.
- **Clique direito** (ou toque longo) em qualquer ponto: o que tem aqui, ficha do município, planejar rota dali, cadastrar produtor com o ponto marcado, copiar coordenadas e abrir no Google Maps.
- **Ficha do município: perguntar à VAL.** Atalhos de um clique fazem a pergunta pronta sobre o município: Radar de oportunidades, Quem compra o grão, Maiores fora da carteira, Crédito vencendo (90 dias) e Pivôs. A ficha fecha e a resposta abre no painel da VAL, com o mapa e os arquivos.
- **Tour** de boas-vindas no primeiro acesso e o botão **?** no cabeçalho com os atalhos. A ajuda também traz **De quando são os dados**: cada base com a fonte, a data em que foi baixada e o período.

### Brasil: conhecimento municipal dos 5.570 municípios (`server/geo-brasil.js`)

A base de imóveis (CAR, SIGEF, socioambiental, produtores da base) é do RS. O **conhecimento municipal** vale para o
Brasil inteiro:

- **Panorama com o estado**: na legenda do panorama, escolha o estado ou **Brasil** (as 27 UFs pelo potencial). O RS
  continua o padrão, com todos os indicadores; nos outros estados, os municípios saem pelo potencial do IBGE e pela
  carteira do VAL. A busca acha município de qualquer estado e troca o panorama sozinha.
- **Ficha de qualquer município**: fora da base de imóveis, a ficha traz a área oficial (malha do IBGE da UF), o
  potencial de grãos com a safrinha, a tabela por cultura e as partes das fontes nacionais (culturas do SIDRA, chuva da
  NASA, relevo do OpenTopoData, embargos do IBAMA), com aviso do que ainda é só do RS.
- **Potencial com a safrinha**: mesmo método do RS (área do ano mais recente × rendimento médio de 2021 a 2025, com as
  secas; ano bom = 2 melhores anos), com o milho separado em 1ª e 2ª safra (tabela 839 da PAM). A safrinha e o trigo são
  colheitas a mais sobre a terra de verão (soja + milho 1ª safra). No RS o número não muda (São Luiz Gonzaga segue com
  soja 1,81/2,94 t/ha).
- **Rotas**: `GET /api/geo/brasil` (27 UFs, `ufsComBase`), `GET /api/geo/brasil/:uf` (municípios da UF),
  `GET /api/geo/brasil/ranking?uf=&ordem=mediaT|anoBomT|veraoHa|segundaSafraHa|invernoHa|tHaMedia&limite=`.
- **VAL**: ferramenta `ranking_brasil` e `ficha_municipio` para qualquer município; marca `[[m:CODIGO]]` de qualquer
  estado.
- **Dados**: `node scripts/geo-brasil.mjs --pam` (≈2 min, refazer quando o IBGE publicar a PAM nova) gera
  `data/geo/brasil/pam-municipios.json.gz`; `--malhas` gera `data/malhas/<UF>.json` das UFs que faltarem.
- Próximas fases (base de imóveis por estado e as fontes nacionais que ainda filtram o RS):
  `docs/superpowers/specs/2026-12-20-geomap-brasil-design.md`.

### Carga por estado: imóveis de outros estados (`server/geo-estados.js`)

O RS continua no motor principal, sempre na memória. Os outros estados ficam no **bucket do Railway**
(`geomap-estados`, em `estados/<UF>/`, com o índice `estados/indice.json`) ou, em desenvolvimento, em
`data/geo/estados/<UF>/`. Cada estado ganha um motor só dele na primeira consulta: o servidor baixa a base do bucket
para o disco (`GEO_ESTADOS_CACHE`, padrão `.data/estados-cache`, teto `GEO_ESTADOS_CACHE_MB`, padrão 4096) e carrega;
quando passa do limite (`GEO_ESTADOS_NA_MEMORIA`, padrão 1), o estado usado há mais tempo sai da memória. Estado
sem consultas por 10 minutos também sai (`GEO_ESTADOS_OCIOSO_MIN`; `0` desliga) e volta, da cópia em disco, na próxima
consulta. O `npm start` usa `--expose-gc` para devolver essa memória na hora: parado, o Node não a recolhe sozinho.
Só uma base carrega por vez (quem troca de estado sem esperar entra na fila), e o cruzamento de embargos do estado que
saiu para na hora. Estado sem as camadas socioambientais aparece como "sem triagem" na ficha e "conferir" no EUDR.

- **Bucket**: o servidor lê com as credenciais só de leitura (`GEO_BUCKET_ENDPOINT`, `GEO_BUCKET_NOME`,
  `GEO_BUCKET_REGIAO`, `GEO_BUCKET_CHAVE`, `GEO_BUCKET_SEGREDO`, por referência ao bucket no Railway). O índice é
  relido a cada 10 minutos; base nova de um estado troca a cópia na próxima consulta. Bucket fora do ar: o estado
  responde 503 com aviso, o RS e o Brasil seguem normais.
- **BA e MG aguardam memória** (`GEO_ESTADOS_SEM_MEMORIA`, padrão `BA,MG`): as bases ficam prontas no bucket, mas o
  servidor não abre até ter memória para elas. Medido aqui: RS sozinho usa 1,4 GB de heap; RS + PR (745 mil imóveis)
  3,0 GB, perto do teto de 4 GB do `npm start`. BA e MG têm quase o dobro do PR. Para abrir, suba o
  `--max-old-space-size` (o serviço tem 24 GB) e esvazie `GEO_ESTADOS_SEM_MEMORIA`.
- **De que estado é a consulta**: `?uf=`, o código IBGE do município, o centro da janela do mapa (`bbox`) ou o ponto
  (`lat`/`lng`) pela divisa do IBGE (`public/limites-uf.json`), o código do CAR (`CAR:MS-…`) ou o imóvel do vínculo.
  Parcela SIGEF pelo ID procura no RS e nos estados na memória. Brasil, VAL, carteira e cadastro ficam no principal.
- **Tela**: no panorama, o estado com base própria mostra potencial, carteira e (com camadas) alertas; imóveis no mapa,
  ficha do imóvel, ficha do município, produtores da base e busca de nome funcionam como no RS. A ficha diz o que a
  base do estado ainda não tem.
- **VAL**: as ferramentas de imóveis com município, CAR ou ponto de um estado com base própria rodam no motor dele.
- `GET /api/geo/estados`: estados com base, os que aguardam memória, os que estão na memória, o limite e o bucket.
- **O que a base de um estado novo ainda não tem** (o RS tem): área consolidada do CAR, camadas socioambientais
  (PRODES, terras indígenas, UCs; sem elas o imóvel aparece "sem alerta", e a tela avisa que isso não quer dizer
  livre), MapBiomas, relevo, solos, crédito por imóvel, empresas (CNPJ), armazéns, VTN e mercado de compra.
- **Potencial com a safrinha** também por imóvel: o mercado do estado traz o milho de 1ª e de 2ª safra (PAM), e a
  safrinha soma sobre a lavoura de verão do imóvel (no RS nada muda: o arquivo não tem `milho2`).

**Montar os estados** (serviço `geomap-construtor` no projeto VAL MAPA): é o mesmo app com `GEO_MODO=construtor` e as
credenciais de gravação do bucket. Para cada UF baixa o CAR e o SIGEF município por município, monta, envia ao bucket
e atualiza o índice; estado que já está no índice é pulado (`GEO_REFAZER=1` refaz todos, `GEO_REFAZER=PR,SC` só
esses; `GEO_UFS` escolhe a lista). Quando termina, o serviço para sozinho; para atualizar as bases, faça um novo
deploy dele com `GEO_REFAZER`. Tempo medido: PR em 9 min, SP em ~15 min.

À mão (um estado, na sua máquina):

```bash
node scripts/geo-estado.mjs MS --baixar <pasta>                # CAR (SICAR) e SIGEF (INCRA), município por município; retoma
node scripts/geo-estado.mjs MS --montar <pasta> [--saida <dir>]  # <dir>/MS/imoveis-ms-N.ndjson.gz (partes < 95 MB)
```

Em ambiente com proxy (sessão em nuvem), rode o Node com `NODE_USE_ENV_PROXY=1`.

### Ficha do município (`/api/geo/municipio/:codigo`)

Painel à direita (gaveta de baixo no celular) que carrega por seções, cada uma com a fonte escrita embaixo:

| Seção | Rota | Fonte | Como chega |
|---|---|---|---|
| Hectares e porte | `/api/geo/municipio/:codigo` | IBGE (malha), SICAR, INCRA | da base, na hora |
| Culturas | `…/culturas` | IBGE PAM, tabela 5457 do SIDRA (último ano publicado e o anterior) | na hora, cache de 7 dias |
| Crédito rural e garantias | `…/credito` | BCB, Matriz de Dados do Crédito Rural (OData do SICOR): custeio por safra e cultura | `data/geo/municipios-credito.json` |
| Chuva | `…/chuva` | NASA POWER: chuva diária estimada (MERRA-2/GEOS-IT) e normal 2001–2025 | na hora, cache de 6 horas |
| Relevo | `…/relevo` | OpenTopoData, SRTM 30 m: altitude e declividade (classes da Embrapa) | `data/geo/municipios-relevo.json` |
| Valor da terra nua | `/api/geo/municipio/:codigo` | Receita Federal, VTN do ITR 2026 (ou 2025), R$/ha por aptidão; 199 municípios do RS informaram | `data/geo/municipios-estrutura.json` |
| Armazenagem e logística | `/api/geo/municipio/:codigo` | CONAB (SICARM): capacidade por dono e quanto da safra cabe; DNIT/ANTAQ: distância ao porto de Rio Grande, ao porto ou terminal mais perto e ao trilho | `data/geo/municipios-estrutura.json` |
| Estrutura e pecuária | `/api/geo/municipio/:codigo` | IBGE, Censo Agro 2017 (estabelecimentos, tratores, irrigação, armazém na fazenda, financiamento) e PPM (rebanhos e leite) | `data/geo/municipios-estrutura.json` |
| Socioambiental | `/api/geo/municipio/:codigo` | INPE (PRODES, TI, UC), IBAMA e SICAR cruzados nos imóveis do CAR | da base, na hora |
| Áreas embargadas | `…/embargos` | IBAMA, camada pública do PAMGIA (município inteiro; sem nome nem CPF/CNPJ) | na hora, cache de 12 horas |

A camada **Armazéns** do mapa (tecla **A**, rota `/api/geo/armazens`) mostra as 2.761 unidades de empresas e cooperativas, com tamanho pela capacidade; armazéns de pessoa física entram só nos totais do município. O panorama ganhou as métricas **Armazém** (quanto da safra cabe nos armazéns) e **Terra** (VTN de lavoura boa). `municipios-estrutura.json` e `armazens-rs.json` são gerados por `scripts/geo-estrutura.mjs` (rodar de novo a cada ano, ou quando sair a tabela nova do VTN).

Os arquivos `municipios-*.json` são gerados por `scripts/geo-municipios.mjs` (`--relevo` uma vez; `--credito` todo mês, para trazer os contratos novos). Garantias registradas (penhor, hipoteca, alienação fiduciária, CPR) não são públicas por imóvel; a ficha mostra o custeio do SICOR como o sinal público mais próximo e explica isso. A chuva é estimativa por satélite e modelo, não medida de pluviômetro: o portal do INMET recusa download automático.

### Produtores da base, nomes ligados às áreas e VAL, a pesquisa com IA (`public/geo-pesquisa.js`)

- **Produtores da base** (camada do mapa, tecla **R**, rota `/api/geo/produtores-base?municipio=|bbox=&areaMin=&tipo=&fonte=&naoClientes=1&semCritico=1`): pessoas e empresas que aparecem nos cadastros públicos de cada município, já com pin. Montados na carga (`server/geo-prospeccao.js`) juntando, pelo nome e no mesmo município, o nome das parcelas do SIGEF (pin na maior parcela, as parcelas viram as áreas do produtor) e as empresas do agro do CNPJ (pela razão social ou pelo sócio pessoa; sem endereço exato, ganham pin quando casam com uma parcela). Os armazéns de pessoa física da CONAB vêm sem nome ("PESSOA FÍSICA"): a capacidade soma para o produtor cuja área contém o armazém. Os filtros só escolhem o que aparece. **Nada entra sozinho na carteira do VAL**: o cartão tem "Cadastrar no VAL", que abre o cadastro com o nome e as áreas já selecionadas. Quem já é cliente (área vinculada ou mesmo nome no município) aparece em verde.
- **Nomes ligados à área** (ficha do imóvel, rota `/api/geo/imoveis/:id/detalhe`): o nome das parcelas SIGEF do imóvel, o responsável por embargo do IBAMA que cai nele, o produtor da base, empresas do município com o mesmo nome, o valor estimado da terra (lavoura × VTN de lavoura boa + resto × VTN de campo) e o armazém e a cooperativa mais perto. O CAR não publica o dono: os nomes são pistas, e a tela diz isso.
- **Empresas do agro** (`/api/geo/empresas?q=&municipio=&grupo=&capitalMin=`, `/api/geo/empresas/:cnpj`): estabelecimentos ativos no RS com atividade do agro (produção, cerealistas, insumos, armazéns gerais, agroindústria), com razão social, atividade, capital, porte e quadro de sócios. Na ficha do município, a seção **Produtores** mostra a contagem e as maiores empresas.
- **VAL, a pesquisa com IA** (tecla **Q**, botão "VAL" na busca, ou uma pergunta digitada na busca). Na tela e nas respostas ela se chama **a VAL**: `POST /api/geo/ia` com `{ pergunta, historico, unidade }` responde em eventos (`passo`, `fim`, `erro`). O servidor (`server/geo-ia.js`) usa o Claude Opus 5.5 da Anthropic pela API oficial (`@anthropic-ai/sdk`) com 8 ferramentas **só de leitura** sobre a base em memória (imóveis com filtros, busca de nome em todos os cadastros, detalhe do imóvel, ficha do município, ranking de municípios, empresas, produtores da base e carteira do VAL). A VAL não cadastra, não vincula e não apaga nada. A resposta marca os itens citados (`[[i:ID]]`, `[[p:ID]]`, `[[e:CNPJ]]`, `[[m:IBGE]]`, `[[v:ID]]`), que a tela transforma em botões e pins. Liga com a variável `ANTHROPIC_API_KEY`; sem ela a gaveta avisa que está desligada. A pergunta, o histórico curto e os resultados das consultas (inclusive nomes da carteira do VAL) vão para a API da Anthropic.
- **Unidade do potencial**: toneladas ou sacas de 60 kg (menu Camadas → Unidade do potencial). Vale para o panorama, a ficha do município, a ficha do imóvel, a soma das áreas, os produtores da base e as respostas da VAL; o produtor novo criado a partir das áreas nasce com o volume na unidade escolhida.

Arquivos gerados por `scripts/geo-nomes.mjs`:
- `--empresas <pasta>` → `data/geo/empresas-rs.json.gz`, a partir dos dados abertos do CNPJ da Receita (baixe a edição do mês em arquivos.receitafederal.gov.br → Dados → Cadastros → CNPJ: `Estabelecimentos*`, `Empresas*`, `Socios*`, `Cnaes`, `Municipios`, `Naturezas`, `Qualificacoes`). Rodar de novo a cada 1 ou 2 meses.
- `--conab` → `data/geo/produtores-armazem.json` (armazéns de pessoa física da CONAB, com ponto e capacidade; a CONAB não publica o nome).
- `--embargos [csv]` → `data/geo/embargos-responsaveis.json` (nome do responsável por cada termo de embargo do IBAMA no RS; CNPJ só de empresa).
- `--outorgas` → `data/geo/outorgas-rs.json` (outorgas de uso de água da ANA no RS, estaduais e federais, superficiais e subterrâneas: ponto, finalidade, vazão, validade, empreendimento e responsável; sem CPF/CNPJ).

### Arquivos prontos do imóvel e memorial descritivo (`server/geo-exportar.js`)

No cartão de qualquer imóvel (CAR ou SIGEF), **Baixar arquivos** abre a janela de exportação. A rota é `GET /api/geo/exportar/:id?formato=kmz|kml|shp|geojson|gpx|csv|txt|html|resumo&saida=norte|sul|leste|oeste&inicio=lat,lng[&uso=0|inpe][&confrontantes=0][&estilo=tecnico]`.

| Formato | Conteúdo |
|---|---|
| KMZ / KML (Google Earth) | perímetro com estilo, pasta "Uso do solo (MapBiomas)" com uma pasta por grupo (Lavoura com soja, arroz, outras temporárias e perenes; Mata nativa; Campo nativo; Pastagem plantada; Silvicultura; Mosaico; Água; Outros), cada polígono com a área em ha, vértice de saída marcado, pasta de vértices, e o memorial na descrição (no KMZ também em `memorial-descritivo.txt`) |
| Shapefile (.zip) | `imovel_perimetro`, `imovel_uso_do_solo` e `imovel_vertices`, em SIRGAS 2000 (.prj), com atributos |
| GeoJSON | perímetro, classes de uso e vértices numa FeatureCollection |
| GPX | trilha do perímetro e um waypoint por vértice, para o GPS de campo |
| CSV | vértices com lat/long, N/E em UTM, fuso, azimute e distância até o próximo, e confrontante |
| Memorial simples (padrão; TXT e página para imprimir/PDF) | em linguagem comum: **o imóvel** (área, perímetro, região do município, a localidade com nome mais perto e a estrada), **registros** (CAR com situação e data do cadastro, matrículas já normalizadas, parcela SIGEF), **divisas** agrupadas por vizinho e lado ("A leste, do V-002 ao V-003, 1,11 km: Fazenda Santa Rita (parcela SIGEF, matrícula 4567)"), **uso da terra** numa frase ("lavoura 189,5 ha (67%), quase toda soja; mata nativa 60,7 ha…"), a lista dos **pontos** (lat/long decimal, UTM, distância e rumo até o próximo) e **observações** simples. A página traz o croqui do perímetro com os trechos de divisa numerados, o norte e a escala |
| Memorial técnico (`estilo=tecnico`) | o texto corrido tradicional, vértice a vértice: "Inicia-se no vértice V-001, de coordenadas N… e E…; deste, segue confrontando com…, com azimute de…° e distância de… m, até o vértice V-002…", com o quadro de uso do solo, no formato que os cartórios costumam ver |

Detalhes:
- **Saída do memorial:** o vértice V-001 é o mais ao norte (padrão), ao sul, a leste ou a oeste, ou o mais perto de um ponto escolhido, clicando no mapa ou digitando a coordenada.
- **Cálculo:** azimutes e distâncias no plano UTM (SIRGAS 2000, fuso 21 ou 22).
- **Vértices:** o SIGEF mantém todos, porque cada um é um marco. No CAR saem os alinhados com menos de 0,5 m de desvio.
- **Confrontantes:** o imóvel (parcela SIGEF com nome, ou CAR) do lado de fora do meio de cada lado. Valem para perímetros de até 400 vértices.
- **Divisas (memorial simples):** lados seguidos com o mesmo vizinho e voltados para o mesmo lado (norte, leste, sul, oeste) viram um trecho; trecho com menos de 3% do perímetro entra no vizinho com o mesmo confrontante (contorno sinuoso não vira dezenas de trechos).
- **Polígono com defeito:** o desenho do registro com bordas que se cruzam, que se encostam ou ponta dobrada sai corrigido (veja "Qualidade dos dados"), e o memorial avisa.
- **Uso do solo:** por padrão vem do **MapBiomas** (veja abaixo), recortado do raster embarcado na hora, sem consulta externa: mata nativa, campo nativo, soja, arroz, outras lavouras temporárias, perenes, pastagem plantada, silvicultura, mosaico, água e outros, cada classe com os seus polígonos (pixels de 30 m emendados em retângulos) e a área ajustada à do imóvel. O memorial traz o resumo por grupo e a lista por classe.
- Com `uso=inpe` (ou na janela, "PRODES do INPE"), o uso vem do PRODES (Mata Atlântica e Pampa), consultado por janela no TerraBrasilis e guardado em memória.
  - Área convertida até 2000, mais o desmatamento anual e o resíduo, é a **área aberta / agricultável** (lavoura, pastagem plantada, silvicultura).
  - A hidrografia é **água**.
  - O resto do perímetro é **vegetação nativa remanescente** (mata ou campo nativo).
  - O cálculo é feito numa grade de 10 m ou mais, e as áreas fecham com a área do perímetro.
  - Se o INPE não responder, os arquivos saem só com o perímetro. Sem o raster do MapBiomas no servidor, o PRODES é o padrão.
- **Croqui sobre satélite:** o croqui da página do memorial é desenhado sobre a imagem de satélite (Esri World Imagery), com o crédito "Imagem: Esri, Maxar, Earthstar Geographics". Sem a imagem, o croqui sai só com o desenho.

### Matrículas do CAR (`server/geo-divisao.js`, `public/geo-divisao.js`)

Um CAR costuma juntar várias matrículas. No cartão de um CAR (ou de uma parcela SIGEF dentro dele), **Matrículas do CAR** abre uma gaveta que divide o CAR em uma peça por matrícula e gera os memoriais de cada uma.

O que a pessoa vê:
- **Peças no mapa**, por ordem de confiança: primeiro as parcelas **SIGEF** (o desenho do registro, que nunca é alterado), depois as **certidões lidas pela IA** que trazem coordenadas, e por fim uma **proposta cortada por área** para as matrículas que só têm a área. A proposta é ajustada na imagem de satélite, arrastando as divisas; o que sobra aparece como área livre.
- **A conferir:** toda peça que não vem do SIGEF nem de uma certidão com coordenadas e sistema geodésico conhecido (proposta, desenhada à mão, parte separada de uma parcela SIGEF) sai marcada "a conferir".
- **Certidão pela gaveta:** o PDF ou as fotos são lidos na hora, o laudo e o perímetro juntos, e contam como **uma** leitura no limite diário.
- **Memorial por matrícula:** botão de memoriais em HTML (para imprimir), ZIP ou TXT, simples ou técnico. Em todos, o memorial em texto de cada matrícula traz o perímetro e os confrontantes. Só a **página HTML** traz a capa (croqui do CAR, quadro resumo e avisos) e, em cada matrícula, o croqui sobre satélite e a **área agricultável** (soja, arroz, outras temporárias, perenes, mosaico e pastagem; os talhões são os blocos contínuos com 1 ha ou mais). O **TXT** traz só os memoriais em texto. O **ZIP** traz um TXT por matrícula e os desenhos em KMZ, Shapefile e GeoJSON, com os polígonos da área agricultável e os talhões.

Regras:
- As peças não se sobrepõem (tolerância de 0,01 ha) e a soma das partes dentro do CAR mais a área livre fecha com a área do CAR (± 0,5%).
- Uma parcela SIGEF entra se cruzar o CAR com 1 ha ou mais, ou 5% ou mais da parcela. Duas parcelas sobrepostas: a menor perde a sobreposição, com aviso.
- Uma certidão com coordenadas só é aceita se a área do polígono diferir até 10% da área da certidão e pelo menos metade dele cair sobre o CAR; senão a matrícula entra pela área, com o motivo.
- Coordenadas em SAD 69 ou Córrego Alegre são convertidas para SIRGAS 2000 pela translação geocêntrica do IBGE (R.PR 1/2005); as UTM são desfeitas no elipsoide do próprio datum (UGGI-67 ou Hayford). O memorial da matrícula avisa que as coordenadas da certidão foram convertidas.
- Separar uma parcela SIGEF que passa para fora do CAR: o que sobra dela e as partes recortadas ficam só com a parte dentro do CAR, com o aviso de quantos hectares ficam fora e de que a borda do CAR não é certificada.
- A mesma matrícula duas vezes na lista (mesmo número e cartório compatível) vira uma peça só, a que tem a leitura, com aviso.
- Todo memorial traz o aviso de que **precisa de responsável técnico (ART/TRT) antes do protocolo**. Sem CPF/RG.
- A divisão salva fica guardada por CAR. O servidor refaz as peças SIGEF e de certidão a partir da base e recusa, com erro 422 e sem salvar nada, peça fora do CAR ou sobreposta. Se a base mudou depois de salvar, o memorial avisa.

Rotas (`:id` é o CAR, ou uma parcela SIGEF dentro dele):
- `GET /api/geo/divisao/:id`: a divisão salva, ou o rascunho só com as parcelas SIGEF.
- `POST /api/geo/divisao/:id/propor`: junta as matrículas pendentes (`pendentes[]`, com `leituraId` ou número e área) e propõe os cortes.
- `POST /api/geo/divisao/:id/cortes`: refaz só os fragmentos cujas divisas foram movidas (ou `ajustar` para a área da certidão).
- `PUT /api/geo/divisao/:id`: salva. `DELETE`: apaga a divisão salva.
- `GET /api/geo/divisao/:id/memorial?formato=html|zip|txt&estilo=simples|tecnico[&saida=norte|sul|leste|oeste]`.
- `POST /api/geo/matriculas` com `divisao: true`: lê a certidão e o perímetro (uma leitura no limite).

Biblioteca nova: `polygon-clipping` (recortes em lng/lat, como o GeoJSON, o SIGEF e o CAR definem as bordas; as áreas são medidas em UTM, com os lados longos subdivididos na reta lng/lat). As variáveis de ambiente não mudam.

### Qualidade dos dados (`server/geo-qualidade.js`)

Levantamento de 05/12/2026 na base do RS (795.495 registros) e o que a carga da base faz com cada problema:

| Problema | Quantos | O que o Geomap faz |
|---|---|---|
| Nome do SIGEF em caixa alta ("DECIO SCHNEIDER - PARCELA 03") | 15 mil | vira título ("Decio Schneider - Parcela 03"), com os acentos comuns que a caixa alta perdeu (São, João, Rincão, Capão, Conceição…) |
| Nome que não identifica ("Sem Denominação", "Gleba A", "Chácara", "Imóvel Rural") | 21,9 mil | sai: o registro fica "sem nome" em vez de um nome falso |
| Sufixo de parcela ("- Parte 1", "- Gleba 01") | 86 mil | fica na parcela SIGEF; sai do nome do CAR, que é o imóvel inteiro |
| Trecho repetido ("CHAPADA - CHAPADA") | — | fica uma vez |
| Nome feito só de "Sem denominação" em vários trechos ("Sem denominação - Sem denominação I") | — | sai; com um nome de verdade junto ("Sem denominação - Fazenda Boa Vista"), fica só o nome |
| Acentuação quebrada na origem, UTF-8 lido como Latin-1 ("CanguÃ§u", "MunicÃ­pio"), sobretudo nas outorgas do SNIRH | ~8,2 mil caracteres nas outorgas, 2 nomes de imóvel | volta sem perda (`consertarMojibake`) na carga das outorgas, nos nomes dos imóveis e já na gravação pelo `scripts/geo-nomes.mjs --outorgas`; o "Ã" de verdade ("Capão") fica |
| CAR com o mesmo polígono de outro (recadastro sem cancelar o antigo) | 805 (39 mil ha) | o mais recente fica como principal; o repetido não soma no município, no panorama nem no potencial, e o cartão e o memorial avisam |
| Polígono com bordas que se cruzam, se encostam ou ponta dobrada | 1.368 | corrigido na hora para o arquivo da EUDR, as exportações e o memorial (1.362 consertados; os 5 que sobram não têm área). Laço torcido dentro do imóvel e lasca menor que 100 m² saem, com a área informada |
| Área declarada × área do polígono | 99,9% batem em 5% | nada a fazer |

A limpeza de nomes e a marcação dos repetidos custam cerca de 2,3 s na carga da base.

### Cobertura e uso da terra: MapBiomas (mata × lavoura)

Mapa anual de satélite do MapBiomas (Coleção 11, ano 2025, pixel de 30 m), reclassificado em 12 classes do Geomap. No RS dá 6,8 milhões de ha de soja, 1,0 milhão de arroz, 4,9 milhões de mata nativa e 7,0 milhões de campo nativo.

| Grupo | Classes do MapBiomas (código da legenda) |
|---|---|
| Mata nativa | formação florestal, savânica, mangue, floresta alagável, restinga arbórea (1, 3, 4, 5, 6, 7, 49) |
| Campo nativo | formação campestre, campo alagado, herbácea e arbustiva, afloramento, apicum, restinga herbácea, marisma (10, 11, 12, 13, 29, 32, 50, 77, 84) |
| Lavoura | soja (39), arroz (40), outras temporárias: milho, trigo, fumo, cana, algodão (18, 19, 20, 41, 62), perenes: café, citros, outras (35, 36, 46, 47, 48) |
| Pastagem plantada · Silvicultura · Mosaico de usos | 15 · 9 · 14 e 21 |
| Água · Outros | 26, 31, 33 · urbano, mineração, fotovoltaica, eólica, praia, outras não vegetadas (22, 23, 24, 25, 30, 75, 91) |

Onde aparece:
- **Cartão do imóvel:** "Uso do solo · MapBiomas 2025", com barra e hectares por grupo (lavoura com soja e arroz à parte).
- **Ficha do município** (aba Hectares): cobertura do município inteiro, no limite do IBGE.
- **Arquivos do Google Earth e memorial:** veja acima.
- **Pesquisa com IA:** `buscar_imoveis` ganhou `mata_min_ha`, `mata_max_pct`, `lavoura_mapeada_min_ha`, `cultura_mapeada` + `cultura_min_ha` e a ordem `mata` ou `lavoura_mapeada`; cada imóvel volta com `coberturaMapBiomas`. O ranking de municípios ganhou `mata_nativa_ha|pct`, `lavoura_mapeada_ha|pct`, `soja_mapeada_ha`, `arroz_mapeado_ha`, `silvicultura_ha`, `pastagem_plantada_ha` e `campo_nativo_ha`.
- A "lavoura mapeada" (vista no satélite) fica ao lado da "lavoura estimada" (a lavoura de grão da imagem calibrada pelo IBGE no município), que é a base do potencial.

Para atualizar (novo ano ou coleção): na plataforma do MapBiomas, Downloads → Gerar mapa personalizado (GeoTIFF) → Cobertura 30 m → ano → Estado Rio Grande do Sul; o arquivo fica pronto em alguns minutos. Depois:

```bash
npm install
node --max-old-space-size=4096 scripts/geo-mapbiomas.mjs <arquivo.tif> --ano 2025 --colecao 11
```

O script (uns 4 minutos) gera `data/geo/mapbiomas-imoveis.tsv.gz` (hectares por classe de cada imóvel do CAR e do SIGEF e de cada município) e `data/geo/mapbiomas-rs.json` + `mapbiomas-rs-N.bin` (o raster reclassificado em blocos de 512 × 512 compactados, ~31 MB, para o recorte na exportação). Usa a biblioteca `geotiff` (só para desenvolvimento).

### Histórico do MapBiomas: antes e depois de 2008 (e de 2020)

`scripts/geo-mapbiomas-historico.mjs` compara, pixel a pixel, o mapa de cobertura de 2008 (e o de 2020, quando houver) com o mapa atual, na mesma grade de 30 m. Para cada imóvel e município calcula:

| Medida | O que é |
|---|---|
| Uso agropecuário em 2008 | lavoura, pastagem plantada, silvicultura ou mosaico em 2008: a área rural consolidada vista na imagem (Lei 12.651/2012, marco de 22/07/2008) |
| Nativa aberta para lavoura ou silvicultura | mata ou campo nativo em 2008 que hoje é lavoura ou silvicultura |
| Mata nativa convertida | mata em 2008 que hoje tem qualquer uso agropecuário |
| Nativa que hoje aparece como pastagem ou mosaico | só informativo: no Pampa costuma ser o mesmo campo pastejado, classificado de outro jeito |
| Depois de 2020 | nativa em 2020 que hoje é lavoura ou silvicultura, e mata em 2020 que hoje é lavoura, silvicultura ou pastagem plantada: conversão depois da data de corte do regulamento europeu contra o desmatamento (EUDR, 31/12/2020). Mata que virou mosaico de usos fica de fora: em 5 anos é quase sempre a borda do fragmento oscilando entre os mapas (62% da mata "convertida" no RS) |

Os mapas anuais trocam de classe na borda entre usos. Por isso um **filtro de vizinhança** descarta o pixel convertido que não tenha ao menos 4 dos 8 vizinhos também convertidos no mesmo período. Isso tira faixas de 1 pixel e pixels soltos (4,9 milhões depois de 2008 e 2,3 milhões depois de 2020, no RS) e mantém as aberturas de verdade. O filtro de 2020 é separado: a borda de uma abertura antiga não vira abertura recente.

**Alerta:**
- dispara com mata convertida ≥ 2 ha e ≥ 2% do imóvel, ou com abertura para lavoura ou silvicultura ≥ 5 ha e ≥ 5% (cerca de 6% dos imóveis em cada caso);
- é indício de satélite, não prova: o texto sempre pede para conferir a autorização de supressão e o CAR.

No RS, com 2008 × 2020 × 2025:
- São Luiz Gonzaga tinha 55% do território em uso agropecuário em 2008;
- teve 8,9 mil ha de nativa aberta para lavoura ou silvicultura e 644 ha de mata convertida depois de 2008; depois de 2020, 204 ha e 50 ha;
- no estado, depois de 2020: 144 mil ha de nativa aberta e 43 mil ha de mata convertida. O alerta de 2020 pega 0,7% dos imóveis (5,9 mil);
- é mais conservador que o PRODES: dos CARs com alerta do MapBiomas depois de 2020, 37% também têm supressão do PRODES de 2021 em diante, e o PRODES aponta 29 mil CARs (conta a conversão de campo no Pampa). O PRODES segue como o alerta crítico da triagem socioambiental.

Onde aparece:
- **Cartão do imóvel:** linha "2008", por exemplo "80% já era uso agropecuário · nativa aberta depois: 0,5 ha p/ lavoura ou silvicultura". Fica em âmbar quando passa do limite.
- **Ficha do município** (aba Hectares): bloco "Antes e depois de 2008", para comparar com a área consolidada declarada no CAR.
- **Leitura de matrícula:** o cruzamento com a base vira enrosco de atenção quando o imóvel ligado à matrícula passa do limite. Isso vale para depois de 2008 (não é área consolidada) e, com o mapa de 2020, para depois de 2020 (EUDR). A lista de imóveis do laudo mostra o histórico.
- **Pesquisa com IA:**
  - filtros `consolidado_2008_min_pct`, `abertura_pos2008_max_ha`, `abertura_pos2008_min_ha` e `com_alerta_historico`, e a ordem `abertura`;
  - cada imóvel volta com `historicoMapBiomas`;
  - o ranking ganhou `uso_agropecuario_2008_pct`, `abertura_nativa_pos2008_ha`, `mata_convertida_pos2008_ha`, `nativa_para_pastagem_pos2008_ha`, `abertura_nativa_pos2020_ha` e `mata_convertida_pos2020_ha`.
- A supressão do PRODES (INPE) continua no risco socioambiental; o MapBiomas depois de 2020 é um segundo indício, não substitui.

Para gerar, baixe os mapas de **um ano só** do RS na plataforma: Downloads → Gerar mapa personalizado → Estado Rio Grande do Sul → Cobertura 30 m → ano 2008 (e outro com 2020). Os mapas precisam estar na mesma grade do mapa atual; o script confere isso. Depois rode:

```bash
node --max-old-space-size=4096 scripts/geo-mapbiomas-historico.mjs --2008 <mapa-2008.tif> --2020 <mapa-2020.tif>
```

O `--2020` é opcional: sem ele os campos de 2020 ficam vazios. Leva cerca de 1,5 minuto e gera `data/geo/mapbiomas-historico.tsv.gz` (22 MB).

### Dossiê EUDR (regulamento europeu contra o desmatamento)

O Regulamento (UE) 2023/1115 vale a partir de **30/12/2026** para empresas grandes e médias (30/06/2027 para micro e pequenas). Soja, carne e madeira só entram na UE com a geolocalização de cada área de produção e a diligência devida: livre de desmatamento depois de **31/12/2020** (art. 3º, a) e produzido conforme a lei do país (art. 3º, b).

`server/geo-eudr.js` monta, para cada área:

- **Arquivo para o TRACES:** GeoJSON no formato do sistema de informação da EUDR, com WGS 84, 6 casas decimais e anel externo anti-horário (RFC 7946). As propriedades são só as que o sistema reconhece: `ProducerName`, `ProducerCountry` (BR), `ProductionPlace` e `Area`.
  - Buracos não são aceitos: o anel externo fica, e o aviso diz quantos hectares a área ganha.
  - Bordas que se cruzam, que se encostam ou lados dobrados: o arquivo leva o polígono corrigido automaticamente e a área pede conferência; só bloqueia (o TRACES rejeita) quando não há conserto.
- **Parecer** em três critérios, cada item com fonte:
  - **desmatamento depois de 2020:** PRODES na Mata Atlântica ≥ 1 ha bloqueia; no Pampa pede conferência, porque o PRODES inclui campo nativo, que não é floresta pela definição do EUDR; mata convertida no MapBiomas acima do limite pede conferência;
  - **legislação:** embargo IBAMA/ICMBio ativo, terra indígena e UC de proteção integral bloqueiam; embargo já desembargado, UC de uso sustentável e supressão depois de 2008 (pede ASV, Lei 12.651/2012) pedem conferência; CAR cancelado bloqueia, e suspenso ou pendente pede conferência;
  - **geolocalização:** polígono válido.
- **Nível da área:** bloqueio, conferir ou sem impedimento, o pior dos três critérios.

Rota `GET /api/geo/eudr`:
- `?producerId=…` usa as áreas vinculadas, sem contar duas vezes a parcela SIGEF dentro do CAR vinculado; `?ids=a,b` usa áreas avulsas (até 300);
- `formato=geojson` baixa o arquivo, por padrão só com as áreas sem bloqueio; `incluir=todas` leva todas e `nome=0` tira o nome do produtor.

Na tela:
- botão **Dossiê EUDR** no cadastro do produtor;
- **EUDR** no cartão da área (junto com as selecionadas);
- **Dossiê EUDR das selecionadas** na lista de resultados.

Todos abrem `/relatorio.html?eudr=…`: a folha A4 com indicadores, resumo, botões de download, mapa colorido pelo nível, parecer por área e referência (data de corte, aplicação, Brasil como risco padrão pelo Regulamento de Execução (UE) 2025/1093).

É triagem com bases públicas, não certificação. Não cobre direitos trabalhistas, tributários e contratuais, nem a consulta a povos e comunidades tradicionais.

### Painel da carteira

Todos os produtores do VAL numa tela, para priorizar o trabalho da equipe: botão **Painel da carteira** nos atalhos do painel do mapa, que abre `/relatorio.html?carteira` (rota `GET /api/geo/carteira`).

Para cada produtor, a partir das áreas vinculadas (sem contar duas vezes a parcela SIGEF dentro do CAR vinculado):

- área vinculada × área declarada no cadastro, lavoura e potencial em ano bom e na média;
- triagem socioambiental do pior imóvel;
- **EUDR:** parecer de cada área pelas regras do dossiê; o produtor fica com o pior nível (pronto, conferir, bloqueio ou sem áreas). O parecer por área fica guardado com a base;
- alertas do histórico do MapBiomas e CAR cancelado, suspenso ou pendente;
- crédito rural em aberto (SICOR, vencimento à frente), contado uma vez por CAR;
- **pendências**, do mais grave ao informativo (`server/geo-carteira.js`): sem áreas vinculadas, bloqueio ou conferência na EUDR, socioambiental crítico que não virou bloqueio, CAR com problema, área vinculada abaixo de 60% da declarada (faltam áreas) ou acima de 150% (vínculo a conferir).

A página tem indicadores, resumo, barra dos produtores por situação na EUDR, filtros (nome, município, EUDR, pendências, consultor), tabela ordenável com links para o dossiê EUDR e o relatório de cada um, mapa das áreas colorido pela EUDR (segue os filtros), quadro por município e a planilha CSV do que está filtrado (ponto e vírgula, vírgula decimal e BOM, para abrir direto no Excel). Na impressão sai em A4 deitado, sem filtros.

### VAL, a assistente sem custo por pergunta (`server/geo-val.js`)

A VAL agora responde no próprio servidor, **sem modelo de linguagem e sem usar tokens da Anthropic**: entende os pedidos mais comuns em português, consulta a base direto (em milissegundos) e responde no mesmo formato da tela, com as marcações no mapa e os arquivos prontos. O Claude só entra se a variável `VAL_IA_MOTOR=claude` estiver definida (com a `ANTHROPIC_API_KEY`). A leitura de matrícula em PDF continua usando o Claude (ler documento escaneado precisa de um modelo de visão).

Pedidos que ela entende:
- **Produtores num raio:** "produtores num raio de 30 km da Cotrijal em Não-Me-Toque", "ao redor da nossa unidade de Santo Ângelo", "a 20 km de Ijuí"; filtros "que não são clientes", "só empresas/pessoas", "acima de 100 ha", "acima de 2 mil t", "mais perto primeiro", "10 maiores". Concorrente sem município: o raio vale em volta de todas as unidades dele com armazém na CONAB. Se a coordenada da CONAB cai fora do município da unidade, ela avisa.
- **Grão no raio:** "quanto grão há a 20 km de Santo Ângelo" (potencial, fatia do VAL, armazéns, faixas, maiores áreas sem cliente).
- **Município e carteira:** "maiores produtores de Cruz Alta que não são clientes", "meus clientes em Ijuí".
- **Lugares:** "onde ficam as unidades da Cotrisal".
- **Matrícula e nome:** "matrícula 17622 em São Luiz Gonzaga", "Fazenda Santa Clara em São Luiz Gonzaga", "Costa Beber".
- **Ficha do produtor:** "ficha do Martiniano Costa Beber em Condor", "tudo sobre o …", "dossiê do …". Procura primeiro na carteira e depois na base; com o município, só nele (sem ninguém lá, no estado todo, avisando); com mais de um homônimo, lista os candidatos para escolher. Veja a seção abaixo.

O mapa recebe o círculo do raio, os produtores da base (verde), os clientes do VAL (azul) e as unidades e armazéns (losango). As listas trazem os botões **Excel (.xlsx)** e **PDF**: `GET /api/geo/val/arquivo?formato=xlsx|csv|pdf&tipo=raio|municipio|nome|matricula&...` gera uma linha por área de cada produtor com cliente do VAL, distância e rumo, imóvel, código do CAR, parcela SIGEF, **matrículas**, cartório (CNS), município, área, lavoura, potencial, **latitude e longitude** e link do Google Maps. O Excel é um `.xlsx` de verdade (cabeçalho fixo, filtro, larguras), feito sem biblioteca (`server/geo-planilha.js`); o PDF é uma página A4 deitada pronta para imprimir ou salvar em PDF.

#### Agentes da VAL (`server/geo-agentes.js`)

Cada agente junta várias consultas numa resposta só, pronta para o campo, sem custo por pergunta. A gaveta da VAL abre com a galeria dos agentes (botão **Agentes** no cabeçalho para voltar a ela): clicar no agente preenche o começo do pedido; clicar no exemplo já pergunta. A resposta vem com o selo do agente, as marcações no mapa e o botão **… em PDF** (`GET /api/geo/val/arquivo?formato=pdf&tipo=briefing&q=<pedido>` roda o pedido de novo e devolve a página A4, sem as marcações do mapa e só com links do Geomap e do Google Maps).

| Agente | Pedido | O que junta |
|---|---|---|
| **Visita** | "prepare a visita ao Costa Beber em Santo Ângelo", "vou visitar o …", "o que falar com o …", "briefing do …" | ficha (terra, potencial, armazém, pivôs, empresas), **quem compra o grão no ponto dele** (modelo de gravidade), armazém e nossa unidade mais perto, crédito rural em aberto e **próximos vencimentos**, garantias das matrículas lidas, cuidados (socioambiental, EUDR, CAR) e até 5 **pontos de conversa** em ordem de importância |
| **Comercial** | "monte minha semana de visitas em São Luiz Gonzaga", "plano da semana a 40 km da nossa unidade de …, 3 dias, 6 visitas por dia" | clientes a defender (carteira em risco, risco 40+) e oportunidades (radar), divididos em dias por região (varredura em volta da saída, começando no maior vazio), **uma rota por dia** (cor própria no mapa, rótulo "dia.parada"), PDF de cada dia, navegação no Google Maps e o crédito vencendo em 60 dias fora da semana |
| **Crédito** | "posso vender a prazo para o …?", "posso fazer barter com o …?", "o … é bom pagador?", "análise de crédito do …" | parecer **Não recomendado agora / Com cautela / Favorável com garantia real / Favorável na triagem**, com os motivos (embargo ativo impede; alerta crítico, EUDR, CAR suspenso, crédito em 4+ instituições, garantia sem margem pedem cautela), a modalidade sugerida, o limite pela margem livre das matrículas, a dívida rural por vencimento e os documentos |
| **Socioambiental** | "checagem EUDR da carteira", "EUDR do …", "embargos em Cruz Alta", "imóveis com mais de 500 ha e embargo ativo no RS" | carteira (bloqueio, crítico, conferir, CAR, alerta de 2008, sem área vinculada), produtor (cada área com o motivo) ou município/estado (imóveis críticos), sempre com **o que fazer** para cada motivo e os links do Painel e do Dossiê EUDR |
| **Mercado** | "estratégia para ganhar mercado em Ijuí", "diagnóstico de Cruz Alta para a C.Vale", "onde abrir uma unidade …" | grão, armazéns (quanto da safra cabe), quem compra e a concentração, a posição da empresa citada, pivôs, crédito vencendo em 120 dias, onde atacar primeiro (radar) e as **recomendações** |
| **Consultor** | "o que é CPR?", "qual a diferença entre hipoteca e alienação fiduciária", "quando se planta soja no RS?", "como faço para ler a matrícula", "glossário" | a **base de conhecimento** (`server/geo-conhecimento.js`, 49 verbetes em 6 temas: terra e registro, crédito rural, garantias, ambiental e EUDR, mercado e produção, como usar o Geomap), cada um com a fonte (lei ou base) e "veja também"; uma palavra solta que não é nome de ninguém ("LTV", "CPR") também cai aqui |

As consultas diretas (raio, radar, carteira em risco, crédito vencendo, garantias, concorrente, pivôs…) continuam como antes; o agente só entra quando a frase pede o trabalho completo. As regras que decidem (pontos de conversa, parecer, recomendações, divisão em dias) são funções puras testadas em `test/geo-agentes.test.js`. Com `VAL_IA_MOTOR=claude`, a IA do Claude ganha as ferramentas `rodar_agente` e `consultar_conhecimento`.

#### A VAL aprende com a equipe (`server/geo-aprendizado.js`)

Sem modelo de linguagem e sem caixa-preta: o que a equipe marca fica na coleção `aprendizado` (tabela `mapa_aprendizado` no PostgreSQL), sempre sem dado pessoal (o texto livre perde CPF, CNPJ, RG, telefone e e-mail antes de ser guardado).

| O que a equipe faz | Onde | O que a VAL aprende |
|---|---|---|
| **Ajudou? Sim / Não** em qualquer resposta; no "Não", o que faltou e, se for o caso, o agente certo | barra embaixo da resposta (`POST /api/geo/val/retorno`) | a avaliação por agente; com o agente certo, a pergunta vira **ensino** e a resposta é refeita na hora |
| **Ensinar a VAL** quando ela não entende | botões dos agentes embaixo da resposta (`POST /api/geo/val/ensinar`) | pergunta com o mesmo molde (as palavras que contam, sem município e sem números) vai direto para o agente; nos agentes que pedem um nome, o pedido sem o nome ("paga em dia") vale para outro produtor quando a VAL não teria outro caminho |
| Pergunta que a VAL não entendeu (não achou, ou o pedido tem cara de pergunta e só achou imóvel por acaso) | automático | fica anotada, agrupada pelo molde, com quantas vezes; some quando alguém ensina |
| **Registrar a visita** (positiva, neutra, negativa; o que funcionou; anotação) | resposta do Agente de Visita (`POST /api/geo/val/visita`) | o agente lembra da visita ("Da última vez") e sobe o ponto que funcionou com ele; com 3 visitas ou mais por assunto, reordena os pontos de conversa para todos (a EUDR continua primeiro); visita a cliente do VAL entra no cadastro como interação e atualiza o último contato |
| **Como foi a semana?** (um toque por visita) | resposta do Agente Comercial | o resultado por motivo (radar: potencial, crédito vencendo, pivô, grão disputado, distância; carteira em risco: concorrência, contato, intenção, crédito, distância); com 3 visitas ou mais por motivo, a nota das oportunidades ganha até ±10 pelo perfil que dá resultado |
| **"aprenda: FOB é …"** ou **Ensinar um conceito** | chat ou painel (`POST/DELETE /api/geo/val/verbete`) | conceito da equipe na base do Agente Consultor (no empate, vem antes do verbete da base) e no glossário |

"O que você aprendeu?" abre o painel: avaliações por agente, perguntas ensinadas, conceitos, visitas, os pesos aprendidos (com a média de comparação), o que a VAL ainda não entende e **o que melhorar** (perguntas repetidas sem resposta, agente com muitas respostas que não ajudaram, ponto de conversa que não funciona, perfil que vale subir no radar para todos). A planilha (`/api/geo/val/arquivo?formato=xlsx&tipo=aprendizado`) traz tudo, uma aba por tipo, para quem cuida do Geomap. Os pesos são suavizados (puxados para a média com poucos casos) e só valem com 3 casos ou mais. Testes em `test/geo-aprendizado.test.js`.

### Ficha do produtor (`GET /api/geo/ficha-produtor?p=|v=`)

Tudo o que a base sabe de um produtor numa página, para o produtor da base (`p`) ou o cliente do VAL (`v`):
- **Quem é:** tipo, município, se já é cliente (pela área vinculada ou pelo mesmo nome no município), onde o nome apareceu (SIGEF, CONAB, CNPJ, outorga), localização; para o cliente, relacionamento, consultor e quantas interações (só a contagem e a data da última).
- **Terra e potencial:** áreas, matrículas, área somada, lavoura estimada, porte em módulos fiscais, potencial em ano bom e na média (soja, milho e trigo), armazém próprio na CONAB.
- **Socioambiental e EUDR:** o pior nível e os motivos; o parecer EUDR de cada área e a área sem bloqueio.
- **Crédito rural** do SICOR nos CARs dele (em aberto, valor, vencimento, bancos, produtos), **empresas** do CNPJ (razão social, capital, sócio) e **outorgas de água** (pontos vizinhos juntados).
- **Perto dele:** as unidades cadastradas mais perto (distância e rumo), os armazéns da CONAB mais perto e os clientes do VAL a até 30 km.
- **Áreas:** uma linha por imóvel com CAR e situação, parcela SIGEF, matrículas, cartório, área, lavoura, potencial, porte, socioambiental, EUDR, solo principal, % mecanizável, crédito ativo, latitude, longitude e link do Google Maps.

Cliente do VAL sem área vinculada: entram as áreas do produtor da base com o mesmo nome no município, marcadas como **ainda não vinculadas**. A ficha leva só o nome que já é público nos cadastros (nada de CPF, telefone, e-mail ou endereço).

Arquivos: `GET /api/geo/val/arquivo?tipo=ficha&p=|v=&formato=xlsx|csv|pdf`. O Excel tem duas abas (**Ficha**, com item e valor por seção, e **Áreas**); o PDF é a página A4 com os destaques, os quadros e a tabela das áreas. Atalhos: a VAL ("ficha do …"), o botão **Ficha do produtor: PDF · Excel** no cartão do produtor da base e **Ficha em Excel** na gaveta do cliente.

### Análise de concorrente e origem do grão (`GET /api/geo/concorrente`, `/api/geo/origem-grao`)

Peça à VAL "analise o concorrente Viera Agrocereais e gere um PDF com os produtores próximos às unidades e um plano de ação", "de onde vem o grão da Três Tentos", "onde são as unidades da X e gere um relatório de onde vem o grão deles" ou "quem entrega para a Cotrijal em Não-Me-Toque". O nome é tirado de qualquer frase; a VAL tenta os trechos até achar a empresa nos armazéns da CONAB.
- **Unidades:** todos os armazéns da empresa (com município, só os dele), com capacidade e o grão estimado de cada um.
- **De onde vem o grão:** modelo de gravidade (Huff).
  - Cada imóvel com lavoura tende a entregar nos armazéns maiores e mais perto, na proporção capacidade ÷ distância² entre todos os armazéns da CONAB a até 60 km dele (`km=` muda o alcance; distância mínima de 3 km).
  - O que a empresa recebe é a soma do potencial na safra média × a chance dela; o cálculo sai por célula de ~2 km (~4 km para empresa com mais de 10 unidades).
  - Resultado: grão por safra média e em ano bom, giro sobre a capacidade, distância que concentra 50% e 80% do grão, por município (com a fatia), por faixa de distância e quem disputa a mesma região.
- **Produtores perto das unidades:** cliente do VAL, produtor da base ou imóvel sem nome, com área, potencial, quanto tende a ir para o concorrente, a chance, a distância da unidade dele e da unidade do VAL cadastrada mais perto, e o crédito rural vencendo nos próximos 6 meses.
- **Plano de ação para atendimento**, com a ação e o prazo de cada produtor (o crédito vencendo adianta a visita):
  - A, Defender: clientes do VAL na área;
  - B, Conquistar primeiro: grão dividido (chance do concorrente abaixo de 25%) e 1.000 t ou mais;
  - C, Conquistar aos poucos;
  - D, Relacionamento de longo prazo.
  - Vem também com metas e o **roteiro da primeira semana** (as primeiras visitas na ordem mais curta, saindo da unidade do VAL mais perto; o roteiro aceita `ids=p:…,v:…,i:…`).
- **Arquivos** (`/api/geo/val/arquivo?tipo=concorrente&lugar=…`): PDF de relatório e Excel com as abas Resumo, Plano de ação, Unidades, Municípios e Concorrência.
- É estimativa para orientar a prospecção, não dado de entrega. O SICOR e a CONAB não dizem quem entrega onde.

### Para onde vai o grão: fatia de mercado (`GET /api/geo/destino-grao`)

O inverso da análise de concorrente: em vez de uma empresa, todas as que disputam o grão de uma região. Pergunte à VAL "quem domina o grão em São Luiz Gonzaga?", "para onde vai o grão de Santo Ângelo e Entre-Ijuís" ou "qual a fatia da C.Vale em São Luiz Gonzaga?". Também vale num raio ("fatia de mercado a 30 km da nossa unidade de X").
- **Modelo:** o mesmo de gravidade da origem do grão. Para cada imóvel com lavoura da região, a chance de cada armazém da CONAB a até 60 km é capacidade ÷ distância². A fatia de cada empresa é o grão da safra média que tende a ir para ela.
- **Resposta:**
  - as empresas por fatia, com o grão, quantas unidades recebem e as principais;
  - a soma das 3 maiores e a concentração (HHI: abaixo de 1.500 disputado, até 2.500 moderado, acima concentrado);
  - o líder de cada município;
  - a posição da empresa citada na frase.
- **Base real:** em São Luiz Gonzaga o mercado é disputado (HHI 1.349). Coopatrigo tem 25,9%, CESA 17,9% e Camera 13%; C.Vale fica em 7º, com 3,8%.
- **Arquivos** (`/api/geo/val/arquivo?tipo=mercado&municipio=…&empresa=…`): Excel com as abas Empresas, Municípios e Resumo, e PDF. O mapa marca as unidades das empresas que mais recebem.
- **Limites:** é estimativa para orientar a estratégia, não dado de entrega, e não conta o armazém do próprio produtor.

### Mercado do RS: quem lidera cada município (`GET /api/geo/mercado-rs?empresa=`)

O mesmo modelo de gravidade para todos os imóveis do RS, somado por município. A conta é feita uma vez por base carregada: 51 mil células de ~2 km, 3,6 s na primeira vez e 20 ms depois.
- **Cada município:** grão da safra média, o líder e o 2º com a fatia, as 3 maiores e a concentração (HHI).
- **Estado:** as empresas que lideram mais municípios e as maiores pelo grão. Na base real são 118 empresas líderes, a Cotrisal com 48 municípios.
- **Com `empresa`:**
  - a fatia dela em cada município e a posição no RS;
  - os municípios em que lidera;
  - onde é mais forte (fatia, em municípios com mais de 5 mil t);
  - onde recebe mais grão;
  - onde disputa atrás do líder (municípios com mais de 20 mil t em que ela tem pelo menos 3%).

  Exemplo da base real: a C.Vale é a 9ª do RS, com 1,9%, e lidera Júlio de Castilhos e Dilermando de Aguiar. A Cotrijal é a 2ª, com 4,7%, e lidera 31 municípios.
- **Panorama do mapa, aba Mercado:**
  - **Líder:** as 8 empresas que lideram mais municípios têm cor própria, na ordem da paleta categórica validada para daltonismo; as outras ficam em cinza. A legenda traz o nome e quantos municípios cada uma lidera.
  - **Disputa:** HHI em faixas fixas (1.000 / 1.500 / 2.500 / 4.000).
  - **Empresa:** a fatia da empresa escrita no campo, em faixas fixas (1, 5, 10, 20%).
  - A dica de cada município traz o líder, o 2º e a concentração; no modo Empresa, também a fatia e a posição da escolhida.
  - O modo e a empresa ficam guardados no navegador.
- **VAL:** entende "quem lidera o grão no RS", "onde a C.Vale é forte", "mapa de mercado da Cotrijal no RS" e "para onde vai o grão no RS". Responde com o resumo e abre o Panorama no modo certo.
- **Arquivos:** `tipo=mercado-rs&empresa=` gera Excel com as abas Municípios, Empresas líderes e Resumo, e PDF.

### Pivôs centrais (`GET /api/geo/pivos`, `scripts/geo-pivos.mjs`)

**Fontes (três levantamentos por satélite):**
1. **ANA e Embrapa, 1985 a 2019** (SNIRH, ArcGIS REST). A camada repete cada pivô em cada levantamento: 6.270 desenhos no RS viram 2.220 pivôs (centros a até 120 m são o mesmo pivô). Dá o **ano em que cada pivô aparece pela primeira vez**.
2. **ANA e INPE, 2022** (shapefile "Pivôs Mapeados em 2022" do catálogo de metadados da ANA, registro `e2d38e3f-5e62-41ad-87ab-990490841073`, 42 MB, Brasil inteiro). No RS são **3.104 pivôs, 195,3 mil ha**, o mesmo total por município da tabela oficial da ANA (Boletim SNIRH nº 4). É o desenho de cada pivô, com o município e a **dinâmica de safra** (simples, dupla, tripla, dupla de inverno...).
3. **MapBiomas Coleção 11, Sistema de Irrigação 2025** (30 m). Na plataforma: Downloads → Gerar mapa personalizado → Rio Grande do Sul → Agricultura → Sistema de Irrigação; o ano exportado é o mais recente. Ele confirma quais pivôs ainda aparecem em 2025 (ao menos 30% do desenho marcado como pivô) e acha os **pivôs novos**: manchas de pivô fora dos desenhos da ANA, com ao menos 8 ha e preenchimento de círculo (contorno = casco convexo dos pixels; município pela malha do IBGE).

```
node --max-old-space-size=4096 scripts/geo-pivos.mjs --ana2022 <pasta do shapefile> --mapbiomas <irrigacao-2025.tif>
```

Grava `data/geo/pivos-rs.json.gz`. Cada pivô: centro, hectares, município, primeiro e último ano em que aparece, contorno, fonte do desenho (`ana22`, `ana` = só no histórico, `mb` = novo do MapBiomas), safra de 2022 e fração vista pelo MapBiomas.

**Resultado (dezembro de 2026):** 3.587 pivôs, 218,2 mil ha. São 3.104 da ANA 2022, 171 só do histórico (33 deles o MapBiomas ainda vê) e **312 novos do MapBiomas, 12,8 mil ha**, concentrados em São Borja, São Luiz Gonzaga, Santo Antônio e São Miguel das Missões e Jóia. Dá para comparar com a Embrapa: o RS passou de 195,3 para 205,6 mil ha entre 2022 e 2024 (Boletim de Pesquisa 261, só tabelas, sem os polígonos).

**Ativo:** visto em 2022 (ANA) ou em 2025 (MapBiomas). O pivô só do histórico que o MapBiomas não vê fica "não aparece desde <ano>". O mapa de 30 m do MapBiomas marca só uns 87 mil ha de pivô no RS, cerca de 45% da área da ANA. Por isso ele serve para **confirmar** um pivô ("confirmado pelo MapBiomas 2025": 1.194 pivôs) e para **achar os novos**, nunca para dizer que um pivô parou.

**Pedidos à VAL:**
- "áreas de pivô entre São Luiz Gonzaga e São Miguel das Missões" (todos os municípios citados);
- "pivôs a 30 km de Cruz Alta";
- "municípios com mais pivôs no RS".

**Por município:** pivôs, hectares, % da lavoura de verão do IBGE e **potencial produtivo irrigado**. O potencial é a área × produtividade de ano bom do município, soja no verão e trigo no inverno; com água garantida, o ano bom vira o normal. O ganho da irrigação é a diferença para o ano médio.

**Por pivô:**
- o imóvel do CAR onde fica o centro, com matrícula;
- o dono pela base: cliente do VAL pela área vinculada, ou produtor da base pelo nome;
- a outorga de irrigação mais perto, a até 1,5 km (válida ou vencida);
- o desenho no mapa.

**Arquivos:** `tipo=pivos&municipio=A,B | lugar=&km= | todos=1`. O Excel tem as abas Resumo, Municípios, Pivôs e Donos; o PDF traz destaques, os municípios, quando os pivôs foram instalados, quem tem mais pivôs e a tabela.

**Mapa:** camada **Pivôs centrais** em Camadas (tecla V, a partir do zoom 8): azul se ativo, **verde se novo** (achado no MapBiomas depois de 2022), cinza tracejado se não aparece mais. A dica mostra a safra de 2022 e a fonte do desenho.

**A VAL** diz quantos pivôs são novos desde 2022 e marca cada um ("novo, MapBiomas"); o Excel traz as colunas Ativo, Visto pelo MapBiomas, Fonte do desenho e Safra.

### Radar de oportunidades (`GET /api/geo/radar`)

É a lista de quem visitar primeiro numa região: os produtores da base com pino e pelo menos 200 t na safra média que **ainda não são clientes do VAL** (os clientes saem e são contados à parte). Cada um tem uma **nota de 0 a 100** e o motivo de cada ponto por extenso:

| Sinal | Pontos | De onde vem |
| --- | --- | --- |
| Potencial | até 35 | safra média dos imóveis, relativa ao 90º percentil da região |
| Crédito rural vencendo nos próximos 120 dias | 8, 14 ou 20 (acima de R$ 100 mil e de R$ 300 mil) | SICOR nos CARs dele, operação contada uma vez; vai precisar vender grão |
| Pivô | 15 se novo desde 2022 (MapBiomas), 8 se só irrigado | pivôs com o centro nas áreas dele |
| Grão disputado | até 15 | modelo de gravidade no ponto dele: quanto menos a empresa mais forte leva, mais pontos. Com empresa de referência, o quanto do grão dele tende a ir para as outras |
| Distância | até 10 | só no raio: mais perto do centro, mais pontos |
| Alerta socioambiental crítico | −25 | o motivo avisa para conferir antes de comprar (EUDR) |

A nota é a soma dividida pelo máximo possível naquele pedido (sem raio, a distância não entra).

- **Pedido:** `municipio=A,B` ou `lugar=&municipio=&km=`. O lugar pode ser uma unidade, um armazém ou uma empresa; empresa sem município pega todas as unidades e vira a referência. Também aceita `empresa=` (referência), `potMin=` e `limite=`.
- **Resposta:** os totais (candidatos, clientes fora, potencial, quantos têm crédito vencendo, pivô ou pivô novo, quantos têm alerta crítico), os itens com a nota, os motivos e os pontos de cada sinal, e `roteiroUrl`.
- **Roteiro:** `roteiroUrl` monta o roteiro com os 8 primeiros sem alerta crítico. Sai do centro do pedido ou da nossa unidade mais perto.
- **VAL:**
  - "radar de oportunidades em São Luiz Gonzaga";
  - "quem visitar primeiro em Tupanciretã para a C.Vale" (empresa de referência);
  - "oportunidades a 40 km da C.Vale de Júlio de Castilhos" (raio de uma unidade).

  A resposta traz os 10 primeiros com os motivos, os pinos de 25 no mapa e os botões Excel, PDF e Roteiro dos 8 primeiros.
- **Arquivos:** `tipo=radar` gera Excel (abas Oportunidades e Resumo, com coordenadas e link do Google Maps) e PDF.
- **Base real:** em São Luiz Gonzaga são 48 produtores fora da carteira, com 38 mil t. 13 têm crédito vencendo (R$ 7,6 mi) e 23 têm pivô (8 novos). O primeiro tem R$ 800 mil vencendo em fevereiro e 6 pivôs.
- **Tempo de resposta:** o servidor liga os pivôs aos imóveis, monta o mercado do RS e carrega o crédito logo depois da carga (cerca de 2 s, "Pré-cálculo" no log). Assim a primeira consulta do radar sai em menos de meio segundo.

### Carteira em risco (`GET /api/geo/carteira-risco`)

É o par do radar: em vez de quem conquistar, os **clientes do VAL** mais expostos a levar o grão para um concorrente. Entram os clientes do RS com pino ou área vinculada; os sem local são contados à parte. Cada cliente tem um **risco de 0 a 100**, com o motivo de cada ponto:

| Sinal | Pontos | De onde vem |
| --- | --- | --- |
| Concorrente forte no ponto do cliente | até 30 | modelo de gravidade: a fatia da empresa mais forte; com empresa de referência, o grão que tende a ir para as outras |
| Tempo sem contato | até 25 (cheio a partir de 180 dias ou sem registro) | a interação mais recente do VAL ou o "último contato" do cadastro, o que for mais novo |
| Sem intenção de venda aberta | 10 | intenções do VAL que não estão fechadas nem canceladas |
| Crédito rural vencendo em 120 dias | 15 | SICOR nos CARs das áreas vinculadas; vai vender grão |
| Unidade de concorrente bem mais perto | até 20 | armazém de concorrente com pelo menos 3 mil t, a mais de 5 km mais perto que a nossa unidade. Só conta com unidades do VAL cadastradas no mapa ou com empresa de referência (cujos armazéns contam como nossos) |

- **Grão em jogo:** potencial (das áreas vinculadas ou o volume declarado no cadastro) × risco. A lista sai por esse valor, cada cliente com a **ação sugerida**: visitar, abrir a intenção de venda, oferecer compra ou troca antes do vencimento, ou reforçar a condição comercial.
- **Pedido:** toda a carteira, `municipio=A,B` ou `lugar=&municipio=&km=` (padrão 50 km); também aceita `empresa=` (referência) e `limite=`.
- **Roteiro:** os 8 de mais grão em jogo com risco 40+ saem num roteiro (`roteiroUrl`).
- **VAL:** "carteira em risco", "clientes em risco em Ijuí para a C.Vale", "quais clientes posso perder", "clientes sem visita". Responde com os 10 primeiros, os pinos e os botões Excel, PDF e Roteiro.
- **Ficha do município:** o atalho "Clientes em risco".
- **Arquivos:** `tipo=carteira-risco` gera Excel (abas Clientes e Resumo) e PDF.

### Crédito rural vencendo (`GET /api/geo/credito-vencendo`)

Custeio de soja que vence em junho é produtor que vai vender grão ou renegociar: hora de visitar. Pergunte à VAL "quem tem custeio de soja vencendo até junho a 30 km da Cotrijal em Não-Me-Toque", "vencimentos de crédito dos meus clientes nos próximos 6 meses" ou "crédito vencendo em maio em Cruz Alta".
- **Janela:** "nos próximos N dias/meses", "até março", "até 31/03", "em maio (de 2027)", "entre março e junho", "neste mês", "até o fim do ano". Sem nada, 90 dias.
- **Linha de crédito:** custeio, investimento ou comercialização, e o produto (soja, milho, trigo, bovinos, máquinas, trator, colheitadeira, armazém, correção do solo…).
- **Escopo:** município, raio de uma unidade, concorrente ou ponto, ou a carteira do VAL. A carteira junta as áreas vinculadas e os produtores da base que a carteira reconhece pelo nome.
- **Por quem:** o SICOR não identifica o tomador, então a ligação é pelo CAR do imóvel financiado. Vale o cliente do VAL pela área vinculada, depois o produtor da base pelo nome na área; sem nenhum dos dois, o imóvel entra sem nome.
- **Operação em vários CARs:** a mesma operação aparece em todos os CARs que financia (103 mil das 561 mil). Ela conta uma vez.
- **Mesmo contrato, mesmo tomador:** os CARs de um contrato ficam juntos. Se só um deles tem dono conhecido, os imóveis sem nome do mesmo contrato vão para ele.
- **Efeito da contagem única:** em São Luiz Gonzaga, o custeio de soja até junho caiu de R$ 35,7 mi (contado por CAR) para R$ 21,5 mi.
- **Resposta:** total, valor por mês, principais linhas e cada produtor com valor, vencimentos, produtos, bancos, imóveis e distância; os pinos no mapa.
- **Arquivos** (`/api/geo/val/arquivo?tipo=credito&...`): Excel com as abas Resumo, Produtores e Operações (emissão, vencimento, produto, banco, valor, área financiada, CAR) e PDF.
- **Roteiro pelo crédito:** "roteiro com os 6 que têm mais custeio vencendo até junho a 25 km de São Luiz Gonzaga" escolhe as paradas pelo valor vencendo (`/api/geo/roteiro?...&credito=1&de=&ate=&finalidade=&produto=`).
- **Contagem única em outras telas:** a ficha do produtor e o painel da carteira também passaram a contar cada operação uma vez.

### Roteiro de visitas (`GET /api/geo/roteiro`, `server/geo-roteiro.js`)

Peça à VAL "roteiro de visitas com os 8 maiores que não são clientes a 30 km da Cotrijal em Não-Me-Toque" ou "roteiro para visitar meus clientes a 15 km de São Luiz Gonzaga com 6 paradas, 30 min por visita".
- **Escolha:** os produtores da base de maior potencial no raio (com os filtros de sempre) ou, com "meus clientes", os clientes do VAL mais perto. Até 20 paradas.
- **Ordem:** a mais curta a partir da saída e de volta a ela (vizinho mais próximo + 2-opt). "Sem volta" ou "só ida" deixa o roteiro aberto.
- **Km e tempo:** estimados pela linha reta × 1,3 (desvio das estradas do interior) a 55 km/h, mais o tempo de cada visita (40 min, ou o que a pessoa pedir). Acima de 10 h no dia, a VAL sugere menos paradas.
- **No mapa:** a linha pontilhada com o número de cada parada (S = saída) e o círculo do raio.
- **Navegação:** links do Google Maps em trechos de até 3 paradas, que abrem no celular.
- **Arquivos** (`/api/geo/val/arquivo?tipo=roteiro&...`): Excel com as abas Roteiro e Navegação, e PDF para levar a campo, com os links e uma coluna para anotar cada visita.
- **Atalhos** no raio de captação (seção Produtores no raio): "10 maiores não clientes" e "Clientes do VAL mais perto".

Rota: `GET /api/geo/roteiro?lugar=&municipio=` (ou `lat`, `lng`, `nome`) `&km=&paradas=&quem=base|clientes&nc=1&tp=&potMin=&areaMin=&volta=0&minVisita=`.

### Unidades de referência e produtores num raio

- **Unidades:** clique direito no mapa → **Marcar unidade aqui** (nome; do VAL ou concorrente; observação). Ficam no mapa como losango com o nome (verde = VAL, vermelho = concorrente); o clique abre o raio de 10/20/30/50 km. Rotas `GET/POST /api/geo/unidades`, `DELETE /api/geo/unidades/:id` (coleção `unidades`, tabela `mapa_unidades`).
- **Lugares:** `GET /api/geo/lugares?nome=&municipio=` acha unidades cadastradas, armazéns da CONAB pelo nome do armazenador e municípios (a mesma busca que a VAL usa).
- **Onde ficam as unidades dos concorrentes:** a VAL responde a pergunta de lugar com a lista, a capacidade, as coordenadas e os losangos no mapa, mesmo com a palavra "concorrente" ("onde ficam as unidades do concorrente Viera Agrocereais"). A análise completa (origem do grão e plano de ação) só sai quando se pede análise, origem, plano ou relatório.
- **Todas as unidades de várias empresas numa frase:** "todas as unidades da CVale, Coopatrigo, 3 Tentos" lista cada empresa com todas as unidades (município, capacidade, granel ou convencional, coordenadas), marca tudo no mapa e gera Excel e PDF (`/api/geo/val/arquivo?tipo=unidades&nome=a|b|c`).
  - **Sigla com ponto ou junta:** "C.Vale", "CVALE".
  - **Número:** "3 Tentos" vale "Três Tentos".
  - **Marca comercial com outra razão social na CONAB:** Coopatrigo (Tritícola Regional São Luizense), Cotricampo (Tritícola Mista Campo Novo), Cotrisoja (Tritícola Taperense), Cotrirosa (Tritícola Santa Rosa), Cotribá (Agrícola Mista General Osório), Coopermil (Mista São Luiz).
  - **Só a empresa achada:** cada nome lista só a empresa que achou ("3 Tentos" não traz a "Tentos do Sul").
  - Sem nome de empresa ("onde ficam os concorrentes em São Luiz Gonzaga", "armazéns concorrentes a 30 km da nossa unidade") lista todos os armazéns da CONAB e as unidades cadastradas da área, juntos por empresa.
  - Se o nome não é unidade nem armazém ("onde fica a Fazenda Boa Vista"), a VAL procura nas áreas e nos produtores.
- **Raio de captação** ganhou a seção **Produtores no raio**: produtores da base com pino (distância, rumo, área, potencial, se já é cliente) e clientes do VAL, com os pinos no mapa e no relatório para imprimir.
- **Pesquisa com o Claude** (quando ligada): ferramentas `produtores_no_raio` e `buscar_lugares`, marcação `[[u:ID]]` para unidades e armazéns, círculo e pinos de clientes na resposta.

### Embargos do IBAMA ao vivo (`server/geo-embargos.js`)

A camada pública de áreas embargadas do IBAMA (PAMGIA) é atualizada todo dia e traz só os embargos **ativos**: o desembargado sai dela. O servidor baixa a camada do RS depois de carregar a base e a cada 12 horas (cerca de 900 embargos, ~2 s), cruza com os imóveis e atualiza a triagem socioambiental, o panorama, as fichas, a carteira e o dossiê EUDR:

- embargo ativo hoje: entra com a área recalculada e a situação "ativo na lista do IBAMA de dd/mm/aaaa" (crítico; bloqueio na EUDR);
- embargo novo, que não estava na base: entra do mesmo jeito;
- embargo da base que saiu da lista ativa: fica como "fora da lista ativa do IBAMA em dd/mm/aaaa" (atenção; na EUDR pede o termo de desembargo);
- embargos do ICMBio ficam como vieram na base.

A consulta nunca pede nome nem CPF/CNPJ do embargado: só número, data, área, bioma e tipo. Embargo sem polígono vale pelo ponto do termo, quando tem; os antigos sem ponto (cerca de 270, o mais novo de 2017) não dá para ligar a um imóvel. O cruzamento pausa a cada ~30 ms de conta (o servidor segue respondendo) e simplifica, só para a conta, anéis com mais de 500 vértices (tolerância de ~3 m). Com a base do RS: 907 embargos ativos, 507 imóveis atingidos, ~4 s. O estado da última consulta vai em `/api/geo/status` (`embargosAoVivo`), no cartão do imóvel ("Embargos do IBAMA conferidos na lista ativa de…"), no dossiê EUDR e no painel da carteira. Se a consulta falhar, fica o que havia.

### Raio de captação (`/api/geo/raio`, `public/geo-raio.js`)

Quanto grão há perto de um ponto e quanto dele já é do VAL. Abre pelo clique direito no mapa ("Raio de captação daqui") ou pelo clique num armazém da camada de armazéns (tecla A), com raios de 10, 20, 30 ou 50 km e "Mudar o centro". Rota `GET /api/geo/raio?lat=&lng=&km=[&nome=]` (2 a 100 km, só no RS).

- **Grão:** imóveis com o centro no raio (CAR, mais parcelas SIGEF fora de CAR; parcela dentro de CAR e CAR repetido não somam), área, lavoura e potencial calibrados pelo IBGE, soja e lavoura mapeadas no MapBiomas, portes e alertas.
- **VAL:** imóveis vinculados no raio, potencial e **fatia** do potencial; produtores com área e com pino no raio.
- **Armazéns (CONAB):** unidades, capacidade, granel, por tipo de dono (cooperativa, empresa, oficial), maiores armazenadores somando as unidades, e quanto da safra possível cabe nos armazéns do raio. Armazém de pessoa física não tem endereço na CONAB e fica de fora.
- **Faixas de distância** (5, 10 ou 20 km conforme o raio): imóveis, lavoura, potencial, fatia do VAL e armazenagem de cada anel. Em São Luiz Gonzaga, por exemplo, os armazéns guardam 235% da safra até 10 km e 19% entre 20 e 30 km.
- **Maiores áreas sem cliente** (numeradas no mapa; clicar abre o cartão do imóvel) e municípios do raio.

A gaveta tem o botão "Relatório para imprimir" (`/relatorio.html?raio=lat,lng,km&nome=…`), com mapa, faixas, armazéns, áreas sem cliente, clientes e municípios. A pesquisa com IA tem a ferramenta `raio_captacao` (por ponto ou pelo meio de um município). Nome de armazém em caixa alta volta legível (`nomeHumano`).

### Relevo e solos por imóvel

**Relevo** (`scripts/geo-relevo.mjs`, fonte Copernicus DEM GLO-30, ESA, dados abertos na AWS):
- Usa 43 quadrados de 1° (~1,6 GB) com pixel de 30 m. A declividade é calculada pelo método de Horn.
- Por imóvel e município: hectares em cada faixa de declividade (0–3, 3–8, 8–12, 12–20, 20–45 e acima de 45%), altitude média, mínima e máxima, e declividade média.
- **Mecanizável** = área com até 12% de declividade.
- É um modelo de superfície: a copa das matas entra na conta.

**Solos** (`scripts/geo-solos.mjs`, fonte IBGE, mapa de solos 1:250.000, versão 2026, `pedo_area.zip`):
- O mapa é pintado na grade de 30 m do MapBiomas.
- Cada imóvel recebe as unidades de solo que ocupam a área: legenda do IBGE (ex.: LVdf Latossolo Vermelho Distroférrico), ordem, textura, relevo, pedregosidade e rochosidade, com hectares e percentual.
- Atributos que variam entre as manchas da mesma unidade ficam com o valor mais comum.
- É mapa regional: confirme com análise de solo na área.

Onde aparece:
- **Cartão do imóvel:** "Relevo: 92% mecanizável · média 6,9% · 156–258 m" e "Solo: Latossolo Vermelho Distroférrico 100%".
- **Ficha do município:**
  - a aba **Relevo** passa a usar o cálculo completo, sem consulta externa (o SRTM por amostras fica como reserva);
  - a aba **Hectares** ganha os **Solos** do município.
- **Pesquisa com IA:**
  - novos filtros `mecanizavel_min_pct`, `declividade_media_max` e `solo` (o tipo de solo precisa ocupar ao menos 20% do imóvel) e a ordem `mecanizavel`;
  - cada imóvel volta com o relevo e o solo principal;
  - o ranking ganhou `mecanizavel_pct`, `declividade_media_pct`, `altitude_media_m` e `latossolo_pct`.

Para atualizar:

```bash
node --max-old-space-size=4096 scripts/geo-relevo.mjs <pasta com os .tif do Copernicus>
```

```bash
node --max-old-space-size=4096 scripts/geo-solos.mjs <pasta com pedo_area.shp/.shx/.dbf>
```

O relevo leva uns 4 minutos e os solos, 1 minuto. Os dois geram `data/geo/relevo-imoveis.tsv.gz` (26 MB) e `data/geo/solos-imoveis.tsv.gz` (17 MB), e o servidor carrega cada um numa tabela numérica de ~32 MB.

### Busca por nome em tudo que deixa rastro (`server/geo-rastros.js`, `scripts/geo-rastros.mjs`)

A busca por nome (a caixa de busca, o painel "Nome do produtor", as sugestões de áreas dos produtores do VAL e a ferramenta `buscar_nome` da VAL) acha a área a partir de um nome de fazenda, de um sobrenome ou do nome de uma pessoa. Ela junta estas pistas:

| Pista | O que liga o nome ao imóvel |
|---|---|
| Registro do imóvel | nome da parcela SIGEF (ou da área) |
| Censo 2022 (IBGE, CNEFE) | estabelecimento agropecuário com o nome anotado pelo recenseador (da fazenda, do dono ou da família) cujo ponto GPS cai dentro do imóvel |
| OpenStreetMap | fazenda, granja, estância ou sítio com nome que cai dentro do imóvel |
| Produtores da base | pessoa ou empresa ligada ao imóvel por armazém (CONAB), CNPJ ou outorga de água (ANA) |
| Matrícula lida | proprietário numa matrícula lida no Geomap |
| Estrada ou localidade (Censo) | estrada ou localidade rural com o nome ("Estrada dos Schwingel"), mostrada como ponto |

Como cada imóvel aparece:
- vem com as pistas que o trouxeram;
- a ordem segue a força da relação (nome completo, parecido, parcial, mesmo sobrenome) e, depois, quantas fontes diferentes apontam para ele;
- os rastros que não caem em imóvel nenhum aparecem como pontos roxos no mapa.

A comparação de nomes:
- **Mesmo som:** Schmidt = Smidt = Schmitt, Schneider = Snaider, Wagner = Vagner, Souza = Sousa, Hoffmann = Hofman, Manoel = Manuel, Ceolin = Ceolim.
- **Abreviações:** "Faz. Sta. Maria", "N. Sra.".
- **Erros de uma letra.**
- **Nome de fazenda:** uma busca que começa por Fazenda, Sítio, Granja ou Estância é tratada como nome de fazenda, mesmo com palavra comum.

O Censo dá 85,5 mil estabelecimentos com nome próprio no RS, de 359 mil estabelecimentos rurais. Descrições de atividade como "cultivo de milho", "aviário" e "sem nome" não identificam ninguém e ficam de fora. Também entram:
- 1,7 mil fazendas do OpenStreetMap;
- 34,8 mil estradas e 13 mil localidades com nome próprio.

80% dos pontos caem dentro de um CAR ou SIGEF. Número do endereço, CPF e telefone não são guardados.

Para gerar:
1. Baixe `43_RS.zip` (247 MB) de `ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/UF/`.
2. Gere as fazendas do OpenStreetMap com uma consulta Overpass. Os elementos `place=farm`, `landuse=farmyard` e `building=farm` com nome, e os nomes que começam por Fazenda, Granja, Estância, Sítio etc. no RS, vão em `fazendas-rs.json`.
3. Rode:

```bash
node --max-old-space-size=4096 scripts/geo-rastros.mjs --cnefe 43_RS.zip --osm fazendas-rs.json
```

Leva cerca de 1 minuto e grava `data/geo/rastros-nomes.tsv.gz` (13 MB). O servidor carrega o arquivo na partida, junto com os produtores da base. O cadastro de barragens da ANA (SNISB) não tem um arquivo aberto com o empreendedor; as barragens com dono já entram pelas outorgas de água.

### Leitura de matrícula com IA (`server/geo-matricula.js`, `public/geo-matricula.js`)

Envie a certidão da matrícula (PDF ou fotos das páginas, até 20 MB somados) e o Geomap devolve um laudo pronto:

- **Dono da área:** quem é o proprietário hoje, depois de todas as transmissões, partilhas, casamentos e óbitos, com fração, cônjuge e regime de bens, e o ato, a forma, a data e o valor da aquisição.
- **Ônus com valores:** hipoteca (com grau), cédula com garantia no imóvel, alienação fiduciária, penhora, arresto, sequestro, indisponibilidade, ação averbada, usufruto, servidão, arrendamento, comodato, cláusulas restritivas e promessa de venda. Para cada um: credor, devedor, valor, título ou processo, registro e vencimento. Os ativos são separados dos cancelados, e a soma em reais aparece no fim.
- **Enroscos**, em três níveis:
  - **Crítico:** penhora, arresto ou sequestro ativo; indisponibilidade; ação averbada; alienação fiduciária; dono falecido sem partilha (espólio); matrícula encerrada; arquivo que não é matrícula.
  - **Atenção:**
    - hipoteca ou cédula ativa, ou vencida sem baixa;
    - usufruto, cláusula restritiva, arrendamento ou promessa de venda;
    - condomínio, ou frações que não somam 100%;
    - falta de georreferenciamento certificado no INCRA;
    - trechos ilegíveis.
  - **Info:**
    - transmissão há menos de 1 ano;
    - certidão com mais de 30 dias;
    - valores em moeda antiga;
    - crédito rural do Banco Central no CAR.
- **Cruzamento com a base:**
  - procura a parcela SIGEF com o mesmo número de matrícula, no município ou no mesmo cartório (CNS), ou usa o imóvel escolhido;
  - compara a área (diferença acima de 5% vira alerta);
  - mostra o alerta socioambiental, o uso do solo do MapBiomas e o crédito rural em aberto no CAR;
  - verifica o nome dos donos contra os responsáveis por embargos do IBAMA (avisa possível homônimo) e contra o produtor do VAL.
- **Pronto para o cadastro** (`fichaCadastro`): os campos na ordem e no formato da tela do parceiro de negócios (Bem Imóvel e Ônus do Imóvel).
  - **Bem Imóvel:** "6919 - UMA FRAÇÃO DE CAMPO E MATOS", matrícula, descrição, área, município, cartório, CNS, CCIR, NIRF, CAR, donos e data da certidão.
  - **Um bloco por ônus**, com os campos da tela:

    | Campo | Exemplo |
    |---|---|
    | Nr. registro | `R-7-6.919` |
    | Tipo de documento | `2 CPR/CPR-F` |
    | Tipo | `R Registro` |
    | Qtde. área | `56,44` |
    | Valor registro | `300.000,00` |
    | Tipo de gravame | `1 HIPOTECA` |
    | Débitos com terceiro | sim/não |
    | Credor | em maiúsculas |
    | Número do título | `22/00001-1` |
    | Data de vencimento | `15.01.2023` |
    | Status | `P Pendente`, ou baixado com o ato que cancelou |
    | Observação | pronta, por exemplo "NÃO FOI DADA BAIXA NA MATRÍCULA. ESTÁ EM PRIMEIRO GRAU ESTA HIPOTECA. …" |

  - **Campos que a matrícula não traz** (saldo devedor, número interno do contrato) ficam em branco, com o aviso em cinza.
  - **Para levar ao cadastro:** cada valor tem um botão de copiar, cada bloco tem **Copiar tudo**, e **Planilha do cadastro (Excel)** baixa um CSV com uma linha por ônus.
  - **Leituras antigas** também ganham a ficha: o tipo de documento, o gravame e a descrição saem do texto do ato.
- **Garantia** (`server/geo-garantia.js`, calculada na hora para cada leitura): quanto a terra vale, quanto já está comprometido e quanto sobra para uma nova garantia, como a hipoteca de uma CPR.
  - **Terra nua:** a área da matrícula × o VTN da Receita (R$/ha por aptidão, informado pelo município para o ITR).
    - O uso do solo vem do MapBiomas do imóvel ligado à leitura; sem imóvel ligado, do uso médio do município.
    - A lavoura fica no terreno mais plano do Copernicus: aptidão boa até 8% de declividade, regular até 20%, restrita acima.
    - Só 199 dos 497 municípios informam o VTN. Os outros usam a média dos até 5 vizinhos que informam, a até 80 km, pesada pela distância, e o laudo diz quais são.
  - **Ônus que pesam:** hipotecas, cédulas com garantia no imóvel, alienação fiduciária e constrições, pelo valor registrado no ato.
    - Os vencidos sem baixa ficam separados: provavelmente quitados, mas pesam até a averbação do cancelamento.
    - A moeda antiga fica fora da soma.
  - **Margem livre:** até 60% do valor (escolha de 40% a 80% no laudo), menos os ônus; também aparece a margem depois das baixas.
  - **Próxima hipoteca:** o grau que ela teria (Código Civil, art. 1.476).
  - **Parecer:** apta, com ressalvas ou não aceitar agora.
    - **Impedem:** alienação fiduciária (CC art. 1.420; ou superveniente, Lei 14.711/2023), penhora, arresto ou sequestro, indisponibilidade, cláusula de inalienabilidade, promessa de compra e venda registrada, espólio sem partilha e matrícula encerrada.
    - **Pedem cuidado:**
      - hipotecas anteriores;
      - cédula rural (venda com anuência do credor, DL 167/1967, art. 59);
      - vencidos sem baixa;
      - condomínio (CC art. 1.420, § 2º);
      - cônjuge (outorga conjugal, CC art. 1.647);
      - usufruto;
      - arrendamento (Estatuto da Terra, art. 92, § 5º);
      - ação averbada;
      - certidão com mais de 30 dias;
      - área diferente da parcela SIGEF;
      - alerta socioambiental crítico.
  - **Por produtor e na carteira:**
    - GET /api/geo/garantias?v=|p=|matricula= soma as matrículas lidas, ficando com a leitura mais nova de cada uma; sem parâmetro, soma a carteira toda.
    - A ficha do cliente mostra o resumo, com Excel (abas Matrículas, Ônus e Resumo) e PDF (tipo=garantias).
    - A VAL responde a "garantias do Costa Beber", "quanto o Fulano tem livre para garantia com 70%", "garantia da matrícula 6919" e "garantias da carteira".

Como funciona:

1. O arquivo vai para o Claude (`claude-opus-5-5`, esforço alto, saída estruturada com esquema fixo). O modelo transcreve os atos, os donos, os ônus e os alertas.
2. Regras fixas decidem o que está ativo ou cancelado, pelos atos de cancelamento, somam os valores e classificam os enroscos.
3. A leitura roda em segundo plano (de 1 a 3 minutos), e a tela acompanha.
4. O laudo fica salvo na tabela `mapa_matriculas`. Quando a leitura é de um produtor, o arquivo também fica nos documentos dele, na categoria matrícula.

A IA é instruída a não transcrever CPF, RG, endereço, telefone e e-mail, e um filtro tira CPF e RG que escaparem.

Onde abrir:
- o botão **Matrícula** na busca;
- **Ler matrícula** no cartão de qualquer imóvel;
- **Ler** ao lado de um documento do tipo matrícula, na ficha do produtor, onde também ficam as leituras feitas.

O laudo imprime e salva em PDF. É uma leitura automática: confira na certidão de inteiro teor atualizada e com o jurídico antes de fechar negócio.

Rotas (com sessão):

| Rota | O que faz |
|---|---|
| `GET /api/geo/matriculas/status` | situação do serviço |
| `POST /api/geo/matriculas` | inicia a leitura e responde `202` com o `id`. Corpo em JSON: `{ arquivos: [{ nome, dados (base64) }] }` ou `{ documentoId }`, com `imovelId` e `producerId` opcionais |
| `GET /api/geo/matriculas?producerId=&imovelId=` | lista as leituras |
| `GET /api/geo/matriculas/:id` | laudo completo |
| `DELETE /api/geo/matriculas/:id` | apaga a leitura |

### Camadas do GeoMart a partir das fontes oficiais

O GeoMart mostra SIGEF, SNCI, CAR, Crédito rural, Indígenas, Outorgas e Ambiental. O Geomap busca cada uma na fonte original:

| Camada | Fonte | No Geomap |
|---|---|---|
| SIGEF | INCRA, Geoportal (`geonode:sigef_geo`) | base de imóveis |
| CAR | SICAR, GeoServer público e base de downloads | base de imóveis |
| Crédito rural | Banco Central, microdados do SICOR: operações, propriedades (código do CAR) e glebas em WKT | ficha do imóvel (operações do CAR: banco, finalidade, produto, programa, valor, área financiada, emissão e vencimento; o que está em aberto), camada **Crédito rural (glebas)** (tecla **C**, zoom 11+, rota `/api/geo/glebas?bbox=`), filtros da IA `com_credito_ativo` e `banco` |
| Outorgas | ANA, ArcGIS do SNIRH (`DADOSABERTOS/outorgas_*`) | ficha do imóvel (outorgas dentro dele e o responsável como nome ligado), camada **Outorgas de água** (tecla **O**, zoom 9+, rota `/api/geo/outorgas?bbox=`), produtores da base (o responsável por outorga de irrigação, criação ou barragem vira produtor com pin na captação), filtro da IA `com_outorga` |
| Indígenas e Ambiental | INPE TerraBrasilis, IBAMA, ICMBio | triagem socioambiental |
| SNCI | INCRA, Acervo Fundiário | **fora do ar**: os endereços `acervofundiario.incra.gov.br` e `certificacao.incra.gov.br` não existem mais no DNS; o Geoportal do INCRA só publica o SIGEF |

`scripts/geo-sicor.mjs [anos]` gera `data/geo/credito-imoveis.json.gz` (operações do RS por código do CAR) e `data/geo/credito-glebas-N.ndjson.gz` (polígonos das glebas em aberto ou vencidas há menos de um ano, em arquivos de até ~85 MB). Baixa os arquivos nacionais do BCB numa pasta temporária, com retomada, e lê do disco. O CPF/CNPJ do tomador, que vem no arquivo de propriedades, não é gravado. A área financiada fica ligada ao contrato até o vencimento; o tipo de garantia (penhor, hipoteca, alienação) não é publicado pelo BCB. Rodar de novo todo mês.

Ficam fora de todos: CPF (inteiro ou mascarado), telefone, e-mail, número do endereço e, de empresário individual, a rua. Os dados de pessoas são de cadastros públicos e ficam atrás do login; o uso comercial segue a LGPD (finalidade de prospecção B2B, sem dado sensível).

Rotas (com sessão): `GET /api/geo/status`, `GET /api/geo/produtores-base[/:id]`, `GET /api/geo/imoveis/:id/detalhe`, `GET /api/geo/empresas[/:cnpj]`, `GET|POST /api/geo/ia`, `/api/geo/panorama`, `/api/geo/municipio/:codigo[/culturas|credito|chuva|relevo|embargos]`, `/api/geo/municipios`, `/api/geo/imoveis?bbox=o,s,l,n`, `/api/geo/imoveis/:id`, `/api/geo/nome?q=&municipio=[&estrito=1]`, `/api/geo/matricula?numero=&municipio=`, `/api/geo/ponto?lat=&lng=[&raio=km]`, `/api/geo/sugestoes[?producerId=]`, `/api/geo/relatorio/produtor?producerId=`, `/api/geo/relatorio/municipio?municipio=`, `GET|POST /api/geo/vinculos`, `DELETE /api/geo/vinculos/:id`, `GET /api/geo/documentos?producerId=`, `POST /api/geo/documentos?producerId=&nome=&categoria=&descricao=` (corpo = arquivo), `GET|DELETE /api/geo/documentos/:id`.

Base: o **Rio Grande do Sul inteiro** (497 municípios), em `data/geo/imoveis-*.ndjson.gz`, um arquivo por região do IBGE (as regiões grandes divididas em lotes, cada arquivo abaixo do limite de 100 MB do GitHub). O servidor lê todos os `imoveis*.ndjson.gz` da pasta e começa a carga logo depois de subir, em partes, sem travar o app; a primeira busca espera a carga terminar. A geometria fica como fatia do arquivo descompactado (sem cópia, fora do heap do Node), e o `npm start` sobe o Node com até 4 GB de heap. Para atualizar ou trocar de região, gere o recorte de cada lote com `ferramentas/recortar-imoveis.js --municipios lista.json` (projeto "mapa slg cvale") e rode `node scripts/geo-build.mjs --imoveis <recorte.js> --mercado <mercado.json> --camadas <camadas.json.gz> --regiao "nome" --saida data/geo/imoveis-<lote>.ndjson.gz`. Fontes:
- CAR: GeoServer público do SICAR (`sicar:sicar_imoveis_rs`).
- Área consolidada: base de downloads do SICAR.
- SIGEF: Geoportal do INCRA (`geonode:sigef_geo`), com matrícula, cartório (CNS) e nome da área.
- Mercado: IBGE PAM (tabela 1612) e Banco Central SICOR.
- Socioambiental (`node scripts/geo-camadas.mjs --municipios lista.json --bbox o,s,l,n`, ou `--base` de uma base pronta; depois `geo-build.mjs ... --camadas camadas.json.gz`): INPE TerraBrasilis (PRODES, terras indígenas e unidades de conservação dos biomas), ICMBio (embargos, opcional: o serviço da INDE às vezes não responde e a fonte registra quando ficou de fora) e IBAMA dados abertos (termos de embargo). Na base dos imóveis, do embargo ficam número, data, município, área, situação e geometria; o nome do responsável fica à parte, em `embargos-responsaveis.json` (sem CPF).

O CAR público não traz o nome do dono nem a matrícula. Esses dados vêm das parcelas SIGEF que caem dentro de cada CAR. Um imóvel só no CAR, sem SIGEF, não aparece na busca por nome.

## Rodar localmente

```bash
npm install
npm test
npm start
```

Abra `http://localhost:8080`. Sem `DATABASE_URL`, os dados ficam em `.data/mapa.json`.

## Variáveis de ambiente

| Variável | Uso |
| --- | --- |
| `DATABASE_URL` | PostgreSQL. As tabelas são criadas automaticamente na inicialização. |
| `MAPA_ACCESS_PASSWORD` | Senha única de acesso. Vazia = ambiente aberto. |
| `MAPA_SESSION_SECRET` | Segredo (≥ 32 caracteres) para assinar a sessão. |
| `PORT` | Porta HTTP (padrão 8080). |
| `ANTHROPIC_API_KEY` | Liga a pesquisa com IA e a leitura de matrícula (chave criada no console da Anthropic). Sem ela, as duas ficam desligadas e o resto funciona. |
| `GEO_IA_MODELO` | Modelo da pesquisa com IA (padrão `claude-opus-5-5`). |
| `GEO_IA_LIMITE_DIA` | Máximo de perguntas por dia no servidor (padrão 150). |
| `MATRICULA_MODELO` | Modelo da leitura de matrícula (padrão: o da pesquisa com IA, `claude-opus-5-5`). |
| `MATRICULA_LIMITE_DIA` | Máximo de leituras de matrícula por dia no servidor (padrão 40). |

## Deploy na Railway

O `railway.json` usa o `Dockerfile`, inicia com `npm start` e verifica `/live`. Adicione um PostgreSQL ao projeto e referencie `${{Postgres.DATABASE_URL}}` no serviço.

## Importação automática na inicialização

Arquivos em `data/import/*.json` (`{batch, defaults, approximateLocation, rows}`) são importados uma única vez ao iniciar o servidor; o lote é identificado pela chave externa `batch:nome`. Com `approximateLocation`, as coordenadas padrão do município recebem um pequeno deslocamento por produtor e o cadastro fica marcado como "aproximado" até ser ajustado no mini-mapa. O lote `milho-2627-sao-luiz-gonzaga.json` carrega o levantamento da área de milho 26/27 de São Luiz Gonzaga (RS).

## Importação de planilhas

Aceita `.xlsx` ou CSV (separador `;` ou `,`). O cabeçalho é detectado automaticamente (primeira linha com a coluna do produtor e outra coluna reconhecida). Colunas reconhecidas: produtor/nome, município, UF, região, latitude, longitude, área (ha), produtividade (sc/ha), produção em sacas, volume (t), armazenagem, CIF, FOB, culturas, relacionamento, consultor, telefone, último contato, safra, observações. Sem volume informado, o potencial é área × produtividade. Linhas com mesmo nome e município atualizam o cadastro existente sem apagar campos que a planilha não traz. Baixe o modelo pelo menu ⋯ da tela Produtores.

## Estrutura

- `server.js`: servidor HTTP, API e arquivos estáticos.
- `server/rules.js`: validação e motor `mapa-rules-v1`.
- `server/store.js`: PostgreSQL (JSONB) ou arquivo JSON.
- `server/geocode.js`: geocodificação com cache e limite de taxa.
- `server/xlsx.js` e `server/import.js`: leitor de .xlsx sem dependências e mapeamento de colunas.
- `data/import/`: lotes importados automaticamente na inicialização.
- `public/`: interface (Leaflet + Chart.js, sem build).
- `public/fluido.css` e `public/geo-fluido.js`: camada de layout fluido, carregada por último. Ela cuida de:
  - compatibilidade entre Chrome, Edge, Firefox e Safari: altura real da tela no celular, barras de rolagem e campos que não dão zoom no iPhone;
  - larguras que acompanham a tela: painel, ficha do município, busca e o detalhe do produtor;
  - toque e teclado;
  - no celular (e em tela baixa, com o celular deitado): o cartão do imóvel abre numa gaveta que desce arrastando e as tabelas viram cartões;
  - em tablets, a ficha do município recolhe o painel e o devolve ao fechar.
- Matrículas do CAR:
  - `server/geo-divisao.js`: monta e corta as peças (SIGEF, certidão, proposta), com `polygon-clipping`.
  - `server/geo-divisao-motor.js`: junta base, leituras e rotas `/api/geo/divisao`.
  - `server/geo-perimetro.js`: perímetro lido da certidão (coordenadas e datum).
  - `server/geo-croqui.js`: croqui sobre imagem de satélite.
  - `server/geo-memorial-car.js`: memoriais por matrícula (HTML, ZIP, TXT).
  - `server/geo-texto.js`: textos compartilhados dos memoriais.
  - `public/geo-divisao.js` e `public/geo-divisao.css`: a gaveta e as camadas no mapa.
- `test/`: testes do motor (`node --test`).
