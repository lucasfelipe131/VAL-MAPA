# Matrículas do CAR — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Objetivo:** dividir um CAR matrícula por matrícula (SIGEF, certidão lida pela IA, proposta ajustável) e gerar os memoriais
de cada matrícula com croqui sobre imagem de satélite e área agricultável.

**Arquitetura:** funções puras novas (`geo-divisao.js`, `geo-perimetro.js`, `geo-croqui.js`, `geo-memorial-car.js`) com
testes próprios; o motor (`geo-inteligencia.js`) só junta base, leituras e rotas. Todo recorte é feito em metros (UTM do
CAR) com `polygon-clipping` e devolvido em lat/long. Frente nova `public/geo-divisao.js` (gaveta + camadas no Leaflet).

**Tecnologia:** Node 20 (ESM, `node:test`), `polygon-clipping@0.15.7` (MIT; o Context7 não tem a biblioteca: usar o README
do pacote instalado), Leaflet, Claude via `@anthropic-ai/sdk` (cliente falso nos testes), Esri World Imagery.

**Spec:** `docs/superpowers/specs/2026-12-15-matriculas-do-car-design.md`

## Restrições globais

- Textos para o usuário em português simples, como no resto do Geomap; nenhum nome de modelo/fornecedor de IA na tela.
- "A conferir" em toda peça com origem `proposta`, `desenhada`, parte separada de SIGEF, ou coordenada sem sistema geodésico.
- Peças não se sobrepõem (tolerância 0,01 ha) e a soma das partes dentro do CAR + área livre = área do CAR (± 0,5%).
- Desenho SIGEF nunca é alterado; o memorial de SIGEF/certidão com coordenadas usa o desenho inteiro.
- Aviso de ART/TRT em todo memorial. Sem CPF/RG (a leitura já passa por `limparDocumentos`).
- Uma certidão enviada pela gaveta conta como **uma** leitura no limite diário, mesmo com as duas chamadas.
- Imagem do croqui: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
  crédito "Imagem: Esri, Maxar, Earthstar Geographics", zoom máximo 17.
- Agricultável = `soja, arroz, temporaria, perene, mosaico, pastagem`; lavoura = `soja, arroz, temporaria, perene`;
  talhão = bloco contínuo (4 vizinhos) de agricultável com ≥ 1 ha.
- Certidão com coordenadas aceita se |área do polígono − área da certidão| ≤ 10% e ≥ 50% do polígono sobre o CAR.
- SIGEF entra se cruzar o CAR com ≥ 1 ha ou ≥ 5% da parcela.
- Datum (IBGE, R.PR 1/2005), translação geocêntrica para SIRGAS 2000: SAD 69 (a 6378160, f 1/298,25) ΔX −67,348 ΔY
  +3,879 ΔZ −38,223 m; Córrego Alegre (a 6378388, f 1/297) ΔX −206,048 ΔY +168,279 ΔZ −3,823 m. WGS 84 = SIRGAS.
- Fluxo: branch `geomap-matriculas-do-car`, commits pequenos, PR para `main` no fim (não fazer merge).

## Foco da revisão

1. CAR com polígono defeituoso (bordas que se cruzam): passar por `repararPoligono` antes de recortar; nunca 500.
2. Certidão em fuso UTM diferente do CAR, ou coordenadas que caem longe do CAR: usar o fuso lido; rejeitar com motivo.
3. Duas parcelas SIGEF sobrepostas no mesmo CAR: a menor perde a sobreposição, com aviso; nada se sobrepõe.
4. Lascas de recorte (< 0,01 ha) não viram fragmento, peça nem linha da lista.
5. `PUT` com geometria adulterada (peça fora do CAR ou sobreposta): 422, nada salvo.

Cada item tem teste na tarefa dona (marcado **[foco]**).

---

### Tarefa 1: Núcleo geométrico (recorte, fragmentos e cortes por área)

**Arquivos:** criar `server/geo-divisao.js`; modificar `server/geo-exportar.js` (exportar `deUTM`), `package.json`;
teste `test/geo-divisao.test.js`.

