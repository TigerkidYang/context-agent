export const schema = `
PRAGMA foreign_keys = ON;

-- 1. 项目与工作树
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                  -- 'git' | 'directory'
  anchor_path TEXT UNIQUE NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  root_path TEXT NOT NULL,
  branch TEXT,
  UNIQUE(project_id, root_path)
);

-- 2. 会话与当前工作焦点（合并原 workspace 与 awareness）
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  native_id TEXT NOT NULL,
  lane TEXT NOT NULL DEFAULT 'main',
  project_id TEXT REFERENCES projects(id),
  worktree_id TEXT REFERENCES worktrees(id),
  cwd TEXT,
  activity TEXT NOT NULL DEFAULT 'unknown',
  epoch INTEGER NOT NULL DEFAULT 0,
  last_event_ms INTEGER,
  focus_json TEXT NOT NULL DEFAULT '{}',
  meta_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(agent, native_id, lane)
);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, activity, last_event_ms);

-- 3. 采集来源与增量游标
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  health TEXT NOT NULL DEFAULT 'ok',
  checked_ms INTEGER,
  UNIQUE(agent, path)
);

-- 4. 统一逻辑事件（UPSERT 最新修订，seq 驱动增量消费）
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  seq INTEGER UNIQUE NOT NULL,         -- 由单写者分配的全局单调递增序号
  rev INTEGER NOT NULL DEFAULT 1,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  project_id TEXT REFERENCES projects(id),
  worktree_id TEXT REFERENCES worktrees(id),
  turn_id TEXT,
  kind TEXT NOT NULL,
  role TEXT NOT NULL,
  origin TEXT NOT NULL,
  visibility TEXT NOT NULL,
  occurred_ms INTEGER,
  observed_ms INTEGER NOT NULL,
  semantic_hash TEXT NOT NULL,
  text TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  refs_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_events_project_seq ON events(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_session_turn ON events(session_id, turn_id, seq);

-- 5. 文件触达索引（用于 O(1) 检测跨 Session 文件碰撞）
CREATE TABLE IF NOT EXISTS file_touches (
  worktree_id TEXT NOT NULL REFERENCES worktrees(id),
  path TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  event_id TEXT NOT NULL REFERENCES events(id),
  op TEXT NOT NULL,
  observed_ms INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, path, session_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_touches_path ON file_touches(worktree_id, path, observed_ms);

-- 6. 项目知识轻量索引（正文存 Markdown，此表可随时从 Markdown 重建）
CREATE TABLE IF NOT EXISTS knowledge_items (
  project_id TEXT NOT NULL REFERENCES projects(id),
  item_id TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,                  -- decision | fact | failure | question | work
  status TEXT NOT NULL,                -- active | conflict | superseded
  relpath TEXT NOT NULL,
  worktree_id TEXT,                    -- NULL 表示全项目适用
  files_json TEXT NOT NULL DEFAULT '[]',
  topics_json TEXT NOT NULL DEFAULT '[]',
  refs_json TEXT NOT NULL DEFAULT '[]',
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (project_id, item_id)
);

-- 7. 预编译注入包 + 交付状态 + 防回环账本（合一）
CREATE TABLE IF NOT EXISTS injections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  epoch INTEGER NOT NULL,
  state TEXT NOT NULL,                 -- ready | claimed | echoed | expired | invalidated
  fingerprint TEXT NOT NULL,           -- 包级防回环指纹
  fact_keys_json TEXT NOT NULL,        -- 包含的去重事实键列表
  body TEXT NOT NULL,                  -- 渲染好的最终注入文本
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  claimed_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_injections_ready ON injections(session_id, epoch, state);
CREATE INDEX IF NOT EXISTS idx_injections_fp ON injections(fingerprint);
`;
