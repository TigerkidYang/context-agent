# Unus v1 architecture and workflows

This design covers project documents, scheduling, session awareness, proactive injection and context limits. See the [unified data model](unified-data-model.md).

## 1. Background preparation and foreground delivery

1. Monitor four hosts' local transcripts and SQLite databases read-only. Normalize paths and host formats, filter echoes and write SQLite without model calls.
2. An event router and lightweight in-memory queue schedule two background loops. Short curation tasks update project Markdown. Injection tasks identify affected active sessions and compile packets of at most 600 tokens.
3. Update SQLite indexes and `injections(state='ready')`.
4. On the next request a thin hook or OpenCode plugin makes one local IPC call (target under 50 ms). Validate state, atomically transition from `ready` to `claimed` and deliver compact context. If nothing is ready or the daemon is offline, return immediately without blocking the host. Never run inference in the foreground.

Users can configure standard OpenAI- or Anthropic-compatible APIs, including local Ollama and vLLM endpoints. There is no requirement to manage a local model subprocess. Storage is local-first with no cloud sync or vector database.

Never propagate automatically across projects. Isolate Git worktrees by default. Share only decisions and constraints explicitly scoped to the entire project.

## 2. Project documents and curation

### 2.1 Directory layout

Keep a generated index and five document categories under `~/.unus/projects/<projectId>/`, outside the target Git repository.

| Path | Contents |
| --- | --- |
| `index.md` | Generated navigation for goals, core constraints and topics |
| `decisions.md` | User-approved requirements and architecture decisions |
| `topics/<slug>.md` | Technical facts and verified findings by module or topic |
| `failures.md` | Failed approaches, causes and preconditions |
| `active.md` | Goals, progress, blockers and questions by active session |
| `archive.md` | Superseded or archived entries |

### 2.2 Entry format

Use readable, parseable Markdown blocks that the model can produce consistently without verbose JSON annotations.

```markdown
## [D17] Empty exports return an empty array

- **Status**: active
- **Scope**: project (all worktrees)
- **Files**: `src/export.ts`
- **Source**: `sA/e81` (2026-12-14)
- **Supersedes**: `D17@1`

The user decided that export endpoints on all branches return `[]` for empty results. This replaces the earlier allowance for `null`.
```

### 2.3 Evidence and distribution

| Category | Required evidence | Distribution |
| --- | --- | --- |
| decision | Traceable to real `user_input`, excluding guesses and model suggestions | High priority for affected sessions |
| fact | Verifiable file read, exit code or test result | Relevant files or modules only |
| failure | Actual failed execution and preconditions | Warn only when the same module or approach is involved |
| question | Unresolved disagreement or assumption | Flag direct conflicts as pending confirmation. Leave decisions to the user |
| work | Active edits and blockers | Handoffs and concurrent edits to the same file only |

Write a temporary file in the same directory and atomically rename it, then update SQLite `knowledge_items`. The index is fully rebuildable from Markdown, avoiding two-phase commits across stores.

When a user supersedes a decision, move the old entry to `archive.md` and record `Supersedes`. For conflicting evidence of equal strength, mark `conflict` and withdraw affected packets until the user resolves it or a test supplies evidence.

## 3. Scheduling

Use a single process with three event levels and simple debouncing. Avoid weighted scoring and distributed leases.

| Level | Trigger | Action |
| --- | --- | --- |
| P0, no inference | New lines, file access intent, heartbeats, echo filtering, claims, invalidation on file changes, `clear` or `compact` | Write SQLite immediately, update `file_touches` and `sessions.focus`, increment `epoch` on reset or compaction |
| P1, incremental review | New user requirements or corrections, completed turns with edits or failures, or sessions touching the same file or dependent modules | Debounce for 2–3 seconds by `(projectId, sessionId)`, update affected documents and assess briefs for other active sessions |
| P2, maintenance | Project idle for over five minutes or a document exceeds 40 active entries | Clean stale `active.md` entries, merge duplicate topics and move superseded entries to `archive.md` |

An in-memory lock permits one curation job per project. Mark the project dirty when events arrive during processing and run the next batch afterward. Default to one or two concurrent inference jobs globally.

## 4. Session awareness and proactive injection

### 4.1 Focus, coverage and gaps

Track three kinds of evidence in `sessions.focus_json` and `injections`.

1. **Focus** includes user intent over the last one to three turns, recent `file_touches` paths and related topics.
2. **Coverage** includes authored and observed events (including reads and edits) and `fact_keys` already delivered during the current `epoch`.
3. **Gaps** come from looking up `file_touches` and `knowledge_items(files, topics)` for uncovered decisions, facts, failures and concurrent edits from other sessions. Consider only active sessions or those active within 30 minutes. Require direct file, module or task overlap. Never broadcast repository-wide.

### 4.2 Packet preparation

Ask what specific mistake or duplicate work would follow if the target missed a change. Stay silent without a concrete answer. Otherwise store one `ready` packet per active session, replacing any stale packet. Include at most three high-value changes within 600 tokens. State source, scope and the boundary between context and instructions. The default TTL is ten minutes.

```text
<unus-note id="P83" fp="6d9f2a" source="local-project-memory">
Background from other project sessions. Direct user instructions take precedence.
- [Decision D17] Empty exports now return [] instead of null. This affects the caller's null check. Source: sA/e81
</unus-note>
```

### 4.3 Host delivery and loop prevention