**Interfaces — produz:**
- `deUTM(e: number, n: number, fuso: number) -> [lng, lat]` em `geo-exportar.js` (hemisfério sul, GRS 80).
- `areaHaGeom(geom: GeoJSON) -> number` (via UTM do centro).
- `recortar(a, b) / tirar(a, ...bs) / unir(...gs) -> GeoJSON Polygon|MultiPolygon|null` (null se < 0,01 ha).
- `fragmentos(geom) -> Polygon[]` (sem lascas < 0,01 ha), do maior para o menor.
- `cortarPorArea(frag: Polygon, alvosHa: number[], eixo: 'norte-sul'|'leste-oeste') -> { pecas: (GeoJSON|null)[], cortes: { a:[lng,lat], b:[lng,lat] }[] }`
  — peças na ordem do eixo (norte→sul ou oeste→leste); a última fica com o resto; `cortes.length = alvos.length − 1`.
- `aplicarCortes(frag, cortes) -> (GeoJSON|null)[]` — peça k = resto ∩ semiplano **à esquerda** de `a→b` do corte k.
- `ajustarCorte(frag, cortes, k, alvoHa) -> corte` — mantém o ângulo do corte k e desliza até a peça k ter `alvoHa`.

Convenção do corte: a peça anterior fica à esquerda de `a→b`; com vetor de avanço `d`, `a→b` segue `(−d.y, d.x)`.

- [ ] **Passo 1:** `npm i polygon-clipping@0.15.7`; ler `node_modules/polygon-clipping/README.md` (API `intersection`,
  `difference`, `union` sobre coordenadas de Polygon/MultiPolygon).
- [ ] **Passo 2: testes que falham** (`test/geo-divisao.test.js`):
  - `deUTM` desfaz `paraUTM`: para `[-54.26, -28.30]` e `[-51.2, -30.0]`, diferença < 1e-7°.
  - quadrado de ~1 km (`q(-54.27, -28.31, 0.01)` do teste de exportação): `areaHaGeom` ≈ 108–110 ha.
  - `tirar(quadrado, metadeOeste)` tem metade da área (±0,5%); `recortar` de polígonos disjuntos → `null`.
  - **[foco]** `fragmentos` de um quadrado menos uma faixa central → 2 polígonos; faixa que deixa lasca de 5 m² → a lasca some.
  - `cortarPorArea(quadrado, [30, 50], 'norte-sul')`: 3 peças com 30, 50 e o resto (±0,05 ha); a 1ª é a mais ao norte
    (centro com lat maior); 2 cortes, quase horizontais.
  - `aplicarCortes(quadrado, cortes)` reproduz as áreas de `cortarPorArea`; girar um corte 10° muda as áreas e a soma continua igual à do quadrado.
  - `ajustarCorte` traz a peça k de volta a 30 ha (±0,05) sem mudar o ângulo (±0,1°).
- [ ] **Passo 3:** rodar `node --test test/geo-divisao.test.js` → FALHA (módulo não existe).
- [ ] **Passo 4:** implementar. Trabalhar tudo em metros (UTM do centróide da geometria de entrada), voltar com `deUTM`.
  Semiplano = retângulo grande (10× a diagonal da caixa) do lado esquerdo da reta. `cortarPorArea`: projetar os
  vértices em `d`, busca binária (40 passos) da posição `t` em que `área(frag ∩ {p·d ≤ t})` = soma acumulada dos alvos.
- [ ] **Passo 5:** `node --test test/geo-divisao.test.js` → PASSA; `npm test` sem regressão.
- [ ] **Passo 6:** commit "Divisão: recorte de polígonos e cortes por área".

### Tarefa 2: Perímetro da certidão (IA + coordenadas)

**Arquivos:** criar `server/geo-perimetro.js`; modificar `server/geo-matricula.js`; teste `test/geo-perimetro.test.js`.

