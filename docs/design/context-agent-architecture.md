# Context Agent v1 系统架构与工作流（精简定稿）

本文定义 Context Agent 的文档体系、事件驱动节奏、Session 认知追踪、主动无感注入与自身 Context Management，配套[统一数据模型](unified-data-model.md)。

---

## 1. 整体架构：后台异步整理 + 前台零推理秒领

```text
四家 Agent 本地 Transcript / SQLite（只读监听）
                    ↓
      [采集与归一化层]（纯程序，零 LLM）
   路径规范化 · 四家映射 · 回声过滤 · 写 SQLite
                    ↓
        [事件路由器 & 轻量内存队列]
         ↙                       ↘
  [文档整理循环]              [注入准备循环]
  短任务唤醒 Context Agent    匹配受影响活跃 Session
  更新 Markdown 项目文档       生成精简注入包（<=600 tok）
         ↘                       ↙
         SQLite 索引 & injections(state='ready')
                    ↓
   用户下一次请求 → 极薄 Hook / OpenCode 插件 → 本机 IPC（<50ms）
                    ↓
        校验状态 & 原子领取（ready → claimed）
                    ↓
      返回精简上下文（或空操作），绝不阻塞宿主
```

### 核心约束
1. **前台绝不跑推理**：Hook / 插件触发时只做一次本机 IPC 领取已准备好的 `ready` 包；没有包或后台未启动直接返回空操作，**永不阻塞用户提问**。
2. **模型接入开放可配置**：支持用户配置任意标准 OpenAI / Anthropic 兼容 LLM API（也兼容本地 Ollama / vLLM 等本地端点），**不锁死本地权重子进程**；数据本身全程 Local-first，无任何云端同步服务或向量数据库。
3. **默认范围安全**：跨项目永不自动传播；同一仓库的不同 Git Worktree 默认隔离，仅明确适用于全项目的约束/决策才跨 Worktree 共享。

---

## 2. 项目文档体系与整理规则

### 2.1 文档目录（每个项目独立，仅 5 类文件）

存放在 `~/.context-agent/projects/<projectId>/`，**不写入或污染目标项目的 Git 仓库**：

```text
projects/<projectId>/
  index.md          # 项目目标、核心约束与主题目录（由程序自动生成，纯导航）
  decisions.md      # 用户明确拍板的需求与架构决策
  topics/<slug>.md  # 按模块/主题维护的技术事实与已验证结论
  failures.md       # 失败尝试、踩坑原因与适用前提
  active.md         # 当前各活跃 Session 的目标、进展、阻塞与未决问题
  archive.md        # 被取代（superseded）或归档的旧条目
```

### 2.2 条目格式（人类友好 + 机器可解析）

放弃冗长的机器 JSON 注释，采用清晰、易读且便于模型稳定输出的 Markdown 块结构：

```markdown
## [D17] 导出接口空结果返回空数组
- **Status**: active
- **Scope**: project (all worktrees)
- **Files**: `src/export.ts`
- **Source**: `sA/e81` (2026-12-14)
- **Supersedes**: `D17@1`

用户明确决定所有分支的导出接口在无结果时返回 `[]`，取代此前允许返回 `null` 的约定。
```

### 2.3 信息分级与防幻觉规则

| 类别 | 准入门槛 | 传播权限 |
|---|---|---|
| **decision** | 必须能追溯到真实 `user_input`（非模型建议、非猜测） | 高优先级传播给受影响 Session |
| **fact** | 必须有可核对的文件读取、命令退出码或测试结果支撑 | 仅向涉及相关文件/模块的 Session 传播 |
| **failure** | 必须有实际执行失败记录及前置条件 | 仅在目标 Session 触及相同模块/方案时警示 |
| **question** | 未决分歧或待确认假设 | 仅在存在直接冲突时提示“待确认”，不替用户拍板 |
| **work** | 某活跃 Session 正在改什么、阻塞在哪 | 仅用于任务接续（Handoff）或同文件并发冲突提醒 |

- **原子写入**：更新 Markdown 时采用 `写入同目录临时文件 → rename 原子替换`，随后同步更新 SQLite `knowledge_items` 索引（`knowledge_items` 可随时从 Markdown 全量重建，无需跨介质 2PC 事务）。
- **冲突与取代**：新用户决定覆盖旧决定时，旧条目移入 `archive.md` 并记录 `Supersedes`；同级证据矛盾时标 `conflict` 并撤下对应待发包，直到新用户裁决或测试结果出现。

