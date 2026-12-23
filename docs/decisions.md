# Project Decisions (ADR Log)

本文档持续记录项目已经拍板的架构、产品与工程决策，避免重复讨论。

---

## D1. 首期目标 Coding Agent（已定）
- **决策**：聚焦以下 4 个目标 Agent：
  1. **Claude Code**
  2. **Codex**（CLI & Desktop）
  3. **Antigravity**
  4. **OpenCode**
- **依据**：已完成四家本机实测与官方文档核查，详见 [横向对比](research/comparison.md)。

---

## D2. 跨平台策略：Windows + macOS（已定）
- **决策**：项目必须同时支持 Windows 与 macOS（以及 Linux）。
- **在无实体 Mac 下的工程保障**：
  1. **薄平台适配层**：将默认路径、路径规范化（`\\?\`、`file://` URI、symlink）、Shell Hook 包装、文件监听收口到独立适配层，核心逻辑完全平台无关。
  2. **GitHub Actions `macos-latest` CI**：利用开源仓库免费的 Apple Silicon Runner 跑单元测试，并复用「隔离目录 + 本地模拟模型端点」方案对 Claude Code / Codex / OpenCode CLI 做真实 macOS 端到端实测。
  3. **Desktop App 差异兜底**：CI 无法测到的 GUI Desktop 差异，通过内置诊断命令（`doctor`）+ 社区反馈 / 按需云端 Mac 验证补齐。

---

## D3. 核心技术栈：TypeScript + Node.js（暂定主选，待进入编码前复核）
- **决策**：选用 **TypeScript + Node.js（ESM）** 作为主实现栈。
- **核心理由**：
  1. **零门槛跨平台分发**：一套代码跑通 Windows / macOS / Linux，直接通过 `npm` / `npx` 安装，彻底绕开原生二进制的 macOS 交叉编译与 Apple Notarization 公证门槛。
  2. **生态与同构优势**：OpenCode 插件原生为 JS/TS；MCP SDK、LLM SDK、文件监听、SQLite 读取生态成熟；未来 Web UI 前端与后端完全同构、共享类型。
  3. **强类型适配**：适合把四家差异较大的本地 Transcript / SQLite Schema 收敛到严谨的统一事件模型。
- **性能边界约束**：Hook 触发脚本必须保持极薄（无重依赖，直接读预生成的本地上下文文件或连本地 Daemon），保证每次 `UserPromptSubmit` / `PreInvocation` 调用低延迟、无感。

---

## D4. 产品核心方向（已确立原则）
- **决策**：工具本身是一个独立运行的 **Unus**，不做纯被动式向量 RAG。
- **核心方向**：统一采集四家本地 Transcript 只是基础；核心价值在于让 Unus 自主做**文档工作**、自主判断跨 Session 关联，并在合适的时机将相关上下文主动、无感地注入到正在工作的 Session 中。
- **实施原则**：优先走四家已支持的“下一次模型请求前”无感入口（Hook / 插件），配合严格的防回环机制（本地发送指纹 + 平台特征过滤）。

---

## D5. Unus 模型接入与核心架构基线（已定）
- **模型接入（三协议 + 多订阅/额度通道，详见 [model-providers.md](research/model-providers.md)）**：
  - 数据全程 Local-first（无云端同步、无向量库），底层仅维护 **3 种标准 HTTP 协议**（`OpenAI Chat Completions`、`OpenAI Responses`、`Anthropic Messages`）覆盖绝大多数后端。
  - **P0 首期入口**：① **Sign in with ChatGPT (SIWC)**（官方开源本机 OAuth PKCE）；② **本地模型**（Ollama / LM Studio / llama.cpp / vLLM）；③ **自有 API Key / 兼容地址**（OpenAI、Claude 及 Max/Ultra/Team 月度抵扣、Gemini 及 AI Pro 抵扣/免费层、OpenRouter、OpenCode Zen/Go、国内各家标准开放平台、企业网关）。
  - **P1 扩展**：官方 `codex exec` / `app-server`、GitHub Copilot 官方 SDK、OpenRouter PKCE、云厂商身份（Bedrock / Vertex / Azure Entra）。
  - **红线规避**：明确不做搬运他人 `auth.json`、Claude/Antigravity OAuth 转 API、受限 Coding Plan 后台自动化调用。