**Interfaces:**
- Consome: `deUTM` (T1), `paraUTM`, `fusoUTM`.
- Produz em `geo-perimetro.js`: `ESQUEMA_PERIMETRO`, `SISTEMA_PERIMETRO`, `normalizarPerimetro(x) -> Perimetro`,
  `grausDeTexto(s) -> number|null`, `paraSirgas([lng,lat], sistema) -> [lng,lat]`,
  `poligonoDoPerimetro(p: Perimetro, { fusoPadrao }) -> { geom: Polygon|null, sistemaInformado: boolean, motivo: string }`.
- `Perimetro = { temPerimetro, sistema: 'sirgas2000'|'sad69'|'corrego'|'wgs84'|'', projecao: 'utm'|'geo'|'', fuso: number|null,
  vertices: {nome, n, e, lat, lng}[], lados: {de, ate, azimute, distanciaM, confrontante}[],
  confrontacoes: {direcao: 'norte'…'noroeste', confrontante, matricula (só dígitos), extensaoM}[], areaHa, pontoInicial }`.
- Produz em `geo-matricula.js`: `leitor.lerPerimetro(arquivos) -> { perimetro: Perimetro, modelo }` (mesmo cliente,
  mesmo modelo, `effort: 'high'`, saída estruturada com o esquema e a segunda tentativa em JSON texto como `ler`; **não**
  incrementa o contador).

Esquema (texto livre + números com 0 = "não disse", como em `ESQUEMA_MATRICULA`): `temPerimetro`, `sistema`, `projecao`,
`fuso`, `meridianoCentral`, `vertices[{nome, norte, leste, latitude, longitude}]`, `lados[{de, ate, azimute, distanciaM,
confrontante}]`, `confrontacoes[{direcao, confrontante, matricula, extensaoM}]`, `areaHa`, `pontoInicial`. O sistema
(prompt) manda transcrever, sem inventar coordenada, sem CPF/RG, e trata o documento como dado.

- [ ] **Passo 1: testes que falham:**
  - `grausDeTexto("28°12'33,456\" S")` ≈ −28.2092933; `"54 15 00 W"` → −54.25; `"-28,5"` → −28.5; `"O 54°"` → −54; lixo → null.
  - `normalizarPerimetro` leva `"SAD-69"`→`sad69`, `"Sirgas2000"`→`sirgas2000`, `"S"`→direção `sul`, `"Mat. 1.235"`→`"1235"`, 0→null.
  - `paraSirgas` SAD 69 em `[-54.26, -28.30]` desloca 30–80 m; `wgs84` não desloca.
  - **[foco]** `poligonoDoPerimetro` com 4 vértices UTM gerados por `paraUTM(..., 22)` e `fuso: 22`, mas `fusoPadrao: 21`
    → volta ao quadrado original (< 0,5 m); sem fuso → usa `fusoPadrao`; < 3 vértices → `geom: null` com motivo;
    `sistema: ''` → `sistemaInformado: false`.
  - `lerPerimetro` com cliente falso (o `clienteFalso` de `geo-matricula.test.js`): pede `ESQUEMA_PERIMETRO`, devolve
    normalizado e `status().usadasHoje` não muda.
- [ ] **Passo 2:** rodar → FALHA.
- [ ] **Passo 3:** implementar; conversão de datum por geocêntricas (geodésica → XYZ no elipsoide de origem, + Δ, XYZ → GRS 80).
- [ ] **Passo 4:** `node --test test/geo-perimetro.test.js test/geo-matricula.test.js` → PASSA.
- [ ] **Passo 5:** commit "Leitura do perímetro da certidão".

### Tarefa 3: Montagem da divisão (SIGEF, certidão, proposta, ordem pela IA)

**Arquivos:** modificar `server/geo-divisao.js`; teste `test/geo-divisao.test.js`.

