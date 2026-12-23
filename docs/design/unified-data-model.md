# Unus v1 unified data model

This specification covers ingestion, normalization, incremental consumption and local storage. See the [architecture](unus-architecture.md) and [local tests of all four hosts on 2026-12-14](../research/comparison.md).

---

## 1. Three levels of detail

| Level | Representation | Purpose |
|---|---|---|
| **SourceRef** | Host file position or SQLite primary key plus content hash | Trace a record without copying the full transcript |
| **Event** | Normalized input, reply, tool action or file change with stable `id` and increasing `seq` | Unify host formats, upsert revisions and consume changes incrementally |
| **TurnView / Digest** | A turn's intent, key actions, conclusions and failures | Give Unus focused evidence without the raw event stream |

---

## 2. Core TypeScript types

```ts
export type Agent = 'claude' | 'codex' | 'antigravity' | 'opencode';

export type Activity =
  | 'unknown'
  | 'active'
  | 'waiting'
  | 'idle'
  | 'ended'
  | 'error';

export interface Project {
  id: string;                  // SHA-256(kind + normalizedAnchor)
  kind: 'git' | 'directory';
  anchorPath: string;          // Canonical Git common directory or non-Git root
  worktrees: {
    id: string;
    rootPath: string;
    branch: string | null;
  }[];
}

export interface Session {
  id: string;                  // SHA-256(agent + profileRoot + nativeId + lane)
  agent: Agent;
  nativeId: string;
  lane: string;                // 'main' or subagent ID
  projectId: string | null;
  worktreeId: string | null;
  cwd: string | null;
  workspaceRoots: string[];    // Workspace roots for multi-root hosts such as Antigravity
  parentSessionId?: string;    // Confirmed parent or fork relationship
  activity: Activity;
  epoch: number;               // Increment after clear or compaction to reassess context
  lastEventAt: number | null;
  focus: SessionFocus;         // Compact working memory
}

export interface SessionFocus {
  intent: string;              // Primary goal of the last 1–3 turns
  topics: string[];            // Up to 16 related topics
  files: string[];             // Up to 32 relative paths recently read or written
  updatedAt: number;
}

export type EventKind =
  | 'user_input'
  | 'assistant_reply'
  | 'tool_call'
  | 'tool_result'
  | 'command'
  | 'file_change'
  | 'boundary'                 // turn_start / turn_end / compact / clear
  | 'status'
  | 'system'
  | 'error';

export interface FileTouch {
  path: string;                // Normalized path relative to the worktree root
  op: 'read' | 'write' | 'delete' | 'unknown';
  evidence: 'intent' | 'reported' | 'verified';
}

export interface SourceRef {
  sourceId: string;
  locator: string;             // Examples include jsonl:offset:len and sqlite:table:pk
  hash: string;
}

export interface UnifiedEvent {
  id: string;                  // Stable logical ID = SHA-256(sessionId + nativeKey + slot)
  rev: number;                 // Increment on substantive content changes
  seq: number;                 // Locally increasing consumer cursor
  sessionId: string;
  agent: Agent;
  projectId: string | null;
  worktreeId: string | null;
  turnId: string | null;
  kind: EventKind;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'developer' | 'unknown';
  origin: 'human' | 'model' | 'tool' | 'platform' | 'injected' | 'unknown';
  visibility: 'digest' | 'evidence' | 'index' | 'quarantine';
  occurredAt: number | null;
  observedAt: number;
  text?: string;               // Redacted and limited to 16 KiB for text or 2 KiB for tool results
  files: FileTouch[];
  meta: Record<string, unknown>; // Allowed metadata such as model, exitCode, callId and usage
  refs: SourceRef[];
}

export interface TurnView {
  sessionId: string;
  turnId: string;
  complete: boolean;
  intent: string[];            // Trusted user intent with event IDs
  actions: string[];           // Consolidated file and command actions
  outcomes: string[];          // Conclusions, test results or failure summaries
  eventIds: string[];          // Original event IDs for provenance
}
```

### Modeling rules
- **Path and project identity** belong in a thin OS adapter.
  - On Windows strip the ordinary `\\?\` prefix, normalize separators and drive letters, and preserve path case. Decode `file://` URIs once (`file:///c%3A/...` becomes `C:/...`). Use `git -C <cwd> rev-parse --git-common-dir` and `--show-toplevel` to distinguish linked worktrees sharing a `projectId` but having distinct `worktreeId` values.
  - Prefer the event's `cwd` or hook's `transcriptPath`. Never reverse-engineer Claude directory names.
- **Visibility** controls what reaches the model.
  - Index or trim raw `thinking` and `reasoning`, encrypted blocks, signatures, credentials, long tool stdout and billing heartbeats. Never send these directly to Unus.
  - Keep `origin === 'injected'` echoes for auditing only. Exclude them from `digest`.

---

## 3. Host adapter mappings

These rules follow the [host comparison](../research/comparison.md).

### 3.1 Claude Code (`~/.claude/projects/<encoded>/<id>.jsonl`)
- Recursively find `<id>/subagents/agent-<id>.jsonl`. Derive `lane` from each row's `sessionId`, `agentId` and `isSidechain`.
- For `role=user`, classify each `message.content` array block. Map `tool_result` to `kind='tool_result'`, exclude `isMeta` and `isCompactSummary`, and accept only remaining trusted text as `user_input`.
- Multiple assistant rows can share one generation's `message.id`. Key by `uuid` and block index to preserve every row.
- Mark `attachment.type === 'hook_additional_context'`, `hook_success` and `system.hookAdditionalContext` as `origin='injected'` and `visibility='index'`.

