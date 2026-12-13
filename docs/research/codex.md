# Codex CLI 与 Windows Desktop

2026-12-14 · 证据口径见 [横向对比](comparison.md)。**最大的兼容性问题是历史覆盖率。** 只扫描当前 sessions 目录会漏掉大量仍在数据库中的线程。主动注入已在独立 app-server 测通，未连接用户正在运行的 Desktop 私有实例。

## 1. 两套运行环境

**实测**　`Get-Command codex` 指向 `%APPDATA%\npm\codex.ps1`。`codex.cmd --version` 为 0.142.3，对应 `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`。另有运行中的 Store 包 `OpenAI.Codex` 26.1209.5187.0，`%ProgramFiles%\WindowsApps\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\app\resources\codex.exe` 返回 0.177.4。不要硬编码包版本或混同 PrimaryRuntime。

两者 `features list` 均显示 hooks stable true。各自执行 `app-server generate-json-schema --out <临时目录>`，核对 ClientRequest 及 v2 类型。离线帮助、生成 schema、只读历史无需登录。两版均以独立 CODEX_HOME 和自定义 localhost Responses 提供商完成 exec；真实 OpenAI 服务需对应登录或 API 凭据，未验证账号/企业策略。参见[官方 CLI](https://developers.openai.com/codex/cli/reference/)。

## 2. Transcript 和数据库

**实测**　默认根 `%USERPROFILE%\.codex`，`sessions\YYYY\MM\DD\rollout-*.jsonl`。索引中也有 archived_sessions 类路径。`history.jsonl` 和 `session_index.jsonl` 存在，不能单独代表全量对话。**官方**　[Hooks 路径](https://developers.openai.com/codex/hooks/)说明可改 `CODEX_HOME`，macOS/Linux 默认 `~/.codex`，对应 `sessions/YYYY/MM/DD/rollout-*.jsonl`。内部库名按本机列举，其他平台版本未逐一验证。

**实测快照**　`state_5.sqlite` 有 1,153 条 threads，1,152 条 paginated、1 条 legacy。按 rollout_path 检查仅 24 个文件存在，403 条 archived 记录均未命中文件。另库 `thread_history_1.sqlite` 有 7,105 个 turn 行和 155,486 个 item 行。不存在的原因未查明，不能推断删除、云端状态或数据库必然完整。两库 `PRAGMA journal_mode` 均为 wal。

| 只读表 | 关键列，按本机 schema 分组 |
|---|---|
| state → threads | `id,rollout_path,history_mode,source,thread_source,originator,cli_version,model_provider,model,reasoning_effort,cwd,project_id,git_sha,git_branch,git_origin_url`；`created_at,updated_at,recency_at` 及对应 `_ms`，`archived,archived_at,has_user_event,tokens_used`，`agent_nickname,agent_role,agent_path,attached_thread_parent_id`，另有标题、预览、首条消息、账号、权限等敏感列 |
| state → thread_spawn_edges | `parent_thread_id,child_thread_id,status`；另有 projects、project_roots |
| history → thread_turns | `thread_id,turn_id,root_turn_id,client_turn_id,rollout_ordinal,rollout_byte_offset,rollout_end_ordinal,rollout_end_byte_offset,status,error_json,started_at,completed_at,duration_ms,first_user_item_id,final_agent_item_id` |
| history → thread_items | `thread_id,turn_id,item_id,rollout_ordinal,updated_at_ordinal,item_type,item_json,created_at_ms,started_at_ms,completed_at_ms` |
| history → thread_history_projection_state | `thread_id,next_rollout_byte_offset,next_rollout_ordinal`。投影进度不保证与文件同步 |

`item_json` 的实测并集以 `type,id` 为基础。`userMessage{clientId,content}`、`agentMessage{text,phase,memoryCitation}`、`reasoning{summary,content}`、`commandExecution{command,cwd,processId,source,status,commandActions,aggregatedOutput,exitCode,durationMs}`、`fileChange{changes,status}`、`mcpToolCall{server,tool,arguments,status,result,error,durationMs}`、`dynamicToolCall{namespace,tool,arguments,contentItems,success}`、`collabAgentToolCall{senderThreadId,receiverThreadIds,tool,agentsStates,status}`、`subAgentActivity{kind,agentThreadId,agentPath}`、contextCompaction、plan、webSearch、imageView、imageGeneration、sleep 等。字段存在不意味着有明文内容。

**实测 JSONL**　合成示意，行外层为 timestamp/type/payload。

```json
{"timestamp":"<ISO>","type":"session_meta","payload":{"id":"s","session_id":"s","cwd":"C:\\Work\\Demo","git":{"branch":"demo","commit_hash":"<sha>"},"cli_version":"0.177.4","history_mode":"paginated"}}
{"timestamp":"<ISO>","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<输入>"}]}}
{"timestamp":"<ISO>","type":"event_msg","payload":{"type":"item_completed","thread_id":"s","turn_id":"t","item":{"type":"userMessage","id":"i","content":[]}}}
```

- session_meta 还见 timestamp、originator、source、thread_source、model_provider、runtime_workspace_roots、base_instructions、context_window。turn_context 含 turn_id、root_turn_id、cwd、workspace_roots、model、effort、sandbox_policy、approval_policy、current_date、timezone。
- response_item.message 有 role、content、phase、status、id；reasoning 有 summary、encrypted_content，不解密。function_call 有 name、namespace、arguments、call_id，custom_tool_call 用 input，输出分别为同名加 `_output`，按 call_id 合并 output。工具调用不等于落盘成功。
- event_msg 见 task_started/task_complete、token_count、item_completed。旧版模拟出现 user_message/agent_message，新版相同内容出现 item_completed。另见 token_usage_record、world_state、compacted（message、replacement_history、window_id、resume_metadata、retained_context 等）。不能只订阅 user_message，也不能把双份表示重复发送。

**时序实测**　两版在模拟模型尚未响应时均可读到用户行，完成后有 assistant 和 task_complete。Windows 并发只读未碰到共享冲突。没测每个 delta、数据库相对 JSONL 的最大延迟或极端锁竞争。建议优先使用同版本 API；文件跟尾与数据库互补，按 thread/turn/item 及更新序号去重，勿把 SQL 投影当稳定公共协议。

## 3. 归属和活跃会话

**实测**　threads.cwd 中 1,141 条带 `\\?\`、12 条为普通盘符反斜杠路径。隔离 linked worktree 的两个版本均记录普通 `C:\…` 与正确 git.branch。原始 cwd、worktree 根和共享 Git 目录分开保存；branch 只是快照。父子优先取 spawn_edges，分叉还需 fork 返回的新 ID，不能以相同 cwd 认定亲缘。

**本机 schema / 实测**　`thread/list` 可按 cwd、archived、sourceKinds、modelProviders、cursor 等过滤。对照分页 `thread/loaded/list` 与 `thread/read`，按规范化路径再筛。`ThreadStatus` 为 notLoaded、idle、active、systemError，activeFlags 有 waitingOnApproval、waitingOnUserInput。实测独立服务经历 idle → active → idle，刚 start 立刻读曾仍为 idle。loaded 仅限该服务。查到历史 turn 有 completed/failed/interrupted/inProgress，甚至多个 inProgress，不能当成全机进程列表。archived 也不能判进程存亡。0.177.4 有 `thread/turns/list`，0.142.3 生成清单未见，老版可看 `thread/read` 的 includeTurns。分页模式优先分页接口。

## 4. Hooks 及主动推送

**官方**　[配置与信任](https://developers.openai.com/codex/hooks/)支持用户 `$CODEX_HOME/hooks.json`、可信项目从根到 cwd 的 `.codex/hooks.json`、各层 config.toml 的 `[hooks]`、插件 `hooks/hooks.json`、系统 `%ProgramData%\OpenAI\Codex\hooks.json` 或 `/etc/codex/hooks.json`、管理员策略。linked worktree 可能取主检出对应目录。多来源可能重复执行。静态规则见 [AGENTS.md](https://developers.openai.com/codex/guides/agents-md/)。用户级免改仓库，项目级通常产生文件。

| 本机 HookEventName 对照在线事件名 | 官方语义 |
|---|---|
| 两版 SessionStart、UserPromptSubmit、SubagentStart | 启动/恢复等、提交前、子代理启动，可加 additionalContext |
| 两版 PreToolUse、PostToolUse | 工具前后可加 additionalContext；前者可改入参/决策，后者不能撤销执行 |
| 两版 PermissionRequest、PreCompact、PostCompact、Stop、SubagentStop | 授权、压缩、停止控制。Stop 返回 `{"decision":"block","reason":"<继续指令>"}` 可产生后续用户提示，检查 stop_hook_active |
| 仅新版枚举 PreModelRequest、PostModelRequest、SessionEnd、Interrupt | 模型请求钩子仅诊断，不能改上下文。结束/中断用于清理 |

**官方 / 实测**　`hooks.<事件>[] → {matcher?,hooks:[{type:"command",command,timeout}]}`；官方另列 mcp_tool，非任意 prompt/agent 处理器。stdin 单个 JSON，stdout JSON。实测两个版本均在测试 cwd 找到相对脚本。Windows 可设 commandWindows，实际宿主 shell 未追踪。默认大多 600 秒，SessionEnd/Interrupt 默认 1 秒、最多 3 秒。同步 0 解析结果；提交和启动可用纯文本，工具后纯文本忽略。2 配合 stderr 在提交/工具前阻止、Stop 请求继续；其他失败勿当成功注入，未逐事件测非零码。默认 additionalContextLimit 约 2,500 tokens，过长可能写文件并只发送预览。

```json
{"session_id":"s","turn_id":"t","transcript_path":"<文件>","cwd":"<目录>","hook_event_name":"UserPromptSubmit","model":"<模型>","permission_mode":"default","prompt":"<输入>"}
```
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<同步标记>"}}
```

启动样本无 turn_id、prompt，另有 source。官方允许 transcript_path 为 null，子代理 hook 的 session_id 可为父会话 ID，需结合 agent_id 与 agent_type。非托管 hook 须通过 `/hooks` 信任当前定义哈希，变更重审。**实测**两版默认新配置均未触发。仅对隔离目录自写、已审查的两个测试 hook 使用单进程 `--dangerously-bypass-hook-trust` 后两版都触发，标记进入 `/v1/responses`。没有改变用户信任记录，不建议日常跳过审核。未测 Desktop UI 如何展示审核或何时热加载。

**实测主动注入**　0.177.4 独立 stdio JSON-RPC，initialize 声明 experimentalApi，thread/start 后执行以下最小方法。使用合成 ID。

```json
{"id":1,"method":"thread/inject_items","params":{"threadId":"s","items":[{"type":"message","role":"developer","content":[{"type":"input_text","text":"<同步标记>"}]}]}}
{"id":2,"method":"turn/steer","params":{"threadId":"s","expectedTurnId":"t","input":[{"type":"text","text":"<追加输入>"}]}}
```

idle 时第一种调用成功，随后 turn/start 的首个请求带标记。首个请求已发、thread/read 为 active 时再 inject 不同标记并 steer，两者均成功，第二次请求带两者。没有证明单独 inject 会唤醒或打断生成。`turn/interrupt` 是独立停止操作。两版 schema 均含 inject_items 和 steer，仅新版做了运行实测。**不能外推到另一进程拥有的 Desktop 会话。**

## 5. 防回环

**实测**　两种 hook 和 inject_items 的 developer 输入均落盘为 `response_item.message → role=developer → content:[{type:"input_text",text:…}]`，测试文本原样保留，未见专用 hook 来源。steer 则是普通 user 消息加 item_completed。只按 user 过滤仍会回环。需保存已发送的来源 ID、目标线程、内容指纹，过滤本地标记、控制消息及副本；不要将所有 developer 文本视为自己的注入。

## 6. 其他接口

**官方**　[MCP](https://developers.openai.com/codex/mcp/) 通过 `~/.codex/config.toml` 或可信项目 `.codex/config.toml` 的 `[mcp_servers.<name>]` 配置，CLI 有 codex mcp。[App Server](https://developers.openai.com/codex/app-server/) 与[官方源码](https://github.com/openai/codex/tree/main/codex-rs/app-server)提供 JSON-RPC、通知、线程读取/恢复/分叉与 turn 控制；CLI 有 exec、resume、fork。未验证任意 JSONL 原样导入、跨进程共享 IPC 或远端会话完整缓存。

## 7. 风险

新版数据库与旧 CLI 可能不兼容，勿用旧版工具打开真实新版数据做迁移测试。按 exe 路径和生成的 schema 探测能力，按是否持有连接决定能否主动写入。区分 WindowsApps 程序更新、沙盒审批、hook 信任和账户隔离。绝不写 SQLite、伪造 rollout、从私有 IPC 获取认证材料。
