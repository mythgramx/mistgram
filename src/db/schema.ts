export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'New chat',
  workspace TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  provider_id TEXT,
  model_id TEXT,
  custom_agent TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  context_window INTEGER,
  context_tokens INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  error TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);

CREATE TABLE IF NOT EXISTS events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT,
  kind TEXT NOT NULL DEFAULT 'openai',
  models_url TEXT,
  headers TEXT,
  is_custom INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  reasoning_enabled INTEGER NOT NULL DEFAULT 0,
  reasoning_effort TEXT,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS models (
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT,
  context_window INTEGER,
  max_output INTEGER,
  input_price REAL,
  output_price REAL,
  vision INTEGER,
  reasoning INTEGER,
  tools INTEGER,
  source TEXT NOT NULL DEFAULT 'auto',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, model_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS connector_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  api_key TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT 'mistgram',
  sub_agent_access INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS connectors (
  slug TEXT PRIMARY KEY,
  allow_sub_agents INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  connected_account_id TEXT,
  status TEXT,
  connected_at INTEGER,
  alias TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  path TEXT NOT NULL,
  name TEXT,
  size INTEGER,
  mime TEXT,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_uploads_session ON uploads(session_id);

CREATE TABLE IF NOT EXISTS sub_agent_runs (
  id TEXT PRIMARY KEY,
  sub_agent TEXT NOT NULL,
  session_id TEXT,
  task TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  workspace TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  context_window INTEGER,
  output_path TEXT,
  background INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sub_agent_runs_session ON sub_agent_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_agent_runs_updated ON sub_agent_runs(updated_at DESC);

CREATE TABLE IF NOT EXISTS sub_agent_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS context_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  parent_kind TEXT NOT NULL DEFAULT 'chat',
  parent_id TEXT,
  method TEXT NOT NULL DEFAULT 'compaction',
  status TEXT NOT NULL DEFAULT 'running',
  workspace TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  context_window INTEGER,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  summary_tokens INTEGER NOT NULL DEFAULT 0,
  messages_before INTEGER NOT NULL DEFAULT 0,
  messages_after INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_context_runs_session ON context_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_runs_updated ON context_runs(updated_at DESC);

CREATE TABLE IF NOT EXISTS context_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;
`;