### 3.2 Codex (`state_5.sqlite` + `thread_history_1.sqlite` + `rollout-*.jsonl`)
- **Combine three sources.** Only 24 JSONL files survived for 1,153 threads.
  - Read `state_5.sqlite` in read-only WAL mode for the session catalog, `cwd` (strip `\\?\`), Git snapshots and `thread_spawn_edges` relationships.
  - Read `thread_history_1.sqlite` in read-only WAL mode. Use `(thread_id, turn_id, item_id)` as the authoritative key for history and structured `userMessage`, `agentMessage`, `commandExecution`, `fileChange` and `mcpToolCall` items.
  - Use `rollout-*.jsonl` for in-flight events and legacy sessions. Merge `refs` when SQLite already has the `item_id`.
- Hook injections appear as `role=developer` and `steer` as `role=user`. Neither has a dedicated origin field. Filter both with local delivery fingerprints.

### 3.3 Antigravity (`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` and two SQLite layers)
- Read `workspace_uris` (JSON array of encoded `file://` URIs), `status`, `not_fully_idle` and `parent_conversation_id` from `conversation_summaries.db`.
- Use `steps` in `conversations/<id>.db` only as a change signal. Leave private BLOBs opaque. If steps lead JSONL, retry JSONL after 1–2 seconds. Never invent content.
- A `step_index` can recur even with two `DONE` rows. Key by `(conversationId, step_index, type)`. Merge `refs` for identical content and increment `rev` in place for `RUNNING → DONE`. Keep distinct completed bodies in separate offset slots.
- Accept only `USER_INPUT` with `source === 'USER_EXPLICIT'` as `user_input`. Never infer `tool_result` from `GENERIC`. Index `SYSTEM_MESSAGE`.

### 3.4 OpenCode (`~/.local/share/opencode/opencode.db`, read-only WAL)
- Join `session` → `message` → `part` using `(session_id, message_id, part.id)` for identity. Poll by `(time_updated, id)` with a five-second overlap. Upsert streamed changes to `part` and increment `rev`.
- Use `event` for change notifications only. Reading `event.data` as message content duplicates records.
- Determine ownership from `session.directory` and Git inspection because `project.id` can derive from a remote or be `global`.
- Track `experimental.chat.system.transform` deliveries locally because the host does not persist them. v1 forbids rewriting user text through `chat.message`, which persists changes in `part` and `event`.

---

## 4. Local storage (seven groups of tables)

Use `~/.unus/` outside target projects with access restricted to the current user. Use Node.js 22+ built-in `node:sqlite` and enable WAL and `foreign_keys = ON` on the Unus database.

```sql
PRAGMA foreign_keys = ON;

-- 1. Projects and worktrees
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                  -- 'git' | 'directory'
  anchor_path TEXT UNIQUE NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE worktrees (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  root_path TEXT NOT NULL,
  branch TEXT,
  UNIQUE(project_id, root_path)
);

-- 2. Sessions and current focus (formerly workspace and awareness)
CREATE TABLE sessions (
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
CREATE INDEX idx_sessions_project ON sessions(project_id, activity, last_event_ms);

-- 3. Ingestion sources and incremental cursors
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  health TEXT NOT NULL DEFAULT 'ok',
  checked_ms INTEGER,
  UNIQUE(agent, path)
);

-- 4. Logical events (upsert the latest revision and consume by seq)
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  seq INTEGER UNIQUE NOT NULL,         -- Globally increasing sequence assigned by the sole writer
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
CREATE INDEX idx_events_project_seq ON events(project_id, seq);
CREATE INDEX idx_events_session_turn ON events(session_id, turn_id, seq);

-- 5. File access index for O(1) cross-session collision checks
CREATE TABLE file_touches (
  worktree_id TEXT NOT NULL REFERENCES worktrees(id),
  path TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  event_id TEXT NOT NULL REFERENCES events(id),
  op TEXT NOT NULL,
  observed_ms INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, path, session_id, event_id)
);
CREATE INDEX idx_touches_path ON file_touches(worktree_id, path, observed_ms);

-- 6. Project knowledge index, rebuildable from Markdown bodies
CREATE TABLE knowledge_items (
  project_id TEXT NOT NULL REFERENCES projects(id),
  item_id TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,                  -- decision | fact | failure | question | work
  status TEXT NOT NULL,                -- active | conflict | superseded
  relpath TEXT NOT NULL,
  worktree_id TEXT,                    -- NULL applies to the whole project
  files_json TEXT NOT NULL DEFAULT '[]',
  topics_json TEXT NOT NULL DEFAULT '[]',
  refs_json TEXT NOT NULL DEFAULT '[]',
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (project_id, item_id)
);

-- 7. Precompiled injection packages, delivery state and loop prevention
CREATE TABLE injections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  epoch INTEGER NOT NULL,
  state TEXT NOT NULL,                 -- ready | claimed | echoed | expired | invalidated
  fingerprint TEXT NOT NULL,           -- Package fingerprint for loop detection
  fact_keys_json TEXT NOT NULL,        -- Fact keys for deduplication
  body TEXT NOT NULL,                  -- Final rendered injection text
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  claimed_ms INTEGER
);
CREATE INDEX idx_injections_ready ON injections(session_id, epoch, state);
CREATE INDEX idx_injections_fp ON injections(fingerprint);
```

### Storage and consumption boundaries
- Only the resident daemon writes `state.sqlite` and project Markdown. Hooks never write directly.
- Compute `semantic_hash` before committing. If an existing event has unchanged semantics, merge `refs_json` without advancing `seq` or triggering inference.
- Track separate `last_seq` cursors per project for curation and injection evaluation. Advance only after persisting the results.
