# Google Antigravity local sessions and injection

2026-12-14 · Windows App 2.40.0 · [Test scope](comparison.md). Distinguish the App, standalone IDE, agy CLI and SDK. **Live step updates were observed locally. Injection details come from documentation. Testing installed no hooks and sent no messages to user sessions.**

## 1. Environment

**Observed.** The running `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe` reported FileVersion 2.40.0 and ProductVersion 2.40.0.0. The adjacent version file read 44.9.1 and was excluded as an App version source. The installation included `resources\bin\language_server.exe`. Neither agy nor antigravity resolved on PATH. No separate CLI was installed. `%USERPROFILE%\.gemini\antigravity\bin\agentapi.bat --help` worked.

**Documented.** [Getting started](https://antigravity.google/docs/get-started/) describes interactive App login. Local file reads and help required no login. Account, quota and online model availability were unchecked.

## 2. Three layers of local records

**Observed.** Under `A=%USERPROFILE%\.gemini\antigravity`, the initial structural survey counted 11 transcripts, 11 conversation databases and 11 summaries. **Documented.** [Common hook fields](https://antigravity.google/docs/hooks/) give macOS/Linux defaults of `~/.gemini/antigravity` for the App, `~/.gemini/antigravity-cli` for CLI and `~/.gemini/antigravity-ide` for the standalone IDE. Prefer event transcriptPath. Only the local App confirmed this SQLite layout.

### Readable steps

Filter by the full relative path `A\brain\<conversationId>\.system_generated\logs\transcript.jsonl` because brain contains many unrelated JSONL files. Each row represents a step. Derive the ID from the ancestor directory. Examples use observed structures and synthetic values.

```json
{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"<time>","content":"<input>"}
{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"<time>","model":"<model>","input_tokens":1,"cache_read_tokens":0,"output_tokens":1,"content":"<reply>","thinking":"<omitted>","tool_calls":[{"name":"<tool>","args":{}}]}
{"step_index":2,"source":"MODEL","type":"GENERIC","status":"RUNNING","created_at":"<time>","content":"<step>"}
```

| Initial type and count | Fields and limitations |
|---|---|
| USER_INPUT 63 | content and optional media. USER_EXPLICIT observed |
| PLANNER_RESPONSE 430 | As above, with optional truncated_fields array. Never forward optional thinking |
| GENERIC 665 | content, error, media, truncated_fields. No stable independent tool result ID for complete pairing |
| SYSTEM_MESSAGE 87 | content, media, truncated_fields. SYSTEM source cannot identify the originating hook |
| CHECKPOINT 2, ERROR_MESSAGE 1 | Checkpoints showed content, usage and truncation data. Errors had error. Full compaction recovery remains unverified |

Tool names and args in tool_calls suggest file operations. No standardized fileChange type appeared. Calls alone cannot prove success. Avoid treating every GENERIC as a tool result. Some sessions lack explicit user rows.

### Two SQLite levels

**Observed.** Opened with mode=ro. Both the summary database and sampled conversation databases used journal_mode wal with live -wal and -shm files.

- `A\conversations\<conversationId>.db` contains `trajectory_meta(trajectory_id,cascade_id,trajectory_type,source)` and `steps(idx,step_type,status,has_subtrajectory,metadata,error_details,permissions,task_details,render_info,step_payload,step_format)`. step_type and status are integers. Sample metadata and step_payload values were BLOBs. Also present were `gen_metadata(idx,data,size)`, executor_metadata, parent_references, trajectory_metadata_blob and battle_mode_infos. Encoding remains unknown. No decryption was attempted. Prefer JSONL.
- `A\conversation_summaries.db` contains `conversation_summaries(conversation_id,title,preview,step_count,last_modified_time,workspace_uris,status,source,project_id,agent_name,parent_conversation_id,nesting_depth,battle_id,winning_conversation_id,not_fully_idle,killed,last_user_input_time,last_user_input_step_index,app_data_dir,raw_summary,group_id)`. `conversation_parents(conversation_id,parent_id)` was empty. FTS contains user and assistant text, chunks and offsets. Avoid using it as the primary source.

### Timing and locking

**Observed.** Read-only monitoring left user sessions undisturbed. One long conversation grew from 895 rows and 891 steps to 930 rows and 926 steps. The later snapshot had 926 distinct step_index values and four extra rows. Both rows of each duplicate pair were DONE. Historical RUNNING rows also persisted and cannot establish activity.

Polled the three latest conversations 120 times at roughly one-second intervals. The table shows one conversation. Files were read sequentially without cross-database transactions.

| Sample | Summary status (CASCADE_RUN_STATUS_ omitted) | Summary step_count | steps rows | JSONL rows | Last type |
|---|---|---:|---:|---:|---|
| 0 | IDLE | 926 | 926 | 930 | PLANNER_RESPONSE |
| 54 | RUNNING | 926 | 927 | 931 | SYSTEM_MESSAGE |
| 58 | RUNNING | 926 | 928 | 931 | SYSTEM_MESSAGE |
| 59 | RUNNING | 926 | 929 | 933 | GENERIC |
| 63 | RUNNING | 926 | 930 | 933 | GENERIC |
| 64 | IDLE | 930 | 930 | 934 | PLANNER_RESPONSE |

Steps appeared mid-turn. JSONL sometimes lagged steps and summary counts caught up only at idle. No read-lock errors occurred. This sample cannot bound latency. **Recommendation.** Tail by file offset, compare status and content by conversationId and step_index and preserve revisions. Row numbers and step numbers differ.

## 3. Projects, relationships and activity

**Observed.** workspace_uris is a JSON array of strings such as `file:///c%3A/…` with case-insensitive percent encoding. Parse URIs, decode once, retain UNC hosts and match each root. Summaries include project_id without stable branch/commit columns. Working directories can differ from workspace roots. Resolve actual Git roots across worktrees. `\\?\` inputs remain untested. parent_conversation_id, nesting_depth and parent_references suggest relationships. Forking was untested.

**Recommendation.** Match all workspace_uris and cross-check live status, killed, not_fully_idle, latest timestamps and hooks. IDLE coexisted with not_fully_idle=1, possibly indicating background work. Closure, exact UI presence, approval states and full killed semantics remain uncertain. A presence lock alone is insufficient. **Documented.** [CLI conversations](https://antigravity.google/docs/cli/conversations/) use the current directory. `agy conversations list --limit 0` shows saved conversations and whether they are open elsewhere. CLI also supports resume/fork/compact. App behavior may differ.

## 4. Hooks, rules and active input

**Documented, untested.** See [hooks](https://antigravity.google/docs/hooks/) and [configuration discovery](https://antigravity.google/docs/customization-discovery/). Sources include global `~/.gemini/config/hooks.json`, workspace `.agents/hooks.json` and App/CLI plugin hooks.json. CLI ignores hooks in antigravity-cli/settings.json. A custom outer name encloses event arrays. The command below is a placeholder.

```json
{"local-context":{"PreInvocation":[{"hooks":[{"type":"command","command":"<absolute-command>","timeout":5}]}]}}
```

Only command handlers are supported. Timeout defaults to 30 seconds. Exchange one camelCase JSON object per stream on stdin/stdout. `cwd` is the agent default directory and may be empty. It cannot establish the hook process directory. Shell selection, failure behavior and nonzero exits are incompletely documented. Avoid assuming Claude exit 2 semantics. Return valid JSON and exit 0 on success. Tool matchers require actual names without legacy alias rewriting.

```json
{"conversationId":"s","rootConversationId":"r","workspacePaths":["<root>"],"transcriptPath":"<file>","artifactDirectoryPath":"<directory>","modelName":"<model>","lastUserInput":"<input>","hookEventName":"PreInvocation","cwd":"<directory>","invocationNum":1,"initialNumSteps":3}
```
```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<sync-marker>","metadata":{"source":"local-context"}}}]}
```

| Event | Capability |
|---|---|
| SessionStart | injectSteps before a new conversation's first call. Repeat on resume unconfirmed |
| PreInvocation | Read changes before every model call, including multiple calls per turn. invocationNum starts at 0. initialNumSteps counts existing steps. Can terminate |
| PostInvocation | injectSteps after a call. terminationBehavior can be force_continue or terminate |
| PreToolUse | toolCall.id/name/args and stepIdx. Control tools with decision, reason and overwrite. No general injectSteps |
| PostToolUse | Includes result. An empty object preserves it. overwriteResult replaces what the model sees |
| Stop | executionNum, terminationReason, error, fullyIdle, continuationActive. `{"decision":"continue","reason":"<instruction>"}` continues via system message. Limit repetitions |

injectSteps accepts userMessage strings that can be confused with real input. ephemeralMessage is deprecated. Use errorMessage for errors. rootConversationId and PostToolUse.result require App 2.38.0+ or CLI 1.5.22+. There is no separate UserPromptSubmit. PreInvocation adds context before the next inference but cannot change a dispatched request or wake idle sessions alone.

[Rules](https://antigravity.google/docs/rules-workflows/) include global `~/.gemini/GEMINI.md` and `~/.gemini/config/AGENTS.md`, plus project AGENTS.md, GEMINI.md and `.agents/rules/*.md`. Global settings avoid Git changes. New workspace trust, hook approval, sandboxing and reload remain untested. Silent activation is uncertain.

## 5. Persistence and loop prevention

**Unverified.** Documentation describes trajectory injection. JSONL retention of systemMessage, metadata.source and origin remains unknown. Historical SYSTEM_MESSAGE rows cannot establish hook origin. Select USER_INPUT with USER_EXPLICIT and necessary assistant output. Exclude SYSTEM, summaries, truncated records and tool copies. Prefer system messages and keep a separate marker ledger. Compare JSONL and exports before and after injection in an isolated signed-in environment. Return a no-op on repeated PreInvocation without updates.

## 6. Local API and MCP

**Observed help.** agentapi.bat wraps `language_server.exe agentapi`. It lists `get-conversation-metadata <conversation_id>`, `new-conversation [options] <prompt>` and `send-message [--title=…] [--as-user [--model=…]] <recipient_id> <content>`. Only help ran. Recipient scope, identity, queueing, interruption, persistence and compatibility remain unknown. The command name alone cannot establish arbitrary App injection.

**Documented.** [MCP](https://antigravity.google/docs/mcp/) uses global `~/.gemini/config/mcp_config.json` (present locally) and project `.agents/mcp_config.json` for local stdio or remote HTTP. agy acp and the [Python SDK](https://antigravity.google/docs/sdk/overview/) provide embedded loops separate from existing App sessions. Stable App HTTP read/write and general import/export interfaces remain unverified.

## 7. Integration risks

Prefer hook transcriptPath and actual workspaces. Avoid credentials, daemon files and private binary payloads. Recheck data roots and fields after upgrades. Prioritize tests for configuration approval, marker persistence, agentapi recipient scope and foreground interruption.
