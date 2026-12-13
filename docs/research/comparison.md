# 四种 Coding Agent 的本地上下文互通实测

2026-12-14 · Windows x64 · [Claude Code](claude-code.md) · [Codex](codex.md) · [Antigravity](antigravity.md) · [OpenCode](opencode.md)

**优先选用目标 Agent 已允许的下一次请求入口。** 四家都能在本机读到回合结束前的部分记录。三家在隔离环境中实测了插入标记进入模型请求。Antigravity 的读路径有实时证据，写路径仍欠闭环。没有证据表明一种方法能直接控制四家任意已打开的窗口。

## 横向决策表

**实** 表示本机运行、只读结构或请求捕获。**文** 表示官方文档、对应版本源码或帮助所述，未必启用。**未** 表示本次未确认。难度为工程判断，以连接已有本机会话为目标。`~` 在 Windows 表中代表 `%USERPROFILE%`，下表路径统一使用正斜杠。各单项报告附原始 Windows 路径、字段、官方链接和复验条件。

| 维度 | Claude Code 2.1.251 | Codex CLI 0.142.3 / App 内核 0.177.4 | Antigravity App 2.40.0 | OpenCode 1.17.8 |
|---|---|---|---|---|
| 实·主记录 | `~/.claude/projects/<编码cwd>/<id>.jsonl`，另有子代理树 | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`；state_5.sqlite、thread_history_1.sqlite | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`，另有 conversations/<id>.db、conversation_summaries.db | `~/.local/share/opencode/opencode.db`，session → message → part，另有 event |
| 实·实时监听 | 回复前可读用户行与 hook 附件 | 两版回复前可读；历史只扫文件漏项 | RUNNING 中能读步骤，JSONL 可晚于 steps，摘要计数更晚 | 回复前可读用户 part；服务状态观测到 busy |
| 实·并发 | JSONL 并读成功 | JSONL 并读成功，两库 WAL | JSONL、两级 WAL 库并读成功 | WAL，模型等待中只读成功 |
| 项目与 worktree | 实·cwd、gitBranch、编码目录、sidechain | 实·cwd、git、project_id、spawn_edges，扩展路径前缀常见 | 实·多根 workspace_uris、project_id；未·稳定分支字段 | 实·project_id、directory、path、worktree；文·远程/缓存/根提交参与 ID |
| 活跃性 | 实·agents --json 可执行，本机列表空；文·Stop 与 SessionEnd 含义不同 | 实·本服务 loaded/list + read，idle/active；文·等待标志 | 实·摘要 RUNNING/IDLE；IDLE 仍可 not_fully_idle | 实·/session/status 忙时有值，空闲可缺项 |
| 首轮注入 | 实·SessionStart | 实·两版 SessionStart，须信任 | 文·SessionStart.injectSteps | 实·首次 system.transform |
| 运行中增量 | 实·UserPromptSubmit；文·工具前后、批次、停止续跑 | 实·UserPromptSubmit；文·工具前后，模型请求 hook 只诊断 | 文·PreInvocation、PostInvocation 和 Stop 续跑 | 实·chat.message、system.transform；文·messages.transform、工具后、压缩前 |
| 主动输入或打断 | 文·预先启用 Channels 或控制自己的 SDK 会话；未·任意前台推送 | 实·独立新版 app-server 的 inject_items + steer；未·接管现有 Desktop | 文·本机帮助有 agentapi send-message；未·收件范围与中途打断 | 实·受控服务 noReply、prompt_async；文·abort；未·忙时送达顺序 |
| 防回环 | 实·hook_additional_context、hook_success，可筛附件 | 实·hook 变 developer，steer 变 user，需额外标记 | 未·metadata 回写；实·SYSTEM_MESSAGE、USER_EXPLICIT 可辅助 | 实·系统标记未命中所查四表，改写用户 part 会进入 event |
| 免项目配置 | 文·全局 settings，交互需工作区信任 | 文·全局 hooks.json，按哈希信任 | 文·全局 ~/.gemini/config/hooks.json；未·确认流程 | 实·显式临时配置可用；依赖、.gitignore、Git 元数据可能有副作用 |
| 相对难度与首要风险 | 中低。user 混有工具结果，分支与附件重复 | 高。数据库代际、历史缺口、服务实例边界 | 高。轨迹截断、重复索引、写回未测 | 中。插件接口与配置变化，系统提示可能进入辅助请求 |

## 实验范围与可复核方法

