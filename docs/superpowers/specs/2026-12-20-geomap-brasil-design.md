# VAL Geomap para o Brasil inteiro

Data: 2026-12-20 · Branch: `geomap-brasil-municipal`

## Intenção

Levar o conhecimento do Geomap, hoje do Rio Grande do Sul, para todo o Brasil, reaproveitando o que já foi feito:
panorama, ficha do município, potencial de grãos, base de imóveis (CAR/SIGEF) com socioambiental, produtores da
base, crédito, armazéns e a VAL (IA).

## Diagnóstico (números de 20/12/2026)

| | RS (hoje) | Brasil |
|---|---|---|
| Imóveis no CAR (WFS do SICAR, `resultType=hits`) | 681.689 | **8.605.959** (BA 1,34 mi, MG 1,19 mi, RS, PR 560 mil, SP 475 mil…) |
| Base de imóveis no repositório | ~400 MB (`data/geo`) | ~5 GB, pela mesma proporção |
| Memória do motor | ~1,5 GB só para carregar 798 mil registros (antes dos índices); servidor com 4 GB | ~20 GB: não cabe num serviço só |
| Municípios | 497 | 5.570 |

Conclusão: o **conhecimento municipal** (potencial, culturas, chuva, relevo, embargos) cabe com folga para o Brasil e
pode ir já. A **base de imóveis** precisa de outra arquitetura antes de sair do RS.

## Fase 1 — Brasil municipal (esta branch)

- `scripts/geo-brasil.mjs --pam`: PAM do IBGE 2021–2025 de 5.564 municípios (tabelas 5457 e 839, API de agregados do
  `servicodados.ibge.gov.br`), 0,5 MB. `--malhas`: limite dos municípios das 27 UFs (11 MB).
- `server/geo-brasil.js`: potencial do município no mesmo método do RS (área do ano mais recente × rendimento médio
  com as secas; ano bom = 2 melhores anos). **Mudança agronômica:** o milho vem em 1ª e 2ª safra; a safrinha e o
  trigo são colheitas a mais sobre a terra de verão (soja + milho 1ª safra). Sem isso, Sorriso (MT) teria 1,05 mi ha
  de "lavoura de verão", mais que a área do município. São Luiz Gonzaga continua 1,81 t/ha de soja na média e 2,94
  no ano bom (o número do README).
- Rotas `/api/geo/brasil`, `/api/geo/brasil/:uf`, `/api/geo/brasil/ranking`; a ficha `/api/geo/municipio/:codigo`
  responde para qualquer município (fora da base, a parte nacional, com aviso) em vez de "fora da base".
- Tela: estado no panorama (RS padrão, outros estados e "Brasil" com as 27 UFs), ficha nacional, busca de município
  de qualquer estado; no celular a legenda mostra só os indicadores que existem no estado.
- VAL: ferramenta `ranking_brasil`, `ficha_municipio` nacional, marcação `[[m:]]` de qualquer município, verbetes de
  safrinha e calendário fora do RS.

Fica igual: tudo que depende da base de imóveis (alertas, armazém, terra, mercado, imóveis no mapa, produtores da
base, empresas, raio, agentes) continua só no RS, e a tela diz isso.

## Fase 2 — Imóveis por estado

**Decidido em 20/12/2026: carga por estado (caminho 1).** Feito na branch `geomap-imoveis-por-estado`:

- `server/geo-estados.js`: roteador com um motor por estado sob demanda (limite `GEO_ESTADOS_NA_MEMORIA`, padrão 1);
  o RS segue no motor principal. A UF vem de `?uf=`, código IBGE, janela/ponto (divisa do IBGE), código do CAR ou
  imóvel do vínculo; SIGEF pelo ID procura nos estados na memória.
- `scripts/geo-estado.mjs`: baixa e monta a base de uma UF inteira (CAR sem cancelados, SIGEF ligado ao CAR que o
  contém, mercado da PAM com a safrinha). Piloto: **MS** (90.853 CARs, 87.674 parcelas SIGEF).
- Potencial por imóvel com a safrinha (`milho2` no mercado do estado; o RS não muda).
- A VAL delega as ferramentas de imóveis ao motor do estado do município, do CAR ou do ponto.
- Ainda não vêm na base de um estado novo: área consolidada, camadas socioambientais, MapBiomas, relevo, solos,
  crédito por imóvel, empresas, armazéns, VTN e mercado de compra (a tela e a VAL avisam).