---

## 3. 事件驱动机制与整理节奏

放弃复杂魔法权重与分布式租约，采用单进程 **3 级事件驱动 + 简单防抖**：

| 级别 | 触发事件 | 执行方式 |
|---|---|---|
| **P0 纯程序（0 LLM）** | 采集新行、文件读写意图、心跳、回声过滤、包领取、文件变化导致旧包失效、`clear`/`compact` 递增 `epoch` | 实时同步写 SQLite，更新 `file_touches` 与 `sessions.focus` |
| **P1 增量判断与整理** | ① 新用户输入（含需求/纠正）；② 回合结束且有新文件改动/失败结果；③ 跨 Session 触达同一文件或依赖模块 | 按 `(projectId, sessionId)` 做 **2–3 秒防抖合批**，唤醒短任务 Context Agent：更新受影响文档，并评估是否需要为其他活跃 Session 编译注入包 |
| **P2 空闲维护** | 项目空闲超过 5 分钟，或某文档超过 40 条活跃记录 | 清理过期 `active.md` 条目、合并重复主题、将 `superseded` 移入 `archive.md` |

- **并发控制**：同一项目同一时间只跑 1 个整理任务（简单内存锁 + 脏标记，处理期间有新事件则完成后再跑下一批）；全局默认并发上限 1–2 个推理任务，避免并发爆炸。

---

## 4. Session 认知追踪与主动注入决策

### 4.1 如何判断一个 Session「知道什么 / 不知道什么 / 需要知道什么」

每个活跃 Session 在 `sessions.focus_json` 和 `injections` 中维护三类客观事实：
1. **它正在做什么（Focus）**：最近 1–3 轮的用户意图 + 近期触达的文件路径列表（来自 `file_touches`）+ 关联主题。
2. **它已经知道什么（Coverage）**：
   - 它自己产生或亲眼读过/改过的事件（`authored / observed`）；
   - 本系统在当前 `epoch` 下已经为它交付过的 `fact_keys`（查 `injections` 表）。
3. **它可能不知道且需要知道什么（Gap）**：
   - 通过 `file_touches` 与 `knowledge_items(files, topics)` 精确反查：找出**其他 Session 产生的新决策/事实/失败/并发修改**，且该 Session 尚未覆盖的条目。
   - **过滤条件**：目标 Session 必须处于活跃或近期在线（30 分钟内有活动）；没有直接文件/模块/任务交集的 Session 直接跳过，**绝不按仓库广播**。

### 4.2 注入决策与预编译包（Packet）

唤醒轻量判断时，给 Context Agent 一个明确的问题：
> **“如果目标 Session 不知道这条变化，它接下来会犯什么错或重复做什么工？”**

- 说不出具体影响 → **保持沉默**（宁缺毋滥）。
- 确有影响 → 预编译 1 个精简包写入 `injections(state='ready')`：
  - 每个活跃 Session 至多保留 1 个 `ready` 包（新包直接覆盖失效旧包）；
  - 最多包含 3 条高价值变化，总长度严格控制在 **≤ 600 tokens**；
  - 标明来源、适用范围及“外部参考背景，非用户指令”边界，TTL 默认 10 分钟。

示例注入包：
```text
[CA id=P83 fp=6d9f2a]
以下为项目其他会话产生的相关背景（仅供参考，不覆盖当前用户直接指令）：
- [决定 D17] 导出接口在无结果时统一返回 []（不再返回 null），影响当前调用方空值判断。来源：sA/e81
[/CA]
```

### 4.3 四家注入落地与防回环闭环

- **Claude Code**：全局 `~/.claude/settings.json` 配 `SessionStart` + `UserPromptSubmit` 极薄 Hook，返回 `hookSpecificOutput.additionalContext`（实测已验证）。
- **Codex**：全局 `$CODEX_HOME/hooks.json` 配 `SessionStart` + `UserPromptSubmit`（需用户通过 `/hooks` 确认信任，实测 CLI 已验证；Desktop GUI 信任状态由 `doctor` 检测）。
- **OpenCode**：全局插件仅在 `experimental.chat.system.transform` 回调中向 `output.system` 追加一条字符串（实测不污染数据库，禁止改写 `chat.message`）。
- **Antigravity**：**v1 初期默认只读**；待在隔离测试环境实测确认 `~/.gemini/config/hooks.json` 的 `PreInvocation`（`injectSteps.systemMessage`）回写行为后再开启写路径。

