-- 在已有的 recommendation 模式中安装。工具在模式不存在时创建它。
-- 每一版使用独立的 build_id，旧版本不会因重新运行而被覆盖。
CREATE TABLE IF NOT EXISTS recommendation.build_progress (
  build_id uuid PRIMARY KEY,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recommendation.patent_keywords (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  patent_id uuid NOT NULL,
  family_id text,
  title_key text,
  title text NOT NULL,
  focus text,
  gold text[] NOT NULL,
  codes text[] NOT NULL,
  words text[] NOT NULL,
  held boolean NOT NULL DEFAULT false,
  PRIMARY KEY (build_id, patent_id)
);
CREATE INDEX IF NOT EXISTS assoc_family ON recommendation.patent_keywords(build_id,family_id) WHERE family_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS assoc_title ON recommendation.patent_keywords(build_id,title_key);
CREATE INDEX IF NOT EXISTS assoc_words ON recommendation.patent_keywords USING gin(words);
CREATE INDEX IF NOT EXISTS assoc_codes ON recommendation.patent_keywords USING gin(codes);
CREATE TABLE IF NOT EXISTS recommendation.class_pool (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  cls text NOT NULL,
  secondary boolean NOT NULL,
  priority bigint NOT NULL,
  patent_id uuid NOT NULL,
  PRIMARY KEY(build_id,cls,secondary,priority,patent_id)
);
CREATE TABLE IF NOT EXISTS recommendation.keyword_stats (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  term text NOT NULL,
  total bigint NOT NULL,
  training bigint NOT NULL,
  PRIMARY KEY (build_id,term)
);
-- 倒排索引覆盖所有文献。按检索词聚合前 40 个关联项，持久化以复用。
CREATE TABLE IF NOT EXISTS recommendation.ipc_keyword_stats (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  origin text NOT NULL,
  evaluation boolean NOT NULL,
  links jsonb NOT NULL,
  PRIMARY KEY (build_id,origin,evaluation)
);
CREATE TABLE IF NOT EXISTS recommendation.keyword_relations (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  origin text NOT NULL,
  evaluation boolean NOT NULL,
  links jsonb NOT NULL,
  PRIMARY KEY (build_id,origin,evaluation)
);
CREATE TABLE IF NOT EXISTS recommendation.evaluation_cases (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  case_key text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(build_id,case_key)
);
CREATE TABLE IF NOT EXISTS recommendation.evaluation_results (
  build_id uuid NOT NULL REFERENCES recommendation.build_progress,
  run_id text NOT NULL,
  case_key text NOT NULL,
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(build_id,run_id,case_key)
);
