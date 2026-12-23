# Codex CLI and Windows Desktop

2026-12-14 · See the [comparison](comparison.md) for evidence standards. **History coverage is the main compatibility issue.** Scanning sessions alone misses many database threads. Active injection worked in an independent app-server. Testing left the user's private Desktop instance untouched.

## 1. Two runtimes

**Observed.** `Get-Command codex` resolved to `%APPDATA%\npm\codex.ps1`. `codex.cmd --version` reported 0.142.3 for `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`. The running Store package `OpenAI.Codex` 26.1209.5187.0 bundled 0.177.4 at `%ProgramFiles%\WindowsApps\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`. Avoid hardcoded versions and distinguish PrimaryRuntime.

Both reported hooks stable true in `features list`. Ran `app-server generate-json-schema --out <temp-dir>` on each to check ClientRequest and v2 types. Offline help, schema generation and history reads required no login. Both completed exec with isolated CODEX_HOME and a custom localhost Responses provider. Live OpenAI access needs login or API credentials. Account and enterprise policies remain unverified. See the [CLI reference](https://developers.openai.com/codex/cli/reference/).

## 2. Transcripts and databases

**Observed.** The default root `%USERPROFILE%\.codex` contained `sessions\YYYY\MM\DD\rollout-*.jsonl`. The index also referenced archived_sessions paths. Neither `history.jsonl` nor `session_index.jsonl` covers all conversations. **Documented.** [Hook paths](https://developers.openai.com/codex/hooks/) support `CODEX_HOME`. macOS/Linux default to `~/.codex` with `sessions/YYYY/MM/DD/rollout-*.jsonl`. Internal database names are local observations and may vary.

**Snapshot.** `state_5.sqlite` had 1,153 threads (1,152 paginated and one legacy). Only 24 rollout_path files existed. None of 403 archived records matched files. `thread_history_1.sqlite` had 7,105 turn rows and 155,486 item rows. Missing files establish neither deletion nor cloud status or database completeness. Both databases reported wal via `PRAGMA journal_mode`.

| Read-only table | Key columns in the local schema |
|---|---|
| state → threads | `id,rollout_path,history_mode,source,thread_source,originator,cli_version,model_provider,model,reasoning_effort,cwd,project_id,git_sha,git_branch,git_origin_url`, `created_at,updated_at,recency_at` and corresponding `_ms` fields, `archived,archived_at,has_user_event,tokens_used`, `agent_nickname,agent_role,agent_path,attached_thread_parent_id` and sensitive title, preview, first message, account and permission columns |
| state → thread_spawn_edges | `parent_thread_id,child_thread_id,status`. Also see projects and project_roots |
| history → thread_turns | `thread_id,turn_id,root_turn_id,client_turn_id,rollout_ordinal,rollout_byte_offset,rollout_end_ordinal,rollout_end_byte_offset,status,error_json,started_at,completed_at,duration_ms,first_user_item_id,final_agent_item_id` |
| history → thread_items | `thread_id,turn_id,item_id,rollout_ordinal,updated_at_ordinal,item_type,item_json,created_at_ms,started_at_ms,completed_at_ms` |
| history → thread_history_projection_state | `thread_id,next_rollout_byte_offset,next_rollout_ordinal`. Projection progress can lag files |

Observed `item_json` variants share `type,id` and include `userMessage{clientId,content}`, `agentMessage{text,phase,memoryCitation}`, `reasoning{summary,content}`, `commandExecution{command,cwd,processId,source,status,commandActions,aggregatedOutput,exitCode,durationMs}`, `fileChange{changes,status}`, `mcpToolCall{server,tool,arguments,status,result,error,durationMs}`, `dynamicToolCall{namespace,tool,arguments,contentItems,success}`, `collabAgentToolCall{senderThreadId,receiverThreadIds,tool,agentsStates,status}`, `subAgentActivity{kind,agentThreadId,agentPath}`, contextCompaction, plan, webSearch, imageView, imageGeneration, sleep . Field presence does not guarantee plaintext.

**Observed JSONL.** Synthetic examples use timestamp/type/payload envelopes.

```json
{"timestamp":"<ISO>","type":"session_meta","payload":{"id":"s","session_id":"s","cwd":"C:\\Work\\Demo","git":{"branch":"demo","commit_hash":"<sha>"},"cli_version":"0.177.4","history_mode":"paginated"}}
{"timestamp":"<ISO>","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<input>"}]}}
{"timestamp":"<ISO>","type":"event_msg","payload":{"type":"item_completed","thread_id":"s","turn_id":"t","item":{"type":"userMessage","id":"i","content":[]}}}
```

- session_meta also contained timestamp, originator, source, thread_source, model_provider, runtime_workspace_roots, base_instructions and context_window. turn_context contained turn_id, root_turn_id, cwd, workspace_roots, model, effort, sandbox_policy, approval_policy, current_date and timezone.
- response_item.message includes role, content, phase, status and id. Leave reasoning summary and encrypted_content opaque. function_call uses name, namespace, arguments and call_id. custom_tool_call uses input. Join matching `_output` records by call_id. Tool invocation alone does not prove a successful write.
- event_msg included task_started/task_complete, token_count and item_completed. Older simulations emitted user_message/agent_message where newer ones emitted item_completed. Other records included token_usage_record, world_state and compacted (message, replacement_history, window_id, resume_metadata, retained_context). Handle both representations and suppress duplicates.

**Timing.** Both versions exposed user rows before the mock response and assistant and task_complete records by completion. Concurrent Windows reads succeeded. Per-delta timing, maximum database lag and extreme contention remain untested. Prefer a matching-version API. Combine file tailing with database reads and deduplicate by thread/turn/item and update sequence. SQL projections are private implementation details.

## 3. Attribution and active sessions

**Observed.** Of threads.cwd values, 1,141 had `\\?\` prefixes and 12 used ordinary drive paths with backslashes. Both isolated linked-worktree tests recorded ordinary `C:\…` paths and correct git.branch. Store raw cwd, worktree root and common Git directory separately. Branch is a snapshot. Prefer spawn_edges for parentage and capture the new ID returned by fork. Matching cwd alone proves no relationship.

**Schema and observations.** `thread/list` filters include cwd, archived, sourceKinds, modelProviders and cursor. Cross-check paginated `thread/loaded/list` and `thread/read`, then filter normalized paths. `ThreadStatus` includes notLoaded, idle, active and systemError. activeFlags include waitingOnApproval and waitingOnUserInput. The isolated server went idle → active → idle, sometimes still reporting idle immediately after start. Loaded status is server-local. History contained completed, failed, interrupted and sometimes multiple inProgress turns. Neither history nor archived status establishes process liveness. Prefer paginated `thread/turns/list` on 0.177.4. The 0.142.3 schema lacked it. Use `thread/read` with includeTurns there.

## 4. Hooks and active delivery

**Documented.** [Configuration and trust](https://developers.openai.com/codex/hooks/) cover user `$CODEX_HOME/hooks.json`, trusted project `.codex/hooks.json` from root to cwd, layered config.toml `[hooks]`, plugin `hooks/hooks.json`, system `%ProgramData%\OpenAI\Codex\hooks.json` or `/etc/codex/hooks.json`, and admin policy. Linked worktrees may use corresponding main-checkout directories. Multiple sources can duplicate execution. User configuration avoids project files. See [AGENTS.md](https://developers.openai.com/codex/guides/agents-md/) for static rules.

| Local HookEventName and documented events | Documented semantics |
|---|---|
| Both versions — SessionStart, UserPromptSubmit, SubagentStart | Startup/resume, submission and subagent startup accept additionalContext |
| Both — PreToolUse, PostToolUse | Both accept additionalContext. Pre can change arguments or decisions. Post cannot undo execution |
| Both — PermissionRequest, PreCompact, PostCompact, Stop, SubagentStop | Permission, compaction and stop controls. Stop can generate a follow-up user prompt with `{"decision":"block","reason":"<continuation>"}`. Check stop_hook_active |
| Newer only — PreModelRequest, PostModelRequest, SessionEnd, Interrupt | Model request hooks are diagnostic only. End and interrupt support cleanup |

**Documentation and tests.** `hooks.<event>[] → {matcher?,hooks:[{type:"command",command,timeout}]}`. Documentation also lists mcp_tool without general prompt/agent handlers. Exchange a single JSON object on stdin and JSON on stdout. Both versions found relative scripts in the test cwd. Windows supports commandWindows. The actual shell was untraced. Most timeouts default to 600 seconds. SessionEnd/Interrupt default to one and cap at three. Synchronous exit 0 parses results. Startup and submission accept plain text, post-tool ignores it. Exit 2 with stderr blocks submission or tool execution or requests Stop continuation. Treat other failures as undelivered. Nonzero codes were not tested per event. The default additionalContextLimit is about 2,500 tokens. Longer content may become a file with only a preview delivered.

```json
{"session_id":"s","turn_id":"t","transcript_path":"<file>","cwd":"<directory>","hook_event_name":"UserPromptSubmit","model":"<model>","permission_mode":"default","prompt":"<input>"}
```
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<sync-marker>"}}
```

Startup omitted turn_id and prompt and added source. Documentation allows null transcript_path. Subagent session_id can identify the parent, so check agent_id and agent_type. Unmanaged hooks require `/hooks` trust for the current definition hash and reapproval after changes. **Observed.** Neither fresh configuration ran by default. Both versions sent markers to `/v1/responses` only after a process-scoped `--dangerously-bypass-hook-trust` for two reviewed, self-authored isolated test hooks. User trust records stayed unchanged. Keep normal reviews enabled. Desktop review UI and hot reload remain untested.

**Active injection test.** An isolated 0.177.4 stdio JSON-RPC client declared experimentalApi during initialize, then used these methods after thread/start. IDs are synthetic.

```json
{"id":1,"method":"thread/inject_items","params":{"threadId":"s","items":[{"type":"message","role":"developer","content":[{"type":"input_text","text":"<sync-marker>"}]}]}}
{"id":2,"method":"turn/steer","params":{"threadId":"s","expectedTurnId":"t","input":[{"type":"text","text":"<additional-input>"}]}}
```

While idle, the first call succeeded and the first request after turn/start included the marker. After dispatch, with thread/read active, a second injection with a different marker and steer both succeeded. The second request contained both. Injection alone was never shown to wake or interrupt generation. `turn/interrupt` stops it separately. Both schemas included inject_items and steer, but runtime testing covered only the newer version. **This does not establish access to another process's Desktop sessions.**

## 5. Loop prevention

**Observed.** Both hooks and developer inject_items persisted verbatim as `response_item.message → role=developer → content:[{type:"input_text",text:…}]` with no dedicated hook source. Steer produced ordinary user messages plus item_completed. Filtering by user alone permits loops. Store source IDs, target threads and content fingerprints. Filter local markers, control messages and duplicates without assuming all developer text is ours.

## 6. Other interfaces

**Documented.** Configure [MCP](https://developers.openai.com/codex/mcp/) through `[mcp_servers.<name>]` in `~/.codex/config.toml` or trusted project `.codex/config.toml`, or use codex mcp. [App Server](https://developers.openai.com/codex/app-server/) and its [source](https://github.com/openai/codex/tree/main/codex-rs/app-server) cover JSON-RPC, notifications, thread reads/resume/fork and turn control. CLI supports exec, resume and fork. Arbitrary JSONL import, shared cross-process IPC and full remote caching remain unverified.

## 7. Risks

Older CLIs may be incompatible with newer databases. Avoid migration tests against real newer data. Detect capabilities by executable path and generated schema. Require connection ownership for active writes. Distinguish WindowsApps updates, sandbox approval, hook trust and account isolation. Never write SQLite, fabricate rollouts or obtain credentials from private IPC.
