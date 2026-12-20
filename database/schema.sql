-- VAL Geomap — tabelas documentais (id + JSONB). Idempotente.
CREATE TABLE IF NOT EXISTS mapa_producers (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mapa_intents (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mapa_market_refs (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mapa_interactions (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_producers_municipality ON mapa_producers ((data->>'municipality'));
CREATE INDEX IF NOT EXISTS idx_mapa_intents_producer ON mapa_intents ((data->>'producerId'));
CREATE INDEX IF NOT EXISTS idx_mapa_interactions_producer ON mapa_interactions ((data->>'producerId'));
-- Motor geo: vínculo entre produtor e imóvel rural (CAR/SIGEF). Tabela nova; não altera as anteriores.
CREATE TABLE IF NOT EXISTS mapa_geo_links (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_geo_links_producer ON mapa_geo_links ((data->>'producerId'));
-- Documentos anexados ao produtor (matrícula, KML, laudos). Arquivo em bytea, metadados em JSONB.
CREATE TABLE IF NOT EXISTS mapa_documents (
  id UUID PRIMARY KEY,
  producer_id TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  content BYTEA NOT NULL,
  size INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_documents_producer ON mapa_documents (producer_id);
-- Leituras de matrícula com IA: laudo (donos, ônus, enroscos) e cruzamento com a base. Tabela nova.
CREATE TABLE IF NOT EXISTS mapa_matriculas (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_matriculas_producer ON mapa_matriculas ((data->>'producerId'));
-- Leituras ligadas a um imóvel (gaveta "Matrículas do CAR"): a lida a partir dele e as que o acharam na base (imoveis[])
CREATE INDEX IF NOT EXISTS idx_mapa_matriculas_imovel ON mapa_matriculas ((data->>'imovelId'));
CREATE INDEX IF NOT EXISTS idx_mapa_matriculas_imoveis ON mapa_matriculas USING GIN ((data->'imoveis') jsonb_path_ops);
-- Unidades de referência do Geomap: as do VAL e as de concorrentes (centro do raio de captação e da pesquisa com IA)
CREATE TABLE IF NOT EXISTS mapa_unidades (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Aprendizado da VAL: avaliações das respostas, perguntas ensinadas, conceitos da equipe e resultado das visitas. Tabela nova.
CREATE TABLE IF NOT EXISTS mapa_aprendizado (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_aprendizado_tipo ON mapa_aprendizado ((data->>'tipo'));
-- Divisão do CAR por matrícula (gaveta "Matrículas do CAR"): a divisão salva de cada CAR, com a impressão da base usada.
CREATE TABLE IF NOT EXISTS mapa_divisoes (
  id UUID PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mapa_divisoes_car ON mapa_divisoes ((data->>'carId'));