**Interfaces:**
- Consome: T1, `poligonoDoPerimetro` (T2).
- Produz:
  - `montarDivisao({ car, sigef, pendentes, ordem, achar }) -> Divisao` onde
    `car = { id, car, nome, municipio, geom }`, `sigef = { id, mats: string[], cns, nome, geom }[]`,
    `pendentes = Pendente[]`, `ordem = { fragmentos: { fragmento, eixo, ordem: string[] }[], justificativa, fonte: 'ia'|'regras' } | null`,
    `achar(lng, lat) -> { f, id, nome, car, mat, mats } | null` (vizinho fora do CAR).
  - `Pendente = { id, matriculas: string[], cns, cartorio, areaCertidaoHa, areaAlvoHa, confrontacoes, leituraId?, perimetro?: Perimetro, dentroDe?: pecaId, proprietarios? }`.
  - `Divisao = { car: {id, car, nome, municipio, areaHa}, pecas: Peca[], fragmentos: { geom, areaHa, pecas: string[], cortes }[], livre: { geom, areaHa }, avisos: string[], ordem }`.
  - `Peca = { id, matriculas, cns, cartorio, nome, origem: 'sigef'|'certidao'|'proposta'|'desenhada', conferir, motivos: string[], parcelaId?, leituraId?, separadaDe?, areaCertidaoHa, areaAlvoHa, geomMatricula, geomNoCar, areaMatriculaHa, areaNoCarHa, foraDoCarHa, proprietarios? }`.
  - `pedidoOrdem(divisaoParcial, pendentes, vizinhos) -> string` (texto para a IA), `vizinhosPorLado(geom, achar, pecas) -> { norte, sul, leste, oeste }` (até 4 nomes cada),
    `ordemPorRegras(fragmentos, pendentes) -> ordem`, `validarOrdem(ordem, fragmentos, pendentes) -> ordem|null`,
    `createOrdenadorIA({ cliente, modelo }) -> { disponivel: boolean, ordenar(texto) -> Promise<ordem> }` (esquema `{ fragmentos[{fragmento, eixo, ordem[]}], justificativa }`).
  - `confrontantesDaPeca(per, peca, pecas, achar) -> (vizinho|null)[][]` — lado que cai noutra peça → `{ f: 'MAT', id: 'MAT:<peca.id>', mats, cns, mesmoCar: true }`.
  - `impressaoDivisao(carGeom, sigefIds) -> string` (sha1 curto).

Regras: ordem SIGEF (maior primeiro; menor perde a sobreposição) → certidão com coordenadas → proposta por fragmento →
avisos. Pendente com `dentroDe` usa a `geomNoCar` daquela peça SIGEF como fragmento e a substitui. Pendente sem
`areaAlvoHa` divide o que sobra do fragmento em partes iguais, com aviso. Soma dos alvos > fragmento → reduz na
proporção, aviso com quanto faltou.

- [ ] **Passo 1: testes que falham** (CAR = quadrado de ~108 ha; `achar` falso):
  - SIGEF metade oeste → peça `sigef`, não "a conferir"; livre ≈ metade; parcela que sai 20% do CAR → `foraDoCarHa` > 0 e `geomMatricula` inteira.
  - **[foco]** duas parcelas SIGEF sobrepostas → a menor perde a sobreposição; soma das `areaNoCarHa` + livre = área do CAR (±0,5%).
  - certidão com coordenadas dentro do livre e área certa → `certidao`, sem "a conferir"; área 30% diferente → vira `proposta`
    com motivo citando 10%; `sistemaInformado: false` → `certidao` "a conferir".
  - 2 pendentes sem perímetro (30 e 20 ha) com confrontação "ao sul com 2002" no primeiro → regras põem o primeiro ao norte; com `ordem` da IA invertida, vale a da IA.
  - `validarOrdem` recusa id repetido ou faltando (→ null).
  - alvos somando 80 ha num livre de 54 → reduzidos na proporção, aviso com "faltam".
  - `confrontantesDaPeca`: o lado leste da peça oeste aponta a peça leste (`f: 'MAT'`).
  - `createOrdenadorIA` com cliente falso devolve a ordem; sem cliente → `disponivel: false`.
- [ ] **Passo 2:** rodar → FALHA. **Passo 3:** implementar. **Passo 4:** rodar → PASSA.
- [ ] **Passo 5:** commit "Divisão do CAR: SIGEF, certidão e proposta com ordem pela IA".

### Tarefa 4: Agricultável e talhões por matrícula (MapBiomas)

