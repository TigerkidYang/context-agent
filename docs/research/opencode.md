# OpenCode local sessions and injection

2026-12-14 · Windows x64 · Tests and tagged source for 1.17.8. See [methodology](comparison.md). **System prompt changes provided transient context. Editing a user Part persisted as user text.**

## 1. Environment

**Observed.** `%APPDATA%\npm\opencode.ps1` and `opencode.cmd` ran `%APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe` version 1.17.8. Help listed run, serve, attach, web, acp, session, db, plugin, providers, mcp, export and import. `--pure` disables external plugins. No reinstall was needed. Offline queries and mock services required no personal login. Live authentication depends on the provider.

Isolated HOME, USERPROFILE and XDG config, data, cache and state directories. Cold starts stalled during dependency preparation in 40- and 170-second trials. After reviewing [startup installation code](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/config/config.ts), preinstalling with `npm install --prefix <dir> --ignore-scripts --no-audit --no-fund @opencode-ai/plugin@1.17.8` in temporary global configuration enabled startup without changing user plugins. The cause remains uncertain.

## 2. SQLite and live updates

**Observed.** `%USERPROFILE%\.local\share\opencode\opencode.db` had -wal and -shm siblings. Both main and temporary databases reported `PRAGMA journal_mode=wal`. Isolated XDG_DATA_HOME used `<data-root>/opencode/opencode.db`. [Troubleshooting](https://opencode.ai/docs/troubleshooting/) gives `~/.local/share/opencode/opencode.db` for macOS/Linux. The local SQL schema uses snake_case join columns while the API generally uses camelCase.

| Table | Key columns |
|---|---|
| project, 2 rows | `id,worktree,vcs,name,icon_url,icon_url_override,icon_color,time_created,time_updated,time_initialized,sandboxes,commands`. Also `project_directory(project_id,directory,type,strategy,time_created)` |
| session, 7 rows | `id,project_id,workspace_id,parent_id,slug,directory,path,title,version,share_url,summary_additions,summary_deletions,summary_files,summary_diffs,metadata,cost,tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,revert,permission,agent,model,time_created,time_updated,time_compacting,time_archived` |
| message, 493 rows | `id,session_id,time_created,time_updated,data` with JSON data. 35 user and 458 assistant |
| part, 1,833 rows | `id,message_id,session_id,time_created,time_updated,data`. Join message by foreign key. data need not repeat IDs |
| event, 6,309 rows | `id,aggregate_id,seq,type,data`. Observed message.part.updated.1, message.updated.1, session.created.1 and session.updated.1. Revisions can repeat full text |
| Other | `session_message(id,session_id,type,seq,time_created,time_updated,data)` held 12 agent/model switches. `session_input(id,session_id,prompt,delivery,admitted_seq,promoted_seq,time_created)` was empty |

**Observed structure.** Two synthetic message.data examples precede part.data examples. Optional fields can appear independently.

```json
{"role":"user","time":{"created":1},"agent":"<role>","model":{"providerID":"<provider>","modelID":"<model>"},"summary":{}}
{"role":"assistant","parentID":"m1","mode":"<mode>","agent":"<role>","path":{"cwd":"C:/Work/Demo","root":"C:/Work"},"providerID":"<provider>","modelID":"<model>","cost":0,"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1,"completed":2},"finish":"stop"}
{"type":"text","text":"<text>"}
{"type":"tool","tool":"<tool>","callID":"t1","state":{"status":"completed","input":{},"output":"<result>","metadata":{},"title":"<title>","time":{"start":1,"end":2}}}
```

Observed 296 text, 120 reasoning (text, time), 457 step-start (optional snapshot), 454 step-finish (reason, snapshot, tokens, cost) and 506 tool parts. Tools had 494 completed and 12 error states (state.error). Assistant records also included error and tokens.total. **Tagged types** include subtask, file, snapshot, patch, agent, retry and compaction. Summary and automatic continuation messages may follow compaction. See [message implementation](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/session/message-v2.ts) and [SDK types](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/sdk/js/src/v2/gen/types.gen.ts). Personal samples did not verify patch, fork or complete compaction.

**Timing.** A mock OpenAI-compatible endpoint delayed SSE about one second after POST. Concurrent reads already showed user text and plugin edits. By completion, step-start, reply and step-finish appeared. No lock errors occurred. Per-token persistence remains unproven. **Recommendation.** Subscribe to events when available and update by session/message/part ID. Offline, overlap time_updated queries and compare content or replay matching event versions by aggregate_id and seq. Existing tool states and text can change. Use short consistent WAL snapshots.

## 3. Attribution, forks and activity

**Observed.** All seven directory values used drive letters and forward slashes. An isolated linked worktree recorded `C:/…`, relative path `lab/op4` and a 40-character project.id. The shared Git directory gained an `opencode` cache file containing the test root commit. This test cache was removed. Lowercase drives and extended paths remain untested. No stable branch column appeared.

**Tagged source.** [Project.resolve](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/core/src/project.ts) tries normalized remote ID, Git storage cache, first root commit and finally global. Non-Git projects can also be global. [Project mapping](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/project/project.ts) handles directories and sandboxes. Distinguish clones and non-Git sessions using session.directory, project_directory, project.worktree and actual Git roots. session.parent_id suggests session ancestry. assistant.parentID links messages. Save the returned fork ID because parent_id may be absent.

**Observed.** A separate `serve --hostname 127.0.0.1 --port <temp-port>` accepted GET /global/health and POST /session. GET /session/status omitted the ID after creation and completion and reported `{"type":"busy"}` during inference. **Tagged SDK.** Compare directory/workspace GET /session with the same server's GET /session/status. Check idle, retry, `/event`, `/global/event`, permissions and questions. Absence only indicates no current evidence of work. Neither time_archived nor completed messages prove exit. Separate TUIs may have independent activity tables.

## 4. Plugins and injection

**Observed.** Isolated run and serve loaded singular `{"plugin":["file:///C:/…/plugin.mjs"]}` without prompting. Explicit configuration disabled project discovery, leaving unknown-repository trust untested. [Plugin documentation](https://opencode.ai/docs/plugins/) now shows plural `plugins`. Check the version. [Configuration](https://opencode.ai/docs/config/) includes global `~/.config/opencode/opencode.json(c)`, project opencode.json(c) and `.opencode/`. Plugins live in global plugins/ or `.opencode/plugins/`. [Rules](https://opencode.ai/docs/rules/) support AGENTS.md. Global configuration avoids project diffs but can install dependencies and affect configuration .gitignore and Git metadata. Plugins run inside the host. Tool permissions provide no plugin sandbox guarantee.

**Tagged source.** See [hook types](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/plugin/src/index.ts), [loader](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/plugin/index.ts) and [message flow](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/session/prompt.ts). Initialization returns async callbacks, commonly `(input, output) => Promise<void>`, that mutate output in place. There is no stdin/stdout protocol, exit code or general additionalContext. No universal timeout was found. Bound callback I/O explicitly.

| 1.17.8 interface | Integration point |
|---|---|
| config, event, dispose, tool, auth, provider | Initialization, observation, disposal, tool and provider extensions. session.created has no text return slot |
| chat.message | input includes sessionID and optional agent/model/messageID/variant. output contains message and parts. Can edit user content before persistence |
| experimental.chat.system.transform | Optional sessionID and model in input. Append to the output.system string array during initial and subsequent request construction. May run repeatedly |
| experimental.chat.messages.transform | Empty input object. output.messages holds info/parts entries. Can modify the outgoing view. Persistence untested |
| chat.params, chat.headers, experimental.provider.small_model | Parameters, headers and small model selection. Avoid embedding content |
| command.execute.before, tool.execute.before, tool.execute.after, tool.definition, shell.env, permission.ask | Command parts, tool arguments, output and metadata, definitions, environment and authorization. Editing tool output changes its meaning |
| experimental.session.compacting, experimental.compaction.autocontinue, experimental.text.complete | Append compaction context, replace prompt, control continuation or edit completed text |

**Example.** `chat.message` can rewrite `{"type":"text","text":"<user-input>"}` in output.parts. `experimental.chat.system.transform` receives `{"system":["<original-instructions>"]}` as its second argument. Append a separate string without creating a user message. There is no exact SessionStart equivalent. The first request can receive context automatically and later requests can pick up changes before dispatch only.

## 5. Persistence and loop prevention

**Observed.** Both `/v1/chat/completions` requests in run carried two distinct synthetic markers. After serve testing, read-only checks found zero system marker matches in the data columns of message, part, event and session_message. The user rewrite appeared in three part and three event rows with no automatic boundary from original text. This finding covers only this version, provider and tables. Logs or other plugins might retain markers.

**Recommendation.** Prefer system.transform. Deduplicate by sessionID and request scope to avoid leakage into auxiliary requests such as title generation. TextPart supports synthetic and ignored, but edits may leave them unset. Keep local delivery fingerprints. Exclude compaction continuations, tools, paraphrases and duplicate events.

## 6. Active HTTP, MCP and data transfer

**Observed.** On the isolated server, POST `/session/{id}/message` returned 200 for this synthetic request. The user part persisted without immediate inference.

```json
{"noReply":true,"parts":[{"type":"text","text":"<additional-content>"}]}
```

A subsequent POST `/session/{id}/prompt_async` with parts alone returned 204 and produced busy status and a model request. **This is persistent user input.** Interruption during active inference remains untested. `/session/{id}/abort` is a separate operation. [Tagged SDK routes](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/sdk/js/src/v2/gen/sdk.gen.ts) include message, children, fork, diff and summarize. Use controlled services only and avoid public binding. Check version differences against the [server API](https://opencode.ai/docs/server/).

**Help and documentation.** `opencode export [sessionID]` produces JSON. `import <file>` accepts files or URLs. No private data was exported. Other options include ACP, the [SDK](https://opencode.ai/docs/sdk/) and [MCP](https://opencode.ai/docs/mcp-servers/) (local or remote through mcp in global or project opencode.json(c)).

## 7. Risks

Check experimental callback names, singular/plural configuration, SQL event versions and coexistence of old and new message tables. Use file URIs on Windows and escape spaces correctly. Dependency installation affects cold starts. Never treat noReply as invisible context, write tables directly or reuse private service credentials.
