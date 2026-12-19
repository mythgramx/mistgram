export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'New chat',
  workspace TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  provider_id TEXT,
  model_id TEXT,
  custom_agent TEXT,
  team_id TEXT,
  ceo_id TEXT,
  schedule_id TEXT,
  channel_id TEXT,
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

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  workspace TEXT,
  agent TEXT,
  provider_id TEXT,
  model_id TEXT,
  status TEXT NOT NULL DEFAULT 'disconnected',
  status_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS channel_conversations (
  channel_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  workspace TEXT,
  last_delivered_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, conversation_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS channel_state (
  channel_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (channel_id, key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS channel_outbox (
  channel_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, conversation_id, seq)
) WITHOUT ROWID;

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

CREATE TABLE IF NOT EXISTS memory_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  trigger TEXT NOT NULL DEFAULT 'timer',
  status TEXT NOT NULL DEFAULT 'running',
  workspace TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  context_window INTEGER,
  interval_minutes INTEGER,
  input_messages INTEGER NOT NULL DEFAULT 0,
  report TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_memory_runs_session ON memory_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_runs_updated ON memory_runs(updated_at DESC);

CREATE TABLE IF NOT EXISTS memory_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS memory_schedules (
  session_id TEXT PRIMARY KEY,
  last_user_input_at INTEGER,
  last_run_at INTEGER,
  next_run_at INTEGER,
  armed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  url TEXT,
  auth_type TEXT,
  command TEXT,
  args TEXT,
  env TEXT,
  cwd TEXT,
  config_json TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  allow_sub_agents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'disconnected',
  status_message TEXT,
  server_name TEXT,
  server_version TEXT,
  protocol_version TEXT,
  instructions TEXT,
  logo_url TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  connected_at INTEGER
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_mcp_servers_created ON mcp_servers(created_at ASC);

CREATE TABLE IF NOT EXISTS mcp_tools (
  server_id TEXT NOT NULL,
  name TEXT NOT NULL,
  exposed_name TEXT NOT NULL,
  title TEXT,
  description TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_oauth (
  server_id TEXT PRIMARY KEY,
  authorization_server TEXT,
  authorization_endpoint TEXT,
  token_endpoint TEXT,
  registration_endpoint TEXT,
  client_id TEXT,
  client_secret TEXT,
  scope TEXT,
  resource TEXT,
  access_token TEXT,
  refresh_token TEXT,
  token_type TEXT,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sub_agent_access INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS agent_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  logo TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_agent_teams_updated ON agent_teams(updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_team_agents (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  logo TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_agent_team_agents_team ON agent_team_agents(team_id, position ASC);

CREATE TABLE IF NOT EXISTS team_chats (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  leader_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_team_chats_team ON team_chats(team_id, created_at DESC);

CREATE TABLE IF NOT EXISTS team_agent_chats (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'idle',
  workspace TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  context_window INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  context_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  pending_report_to TEXT,
  pending_task TEXT,
  UNIQUE(chat_id, agent_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_team_agent_chats_chat ON team_agent_chats(chat_id, created_at ASC);

CREATE TABLE IF NOT EXISTS ceo_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  logo TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_ceo_agents_updated ON ceo_agents(updated_at DESC);

CREATE TABLE IF NOT EXISTS ceo_agent_teams (
  ceo_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ceo_id, team_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS ceo_chats (
  id TEXT PRIMARY KEY,
  ceo_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_ceo_chats_ceo ON ceo_chats(ceo_id, created_at DESC);

CREATE TABLE IF NOT EXISTS team_agent_events (
  chat_agent_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (chat_agent_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'normal',
  enabled INTEGER NOT NULL DEFAULT 1,
  agent TEXT,
  workspace TEXT NOT NULL,
  trigger_json TEXT NOT NULL,
  webhook_json TEXT,
  max_runtime_minutes INTEGER NOT NULL DEFAULT 60,
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_status TEXT,
  last_error TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, method, next_run_at);

CREATE TABLE IF NOT EXISTS schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  session_id TEXT,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  payload TEXT,
  error TEXT,
  idempotency_key TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule ON schedule_runs(schedule_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_status ON schedule_runs(status, started_at DESC);

CREATE TABLE IF NOT EXISTS acp_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  cwd TEXT,
  website TEXT,
  logo_url TEXT,
  description TEXT,
  preset_id TEXT,
  status TEXT NOT NULL DEFAULT 'disconnected',
  status_message TEXT,
  agent_version TEXT,
  protocol_version INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_acp_agents_name ON acp_agents(name);

CREATE TABLE IF NOT EXISTS acp_agent_sessions (
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  acp_session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, agent_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS acp_runs (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  session_id TEXT,
  task TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  workspace TEXT NOT NULL,
  output_path TEXT,
  background INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  persisted_seq INTEGER NOT NULL DEFAULT 0,
  error TEXT
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_acp_runs_session ON acp_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_acp_runs_updated ON acp_runs(updated_at DESC);

CREATE TABLE IF NOT EXISTS acp_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;
`;
