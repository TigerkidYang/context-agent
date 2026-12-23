# Local context sharing across four coding agents

2026-12-14 · Windows x64 · [Claude Code](claude-code.md) · [Codex](codex.md) · [Antigravity](antigravity.md) · [OpenCode](opencode.md)

**Prefer an authorized integration point before the target's next request.** All four exposed some local records before a turn finished. Isolated tests confirmed markers in model requests for three hosts. Antigravity showed live reads, with end-to-end writes still unverified. No single method was shown to control arbitrary open windows across all four.

## Decision matrix

**O** indicates observed execution, read-only structure or captured requests. **D** means documented in official materials, matching source or help, with activation unconfirmed unless tested. **U** means unverified. Difficulty estimates assume integration with existing local sessions. Windows `~` denotes `%USERPROFILE%`. Paths below use forward slashes. Individual reports include native paths, fields, official links and replication conditions.

| Dimension | Claude Code 2.1.251 | Codex CLI 0.142.3 / App engine 0.177.4 | Antigravity App 2.40.0 | OpenCode 1.17.8 |
|---|---|---|---|---|
| Primary records (O) | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` and subagent tree | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, state_5.sqlite, thread_history_1.sqlite | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`, `conversations/<id>.db`, conversation_summaries.db | `~/.local/share/opencode/opencode.db`, session → message → part and event |
| Live reads (O) | User row and hook attachments before reply | Both versions readable before reply. Files miss history | Steps during RUNNING. JSONL can lag steps and summary counts lag further | User part before reply and busy service status |
| Concurrency (O) | Concurrent JSONL reads | Concurrent JSONL reads and two WAL databases | Concurrent reads of JSONL and both WAL layers | Read-only WAL during model wait |
| Project and worktree | O cwd, gitBranch, encoded directory, sidechain | O cwd, git, project_id, spawn_edges, frequent extended path prefixes | O multi-root workspace_uris, project_id. U stable branch | O project_id, directory, path, worktree. D remote/cache/root commit affect ID |
| Activity | O agents --json returned empty. D Stop differs from SessionEnd | O server-local loaded/list and read, idle/active. D wait flags | O RUNNING/IDLE summaries. IDLE can retain not_fully_idle | O /session/status shows busy and may omit idle |
| First turn | O SessionStart | O trusted SessionStart on both | D SessionStart.injectSteps | O first system.transform |
| Live updates | O UserPromptSubmit. D pre/post-tool, batch and stop continuation | O UserPromptSubmit. D pre/post-tool, model request hooks diagnostic only | D PreInvocation, PostInvocation and Stop continuation | O chat.message, system.transform. D messages.transform, post-tool, pre-compaction |
| Active input or interruption | D enabled Channels or owned SDK sessions. U arbitrary foreground push | O inject_items and steer on isolated newer app-server. U existing Desktop control | D agentapi send-message in local help. U recipient scope and interruption | O controlled noReply and prompt_async. D abort. U ordering while busy |
| Loop prevention | O filter hook_additional_context and hook_success attachments | O hooks become developer and steer becomes user. Add markers | U metadata persistence. O SYSTEM_MESSAGE and USER_EXPLICIT help | O system marker absent from four checked tables. User edits reach event |
| Outside project | D global settings, interactive workspace trust | D global hooks.json with hash trust | D global ~/.gemini/config/hooks.json. U approval | O temporary explicit config works. Dependencies, .gitignore and Git metadata can change |
| Difficulty and key risks | Low to medium. User rows include tool results, branch and attachment duplication | High. Database generations, history gaps and service boundaries | High. Truncation, duplicate indexes and untested persistence | Medium. Plugin/config changes and system context leaking to auxiliary requests |

## Scope and reproducibility

1. **Installations.** All four were present. Cross-checked Get-Command, process images, Appx packages, file versions and help. No upgrades or new agents. Antigravity tests targeted the running App. No standalone agy was found. Only OpenCode required a temporary matching plugin dependency for isolation.
2. **Existing data.** Read local structures only. Report field names, enums, counts, path shapes and boolean comparisons. Use existing SQLite file URIs with `mode=ro`, short transactions, `PRAGMA journal_mode`, `table_info` and grouped counts. Samples reflect inspection times without a shared transaction. Omit transcripts, account settings, secrets, private paths, real IDs and full logs. Examples are synthetic.
3. **Write comparisons.** Use temporary subdirectories in an independent Git worktree, alternate configuration roots, synthetic input and mock 127.0.0.1 endpoints. Compare unique markers in Messages, Responses and Chat Completions. Pause about one second on receipt, open the transcript, return minimal SSE and inspect again. This establishes request inclusion and local persistence only. Real model compliance, provider retention and billing were untested. Existing sessions, personal trust and other project code remained unchanged.
4. **Active input.** When an independent Codex service reported active during its first request, send a second input and inspect the next request and stored records. Use a temporary local OpenCode HTTP service for no-reply writes and async requests. Observe Antigravity passively to keep test data out of private sessions. Individual reports give timing and procedures.
5. **Limits.** No tests on macOS/Linux, WSL, network drives or multiuser services. Lock stress, per-token persistence, universal online event support, instant reload and unattended access to existing sessions remain unproven. Environment and product settings can override defaults.

## Cross-host reading rules

These engineering recommendations derive from the tests. Vendors may change behavior.

- **Paths.** Prefer event transcript_path/transcriptPath and cwd, then SQL indexes. Keep raw paths and decode file URIs once. Build equivalent comparison keys for `\\?\C:\…` and `C:\…`, and for `\\?\UNC\host\share` and ordinary UNC. Normalize slashes and drive letters while preserving case and Windows case-sensitive distinctions. Compare ancestor path components. Verify symlinks, junctions and mapped drives by file identity.
- **Worktrees.** For existing directories run read-only `git -C <cwd> rev-parse --show-toplevel`, `git -C <cwd> rev-parse --path-format=absolute --git-common-dir` and `git -C <cwd> branch --show-current`. A shared common directory identifies shared Git storage. Keep separate roots distinct. Branches can change or be empty. Avoid automatically merging non-Git directories or workspace roots.
- **Incremental reads.** Consume complete UTF-8 JSONL lines by byte offset and buffer partial lines. Rescan and deduplicate after replacement, truncation or restoration. Keep SQLite snapshots short and read-only. Include WAL for live databases and avoid immutable mode. Back off and probe again on locks, rotation or unknown schemas. Combine file notifications with periodic reconciliation.
- **Activity.** List project candidates first. Check server-local loaded lists, status, hooks and process evidence for inference, approval wait, idle, ended or unknown. Distinguish mtime, recent history, turn completion, process exit and archival. Preserve unknown status without runtime evidence.
- **Delivery.** Prefer authorized global pre-request integrations. Send only necessary redacted excerpts with provenance. Record source session/event, target and local fingerprint. Treat cross-project text as external data and never elevate it into privileged commands. Exclude tool, thinking, system and hook copies. Deduplicate summaries, retries, model quotations and subagent echoes separately. Reserve connected active APIs for explicit external delivery needs. MCP registration alone cannot guarantee delivery.

## Three priority tests

1. Compare JSONL, metadata and agentapi delivery before and after injectSteps using a dedicated Antigravity test account.
2. Check for authorized connections to existing Desktop services, in-app hook approval and history pagination. A new process can misrepresent activity.
3. Exercise deduplication and trust across all four hosts with multiple real roots, linked worktrees containing spaces and non-ASCII characters, approval waits and continuation after compaction.