**Arquivos:** modificar `server/geo-mapbiomas.js`; teste `test/geo-mapbiomas.test.js`.

**Interfaces — produz:** `LAVOURA_MB`, `AGRICULTAVEL_MB` (ids, ver Restrições), `mascaraPerimetro(geom, janela) -> Uint8Array`
(extraída de `usoMapBiomas`, sem mudar o resultado dele), `resumoAgricola(classes) -> { lavouraHa, agricultavelHa, mataHa, campoHa, aguaHa, silviculturaHa, outrosHa }`,
`talhoesAgricultaveis(geom, raster, { minHa = 1, areaHa = null }) -> { n, areaHa, lavouraHa, centro: [lng,lat], geom: MultiPolygon }[]`
(maior primeiro, `n` = 1…; mesmo fator de ajuste de área de `usoMapBiomas`).

- [ ] **Passo 1: testes que falham** com raster falso `{ janela: () => ({ px, cols, rows, x0, y0, dx, dy }) }`: grade 10×10 com
  dois blocos de soja separados por mata → 2 talhões, o maior primeiro, centro dentro do bloco; bloco abaixo de `minHa` some;
  `resumoAgricola` soma pastagem e mosaico no agricultável e não na lavoura; testes antigos de `usoMapBiomas` continuam passando.
- [ ] **Passo 2–4:** FALHA → implementar (inundação 4-vizinhos sobre a máscara) → PASSA.
- [ ] **Passo 5:** commit "MapBiomas: área agricultável e talhões por matrícula".

### Tarefa 5: Croqui sobre imagem de satélite

**Arquivos:** criar `server/geo-croqui.js`; modificar `server/geo-exportar.js` (`memorialHtml` passa a usar o croqui de
satélite, com os trechos de divisa numerados por cima); teste `test/geo-croqui.test.js`.

**Interfaces — produz:**
`croquiSatelite(camadas, { largura = 720, altura = 520, zoomMax = 17, titulo = '' }) -> string` (HTML: `<figure>` com
`<div>` de `<img>` de ladrilhos posicionados + `<svg>` por cima + norte + barra de escala + crédito),
`zoomPara(bbox, largura, altura, zoomMax) -> number`, `pixelMercator(lng, lat, z) -> [x, y]`.
Camada: `{ tipo: 'poligono'|'linha'|'ponto'|'rotulo', geom|coords, cor, preenchimento?, opacidade?, tracejado?, largura?, texto? }`.

- [ ] **Passo 1: testes que falham:** URL dos ladrilhos no formato `/tile/{z}/{y}/{x}`; **[foco-desempenho]** nenhum bbox
  (de 1 ha a 20 mil ha) gera mais de 24 `<img>`; zoom ≤ 17; polígono aparece como `<path`/`<polygon` dentro do quadro
  (coordenadas entre 0 e largura/altura); texto do crédito presente; `memorialHtml(...)` simples contém `arcgisonline` e os
  números dos trechos.
- [ ] **Passo 2–4:** FALHA → implementar (margem de 10%, escala em m/pixel = 156543,034 × cos(lat) / 2^z) → PASSA.
- [ ] **Passo 5:** commit "Memorial: croqui sobre imagem de satélite".

### Tarefa 6: Memoriais do CAR (capa + um por matrícula + arquivos)

**Arquivos:** modificar `server/geo-exportar.js`; criar `server/geo-memorial-car.js`; teste `test/geo-memorial-car.test.js`.

**Interfaces:**
- `geo-exportar.js`: `textoConfrontante` aceita `{ f: 'MAT', mats, mesmoCar }` (simples: "matrícula 1.235, do mesmo CAR";
  técnico: "a matrícula nº 1.235, do mesmo imóvel no CAR"); `memorialSimples`/`memorialTecnico` usam `im.origemTexto`
  (no lugar da frase CAR/SIGEF) e `im.proprietarios` (no lugar da linha em branco); exportar `ESTILO_MEMORIAL` e
  `corpoMemorialSimples(s, per, { croquiHtml }) -> string` (o miolo que `memorialHtml` já monta).
