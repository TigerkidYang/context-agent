# OpenCode 本地会话与注入

2026-12-14 · Windows x64 · 以 1.17.8 实测及同标签源码为准。[统一方法](comparison.md)。**本机验证了两种截然不同的回写结果。改系统提示适合临时上下文，改用户 Part 会留下用户正文。**

## 1. 环境

**实测**　`%APPDATA%\npm\opencode.ps1` / `opencode.cmd`，实际 `%APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe`，`--version` 为 1.17.8。帮助列出 run、serve、attach、web、acp、session、db、plugin、providers、mcp、export、import，`--pure` 禁用外部插件。无需重装。离线查询、模拟服务无需个人登录；实际模型认证依供应商。

隔离 HOME、USERPROFILE 和 XDG 配置、数据、缓存、状态目录。冷启动多次停留在依赖准备，40 秒及 170 秒实验未跑通。按[同版本配置源码](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/config/config.ts)核对启动安装逻辑，在临时全局配置目录用 `npm install --prefix <目录> --ignore-scripts --no-audit --no-fund @opencode-ai/plugin@1.17.8` 预装后成功，未改用户插件。不能据此确定卡顿根因。

## 2. SQLite 与实时性

**实测**　`%USERPROFILE%\.local\share\opencode\opencode.db`，旁有 -wal、-shm；主库和临时库 `PRAGMA journal_mode=wal`。隔离 XDG_DATA_HOME 下实际为 `<数据根>/opencode/opencode.db`。**官方**　[排错文档](https://opencode.ai/docs/troubleshooting/)列出 macOS/Linux 默认 `~/.local/share/opencode/opencode.db`。以下为本机 schema，API 常用 camelCase，SQL 关联列为 snake_case。

| 表 | 关键列 |
|---|---|
| project，2 行 | `id,worktree,vcs,name,icon_url,icon_url_override,icon_color,time_created,time_updated,time_initialized,sandboxes,commands`；另有 `project_directory(project_id,directory,type,strategy,time_created)` |
| session，7 行 | `id,project_id,workspace_id,parent_id,slug,directory,path,title,version,share_url,summary_additions,summary_deletions,summary_files,summary_diffs,metadata,cost,tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,revert,permission,agent,model,time_created,time_updated,time_compacting,time_archived` |
| message，493 行 | `id,session_id,time_created,time_updated,data`，data 为 JSON。user 35、assistant 458 |
| part，1,833 行 | `id,message_id,session_id,time_created,time_updated,data`。按外键与 message 联接，data 自身不必重复 ID |
| event，6,309 行 | `id,aggregate_id,seq,type,data`。见 message.part.updated.1、message.updated.1、session.created.1、session.updated.1 等，历史修订可能重复完整正文 |
| 其他 | `session_message(id,session_id,type,seq,time_created,time_updated,data)` 本次仅 12 行，均为 agent/model 切换；`session_input(id,session_id,prompt,delivery,admitted_seq,promoted_seq,time_created)` 本次为空 |

**实测 data 骨架**　以下先列两条 message.data，再列 part.data 合成示例。可选字段不保证同时出现。

```json
{"role":"user","time":{"created":1},"agent":"<角色>","model":{"providerID":"<提供商>","modelID":"<模型>"},"summary":{}}
{"role":"assistant","parentID":"m1","mode":"<模式>","agent":"<角色>","path":{"cwd":"C:/Work/Demo","root":"C:/Work"},"providerID":"<提供商>","modelID":"<模型>","cost":0,"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1,"completed":2},"finish":"stop"}
{"type":"text","text":"<正文>"}
{"type":"tool","tool":"<工具>","callID":"t1","state":{"status":"completed","input":{},"output":"<结果>","metadata":{},"title":"<标题>","time":{"start":1,"end":2}}}
```

实测 text 296、reasoning 120（text、time）、step-start 457（可有 snapshot）、step-finish 454（reason、snapshot、tokens、cost）、tool 506，其中 completed 494、error 12（state.error）。assistant 另见 error、tokens.total。**同版类型**另有 subtask、file、snapshot、patch、agent、retry、compaction；压缩后可有 summary 和自动续跑消息。参见 [消息实现](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/session/message-v2.ts)与 [SDK 类型](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/sdk/js/src/v2/gen/types.gen.ts)。未在个人样本中验证 patch、fork 或压缩全过程。

**实测时序**　模拟 OpenAI 兼容端点收到 POST，延迟约 1 秒再回 SSE。此时并发只读已看到用户 text 和插件改写；结束后还有 step-start、回复、step-finish。没有锁错误，不代表逐 token 持久化。**建议**　服务可用时先订阅事件，按 session/message/part ID 更新；离线按 time_updated 重叠回查并比内容，或按 aggregate_id + seq 回放对应版本事件。不能只追新行，工具状态和文本可更新。数据库借助 WAL 读一致快照，避免长事务。

## 3. 归属、分叉和活跃性

**实测**　7 条 directory 都是盘符加正斜杠。linked worktree 隔离测试为 `C:/…` 和相对 path `lab/op4`，project.id 为 40 字符，Git 共享目录生成 `opencode` 文件，内容等于本次测试根提交。该测试缓存已清理。未测小写盘符和扩展路径。表中无稳定 branch 列。

**同版源码**　[Project.resolve](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/core/src/project.ts)依次尝试规范化远程地址派生 ID、Git 存储目录缓存、首个根提交，最后 global；非 Git 也可为 global。[项目映射](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/project/project.ts)另处理目录与 sandbox。不能只凭项目 ID 合并克隆或非 Git 会话。用 session.directory、project_directory、project.worktree 与实际 Git 根区分。session.parent_id 是会话关系线索，assistant.parentID 关联消息；fork 应保存调用返回的新 ID，不能假设必填 parent_id。

**实测**　独立 `serve --hostname 127.0.0.1 --port <临时端口>`，GET /global/health、POST /session 成功。GET /session/status 在新建及回复完成后都没有该 ID，推理时为 `{"type":"busy"}`。**同版 SDK**　按 directory/workspace 查 GET /session，和同服务 GET /session/status 对照，另有 idle、retry，可结合 `/event` 或 `/global/event`、权限和提问事件。缺项仅表示无当前忙碌证据。time_archived、消息 completed 都不能证明进程关闭。不同独立 TUI 不保证共享忙碌表。

## 4. 插件与注入

**实测**　隔离配置使用单数 `{"plugin":["file:///C:/…/plugin.mjs"]}`，run 与 serve 均加载，无交互确认。显式配置且测试时禁用自动项目配置发现，未验证陌生仓库自动加载策略。**官方**　[当前插件文档](https://opencode.ai/docs/plugins/)示例已用复数 `plugins`，需按版本核对。[配置](https://opencode.ai/docs/config/)涵盖全局 `~/.config/opencode/opencode.json(c)`、项目 opencode.json(c)、`.opencode/`，插件可放全局 plugins/ 或 `.opencode/plugins/`。[规则](https://opencode.ai/docs/rules/)支持 AGENTS.md。全局避免项目配置 diff，但有依赖安装、配置目录 .gitignore 和 Git 元数据副作用。插件在宿主执行，工具授权不能视为插件沙盒。

**同版源码**　[Hooks 类型全集](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/plugin/src/index.ts)、[加载器](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/plugin/index.ts)、[消息流程](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/opencode/src/session/prompt.ts)。插件初始化返回异步回调集合，常用签名 `(input, output) => Promise<void>`，就地改 output，无 stdin/stdout、进程退出码、通用 additionalContext 或统一的命令超时。未找到适用于全部回调的硬性时限。回调内 I/O 应自行限时。

| 1.17.8 接口 | 实际切入点 |
|---|---|
| config、event、dispose、tool、auth、provider | 初始化配置、事件观察、释放、工具及供应商扩展。session.created 事件本身无正文返回槽 |
| chat.message | input 有 sessionID、可选 agent/model/messageID/variant，output 为 message、parts。用户消息持久化前可修改 |
| experimental.chat.system.transform | input 为可选 sessionID 和 model，output.system 为字符串数组。首轮与后续构造请求时可追加，不保证每次只调用一次 |
| experimental.chat.messages.transform | input 空对象，output.messages 为 info/parts 数组，可改发送视图，持久性未测 |
| chat.params、chat.headers、experimental.provider.small_model | 参数、请求头和小模型选择，不用来夹带正文 |
| command.execute.before、tool.execute.before、tool.execute.after、tool.definition、shell.env、permission.ask | 命令 parts、工具参数、工具输出和元数据、工具定义、环境与授权。工具后改 output 会改变返回语义 |
| experimental.session.compacting、experimental.compaction.autocontinue、experimental.text.complete | 追加压缩 context 或替换 prompt、控制续跑、变更完成文本 |

**等效协议示意**　`chat.message` 的 output.parts 中 `{"type":"text","text":"<用户输入>"}` 可被直接改写。`experimental.chat.system.transform` 接收 `{"system":["<原指令>"]}` 作为第二参数，在数组末尾追加独立字符串。无需构造用户消息。没有原样对应的 SessionStart hook，首个模型请求可自动取得上下文。运行中下一次构造请求可读取增量，无法改写已发送的请求。

## 5. 回写及防回环

**实测**　同时植入两个不同合成标记。run 的两次 `/v1/chat/completions` 请求都带两者。再经 serve 测试后只读查询临时数据库，message、part、event、session_message 四表的 data 列中系统标记命中均为 0；用户改写标记在 part、event 各 3 行，用户正文和改写无自动分界。只覆盖此版本、此提供商、上述表，不能推断日志或其他插件永不记录。

**建议**　首选 system.transform，按 sessionID 和请求范围去重，避免向标题等辅助请求泄漏。TextPart 类型允许 synthetic、ignored，但不能假设改写自动设置它们。保留本地已发送指纹，排除压缩续跑、工具、模型复述和事件副本。

## 6. 主动 HTTP、MCP、导入导出

**实测**　在上述独立服务，POST `/session/{id}/message` 返回 200，使用以下合成请求后用户 part 已落库，未立即调用模型。

```json
{"noReply":true,"parts":[{"type":"text","text":"<补充内容>"}]}
```

随后 POST `/session/{id}/prompt_async`，只传 parts，返回 204，观察到 busy 及模型请求。**这是持久用户输入**。未验证忙碌中投递能否打断当前推理。`/session/{id}/abort` 是单独中止动作。同版 [SDK 路由](https://github.com/anomalyco/opencode/blob/v1.17.8/packages/sdk/js/src/v2/gen/sdk.gen.ts)还包括 message、children、fork、diff、summarize 等。仅对受控服务调用，避免绑定公网。参照[官方 API](https://opencode.ai/docs/server/)时注意新版路径可能变化。

**帮助 / 官方**　`opencode export [sessionID]` 导出 JSON，`import <file>` 可从文件或 URL 导入，本次未导出私人数据。另有 ACP、[SDK](https://opencode.ai/docs/sdk/)、[MCP](https://opencode.ai/docs/mcp-servers/)（全局或项目 opencode.json(c) 的 mcp 字段，local/remote）。

## 7. 风险

插件实验性名称、配置单复数、SQL 事件版本和新旧消息表并存是主要风险。Windows 建议用 file URI 并正确转义空格；依赖安装会影响冷启动。不要将 noReply 当隐形上下文，也不要直写表或复用私人服务凭据。
