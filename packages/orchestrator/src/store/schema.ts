/**
 * Core SQLite DDL for the Fugue Layer-2 OrchestratorStore.
 * Covers multi-project isolation, agents, collaboration groups, blackboard DAG tasks,
 * directed board messaging with per-agent read cursors, ordered event logs,
 * canonical session messages, swarm topology persistence, checkpoints, and agent plans.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  project_id          TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  workspace_root      TEXT NOT NULL UNIQUE,
  created_at          INTEGER NOT NULL,
  last_event_seq      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  display_name        TEXT NOT NULL,
  engine_type         TEXT NOT NULL,
  model_id            TEXT NOT NULL,
  provider_id         TEXT,
  isolation_mode      TEXT NOT NULL DEFAULT 'shared_tree',
  base_branch         TEXT,
  worktree_path       TEXT,
  worktree_branch     TEXT,
  reasoning_effort    TEXT,
  permission_mode     TEXT,
  archived_at         INTEGER,
  session_allow_rules_json TEXT NOT NULL DEFAULT '[]',
  lifecycle_state     TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collab_groups (
  group_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  shared_goal         TEXT NOT NULL,
  lead_agent_id       TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  status              TEXT NOT NULL DEFAULT 'active',
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collab_group_members (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  member_alias        TEXT NOT NULL,
  role_directive      TEXT NOT NULL,
  focus_scope         TEXT,
  joined_at           INTEGER NOT NULL,
  PRIMARY KEY (group_id, agent_id),
  UNIQUE (group_id, member_alias)
);

CREATE TABLE IF NOT EXISTS blackboard_tasks (
  task_id             TEXT PRIMARY KEY,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  brief_context       TEXT NOT NULL,
  contract_refs_json  TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL,
  status              TEXT NOT NULL,
  assignee_agent_id   TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  depends_on_json     TEXT NOT NULL DEFAULT '[]',
  deliverable_summary TEXT,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS board_messages (
  msg_seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  author_agent_id     TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  mentions_json       TEXT NOT NULL DEFAULT '[]',
  related_task_id     TEXT REFERENCES blackboard_tasks(task_id) ON DELETE SET NULL,
  content             TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_board_cursors (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  last_read_msg_seq   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, agent_id)
);

CREATE TABLE IF NOT EXISTS event_log (
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  seq                 INTEGER NOT NULL,
  agent_id            TEXT NOT NULL,
  group_id            TEXT,
  run_id              TEXT NOT NULL,
  event_type          TEXT NOT NULL,
  payload_json        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, seq)
);

CREATE TABLE IF NOT EXISTS session_messages (
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  seq_order           INTEGER NOT NULL,
  message_id          TEXT NOT NULL,
  run_id              TEXT,
  model_id            TEXT,
  origin_provider      TEXT,
  origin_engine_type   TEXT,
  handoff_summary_json TEXT,
  peer_origin_json     TEXT,
  referenced_peers_json TEXT,
  role                 TEXT NOT NULL,
  turn_index          INTEGER NOT NULL,
  blocks_json         TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (agent_id, seq_order)
);

CREATE TABLE IF NOT EXISTS session_engine_handles (
  agent_id                TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  engine_type             TEXT NOT NULL,
  transport_kind          TEXT NOT NULL DEFAULT 'acp',
  acp_session_id          TEXT,
  cwd                     TEXT NOT NULL,
  last_synced_turn        INTEGER NOT NULL DEFAULT 0,
  last_injected_cloud_seq INTEGER NOT NULL DEFAULT 0,
  current_model_id        TEXT,
  current_mode_id         TEXT,
  config_options_json     TEXT,
  capabilities_json       TEXT,
  updated_at              INTEGER NOT NULL,
  PRIMARY KEY (agent_id, engine_type)
);

CREATE TABLE IF NOT EXISTS swarm_sessions (
  swarm_id             TEXT PRIMARY KEY,
  group_id             TEXT NOT NULL,
  project_id           TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  coordinator_agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  goal                 TEXT NOT NULL,
  status               TEXT NOT NULL,
  max_workers          INTEGER NOT NULL DEFAULT 5,
  workers_json         TEXT NOT NULL DEFAULT '[]',
  board_messages_json  TEXT NOT NULL DEFAULT '[]',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS swarm_workers (
  swarm_id             TEXT NOT NULL REFERENCES swarm_sessions(swarm_id) ON DELETE CASCADE,
  worker_name          TEXT NOT NULL,
  agent_id             TEXT NOT NULL,
  role_directive       TEXT NOT NULL,
  model_id             TEXT NOT NULL,
  state                TEXT NOT NULL,
  workspace_mode       TEXT NOT NULL,
  tokens_used          INTEGER NOT NULL DEFAULT 0,
  turns_completed      INTEGER NOT NULL DEFAULT 0,
  last_board_seq       INTEGER,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (swarm_id, worker_name)
);

CREATE TABLE IF NOT EXISTS message_checkpoints (
  agent_id             TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  message_id           TEXT NOT NULL,
  project_id           TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  workspace_root       TEXT NOT NULL,
  tree_hash            TEXT NOT NULL,
  file_count           INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  PRIMARY KEY (agent_id, message_id)
);

CREATE TABLE IF NOT EXISTS agent_plans (
  agent_id             TEXT PRIMARY KEY REFERENCES agents(agent_id) ON DELETE CASCADE,
  project_id           TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  title                TEXT,
  steps_json           TEXT NOT NULL,
  awaiting_approval    INTEGER NOT NULL DEFAULT 0,
  updated_at           INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agents_project ON agents(project_id);
CREATE INDEX IF NOT EXISTS idx_swarm_workers_agent ON swarm_workers(agent_id);
CREATE INDEX IF NOT EXISTS idx_message_checkpoints_project ON message_checkpoints(project_id, agent_id);
CREATE INDEX IF NOT EXISTS idx_collab_groups_project_status ON collab_groups(project_id, status);
CREATE INDEX IF NOT EXISTS idx_collab_members_agent ON collab_group_members(agent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_group_status ON blackboard_tasks(group_id, status);
CREATE INDEX IF NOT EXISTS idx_board_messages_group_seq ON board_messages(group_id, msg_seq);
CREATE INDEX IF NOT EXISTS idx_event_log_project_seq ON event_log(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_log_project_agent_seq ON event_log(project_id, agent_id, seq);
CREATE INDEX IF NOT EXISTS idx_session_messages_project_agent ON session_messages(project_id, agent_id, seq_order);
CREATE INDEX IF NOT EXISTS idx_session_messages_agent_turn ON session_messages(agent_id, turn_index, seq_order);
CREATE INDEX IF NOT EXISTS idx_session_engine_handles_agent ON session_engine_handles(agent_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_swarm_sessions_project ON swarm_sessions(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_swarm_sessions_coordinator ON swarm_sessions(coordinator_agent_id, updated_at DESC);
`;