**防回环铁律（三道闸门）**：
1. **先记账再发出**：领取时在单次 SQLite 事务内完成 `ready → claimed` 并固化 `fingerprint` 与 `fact_keys`，然后才返回给 Hook。
2. **采集端双重过滤**：平台专用字段（Claude 的 `hook_additional_context`、Antigravity 的 `SYSTEM_MESSAGE`）+ 本地 `fingerprint` / `fact_key` 匹配，命中即标 `origin='injected'`，不进入 `digest`。
3. **阻断二次派生**：回声、模型对注入内容的复述、摘要均不能升级为新的 `decision` 或触发新一轮传播。

### 4.4 补充通道：Coding Agent 自主查询（Pull）与四家差异化交互

主动注入只推送“高确定性、不看会踩坑”的极精简增量；当 Coding Agent 需要主动深挖历史原因、查看其他 Agent 最近做了什么，或查询某个文件的跨会话背景时，通过 **Pull 通道**按需查询。

#### 暴露的 4 个极简只读工具（统一走 Daemon 本机 IPC）
1. `search_context(query, files?)`：优先匹配当前项目的 Markdown 文档（`decisions` / `topics` / `failures` / `active`），再按关键词与文件路径检索 SQLite `events` / `file_touches`，返回带来源引用的精简条目（不做向量库）。
2. `list_sessions(limit?)`：列出当前项目下其他 Agent 的活跃与近期 Session 及其目标摘要。
3. `get_session_turns(sessionId, limit?)`：返回指定 Session 的高信噪比 `TurnView`（已过滤 thinking 与工具噪声）。
4. `ask_context_agent(question)`（可选）：针对复杂历史问题，直接向 Context Agent 发起一次无状态短任务咨询，由它自行翻阅文档与历史后返回带证据引用的精炼结论，避免污染前台 Coding Agent 的上下文窗口。

#### 四家差异化交互矩阵（不强行一刀切）

| Agent | 主动注入（Push） | 自主查询（Pull） | 说明 |
|---|---|---|---|
| **Claude Code** | 全局 `settings.json` 极薄 Hook（`SessionStart` / `UserPromptSubmit`） | 极薄本地 stdio MCP Server（`~/.claude.json`） | Hook 与 MCP 均走本机 IPC，互不干扰 |
| **Codex** | 全局 `hooks.json` 极薄 Hook（须 `/hooks` 信任） | 极薄本地 stdio MCP Server（`~/.codex/config.toml`） | CLI / Desktop 共用同一 MCP 配置 |
| **OpenCode** | 全局 ESM 插件（`experimental.chat.system.transform`） | **同一插件直接通过 `tool` 接口注册原生工具**（亦兼容 MCP） | 一份插件同时覆盖 Push + Pull，无需额外配 MCP |
| **Antigravity** | 全局 `hooks.json`（`PreInvocation` / `SessionStart`，实测回写后启用） | 极薄本地 stdio MCP Server（`~/.gemini/config/mcp_config.json`） | 在写路径实测完成前，Pull 通道可率先独立可用 |
| **通用兜底** | — | `context-agent query` CLI 子命令 | 无 MCP 环境下也可通过终端查询 |

> **防回环说明**：Pull 工具返回的查询结果作为普通 `tool_result` 出现在宿主 transcript 中，采集层按 `tool_name`（或结果标记）识别并归入 `visibility='index'`，避免被重复采集为新事实。

---

## 5. Context Agent 自身的 Context Management（防爆炸与防腐化）

这是本系统长期稳定运行的核心保障。Context Agent **绝不是一条无限增长的长会话**：

1. **无状态短任务唤醒**：
   - 每次整理或注入判断都从一个**全新的空 Context Window** 启动，任务结束即丢弃所有临时推理草稿，只保留落盘的 Markdown 文档与 SQLite 状态。
   - 无论项目运行了 3 天还是 1 年、积累了 10 个还是 500 个 Session，**单次推理的输入规模始终恒定**。