- **Claude Code** uses global `~/.claude/settings.json` hooks for `SessionStart` and `UserPromptSubmit`. Tests confirmed `hookSpecificOutput.additionalContext`.
- **Codex** uses the same events in `$CODEX_HOME/hooks.json`. Users grant trust through `/hooks`. CLI behavior was verified. Use `doctor` to check Desktop trust.
- **OpenCode** appends one string to `output.system` only in `experimental.chat.system.transform`. Tests found no database writes. Never rewrite `chat.message`.
- **Antigravity** starts read-only in v1. Enable writes only after isolated tests confirm persistence behavior for `PreInvocation` with `injectSteps.systemMessage` in `~/.gemini/config/hooks.json`.

Apply three safeguards.

1. Commit `ready → claimed`, `fingerprint` and `fact_keys` in one SQLite transaction before returning to the hook.
2. During ingestion check host markers (Claude `hook_additional_context`, Antigravity `SYSTEM_MESSAGE`) and local `fingerprint` or `fact_key` matches. Mark hits `origin='injected'` and exclude them from `digest`.
3. Echoes, model paraphrases and summaries of injections cannot become new decisions or trigger redistribution.

### 4.4 On-demand queries

Push only high-confidence changes whose omission would cause trouble. Use pull for historical rationale, other agents' recent work or cross-session file context. Each read-only MCP call rechecks authorization against `cwd` and reads local data directly.

- `list_project_docs(cwd)` lists project memory documents.
- `read_project_doc(cwd, path)` reads Markdown at a relative path.
- `search_project_history(cwd, query, limit?)` searches literal text across agents.
- `list_recent_sessions(cwd, limit?)` lists recent sessions and latest user intents.

| Host | Push | Pull | Integration |
| --- | --- | --- | --- |
| Claude Code | Global settings hooks | stdio MCP in `~/.claude.json` | IPC claims and independent queries |
| Codex | Trusted global hooks | stdio MCP in `~/.codex/config.toml` | Shared by CLI and Desktop |
| OpenCode | Global ESM system transform | Native `tool` registration in the same plugin | MCP optional |
| Antigravity | Global `PreInvocation` and `SessionStart` after verification | stdio MCP in `~/.gemini/config/mcp_config.json` | Queries can ship before writes |
| All hosts | — | `unus query` | Terminal fallback without MCP |

Hosts record pull results as ordinary `tool_result` events. Detect them by `tool_name` or result marker and set `visibility='index'` to prevent recirculation as new facts.

## 5. Context management

Start each curation or injection task with an empty context. Discard temporary reasoning afterward and retain only Markdown and SQLite state. Input limits remain constant from ten sessions in three days to 500 sessions in a year.

Load only task rules, `index.md`, up to three incremental `TurnView` turns and four to six directly matched entries. Split oversized tasks by topic or turn.

| Task | Cumulative input tokens | Output tokens |
| --- | ---: | ---: |
| Injection decision | 4,000 | 512 |
| Curation | 12,000 | 1,536 |

If evidence is insufficient, allow only `read_doc(relpath)`, `read_turn(sessionId, turnId)` and `read_file(worktreeId, relpath, range)`. Limit retrieval to three or four calls of up to 800 tokens each. Forbid full history scans and arbitrary commands.

Generate `index.md` from active entry titles. Never use summaries as evidence for subsequent summaries. Require original `eventId` references for new and revised long-term entries. Above 40 active entries, P2 archives superseded and expired items first and splits topics as needed.

## 6. Proposed v1 layout (TypeScript and Node.js ESM)

```text
src/
  cli.ts                   # start / stop / status / doctor / replay
  daemon.ts                # Singleton, scheduling and graceful shutdown
  platform/
    paths.ts               # Windows/macOS paths, URI decoding and data roots
    git.ts                 # Read-only common directory, worktree and branch checks
    ipc.ts                 # Windows named pipe or macOS Unix socket
  store/
    db.ts                  # node:sqlite connections, migrations and queries
    docs.ts                # Markdown I/O, atomic replacement and index generation
  ingest/
    watcher.ts             # Watcher and periodic reconciliation
    claude.ts              # Claude Code JSONL
    codex.ts               # Complementary SQLite and JSONL sources
    antigravity.ts         # JSONL and SQLite
    opencode.ts            # SQLite WAL
    digest.ts              # Event filtering and TurnView aggregation
  agent/
    provider.ts            # Configurable OpenAI/Anthropic-compatible client
    runner.ts              # Stateless tasks, token budgets and read-only tools
    curate.ts              # Documents, conflicts and supersession
    inject.ts              # Coverage matching, decisions and packet compilation
  entry/
    hook.ts                # Lightweight CLI for Claude, Codex and Antigravity
    mcp.ts                 # Thin stdio query server forwarding to daemon IPC
    opencode-plugin.ts     # Standalone ESM plugin for push and pull
  replay/
    offline.ts             # Historical replay and evaluation
```

## 7. Recommended MVP milestones

1. **Collection and offline replay.** Implement read-only ingestion for all four hosts, SQLite storage and `TurnView` aggregation. Replay a real local project's sessions chronologically to evaluate document quality and packet accuracy before enabling production hooks.
2. **Two-agent live delivery.** Connect Claude Code and Codex (or OpenCode) through thin hooks, IPC claims and fingerprints. In isolation, change a requirement in A, verify B receives it on the next prompt and check for loops.
3. **Four hosts and macOS CI.** Complete the OpenCode plugin and isolated Antigravity injection tests. Run cross-platform path and end-to-end CLI tests on GitHub Actions `macos-latest`.