- **数据与文档分层**：SQLite（7 组/8 张核心表，负责游标、统一事件、文件触达、轻量知识索引与注入防回环账本）+ 项目独立 Markdown 文档（5 类清晰文档，不污染目标仓库 Git）。
- **自身上下文管理**：采用**无状态短任务唤醒**（每次从空窗口启动）+ 固定 Token 硬预算（轻判断 ≤4K / 整理 ≤12K）+ 受控只读按需取证，杜绝自身 Context Window 随项目周期膨胀或摘要腐化。
- **详细设计**：见 [统一数据模型](design/unified-data-model.md) 与 [系统架构与工作流](design/unus-architecture.md)。

---

## D6. 双通道交互与四家差异化接入策略（已定）
- **双通道互补**：
  1. **主动无感注入（Push，主通道）**：后台自主检测、判断并预编译，在下一次模型请求前无感交付。
  2. **自主按需查询（Pull，补充通道）**：允许 Coding Agent 在需要深入追查历史决策、其他会话进展或文件改动背景时，主动查询统一历史与项目知识（返回高信噪比 `TurnView` / 文档条目，而非原始噪声，也不走劣质向量 RAG）。
- **不强行一刀切，按四家原生能力分别选最优接入形态**（底层共用同一套 Daemon 本机 IPC）：
  - **Claude Code**：Push 用全局 `SessionStart` / `UserPromptSubmit` 极薄 Hook；Pull 用极薄本地 stdio MCP Server（`~/.claude.json`）。
  - **Codex**：Push 用全局 `hooks.json` 极薄 Hook（`/hooks` 信任）；Pull 用极薄本地 stdio MCP Server（`~/.codex/config.toml`）。
  - **OpenCode**：Push 与 Pull 可统一收口在全局 ESM 插件中（Push 用 `experimental.chat.system.transform`，Pull 直接通过插件 `tool` 接口注册原生工具，也兼容 MCP）。
  - **Antigravity**：Push 待实测验证后用全局 `hooks.json`（`PreInvocation` / `SessionStart`）；Pull 用极薄本地 stdio MCP Server（`~/.gemini/config/mcp_config.json`）。
  - **通用兜底**：同时提供 `unus query` CLI 子命令。

---

## D7. 核心 Agent 通用治理基线（Opt-in 白名单 + 冷启动基线 + 无损防膨胀，已定）
- **显式项目白名单（Opt-in）**：通过 `<dataDir>/config.json`（配合 `project add / list / remove` CLI）明确配置纳入管理的项目路径（支持多目录/worktree）与参与的 Agent 列表；**未配置的项目或未勾选的 Agent 彻底不可见**（不采集、不入库、不烧模型、不注入），保障隐私与额度安全。
- **冷启动零盲飞**：项目存在 `OVERVIEW.md` 时，后台维护一份项目级冷启动基线；新会话首次触发 `SessionStart` / `PreInvocation` 且 `cwd` 命中已配置项目时，直接 0 等待领取并记防重，无需等到第 2 轮。
- **`OVERVIEW.md` 无损防膨胀**：不粗暴截断，当 `OVERVIEW.md` 超过约 5,000 字符时，引导 Unus 将历史/模块长细节下沉至专题文档，在 `OVERVIEW.md` 中完整保留生效中的核心目标、硬约束与专题索引，确保不牺牲效果。

---