2. **严格分层加载 + 硬 Token 预算**：
   - **默认上下文只带 4 样东西**：任务规则 + `index.md` 导航 + 本次增量 `TurnView`（最多 3 轮）+ 精确命中的相关条目正文（最多 4–6 条）。
   - **硬预算上限**：
     - 注入判断任务：累计输入 **≤ 4,000 tokens**，输出 ≤ 512 tokens；
     - 文档整理任务：累计输入 **≤ 12,000 tokens**，输出 ≤ 1,536 tokens。
   - 超预算时按主题/回合分片处理，绝不靠拉大窗口硬塞。
3. **受控只读取证工具（按需拉取）**：
   - 当增量视图信息不足时，Context Agent 只能调用极简只读工具按需补查：`read_doc(relpath)`、`read_turn(sessionId, turnId)`、`read_file(worktreeId, relpath, range)`（单次返回限长 ≤ 800 tokens，最多 3–4 次调用），禁止全量扫历史或执行任意命令。
4. **防摘要滚雪球腐化**：
   - `index.md` 仅由程序从活跃条目标题生成，**永远不把摘要重新当成事实来源去生成下一版摘要**。
   - 所有新增/修改的长期条目必须附带原始 `eventId`；当单篇文档超过 40 条活跃记录时，触发 `P2` 整理，先将 `superseded` / 过期项移入 `archive.md`，必要时拆分为子主题文件，始终保证单页精简。

---

## 6. v1 精简工程结构（TypeScript + Node.js ESM）

```text
src/
  cli.ts                   # start / stop / status / doctor / replay
  daemon.ts                # 单实例常驻进程、调度与优雅退出
  platform/
    paths.ts               # Windows / macOS 路径规范化、URI 解码、默认数据根
    git.ts                 # 只读 Git common-dir / worktree / branch 探测
    ipc.ts                 # Named Pipe (Win) / Unix Socket (macOS) 本机通信
  store/
    db.ts                  # node:sqlite 连接、7 张表迁移与查询
    docs.ts                # 项目 Markdown 读写、原子替换与 index.md 生成
  ingest/
    watcher.ts             # 文件监听 + 定时补查
    claude.ts              # Claude Code JSONL 适配器
    codex.ts               # Codex SQLite + JSONL 互补适配器
    antigravity.ts         # Antigravity JSONL + SQLite 适配器
    opencode.ts            # OpenCode SQLite WAL 适配器
    digest.ts              # 统一事件 → TurnView 聚合与噪声裁剪
  agent/
    provider.ts            # 可配置 LLM API 客户端（OpenAI / Anthropic 兼容）
    runner.ts              # 无状态短任务执行器、Token 预算与只读工具
    curate.ts              # 文档整理与冲突/取代处理
    inject.ts              # Session 认知匹配、注入决策与 Packet 编译
  entry/
    hook.ts                # 极薄 Hook CLI（零重依赖，专供 Claude / Codex / Antigravity）
    mcp.ts                 # 极薄 stdio MCP Server（专供 Pull 自主查询，转发至 Daemon IPC）
    opencode-plugin.ts     # 独立 ESM 插件（专供 OpenCode，同时承载 Push 与 Pull）
  replay/
    offline.ts             # 离线历史回放评测脚本
```

---

## 7. 推荐落地顺序（MVP 里程碑）

1. **Milestone 1：统一采集 + 离线回放验证**
   - 跑通四家只读采集、7 张 SQLite 表、`TurnView` 聚合；
   - 拿本机一个真实项目的历史 Session 按时间顺序离线回放，实测 Context Agent 自主整理的 Markdown 文档质量和预生成注入包的准确率（先验证“大脑”好不好用，不急着动生产 Hook）。
2. **Milestone 2：双 Agent 实时无感闭环**
   - 打通 **Claude Code + Codex**（或 OpenCode）的极薄 Hook + 本机 IPC 领取 + 指纹防回环，在隔离环境跑通「在 A 改需求 → B 下次提问无感收到 → 无回环」全流程。
3. **Milestone 3：四家全覆盖 + macOS CI 验证**
   - 补齐 OpenCode 插件与 Antigravity 隔离注入实测；在 GitHub Actions `macos-latest` 跑通跨平台路径与 CLI 端到端测试。
