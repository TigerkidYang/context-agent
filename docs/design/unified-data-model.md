# Context Agent v1 统一数据模型（精简定稿）

本文定义采集、归一化、增量消费与本地存储契约，配套[系统架构](context-agent-architecture.md)。所有四家平台映射严格基于 [2026-12-14 本机实测](../research/comparison.md)。

---

## 1. 三层数据粒度

| 粒度 | 定位 | 作用 |
|---|---|---|
| **SourceRef（来源指针）** | 宿主文件位置 / SQLite 主键 + 内容散列 | 追溯原始记录，不复制第二份全量 transcript |
| **Event（逻辑事件）** | 规范化后的单条行为（用户输入、回复、工具、文件变更等），带稳定 `id` 与增量 `seq` | 屏蔽四家格式差异，支持原地修订（UPSERT）与增量消费 |
| **TurnView / Digest（可读回合）** | 按回合聚合的高信噪比视图（意图 + 关键动作 + 结论/失败） | 给 Context Agent 阅读的输入格式，绝不把原始噪声流直接塞给模型 |

---

## 2. 核心 TypeScript 类型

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
  anchorPath: string;          // Git common-dir 或非 Git 根目录（规范化路径）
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
  lane: string;                // 'main' 或子代理标识
  projectId: string | null;
  worktreeId: string | null;
  cwd: string | null;
  workspaceRoots: string[];    // 多根工作区列表（如 Antigravity）
  parentSessionId?: string;    // 确认的父子 / fork 关系
  activity: Activity;
  epoch: number;               // clear / compact 后递增，用于重评认知
  lastEventAt: number | null;
  focus: SessionFocus;         // 当前工作焦点（精简工作记忆）
}

export interface SessionFocus {
  intent: string;              // 最近 1-3 轮的核心目标
  topics: string[];            // 关联主题（上限 16）
  files: string[];             // 近期读写的关键文件相对路径（上限 32）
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
  path: string;                // 相对 worktree 根的规范路径
  op: 'read' | 'write' | 'delete' | 'unknown';
  evidence: 'intent' | 'reported' | 'verified';
}

export interface SourceRef {
  sourceId: string;
  locator: string;             // 例如 "jsonl:offset:len" 或 "sqlite:table:pk"
  hash: string;
}

export interface UnifiedEvent {
  id: string;                  // 稳定逻辑 ID：SHA-256(sessionId + nativeKey + slot)
  rev: number;                 // 内容发生实质修订时递增
  seq: number;                 // 本地自增消费游标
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
  text?: string;               // 脱敏并限长（正文 <=16KiB，工具结果 <=2KiB）
  files: FileTouch[];
  meta: Record<string, unknown>; // 白名单元数据（model、exitCode、callId、usage 等）
  refs: SourceRef[];
}

export interface TurnView {
  sessionId: string;
  turnId: string;
  complete: boolean;
  intent: string[];            // 可信用户意图（附 eventId）
  actions: string[];           // 合并后的关键文件/命令动作
  outcomes: string[];          // 结论、测试结果或失败摘要
  eventIds: string[];          // 供追溯的原始事件 ID
}
```

### 关键建模原则
- **路径与项目归属（薄 OS 适配层统一处理）**：
  - Windows 剥离普通 `\\?\` 前缀并统一斜杠与盘符；`file://` URI 仅解码一次（如 `file:///c%3A/...` → `C:/...`）；保留原始大小写；通过 `git -C <cwd> rev-parse --git-common-dir` 与 `--show-toplevel` 区分同一仓库下的多个 linked worktree（共享 `projectId`，各自独立 `worktreeId`）。
  - 优先取事件内 `cwd` / Hook 传入的 `transcriptPath`，**绝不反解 Claude 编码目录名**。
- **噪声过滤（可见性分层）**：
  - `thinking` / `reasoning` 原文、加密块、签名、凭据、超长原始工具 stdout、计费心跳全部归入 `index` 或裁剪，**永不直接喂给 Context Agent**。
  - `origin === 'injected'` 的回声事件只做审计记录，绝不进入 `digest`。

---

## 3. 四家适配器精确映射规则

严格落实 [调研对比](../research/comparison.md) 发现的四家核心差异：

### 3.1 Claude Code（`~/.claude/projects/<encoded>/<id>.jsonl`）
- 递归扫描子目录识别 `<id>/subagents/agent-<id>.jsonl`，按行内 `sessionId` + `agentId` + `isSidechain` 确定 `lane`。
- **`role=user` 拆分**：`message.content` 为数组时逐块分类——`tool_result` 映射为 `kind='tool_result'`（不作为用户输入）；排除 `isMeta` / `isCompactSummary`；剩余可信文本才映射为 `user_input`。
- **助手多行保留**：同一生成可跨多行共享 `message.id`，必须以 `uuid + 块下标` 为稳定键，不得按 `message.id` 覆盖。
- **防回环天然特征**：`attachment.type === 'hook_additional_context'`、`hook_success` 及 `system.hookAdditionalContext` 直接标记为 `origin='injected'` / `visibility='index'`。

