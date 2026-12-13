# Claude Code 本地会话与注入

2026-12-14 · Windows x64 · 证据标识及统一测试条件见 [横向对比](comparison.md)。结论适用于本机原生 CLI。在线文档已提及高于本机的版本。

## 1. 环境

**实测**　`%USERPROFILE%\.local\bin\claude.exe`，`claude --version` 为 2.1.251。`--help` 有 `--settings`、`--setting-sources`、`--strict-mcp-config`、`--include-hook-events`、`--bg`、`--resume`、`--fork-session`。`--bare` 跳过 hooks。版本、帮助和读文件无需登录。模拟 Messages 端点使用本地占位凭据，未检查个人登录状态。

**官方**　真实服务需 Claude 登录、API 凭据或受支持的云提供商。Windows 命令 hook 要核实 Git Bash / PowerShell 及子进程 PATH。见 [CLI](https://code.claude.com/docs/en/cli-reference)、[Hook 参考](https://code.claude.com/docs/en/hooks)。

## 2. 存储、字段与时序

**实测**　`%USERPROFILE%\.claude\projects\<编码目录>\<sessionId>.jsonl`。发现 278 个 JSONL，其中 112 个直接在项目目录，166 个在包含 `subagents` 的路径中，含更深层嵌套，不能按文件数算主会话。常见 `<sessionId>/subagents/agent-<id>.jsonl`。按修改时间取最近 45 个文件归并键，以下为可选字段并集。字符串示例均为合成值。

```json
{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s1","timestamp":"<ISO>","cwd":"C:\\Work\\Demo","gitBranch":"demo","isSidechain":false,"message":{"role":"user","content":"<输入>"}}
{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"s1","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"<工具>","input":{}}]}}
{"type":"user","uuid":"r1","parentUuid":"a1","sessionId":"s1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"<结果>","is_error":false}]}}
```

| 层次 | 实测字段及含义 |
|---|---|
| 消息外层 | 上例另有 `version,entrypoint,userType,slug,agentId`。用户可带 `promptId,promptSource,origin,isMeta,isCompactSummary,sourceToolAssistantUUID,sourceToolUseID,permissionMode`；助手有 `requestId,apiBlockIndex,isApiErrorMessage,isAbortedMidStream` |
| 消息体 | `message.{id,type,model,role,content,stop_reason,stop_sequence,usage}`。content 可是字符串或块数组。除上例还有 `text{text}`、`thinking{thinking,signature}`。同一生成可分多行，不以 message.id 单独去重 |
| 非对话 | `system{subtype,content,compactMetadata,logicalParentUuid,hookAdditionalContext,stopReason}`，`attachment{attachment,rendered,renderedRole}`，`queue-operation{operation,content,commandUuid}`、`last-prompt`、标题、成本及 API 请求记录。后几类可能重复全文 |
| 编辑与压缩 | `file-history-snapshot{messageId,snapshot,isSnapshotUpdate}`、`file-history-delta{messageId,snapshotMessageId,trackingPath,backup,timestamp}`、`attachment.edited_text_file`、工具结果。文件历史不保证完整 diff。压缩摘要可为 `user + isCompactSummary`，另见 system 边界 |

**实测**　以 `claude -p`、空设置来源、显式临时 settings、禁用工具及外部 MCP 运行；两个同步 hook 分别返回不同标记。模拟端点读到请求后延迟一秒才回 SSE。等待期间可并发打开 JSONL，已有队列、用户行和两个注入附件，退出后有 assistant 和 last-prompt。未见锁冲突。未测单个文本块内部的刷新频率。

**官方**　[会话存储和 SDK](https://code.claude.com/docs/en/agent-sdk/sessions)及[写入行为](https://code.claude.com/docs/en/how-claude-code-works)说明 macOS/Linux 同为 `~/.claude/projects/<encoded-cwd>/*.jsonl`，可覆盖 `CLAUDE_CONFIG_DIR`。无持久化会话、清理或丢失的历史无法靠目录扫描恢复。

## 3. 项目与活跃性

**实测**　测试位于 linked worktree 的子目录，`cwd` 为大写盘符、反斜杠，`gitBranch` 与当前分支一致；根目录名中 `C:\` 变 `C--`，后续目录分隔符变 `-`。`claude agents --json` 本次返回空数组。帮助明确包含交互及后台会话，支持 `--cwd <path>`，`--all` 追加已完成的后台会话。没有活跃样本可验证状态枚举。

**官方 / 建议**　编码把绝对路径中非字母数字字符替换为 `-`，超过 200 字符截断加哈希，SDK 另有目录名覆盖选项。不要反解目录名，读取行内 cwd。未测小写盘符和扩展路径前缀的写入。先列全量活跃项后过滤规范化 cwd，包含子目录；对照 JSONL 的 sessionId、`parentUuid → uuid`、agentId 和 sidechain。`--fork-session` 恢复为新 ID，不能把所有共享前缀都推断为父子。`UserPromptSubmit` 到 `Stop` 作为忙碌信号，`PermissionRequest` 作为可能等待审批，Stop 后仍在列表可标空闲，`SessionEnd` 或确认进程退出才判结束。异常退出无通知时留未知。

## 4. 动态注入与信任

**官方**　[事件、协议和工作区信任](https://code.claude.com/docs/en/hooks)的当前清单如下。仅前两项在本机完成端到端验证。

| 能力 | 事件 |
|---|---|
| 新建、恢复、清空或压缩重建时补充；每次提交前补充 | SessionStart（source 匹配 startup/resume/clear/compact）、UserPromptSubmit |
| 支持 additionalContext，作用域不同 | UserPromptExpansion、PreToolUse（随工具结果）、PostToolUse、PostToolUseFailure、PostToolBatch、SubagentStart、PostModelSwitch |
| 会触发继续工作，须防重复 | Stop、SubagentStop，可用 additionalContext 或阻止停止并给 reason，检查 stop_hook_active |
| 其他生命周期、显示、权限或专用决策，不作为通用正文入口 | Setup、InstructionsLoaded、PreSkillShellCommand、MessageDisplay、PermissionRequest、PermissionDenied、Notification、TaskCreated、TaskCompleted、StopFailure、Interrupt、TeammateIdle、ConfigChange、CwdChanged、DirectoryAdded、FileChanged、WorktreeCreate、WorktreeRemove、PreCompact、PostCompact、PreModelSwitch、SessionEnd、Elicitation、ElicitationResult |

- 全局 `~/.claude/settings.json`，项目 `.claude/settings.json`、`.claude/settings.local.json`，另有 managed settings、插件 `hooks/hooks.json`、skill/agent frontmatter、临时 `--settings`。静态说明用 `~/.claude/CLAUDE.md`、项目 `CLAUDE.md`、`.claude/rules/`。全局可免项目文件。由 Claude 保存 local 配置会涉及忽略规则，手建文件先查 Git。
- `hooks.<事件>[] → {matcher?,hooks:[{type:"command",command,timeout}]}`。另有 http、mcp_tool、prompt、agent 处理器，适用事件不同。交互模式在工作区受信前会暂缓 settings hooks，含全局。`-p` / SDK 视为受信，不弹窗，须控制加载来源。
- 同步 command 从 stdin 读一个 JSON，stdout 只写结果，诊断走 stderr。Windows shell 形式默认 Git Bash，缺失时当前文档说明可用 PowerShell，也可显式选 shell。相对命令在本次测试工作目录成功。默认 command/http/mcp_tool 600 秒、prompt 30、agent 60；UserPromptSubmit 30、SessionEnd 1.5 秒等另计，版本间有差异。实测设 5 秒。
- 返回 0 处理输出；SessionStart、UserPromptSubmit 也能交付纯文本。2 在可阻止事件有专用含义，如阻止提交或工具、要求 Stop 继续，并非所有事件都能阻止。其他非零默认多为非阻塞错误，受 onFailure 和 Windows shell 影响。异步结果延至下一轮，无法撤回已发请求。

**实测协议**　启动输入另有 `source`，提交输入如下。输出必须回填对应事件名。

```json
{"session_id":"s1","transcript_path":"<文件>","cwd":"<目录>","hook_event_name":"UserPromptSubmit","prompt_id":"p1","permission_mode":"default","prompt":"<输入>"}
```
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<同步标记>"}}
```

## 5. 防回环

**实测**　两个标记同时出现在 `/v1/messages` 请求和磁盘。磁盘骨架如下。

```json
{"type":"attachment","attachment":{"type":"hook_additional_context","hookName":"<名称>","toolUseID":"t1","hookEvent":"UserPromptSubmit","content":["<同步标记>"]}}
```

启动标记还出现在 `hook_success` 的输出记录，可含 stdout/stderr/command。已有样本 45 文件中亦见 268 条 hook_additional_context。导出时排除这些附件、system hook 字段、队列、API 副本及摘要；只取可信原始输入块。`role=user` 同时承载工具返回。

## 6. 其他入口

**官方**　[MCP](https://code.claude.com/docs/en/mcp) 的 local/user 范围在 `~/.claude.json`，项目 `.mcp.json`，可用 `claude mcp`。普通 MCP 工具须被调用。[Channels 预览](https://code.claude.com/docs/en/channels-reference)允许已启用的 MCP 通道声明 `claude/channel` 并发送 `notifications/claude/channel`，收到的是带来源的 channel 内容。有启动选择、允许列表及组织限制，未实测，不能据此向任意已启动进程广播。

[无界面模式](https://code.claude.com/docs/en/headless)与 Agent SDK 可控制自己启动的会话、流式输入输出、恢复和分叉。后台有 attach/logs/stop。帮助中的 import 是配置迁移。未证实存在可向任意前台 CLI 写消息的公共本机 HTTP 服务。

## 7. 接入风险

**建议**　优先全局同步提交 hook，只读取已准备好的小片段。以会话、文件和行偏移跟踪，按 UUID 链重建当前分支，保留未知块。不要编辑 JSONL、转发 thinking、签名、原始工具输出或把 hook 失败当作用户新消息。实测未覆盖长期交互热加载、Channels、跨机恢复及企业策略。
