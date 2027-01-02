// Idempotent SQLite schema for the local LangChain v1.0 / LangGraph modules.
// Every table is scoped by profile_id.

export const LANGCHAIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS lc_workflows (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  entry_node TEXT NOT NULL,
  nodes_json TEXT NOT NULL,
  edges_json TEXT NOT NULL,
  max_steps INTEGER NOT NULL DEFAULT 50,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS lc_workflows_profile_name ON lc_workflows(profile_id, name);
CREATE INDEX IF NOT EXISTS lc_workflows_profile ON lc_workflows(profile_id, created_at_ms);

CREATE TABLE IF NOT EXISTS lc_workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES lc_workflows(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  status TEXT NOT NULL,
  entry_node TEXT NOT NULL,
  current_node_id TEXT,
  pending_node_id TEXT,
  interrupt_payload_json TEXT,
  state_json TEXT NOT NULL,
  step_count INTEGER NOT NULL DEFAULT 0,
  rewind_count INTEGER NOT NULL DEFAULT 0,
  trace_id TEXT,
  error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS lc_workflow_runs_profile ON lc_workflow_runs(profile_id, created_at_ms);
CREATE INDEX IF NOT EXISTS lc_workflow_runs_workflow ON lc_workflow_runs(profile_id, workflow_id, created_at_ms);

CREATE TABLE IF NOT EXISTS lc_workflow_checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES lc_workflow_runs(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lc_workflow_checkpoints_run ON lc_workflow_checkpoints(profile_id, run_id, step_index);

CREATE TABLE IF NOT EXISTS lc_memories (
  id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  layer TEXT NOT NULL CHECK (layer IN ('semantic', 'episodic', 'procedural')),
  namespace TEXT NOT NULL DEFAULT 'default',
  key TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.7,
  source_run_id TEXT,
  access_count INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  last_accessed_at_ms INTEGER,
  PRIMARY KEY (profile_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS lc_memories_profile_key ON lc_memories(profile_id, layer, namespace, key);
CREATE INDEX IF NOT EXISTS lc_memories_profile_layer ON lc_memories(profile_id, layer, namespace);

CREATE TABLE IF NOT EXISTS lc_rag_docs (
  id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'note',
  source_ref TEXT,
  content TEXT NOT NULL,
  content_bytes INTEGER NOT NULL,
  chunk_size INTEGER NOT NULL,
  chunk_overlap INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (profile_id, id)
);
CREATE INDEX IF NOT EXISTS lc_rag_docs_profile ON lc_rag_docs(profile_id, updated_at_ms);
CREATE INDEX IF NOT EXISTS lc_rag_docs_source_ref ON lc_rag_docs(profile_id, source_ref);

CREATE TABLE IF NOT EXISTS lc_rag_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  tokens_json TEXT NOT NULL,
  token_count INTEGER NOT NULL,
  normalized_content TEXT NOT NULL DEFAULT '',
  heading_tokens_json TEXT NOT NULL DEFAULT '[]',
  created_at_ms INTEGER NOT NULL,
  FOREIGN KEY (profile_id, doc_id) REFERENCES lc_rag_docs(profile_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS lc_rag_chunks_profile ON lc_rag_chunks(profile_id, doc_id);
CREATE INDEX IF NOT EXISTS lc_rag_chunks_doc ON lc_rag_chunks(profile_id, doc_id, chunk_index);

CREATE TABLE IF NOT EXISTS lc_middleware_rules (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('retry', 'rate_limit', 'pii_redact', 'approval_gate', 'cost_cap', 'context_trim')),
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lc_middleware_rules_profile ON lc_middleware_rules(profile_id, priority, created_at_ms);
CREATE INDEX IF NOT EXISTS lc_middleware_rules_active ON lc_middleware_rules(profile_id, enabled, kind, priority, created_at_ms);

CREATE TABLE IF NOT EXISTS lc_traces (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'run',
  status TEXT NOT NULL DEFAULT 'running',
  input_json TEXT,
  output_json TEXT,
  summary_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  run_id TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS lc_traces_profile ON lc_traces(profile_id, created_at_ms);

CREATE TABLE IF NOT EXISTS lc_trace_spans (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL REFERENCES lc_traces(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  parent_span_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'node',
  status TEXT NOT NULL DEFAULT 'ok',
  input_json TEXT,
  output_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  started_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER,
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lc_trace_spans_trace ON lc_trace_spans(profile_id, trace_id, seq);

CREATE TABLE IF NOT EXISTS lc_eval_runs (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  trace_id TEXT NOT NULL REFERENCES lc_traces(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  passed INTEGER NOT NULL,
  checks_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lc_eval_runs_profile ON lc_eval_runs(profile_id, created_at_ms);
CREATE INDEX IF NOT EXISTS lc_eval_runs_trace ON lc_eval_runs(profile_id, trace_id, created_at_ms);
`;