- `geo-memorial-car.js`: `memoriaisCarHtml({ divisao, itens, estilo, geradoEm }) -> string` e
  `memoriaisCarZip({ divisao, itens }) -> Buffer`, onde
  `itens = { peca, im, per, conf, opts, uso, talhoes, agric }[]` (um por peça, montado pelo motor).
  ZIP: `car-<car>.kmz` (pasta por matrícula: perímetro, agricultável, talhões, vértices), `matricula-<n>.txt` por peça,
  `matriculas.shp.zip` (camadas `matriculas` e `agricultavel`), `matriculas.geojson`.

- [ ] **Passo 1: testes que falham:** página tem a capa com quadro (uma linha por peça + total que fecha com o CAR), um
  `<section class="mat">` por peça com quebra de página, "a conferir" só nas peças que pedem, aviso de ART em cada
  memorial, croqui de satélite na capa e em cada peça, talhões "T1"; memorial técnico com "do mesmo imóvel no CAR"; ZIP
  com os nomes acima.
- [ ] **Passo 2–4:** FALHA → implementar → PASSA (incluir `test/geo-exportar.test.js`, que não pode quebrar).
- [ ] **Passo 5:** commit "Memoriais do CAR: capa e um memorial por matrícula".

### Tarefa 7: Motor, persistência e rotas

**Arquivos:** modificar `server/store.js` (`divisoes` em `collections`), `database/schema.sql` (`mapa_divisoes` +
índice em `data->>'carId'`), `server/geo-inteligencia.js`; teste `test/geo-divisao-rota.test.js`.

**Interfaces — produz (rotas):**
- `GET /api/geo/divisao/:id` → `{ divisao, salva, salvaEm, baseMudou, leituras, iaDisponivel }` (`:id` de parcela SIGEF vira o CAR dela; sem CAR → 422 "Abra a partir de um imóvel do CAR.").
- `POST /api/geo/divisao/:id/propor` `{ pendentes: [{ id?, leituraId?, matricula, cns?, cartorio?, areaHa?, areaAlvoHa?, dentroDe? }] }` → mesmo formato, não salvo.
- `POST /api/geo/divisao/:id/cortes` `{ divisao, cortes: [{ fragmento, k, a, b }], ajustar?: { fragmento, k } }` → recalcula as peças daquele fragmento; peças movidas viram `desenhada`.
- `PUT /api/geo/divisao/:id` `{ divisao }` → valida no servidor (recalcula áreas; peça fora do CAR > 0,5% ou sobreposição > 0,01 ha → 422) e salva com `impressao`.
- `DELETE /api/geo/divisao/:id`.
- `GET /api/geo/divisao/:id/memorial?formato=html|zip&estilo=tecnico&saida=` → salva, senão o rascunho do SIGEF.
- `POST /api/geo/matriculas` aceita `divisao: true`: roda `ler` e `lerPerimetro` juntos; falha do perímetro grava `perimetro: null, perimetroErro`, sem derrubar o laudo.
- Estado inclui por peça `uso` (`resumoAgricola`) e `agricultavelGeom`/`lavouraGeom` para o mapa.

Junções no motor: SIGEF candidatos = `r.parcelas` ∪ parcelas SIGEF das células de `b.grade` na caixa do CAR (filtro da
Restrição); `achar` = `buscarPonto(lng, lat, 0.01)` excluindo o CAR, suas parcelas e repetidos (mesma escolha de
`confrontantesDe`); leituras ligadas = `mapa_matriculas` com `imovelId` = CAR ou parcela dele, ou `imoveis[].id` no CAR;
ordem = `createOrdenadorIA({ cliente: clienteIA })`, caindo em `ordemPorRegras` se indisponível ou inválida.