**Todos os estados (21/12/2026).** Decidido: bases no **bucket do Railway** (`geomap-estados`) e BA/MG prontas mas
fechadas até haver memória.

- `scripts/geo-estados-bucket.mjs` (serviço `geomap-construtor`, o app com `GEO_MODO=construtor`): monta cada UF dentro
  do Railway e envia a `estados/<UF>/`, com o índice `estados/indice.json`. Credenciais de gravação só nesse serviço.
- `server/s3.js`: cliente S3 sem dependências (assinatura V4). O val-mapa lê com as credenciais só de leitura.
- `server/geo-estados.js`: estados do índice entram na lista; a base é baixada para o disco na primeira consulta
  (teto do cache, sai a cópia mais velha), base nova troca a cópia, bucket fora do ar dá 503.
  `GEO_ESTADOS_SEM_MEMORIA` (padrão `BA,MG`) deixa esses fora.
- Memória medida: RS 1,4 GB de heap; RS + PR (745 mil imóveis) 3,0 GB, de 4 GB do `npm start`. Os outros estados
  cabem (pelo número de CARs, o maior depois de BA e MG é o PR); BA e MG pedem subir o heap (o serviço tem teto de 24 GB).

### Caminhos que estavam na mesa

Caminhos:

1. **Carga por estado sob demanda no mesmo serviço.** Arquivos de cada UF fora do git (volume do Railway); o motor
   carrega o estado quando alguém abre e mantém no máximo 2 ou 3 na memória. Pouco código novo; a primeira consulta
   de um estado demora 1 a 2 minutos; busca de nome "no Brasil todo" fica limitada aos estados carregados.
2. **Um serviço por região** (Sul, Centro-Oeste, Sudeste…), cada um com o motor atual e só os seus estados; o app
   principal manda a consulta pela UF. Quase nenhum código novo; custo de memória alto (~2 GB a cada 800 mil imóveis).
3. **PostGIS** (Postgres do Railway com a extensão): imóveis numa tabela com índice espacial e de nome (`pg_trgm`),
   camada do mapa por janela, buscas no banco. Pouca memória e escala para o Brasil inteiro; é o maior trabalho, porque
   `geo-inteligencia.js` (~4 mil linhas) hoje varre listas na memória.

Recomendação: **caminho 1 para os estados de grão primeiro (PR, MS, MT, GO, SC, SP)**, com o desenho das tabelas já
pensando no caminho 3, que entra quando passar de 3 ou 4 estados.

Para cada estado novo, o pipeline já existe e muda pouco: CAR pelo WFS `sicar:sicar_imoveis_{uf}` (responde para todas
as UFs), SIGEF pelo geoportal do INCRA, recorte do MapBiomas da UF, camadas socioambientais e as tabelas por imóvel.

## Fase 3 — Fontes nacionais que ainda são só do RS

Crédito por município e por imóvel (SICOR), armazéns (CONAB), valor da terra (VTN), Censo Agro e pecuária, empresas do
agro (CNPJ), outorgas (ANA), pivôs, embargos com nome e PRODES de todos os biomas (Amazônia, Cerrado, Caatinga,
Pantanal, além de Mata Atlântica e Pampa). Os scripts hoje filtram `RS`/`43`; viram parâmetro de UF.

Regras que mudam fora do RS e precisam de revisão técnica antes de ir para a tela:

- bioma: hoje é binário (Pampa ou Mata Atlântica); na Amazônia a reserva legal é 80% e o EUDR olha floresta;
- logística: "porto de Rio Grande" vira o porto mais perto (Santos, Paranaguá, Itaqui, Santarém, Barcarena…);
- pivôs: o potencial irrigado de hoje é soja + trigo; no Cerrado é outra rotação;
- textos e exemplos da VAL e dos agentes citam cidades e cooperativas do RS.

## O que não pode acontecer

- Mostrar como do Brasil um número que só existe para o RS: toda tela e resposta da VAL diz o que é nacional e o que é
  só do RS.
- Mudar o resultado do RS: a base de imóveis e o modelo do RS não foram tocados nesta fase (249 testes passando).
- Afirmação agronômica nova sem a revisão do responsável técnico (verbetes de safrinha e calendário entram para revisão).
