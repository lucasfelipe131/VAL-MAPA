// VAL Geomap — limite do laço do polygon-clipping. Num recorte que cai no laço infinito da biblioteca (bordas quase
// coincidentes), ela só desiste quando a operação passa de POLYGON_CLIPPING_MAX_SWEEPLINE_SEGMENTS segmentos (1 milhão
// por padrão): ~7 s travando o servidor antes de `recorte` (geo-divisao.js) refazer na grade. Com 100 mil, desiste em
// menos de 1 s.
// A conta é de todos os segmentos da operação (lados de entrada mais os pedaços dos cruzamentos). Medido na base: o maior
// recorte de verdade teve 27 987 (CAR de 30 515 vértices); o maior CAR tem 33 702 vértices, e a área livre dele com peças
// em toda a borda fica perto de 70 mil. CAR bem maior que isso (45 mil vértices ou mais) pede um limite maior.
// A biblioteca lê a variável uma vez só, ao carregar: este módulo é importado antes dela (geo-divisao.js,
// geo-mapbiomas.js), e vale também fora do Docker (npm start e npm test no Windows). O valor do ambiente, se houver, fica.
process.env.POLYGON_CLIPPING_MAX_SWEEPLINE_SEGMENTS ||= '100000'
