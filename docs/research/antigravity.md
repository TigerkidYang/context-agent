# Google Antigravity 本地会话与注入

2026-12-14 · Windows App 2.40.0 · [测试口径](comparison.md)。重点区分 App、独立 IDE、agy CLI 和 SDK。**本机已验证运行中可以读到步骤变化。注入协议来自官方文档，未向用户会话发消息或安装 hook。**

## 1. 环境

**实测**　运行进程是 `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe`，文件属性 FileVersion 2.40.0、ProductVersion 2.40.0.0。同目录 version 文本是 44.9.1，故未把它当 App 版本。安装内有 `resources\bin\language_server.exe`。PATH 未解析到 agy 或 antigravity，未另装 CLI。`%USERPROFILE%\.gemini\antigravity\bin\agentapi.bat --help` 可运行。

**官方**　[启动和登录](https://antigravity.google/docs/get-started/)说明 App 交互登录流程。本机读文件、帮助无需登录；未检查账户、配额或在线模型可用性。

## 2. 三层本地记录

**实测**　以 `A=%USERPROFILE%\.gemini\antigravity` 为根。初查 11 个 transcript、11 个逐会话库和 11 条摘要。仅使用结构与计数。**官方**　[Hooks 公共字段](https://antigravity.google/docs/hooks/)规定 App 的 macOS/Linux 默认 A 为 `~/.gemini/antigravity`，CLI 为 `~/.gemini/antigravity-cli`，独立 IDE 为 `~/.gemini/antigravity-ide`。使用事件中的 transcriptPath 最可靠。以下 SQLite 布局仅本机 App 已证实。

### 可读步骤

`A\brain\<conversationId>\.system_generated\logs\transcript.jsonl`。brain 下另有很多其他 JSONL，必须按完整相对路径筛选。每行是步骤，ID 取父级目录。以下为本机字段骨架和合成值。

```json
{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"<时间>","content":"<输入>"}
{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"<时间>","model":"<模型>","input_tokens":1,"cache_read_tokens":0,"output_tokens":1,"content":"<答复>","thinking":"<已省略>","tool_calls":[{"name":"<工具>","args":{}}]}
{"step_index":2,"source":"MODEL","type":"GENERIC","status":"RUNNING","created_at":"<时间>","content":"<步骤>"}
```

| 初次快照 type / 行数 | 字段与边界 |
|---|---|
| USER_INPUT 63 | content，可有 media。见 USER_EXPLICIT |
| PLANNER_RESPONSE 430 | 如上，可有 truncated_fields 数组。thinking 不总有，不转发 |
| GENERIC 665 | content、error、media、truncated_fields。没有稳定的独立工具返回 ID 可用于全量一一配对 |
| SYSTEM_MESSAGE 87 | content、media、truncated_fields，见 SYSTEM 来源。不能据此确认哪个 hook 生成 |
| CHECKPOINT 2、ERROR_MESSAGE 1 | 前者见 content 和用量、截断信息，后者 error。未验证 checkpoint 能重建完整 compact 历史 |

文件操作可从 tool_calls 的名称及 args 寻找线索，未见独立标准化 fileChange 类型，不能以调用证明改动成功。不能把每条 GENERIC 直接当工具结果。部分会话没有显式用户行。

### 两级 SQLite

**实测**　通过 mode=ro 读取。摘要和抽测逐会话库 journal_mode 均为 wal，运行中见 -wal、-shm。

- `A\conversations\<conversationId>.db` 的 `trajectory_meta(trajectory_id,cascade_id,trajectory_type,source)`；`steps(idx,step_type,status,has_subtrajectory,metadata,error_details,permissions,task_details,render_info,step_payload,step_format)`。step_type/status 为整数，metadata、step_payload 样本为 BLOB。另有 `gen_metadata(idx,data,size)`、executor_metadata、parent_references、trajectory_metadata_blob、battle_mode_infos。未确认二进制编码，未尝试解密。优先用 JSONL。
- `A\conversation_summaries.db` 的 `conversation_summaries(conversation_id,title,preview,step_count,last_modified_time,workspace_uris,status,source,project_id,agent_name,parent_conversation_id,nesting_depth,battle_id,winning_conversation_id,not_fully_idle,killed,last_user_input_time,last_user_input_step_index,app_data_dir,raw_summary,group_id)`。另有 `conversation_parents(conversation_id,parent_id)`，本次为空；FTS 包含用户与助手正文、chunk 和偏移，不作主数据源。

### 时间序列和锁

**实测**　只读观察自然活动，没有触发任何用户会话操作。两次快照中同一长会话从 895 行、891 步变至 930 行、926 步。后者有 926 个不同 step_index，4 个额外行对应重复索引，重复对两行均为 DONE。另有历史 RUNNING 行，故不能以“存在 RUNNING”认定会话活跃。

随后对最近三个会话以约 1 秒采样间隔轮询 120 次，下面是其中一个会话的状态变化。各文件依次读取，无跨库事务。

| 采样序号 | 摘要 status（省略 CASCADE_RUN_STATUS_） | 摘要 step_count | steps 行 | JSONL 行 | 末行类型 |
|---|---|---:|---:|---:|---|
| 0 | IDLE | 926 | 926 | 930 | PLANNER_RESPONSE |
| 54 | RUNNING | 926 | 927 | 931 | SYSTEM_MESSAGE |
| 58 | RUNNING | 926 | 928 | 931 | SYSTEM_MESSAGE |
| 59 | RUNNING | 926 | 929 | 933 | GENERIC |
| 63 | RUNNING | 926 | 930 | 933 | GENERIC |
| 64 | IDLE | 930 | 930 | 934 | PLANNER_RESPONSE |

步骤可在回合中可见，JSONL 有时晚于 steps，摘要计数到 idle 才追平。期间没有读锁错误。此样本不能给出延迟上界。**建议**以文件偏移接收，按 conversationId + step_index 比较状态与内容变化，保留修订；勿把行号当步骤号。

## 3. 项目、父子与活跃性

**实测**　workspace_uris 是 JSON 字符串数组，见 `file:///c%3A/…` 同类形式（百分号编码大小写无关）。先解析 URI 再解码一次，保留 UNC 主机，多根逐项匹配。摘要还有 project_id，未见稳定 branch/commit 列。工作目录可与 workspace 根不同。跨 worktree 要再解析实际 Git 根，未验证 `\\?\` 输入。parent_conversation_id、nesting_depth、parent_references 是关系线索，未做 fork 复现实验。

**建议**　筛选所有 workspace_uris 匹配项，使用实时 status、killed、not_fully_idle、最后时间与 hook 交叉确认。样本中 IDLE 与 not_fully_idle=1 共存，含后台工作的可能性，不代表已关闭。未确认精确的 UI 打开列表、等待审批枚举或 killed 的全部语义，presence 下的 lock 文件不足以证明活跃。**官方**　[CLI 会话](https://antigravity.google/docs/cli/conversations/)按当前目录选择，`agy conversations list --limit 0` 可看保存及其他会话打开情况，另有 resume/fork/compact。不能外推到 App。

## 4. Hooks、规则与主动输入

**官方，未执行**　[Hooks 完整协议](https://antigravity.google/docs/hooks/)与[配置发现](https://antigravity.google/docs/customization-discovery/)。全局 `~/.gemini/config/hooks.json`，工作区 `.agents/hooks.json`，App/CLI 可由插件 hooks.json 提供。CLI 不从 antigravity-cli/settings.json 加载 hooks。配置外层是自定名称，内部事件数组。示意如下，命令仅占位。

```json
{"local-context":{"PreInvocation":[{"hooks":[{"type":"command","command":"<绝对命令>","timeout":5}]}]}}
```

仅 command，默认超时 30 秒，stdin/stdout 单个 camelCase JSON。`cwd` 是 Agent 默认目录，可能为空，不能推断 hook 进程工作目录。官方该页未给完整 shell、非零退出码及失效决策矩阵，不照搬 Claude 的退出码 2。成功路径建议 0 和合法 JSON。工具匹配器对实际名称匹配，旧名称不会自动改写。

```json
{"conversationId":"s","rootConversationId":"r","workspacePaths":["<根>"],"transcriptPath":"<文件>","artifactDirectoryPath":"<目录>","modelName":"<模型>","lastUserInput":"<输入>","hookEventName":"PreInvocation","cwd":"<目录>","invocationNum":1,"initialNumSteps":3}
```
```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<同步标记>","metadata":{"source":"local-context"}}}]}
```

| 全部事件 | 能力 |
|---|---|
| SessionStart | 新对话第一次调用前，injectSteps。没有证据表明每次恢复都重跑 |
| PreInvocation | 每次模型调用前读取增量，包括一轮中多次调用。invocationNum 从 0 开始，initialNumSteps 是已有步数。可 terminate |
| PostInvocation | 调用后 injectSteps，可指定 terminationBehavior 为 force_continue 或 terminate |
| PreToolUse | toolCall.id/name/args、stepIdx；decision、reason、overwrite 等用于控制工具。不是通用 injectSteps |
| PostToolUse | 含 result，返回空对象保持，overwriteResult 会替换模型看到的输出。不能当无损附加 |
| Stop | executionNum、terminationReason、error、fullyIdle、continuationActive。`{"decision":"continue","reason":"<指令>"}` 以系统消息续跑，须限制次数 |

injectSteps 也可用 userMessage 字符串，易混入用户输入；ephemeralMessage 已弃用，errorMessage 用于报错。rootConversationId 和 PostToolUse.result 有 App 2.38.0+ / CLI 1.5.22+ 门槛。没有单列 UserPromptSubmit。PreInvocation 可在下一次推理前插入，无法更改已发请求或单靠此事件唤醒 idle。

[规则](https://antigravity.google/docs/rules-workflows/)包括全局 `~/.gemini/GEMINI.md`、`~/.gemini/config/AGENTS.md` 等，项目 AGENTS.md、GEMINI.md、`.agents/rules/*.md` 等。项目文件可能改变 Git 状态，全局配置无需项目文件。未测新工作区信任、hook 变更确认、沙盒与重载，不承诺静默启用。

## 5. 回写与防回环

**未验证**　文档说注入 trajectory，未证明 JSONL 原样保留 systemMessage、metadata.source 或特定来源。历史 SYSTEM_MESSAGE 不能证明是 hook。建议只选明确的 USER_INPUT + USER_EXPLICIT 及需要的助手输出，排除 SYSTEM、摘要、截断和工具副本。优先系统消息，另存已发标记；在隔离登录环境比对注入前后 JSONL 与导出后再确认。运行中逐次 PreInvocation 若没有新内容就返回空操作。

## 6. 本地 API 和 MCP

**实测帮助**　agentapi.bat 包装 `language_server.exe agentapi`，列出 `get-conversation-metadata <conversation_id>`、`new-conversation [选项] <prompt>`、`send-message [--title=…] [--as-user [--model=…]] <recipient_id> <content>`。这是潜在主动入口，只执行帮助，未确认 recipient_id 可用范围、身份、排队、打断、回写或兼容承诺。不能按命令名推断可任意注入 App。

**官方**　[MCP](https://antigravity.google/docs/mcp/) 全局 `~/.gemini/config/mcp_config.json`（本机文件存在）、项目 `.agents/mcp_config.json`，支持本地 stdio 和远程 HTTP。另有 agy acp 和 [Python SDK](https://antigravity.google/docs/sdk/overview/)，嵌入式循环与已打开 App 会话分开。未验证稳定的 App HTTP 读写及通用导入导出接口。

## 7. 接入风险

首选 hook 给的 transcriptPath 与实际工作区，避开凭据、daemon 文件和私有二进制载荷。版本升级先核对数据根和字段。最关键的待测项为新配置确认、注入标记的持久性、agentapi 的收件范围及前台打断行为。
