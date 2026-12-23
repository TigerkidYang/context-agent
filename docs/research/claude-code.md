# Claude Code local sessions and injection

2026-12-14 · Windows x64 · See the [comparison](comparison.md) for evidence labels and test conditions. Findings apply to the native local CLI. Online documentation also covers newer releases.

## 1. Environment

**Observed.** `%USERPROFILE%\.local\bin\claude.exe` reported 2.1.251 via `claude --version`. Help listed `--settings`, `--setting-sources`, `--strict-mcp-config`, `--include-hook-events`, `--bg`, `--resume` and `--fork-session`. `--bare` skips hooks. Version checks, help and file reads required no login. The mock Messages endpoint used placeholder credentials. Personal login status was left unchecked.

**Documented.** Live service requires Claude login, API credentials or a supported cloud provider. Check Git Bash or PowerShell and the child process PATH for Windows command hooks. See the [CLI](https://code.claude.com/docs/en/cli-reference) and [hooks](https://code.claude.com/docs/en/hooks).

## 2. Storage, fields and timing

**Observed.** Under `%USERPROFILE%\.claude\projects\<encoded-directory>\<sessionId>.jsonl`, 112 of 278 JSONL files sat directly in project directories. The other 166 included `subagents` in their paths, sometimes nested deeper than `<sessionId>/subagents/agent-<id>.jsonl`. File counts overstate main sessions. The optional fields below combine the 45 most recently modified files. Sample strings are synthetic.

```json
{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s1","timestamp":"<ISO>","cwd":"C:\\Work\\Demo","gitBranch":"demo","isSidechain":false,"message":{"role":"user","content":"<input>"}}
{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"s1","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"<tool>","input":{}}]}}
{"type":"user","uuid":"r1","parentUuid":"a1","sessionId":"s1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"<result>","is_error":false}]}}
```

| Layer | Observed fields and meaning |
|---|---|
| Envelope | Also `version,entrypoint,userType,slug,agentId`. User rows can include `promptId,promptSource,origin,isMeta,isCompactSummary,sourceToolAssistantUUID,sourceToolUseID,permissionMode`. Assistant rows include `requestId,apiBlockIndex,isApiErrorMessage,isAbortedMidStream` |
| Message | `message.{id,type,model,role,content,stop_reason,stop_sequence,usage}`. Content is a string or block array, including `text{text}` and `thinking{thinking,signature}`. One generation may span rows. Never deduplicate by message.id alone |
| Other records | `system{subtype,content,compactMetadata,logicalParentUuid,hookAdditionalContext,stopReason}`, `attachment{attachment,rendered,renderedRole}`, `queue-operation{operation,content,commandUuid}`, `last-prompt`, titles, costs and API request logs. Some repeat full text |
| Edits and compaction | `file-history-snapshot{messageId,snapshot,isSnapshotUpdate}`, `file-history-delta{messageId,snapshotMessageId,trackingPath,backup,timestamp}`, `attachment.edited_text_file` and tool results. File history may lack full diffs. Look for `user + isCompactSummary` and system boundaries |

**Observed.** Ran `claude -p` with empty setting sources, explicit temporary settings, tools and external MCP disabled. Two synchronous hooks returned distinct markers. The mock endpoint delayed SSE for one second after receiving the request. During that pause JSONL opened concurrently without lock contention and already contained queue records, the user row and both attachments. Assistant and last-prompt records appeared by exit. Flush frequency within a text block remains untested.

**Documented.** [Session storage and SDK](https://code.claude.com/docs/en/agent-sdk/sessions) and [write behavior](https://code.claude.com/docs/en/how-claude-code-works) place macOS/Linux sessions in `~/.claude/projects/<encoded-cwd>/*.jsonl`, overridable with `CLAUDE_CONFIG_DIR`. Scanning cannot recover nonpersistent, deleted or missing history.

## 3. Projects and activity

**Observed.** In a linked worktree subdirectory, `cwd` used an uppercase drive and backslashes. `gitBranch` matched the current branch. The encoded root turned `C:\` into `C--` and remaining separators into hyphens. `claude agents --json` returned an empty array. Help covers interactive and background sessions, `--cwd <path>` and `--all` for completed background sessions. No live sample confirmed the status values.

**Documentation and recommendations.** Encoding replaces nonalphanumeric characters in absolute paths with hyphens and truncates paths over 200 characters with a hash. The SDK supports directory overrides. Read inline cwd instead of decoding directories. Lowercase drives and extended prefixes remain untested. List all active sessions before filtering normalized cwd including subdirectories. Cross-check JSONL sessionId, `parentUuid → uuid`, agentId and sidechain. `--fork-session` resumes under a new ID. Shared prefixes alone do not prove ancestry. Treat `UserPromptSubmit` through `Stop` as busy, `PermissionRequest` as possible approval wait and a still-listed session after Stop as idle. Require `SessionEnd` or confirmed process exit to mark completion. Leave unconfirmed crashes unknown.

## 4. Dynamic injection and trust

**Documented.** The [hook protocol and workspace trust reference](https://code.claude.com/docs/en/hooks) lists these events. Only SessionStart and UserPromptSubmit were verified end to end locally.

| Capability | Events |
|---|---|
| Start, resume, clear, compact or submit | SessionStart (source matches startup/resume/clear/compact), UserPromptSubmit |
| Scoped additionalContext | UserPromptExpansion, PreToolUse (with tool result), PostToolUse, PostToolUseFailure, PostToolBatch, SubagentStart, PostModelSwitch |
| Can resume work. Guard against repetition | Stop, SubagentStop. Use additionalContext or block stopping with a reason. Check stop_hook_active |
| Lifecycle, display, permission or specialized decisions outside general text injection | Setup, InstructionsLoaded, PreSkillShellCommand, MessageDisplay, PermissionRequest, PermissionDenied, Notification, TaskCreated, TaskCompleted, StopFailure, Interrupt, TeammateIdle, ConfigChange, CwdChanged, DirectoryAdded, FileChanged, WorktreeCreate, WorktreeRemove, PreCompact, PostCompact, PreModelSwitch, SessionEnd, Elicitation, ElicitationResult |

- Global `~/.claude/settings.json` avoids project files. Alternatives include `.claude/settings.json`, `.claude/settings.local.json`, managed settings, plugin `hooks/hooks.json`, skill/agent frontmatter and temporary `--settings`. Static instructions live in `~/.claude/CLAUDE.md`, project `CLAUDE.md` and `.claude/rules/`. Claude may update ignore rules when saving local settings. Check Git before creating files manually.
- Use `hooks.<event>[] → {matcher?,hooks:[{type:"command",command,timeout}]}`. Support for http, mcp_tool, prompt and agent handlers varies by event. Interactive sessions defer settings hooks, including global ones, until workspace trust. `-p` and the SDK assume trust without prompting. Restrict configuration sources.
- Synchronous commands read one JSON object from stdin, emit results on stdout and diagnostics on stderr. Windows shell commands default to Git Bash. Documentation allows PowerShell if unavailable or an explicit shell. Relative commands worked in the test directory. Default timeouts in seconds vary by version and event. Command/http/mcp_tool use 600, prompt 30 and agent 60, with exceptions including UserPromptSubmit at 30 and SessionEnd at 1.5. Tests used five seconds.
- Exit 0 processes output. SessionStart and UserPromptSubmit also accept plain text. Exit 2 can block submission or tool use or continue Stop where supported. Other failures usually allow progress, subject to onFailure and Windows shell behavior. Asynchronous results arrive next turn and cannot retract a sent request.

**Observed protocol.** Startup also supplies `source`. Submission follows this format. Echo the matching event name in the output.

```json
{"session_id":"s1","transcript_path":"<file>","cwd":"<directory>","hook_event_name":"UserPromptSubmit","prompt_id":"p1","permission_mode":"default","prompt":"<input>"}
```
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<sync-marker>"}}
```

## 5. Loop prevention

**Observed.** Both markers appeared in `/v1/messages` and on disk. The stored structure follows.

```json
{"type":"attachment","attachment":{"type":"hook_additional_context","hookName":"<name>","toolUseID":"t1","hookEvent":"UserPromptSubmit","content":["<sync-marker>"]}}
```

The startup marker also appeared in `hook_success` output, which may include stdout, stderr and command. The 45 files contained 268 hook_additional_context records. Exclude these attachments, system hook fields, queues, API copies and summaries. Export only trusted original input blocks because `role=user` also carries tool results.

## 6. Other interfaces

**Documented.** [MCP](https://code.claude.com/docs/en/mcp) uses `~/.claude.json` for local/user scope and `.mcp.json` for project scope. Use `claude mcp` to configure it. Ordinary tools require invocation. [Channels preview](https://code.claude.com/docs/en/channels-reference) lets enabled MCP channels declare `claude/channel` and send `notifications/claude/channel` with source attribution. Startup selection, allowlists and organizational restrictions apply. This untested feature does not establish broadcast access to arbitrary running processes.

[Headless mode](https://code.claude.com/docs/en/headless) and Agent SDK control sessions they start, including streaming I/O, resume and fork. Background operations include attach/logs/stop. Help describes import as configuration migration. No public local HTTP service for messaging arbitrary foreground CLIs was confirmed.

## 7. Integration risks

**Recommendation.** Prefer a global synchronous submission hook reading only short prepared excerpts. Track sessions, files and line offsets. Reconstruct the current branch from UUID chains and preserve unknown blocks. Never edit JSONL, forward thinking, signatures or raw tool output, or interpret hook failures as new user messages. Long-lived interactive reload, Channels, cross-machine recovery and enterprise policy remain untested.