## D8. 多基准评估驱动的核心交付与记忆纯度基线（已定）
- **可信中立的注入信封（防 Prompt Injection 误判）**：统一使用 `<unus-note id="..." fp="..." source="local-project-memory">` 信封，在头部明确说明来自 Unus 外部记忆库而非仓库文件、且新版本覆盖旧版本；严禁将内部记忆文件名（`decisions.md` / `OVERVIEW.md` / `index.md`）当作仓库文件引用或暴露给目标 Agent。
- **低延迟整理与原子作废**：仅对已完结轮次（`turn.complete`）触发整理，避免未完结 `user_input` 占锁；预注入 `OVERVIEW.md` 与 `decisions.md`（≤6,000B）、采用 8 位短出处 `(ref: xxxxxxxx)` 压缩文档体积、跳过写入后的无意义确认轮次，并为 OpenAI 推理模型默认 `reasoning.effort = "low"`（支持 `UNUS_OPENAI_REASONING_EFFORT` 覆盖）；任意文档写入同事务原子作废该项目所有未领取的旧 `ready` Brief；`claim` 在同项目整理/简报进行中时通过前导空白保活并短时等待（最多 7s，Hook 首字节超时 500ms，离线仍 <100ms 静默退出）。
- **契约保真与信号纯度**：`curate` 严禁将单会话私有分工范围记为全局约束，更新专题文档时非破坏性保留其他会话仍生效的契约并逐字保留请求头/端点/字段名/错误码；`briefSession` 严禁复读目标会话自身的 `recent`，上限放宽至 1,000 字符（冷启动 700 字符）以完整传递多字段契约修订；后台推理推荐使用完整版 `gpt-5.4` 以避免小模型在复杂 `supersede` 时序上的反转。

---

## D9. 桌面端 App 架构（Electron 薄壳 + 本地回环控制面 API/SSE，已定）
- **形态与解耦**：核心库（`src/`）继续保持零外部运行依赖；新增轻量 `node:http` 回环控制面（`127.0.0.1` + Token 鉴权 + SSE 实时事件流，端口/地址写入 `<dataDir>/run/ui.json`）。桌面端放在独立 `desktop/` 子目录（Electron 薄壳 + `electron-builder` 双平台 Windows/macOS 打包），提供系统托盘常驻、原生目录选择器与自动托管/连接本地 Daemon。
- **视觉与可视化基线**：严格采用 DevTools / Honeycomb 风格的克制中性深色实时多泳道轨迹（4 Agent + Unus 实时生长时间轴，直观展示回合、采集、整理、作废、简报待领取/已领取生命周期）+ 下方活动/简报/采集轮次与实时记忆文档编辑双栏；严禁发光圆球或装饰性科幻动效。

---

## D10. 四个智能体的推送与按需查询（已实现）

- Claude Code、Codex 和 Antigravity 通过 Hook 领取简报。OpenCode v1 插件通过 `experimental.chat.system.transform` 注入简报，并提供列出文档、读取文档和搜索历史三个原生工具。
- 四个宿主共用零外部运行依赖的 stdio MCP 服务。除上述三项操作外，MCP 还可列出最近会话。推送依赖运行中的守护进程，查询可直接读取本地数据。
- 查询层每次调用都重新核对项目授权和宿主智能体白名单，并对返回的文本进行密钥脱敏。撤销项目授权后，后续查询即被拒绝。
- 桌面端 Hook / MCP 抽屉按宿主展示可复制的推送和查询配置，与 CLI 的 `hooks-config`、`mcp-config` 共用生成逻辑。用户自行合并到宿主配置。

## D11. 品牌定名为 Unus

项目从 Context Agent 更名为 **Unus**。名字取自荣格讨论的 *Unus Mundus*（一个世界），也借用了“集体潜意识”的意象。不同的 Coding Agents 各有独立的会话，却能共享同一项目中积累的经验与决策。

英文标语为 “The collective unconscious for your coding agents.”，中文标语为“为你的 Coding Agents 打造的集体潜意识。”。命令、包名和 MCP 服务名统一为 `unus`，默认数据目录为 `~/.unus`，环境变量使用 `UNUS_` 前缀。
