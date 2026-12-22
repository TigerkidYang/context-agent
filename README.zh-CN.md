<h1 align="center">Context Agent</h1>

<p align="center">让并行开发同一项目的多个 Coding Agent 在本机共享上下文。</p>

<p align="center">
  <a href="https://github.com/TigerkidYang/context-agent/actions/workflows/ci.yml"><img src="https://github.com/TigerkidYang/context-agent/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI Status" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.22-10B981" alt="Node.js &gt;=22.22" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-38BDF8" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Runtime%20Deps-0-CBD5E1" alt="Zero Runtime Deps" />
</p>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a></p>

<img src="assets/hero-sync.webp" width="100%" alt="Context Agent 读取四个本地会话，将 Claude Code 的「导出结果为空时返回 []」决策写入 decisions.md，仅同步给负责调用方的 Codex。Antigravity 和 OpenCode 继续工作，不受打扰。" />

**当前可用** · 里程碑 1 支持只读采集本机会话并建立离线 SQLite 索引。上图演示规划中的投递流程。当前 CLI 不会安装 Hook 或注入消息。

## 为什么选择 Context Agent？

- **并行开发时，只同步相关决策。** Claude Code 把导出接口的空结果改为 `[]`。负责调用方的 Codex 在下次请求时就需要知道这条约定，负责登录页的 OpenCode 则可以继续工作，不被打扰。
- **让决策有据可查。** 独立的 Context Agent 将跟踪各会话中的变更，主动修订 Markdown 文档并保留来源。开发者可以直接查阅决策及其演变，无需从向量检索返回的片段中拼凑结论。
- **给每次任务设定上限。** 每次判断是否投递、整理文档时，执行器都从空上下文开始，按需读取相关回合。大任务按主题拆分，完整历史留在磁盘上。

## 支持的 Coding Agent

当前版本已包含四种只读采集器。推送和查询两列列出[规划中的接入方式](docs/design/context-agent-architecture.md)，状态列记录[在 Windows 隔离环境中对各宿主的实测结果](docs/research/comparison.md)。

| Agent | 本地存储 | 主动推送 | 按需查询 | 验证状态 |
| --- | --- | --- | --- | --- |
| Claude Code | JSONL | `SessionStart` / `UserPromptSubmit` | stdio MCP | 已在请求中捕获 Hook 上下文 |
| Codex | SQLite + JSONL | 同上，需信任 Hook | stdio MCP | 已捕获受信任 Hook 注入内容 |
| Antigravity | JSONL + SQLite | `SessionStart` / `PreInvocation` | stdio MCP | 已验证实时读取，注入待验证 |
| OpenCode | SQLite WAL | 插件 · `experimental.chat.system.transform` | 原生插件工具和 stdio MCP | 已在系统提示中捕获注入内容 |

## 系统架构

<img src="assets/architecture.svg" width="100%" alt="目标架构包含四种本地采集器、SQLite、Markdown 项目记忆、无状态执行器和推送与查询双通道。" />

四种采集器把事件统一写入七张 SQLite 表，再按回合生成 `TurnView` 摘要。按设计，执行器每次判断投递最多读取 4,000 个 token，整理文档最多读取 12,000 个 token。内容指纹与平台标记共同防止已投递的文本被当成新信息再次收录。

## 快速开始（里程碑 1 — 只读基础）

安装 **Node.js 22.22.0 或更高版本**和 npm 后，在仓库根目录运行以下命令。

```sh
npm install
npm run build
node dist/cli.js doctor
node dist/cli.js ingest
node dist/cli.js inspect
```

1. `doctor` 检查本机有哪些数据源，以及能否读取。
2. `ingest` 读取可用历史，将数据写入 `~/.context-agent/state.sqlite`，并在 `~/.context-agent/projects/` 下创建项目索引。源文件保持不变。用 `ingest --agent codex` 可以只采集 Codex。
3. `inspect` 以 JSON 列出项目和会话。追加 `--turns --limit 5` 可以查看返回列表中首个会话最近的最多五条回合摘要。

索引可能包含私人会话内容，请妥善保存在本机。如需更换存储位置，请为上述三个 CLI 命令传入相同的 `--data-dir DIR`。

## 连接智能体

```sh
node dist/cli.js project add /path/to/repo
node dist/cli.js hooks-config --agent opencode
node dist/cli.js mcp-config --agent codex
node dist/cli.js start
```

两个配置命令都支持 `claude`、`codex`、`antigravity` 和 `opencode`。将输出合并到对应宿主的配置中，保留已有条目。Codex 的 MCP 配置使用 TOML，其余片段均为 JSON。桌面端的 Hook 配置面板也支持逐项复制。

推送需要运行守护进程。OpenCode v1 插件提供三个原生工具，用于列出文档、读取文档和搜索历史。MCP 还支持列出最近会话。每次查询都会检查项目授权，守护进程停止后也可查询。自定义数据目录时，请为各命令传入相同的 `--data-dir`。

```sh
node dist/cli.js query --cwd /path/to/repo --search SQLite --limit 5
node dist/cli.js query --cwd /path/to/repo --doc OVERVIEW.md
```

## 路线图

- ✅ **里程碑 1** · 四家只读采集、SQLite 存储与离线回合查看。
- 🚧 **里程碑 2** · 先用离线回放评估文档质量，再在隔离环境中验证 Claude Code → Codex 的投递与防回环机制。
- 📋 **里程碑 3** · 验证 Antigravity 注入，在 macOS 上测试完整 CLI 流程。

## 文档导航

- [项目概念](docs/concept.md) · [设计决策](docs/decisions.md) · [待决问题](docs/open-questions.md)
- [统一数据模型](docs/design/unified-data-model.md) · [系统架构与工作流](docs/design/context-agent-architecture.md)
- [四家横向对比](docs/research/comparison.md) · [Claude Code](docs/research/claude-code.md) · [Codex](docs/research/codex.md) · [Antigravity](docs/research/antigravity.md) · [OpenCode](docs/research/opencode.md)
- [多后端模型与订阅额度接入调研](docs/research/model-providers.md)

## 许可证

[MIT](LICENSE) © 2026 TigerkidYang