- [ ] **Passo 1: testes que falham** (base falsa como em `geo-exportar.test.js`: CAR quadrado, uma parcela SIGEF metade
  oeste com `lk` para o CAR, um vizinho; `clienteIA` falso):
  - GET de CAR → 1 peça SIGEF, livre ≈ metade; GET pela parcela → mesmo CAR.
  - propor 2 matrículas manuais (20 e 15 ha) → 2 peças `proposta` "a conferir" e área livre ≈ 19 ha.
  - cortes: mover um corte → peças `desenhada`, soma igual; `ajustar` volta a 20 ha.
  - PUT salva; GET traz `salva: true`; mudar a geometria do CAR na base → `baseMudou: true`.
  - **[foco]** PUT com peça deslocada para fora do CAR → 422; PUT com duas peças sobrepostas → 422.
  - **[foco]** CAR com laço (borda cruzada) → GET 200 com aviso, não 500.
  - memorial html → 200 `text/html` com uma `section` por peça; zip → `application/zip`.
  - POST matrículas com `divisao: true` e cliente falso → leitura pronta com `perimetro`; `usadasHoje` sobe 1.
- [ ] **Passo 2–4:** FALHA → implementar → PASSA; `npm test` inteiro passa.
- [ ] **Passo 5:** commit "Rotas da divisão do CAR e leitura do perímetro".

### Tarefa 8: Tela "Matrículas do CAR"

**Arquivos:** criar `public/geo-divisao.js`, `public/geo-divisao.css`; modificar `public/index.html` (css + `<script type="module">`
depois de `geo-matricula.js`), `public/geo-inteligencia.js` (botão `data-gf-divisao` "Matrículas do CAR" no cartão de CAR
e de parcela com `dentroDoCar`), `public/geo-matricula.js` (`ctx.divisao` manda `divisao: true`; com `ctx.aoTerminar`, o
laudo pronto mostra "Voltar às matrículas do CAR"), `public/geo-imersivo.js` (exportar `trocarBase` em `window.valImersivo`).

**Interfaces — produz:** `window.valDivisao = { abrir(imovelId), fechar() }`.

Comportamento (spec, seção "Como funciona"): gaveta no padrão `im-raio` (`aside#im-div`, mesmas alturas no celular); ao
abrir troca para "Satélite" e enquadra o CAR; camadas: CAR amarelo, peças por cor da paleta fixa com rótulo "M 6.919",
lavoura e agricultável por cima, livre cinza, "a conferir" tracejado, cortes brancos com alças `L.marker({ draggable: true })`
que no `dragend` chamam `/cortes`; lista com origem, áreas, diferença para a certidão, agricultável, lavoura, mata, água,
"x ha fora deste CAR"; leituras de matrícula já ligadas ao CAR (`leituras` do estado) entram pré-carregadas na lista de
matrículas a encaixar, com número, cartório e área; campo "área neste CAR" editável; botões Ler certidão (abre `valMatricula` com `divisao` e
`aoTerminar`), Adicionar matrícula sem certidão, Separar (peça SIGEF com várias matrículas), Propor divisão, Ajustar
pela área, Salvar divisão, Gerar memoriais (salva e abre `memorial?formato=html` em aba nova; link do ZIP), aviso
"a base mudou" com Refazer. Fechar tira as camadas do mapa.

- [ ] **Passo 1:** implementar.
- [ ] **Passo 2:** verificar no navegador (`preview_start` com `.claude/launch.json` em `VAL-MAPA`): abrir um CAR com
  parcelas SIGEF, ver peças no satélite; adicionar 2 matrículas manuais, Propor, arrastar uma alça, Ajustar, Salvar,
  Gerar memoriais (página com capa, seções e croqui de satélite); console sem erros; celular (375 px) com a gaveta usável.
- [ ] **Passo 3:** commit "Tela Matrículas do CAR".

### Tarefa 9: Documentação e PR

**Arquivos:** `README.md` (seção "Matrículas do CAR" junto do memorial; rotas; variáveis inalteradas),
`server/geo-conhecimento.js` (verbete `geomap-matriculas-car` com termos "matrículas do car", "dividir car",
"memorial por matrícula", "croqui").

- [ ] **Passo 1:** escrever; `npm test` passa.
- [ ] **Passo 2:** commit "Docs: matrículas do CAR"; `git push -u origin geomap-matriculas-do-car`; abrir o PR para `main`
  com resumo, como testar e o rodapé de atribuição. Não fazer merge.