1. **安装检查**　四个目标产品均已安装。用 Get-Command、进程映像、Appx 包、文件版本和本机帮助交叉核对。未升级软件或安装额外 Agent。Antigravity 目标为正在使用的 App，未找到独立 agy 命令。OpenCode 仅为隔离实验临时安装同版本插件依赖。
2. **现有数据**　仅对本地文件做只读解析，输出字段名、枚举、数量、路径形态和布尔比较。SQLite 用现有文件 URI 加 `mode=ro`、短读事务，查询 `PRAGMA journal_mode`、`table_info` 和分组统计。样本按检查时间计，多个来源非同一事务。对话全文、账户配置、密钥、私人项目路径、真实会话 ID 和完整日志均不随报告交付。所有示例值为合成内容。
3. **写入对照**　独立 Git worktree 的临时子目录内使用替代配置根、合成输入和本机 127.0.0.1 模拟端点。分别按 Messages、Responses、Chat Completions 读取请求，比较不同入口的唯一标记。收到请求后约一秒内暂不回复，期间打开 transcript，再返回最小 SSE 回复，完成后复查。只证明标记进入请求和有关本地记录，未测试真实模型是否遵循指令、服务端留存或计费。没有修改既有会话、个人信任或其他项目代码。
4. **主动输入**　Codex 在独立服务的首个请求尚未完成时读到 active，发送第二组输入，检查下一次请求及回写。OpenCode 用临时本机 HTTP 服务测试无回复写入与异步新请求。Antigravity 只旁观自然变化，避免将测试内容送进私人会话。观察方法及具体时间序列见各报告。
5. **证据限制**　未在 macOS/Linux、WSL、网络盘或多用户服务上执行。未压测锁竞争，未证明每 token 落盘、每个版本支持全部在线事件、配置能即时重载或任意现有会话能无确认接入。默认路径允许被环境和产品设置覆盖。

## 跨产品读取时的判断规则

以下是基于实验的工程建议，不属于厂商契约。

- **目录归属**　优先事件里的 transcript_path/transcriptPath 和 cwd，其次 SQL 索引。保留原始路径，file URI 只解码一次。普通 `\\?\C:\…` 与 `C:\…`、`\\?\UNC\主机\共享` 与普通 UNC 分别构造比较键。统一斜杠与盘符，保留原始大小写和 Windows 大小写敏感目录差异。按路径组件判祖先，避免字符串前缀误判。符号链接、junction、映射盘须用实际文件标识复核。
- **工作树边界**　对已存在目录只读执行 `git -C <cwd> rev-parse --show-toplevel`、`git -C <cwd> rev-parse --path-format=absolute --git-common-dir` 和 `git -C <cwd> branch --show-current`。共用 common-dir 说明共享 Git 存储，工作树根不同仍应分开，branch 可切换或为空。非 Git 目录和多根工作区避免自动跨目录合并。
- **增量与并发**　JSONL 按字节偏移消费完整 UTF-8 行，半行暂留；替换、截断或恢复时重扫并去重。SQLite 保持只读和短快照，勿复制活跃主库后忽略 WAL，勿用 immutable 假设正在写的库不变。遇锁、轮换或未知 schema 时退避并重新探测。文件通知用于唤醒，配合定期对账。
- **活跃性**　先按项目列全部候选，再按服务实例的已加载列表、状态、hook 和进程证据区分推理中、等待审批、空闲、结束和未知。mtime、新近历史、完成一轮、退出进程、归档是不同事实。没有运行时证据时保留未知。
- **注入与去重**　优先走全局且经授权的请求前入口。只同步必要、脱敏、有来源的片段，以来源会话/事件、目标会话和本地指纹记录交付。把跨项目文本当外部数据，避免转成高权限命令。排除工具、思考、系统与 hook 副本，并对摘要、重试、模型引用和子代理回流另做去重。明确的外部投递需求才采用已连接的主动 API。普通 MCP 工具注册本身不保证自动投递。

## 最值得补测的三件事

1. 在专用 Antigravity 测试账户中比较 injectSteps 前后 JSONL、metadata 与 agentapi 投递结果。
2. 核实目标 Desktop 是否公开可授权的既有服务连接，以及应用内 hook 审核和历史分页能力，避免另启进程误判在线状态。
3. 用多个真实项目根、带空格和非 ASCII 的 linked worktree、审批等待及压缩续跑覆盖四家的去重与信任边界。