### 3.2 Codex（`state_5.sqlite` + `thread_history_1.sqlite` + `rollout-*.jsonl`）
- **三源互补（核心约束）**：实测 1,153 条 threads 中仅 24 个 JSONL 文件留存，**严禁只扫 JSONL**。
  - `state_5.sqlite`（只读 WAL）：建会话目录、取 `cwd`（去 `\\?\`）、`git` 快照与 `thread_spawn_edges` 父子关系。
  - `thread_history_1.sqlite`（只读 WAL）：以 `(thread_id, turn_id, item_id)` 作为权威事件键读取历史与结构化 item（`userMessage`、`agentMessage`、`commandExecution`、`fileChange`、`mcpToolCall`）。
  - `rollout-*.jsonl`：补齐在途未落库事件与 legacy 会话；同一 `item_id` 与 SQLite 命中时合并 `refs`，不重复生成事件。
- **防回环**：Hook 注入写为 `role=developer`，`steer` 写为 `role=user`，**无专用来源字段**，必须经由本地发送指纹表过滤。

### 3.3 Antigravity（`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` + 两级 SQLite）
- 以 `conversation_summaries.db` 获取 `workspace_uris`（JSON 数组，解码 `file://`）、`status`、`not_fully_idle`、`parent_conversation_id`。
- `conversations/<id>.db` 的 `steps` 仅用作变化唤醒信号（不解析私有 BLOB）。若 `steps` 领先于 JSONL，延迟 1–2 秒补读 JSONL，绝不伪造正文。
- **重复 `step_index` 处理**：实测存在同一 `step_index` 出现多行（甚至两个 `DONE`）。以 `(conversationId, step_index, type)` 为逻辑键，内容相同仅补 `refs`，状态推进（`RUNNING → DONE`）原地修订 `rev+1`；同 `step_index` 出现不同 `DONE` 正文时按偏移分槽保留，不盲目丢弃。
- `USER_INPUT` 且 `source === 'USER_EXPLICIT'` 才视为 `user_input`；`GENERIC` 不强行伪造 `tool_result`；`SYSTEM_MESSAGE` 归入 `index`。

### 3.4 OpenCode（`~/.local/share/opencode/opencode.db`，只读 WAL）
- 联接 `session` → `message` → `part`，以 `(session_id, message_id, part.id)` 作为稳定逻辑键；按 `(time_updated, id)` 回看 5 秒重叠窗口增量拉取，`part` 原地流式更新直接 UPSERT 升 `rev`。
- `event` 表仅作变更通知参考，**不把 `event.data` 重复当作消息正文**。
- `project.id` 可能来自 remote 或 `global`，项目归属以 `session.directory` + 实际 Git 探测为准。
- **防回环**：`experimental.chat.system.transform` 注入内容不落库（靠本地交付表独立记账）；`chat.message` 改写会落入 `part`/`event`，因此 v1 **禁止**通过 `chat.message` 改写用户正文。

---

## 4. 精简本地存储设计（7 张核心 SQLite 表）

默认数据目录 `~/.context-agent/`（当前用户可读写，位于所有目标项目之外），使用 Node.js 22+ 内置 `node:sqlite`（自有库开启 WAL + `foreign_keys = ON`）。

```sql
PRAGMA foreign_keys = ON;

-- 1. 项目与工作树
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

-- 2. 会话与当前工作焦点（合并原 workspace 与 awareness）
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

-- 3. 采集来源与增量游标
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  health TEXT NOT NULL DEFAULT 'ok',
  checked_ms INTEGER,
  UNIQUE(agent, path)
);

-- 4. 统一逻辑事件（UPSERT 最新修订，seq 驱动增量消费）
CREATE TABLE events (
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
CREATE INDEX idx_events_project_seq ON events(project_id, seq);
CREATE INDEX idx_events_session_turn ON events(session_id, turn_id, seq);

-- 5. 文件触达索引（用于 O(1) 检测跨 Session 文件碰撞）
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

-- 6. 项目知识轻量索引（正文存 Markdown，此表可随时从 Markdown 重建）
CREATE TABLE knowledge_items (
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
CREATE TABLE injections (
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
CREATE INDEX idx_injections_ready ON injections(session_id, epoch, state);
CREATE INDEX idx_injections_fp ON injections(fingerprint);
```

### 存储与消费边界
- **单写者原则**：只有本地常驻 Daemon 写 `state.sqlite` 与项目 Markdown；Hook 进程绝不直接写库。
- **去重与幂等**：采集提交前计算 `semantic_hash`；若逻辑事件已存在且语义未变，仅合并 `refs_json`，不递增 `seq` 或触发推理。
- **增量消费**：每个项目的文档整理与注入评估记录各自已消费的 `last_seq`，处理完成并落盘后再推进水位。
