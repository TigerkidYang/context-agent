<h1 align="center">Unus</h1>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/ci.yml?branch=main&amp;label=CI" alt="CI"></a>
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/desktop-release.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/desktop-release.yml?label=Desktop%20Release" alt="Desktop Release"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-43853D" alt="Node.js 22+">
  <a href="package.json"><img src="https://img.shields.io/badge/Zero%20Core%20Dependencies-2563EB" alt="Zero Core Dependencies"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B" alt="License MIT"></a>
</p>

**为你的 Coding Agents 打造的集体潜意识。** Unus 读取本机会话，用 Markdown 记录项目知识，在其他智能体开始工作或主动查询时提供相关变更。

![Claude Code 将空导出结果改为空数组，Codex 收到更新后的接口约定](assets/hero-sync.webp)

## 桌面应用

通过五条泳道查看四个智能体和 Unus 的实时轨迹。对照时间线检查简报、浏览活动或编辑项目文档。截图中的实时工作区使用合成数据。

![桌面工作区展示两个项目、等待 Codex 领取的简报和 Ledger Service 文档树](assets/desktop-preview.png)

## 智能体支持矩阵

最后一列的命令均以 `unus` 开头。

| 智能体 | 会话采集 | 实时推送（Hook / 插件） | 按需查询（MCP / 工具） | 配置命令 |
| --- | --- | --- | --- | --- |
| Claude Code | JSONL | `SessionStart`、`UserPromptSubmit` | stdio MCP | `hooks-config --agent claude`<br>`mcp-config --agent claude` |
| Codex（CLI 和桌面版） | SQLite + JSONL | `SessionStart`、`UserPromptSubmit`（需授权信任） | stdio MCP | `hooks-config --agent codex`<br>`mcp-config --agent codex` |
| Antigravity | JSONL + SQLite | `SessionStart`、`PreInvocation` | stdio MCP | `hooks-config --agent antigravity`<br>`mcp-config --agent antigravity` |
| OpenCode | SQLite（WAL） | v1 插件 · `experimental.chat.system.transform` | 原生工具 + stdio MCP | `hooks-config --agent opencode`<br>`mcp-config --agent opencode` |

Hook 能否执行取决于宿主版本和权限。Antigravity 的注入效果仍需在真实宿主中验证。

## 快速开始

准备 **Node.js 22.22.0 或更高版本**和 npm。在仓库根目录构建 CLI，注册希望共享上下文的项目。请将示例路径替换为本地项目路径。

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex,antigravity,opencode
unus project list
```

`npm link` 将本地构建的命令加入 PATH。也可跳过此步，用 `node dist/cli.js` 替代 `unus`。新项目默认启用全部四个智能体，可用 `--agents claude,codex` 缩小范围。

### 启动守护进程或桌面应用

```sh
unus daemon
```

守护进程在前台运行，默认仅采集会话，也可用 `unus start` 启动。如需自动整理文档和生成简报，请配置[模型服务](docs/research/model-providers.md)并指定服务启动。例如，设置 `OPENAI_API_KEY` 后运行 `unus daemon --provider openai-responses`。在另一终端执行 `unus status` 查看运行模式。

用 `UNUS_DATA_DIR` 更改默认目录 `~/.unus`，用 `UNUS_UI_PORT` 指定本地界面端口。CLI 也会读取 `UNUS_LLM_PROVIDER`、`UNUS_LLM_MODEL` 和 `UNUS_LLM_BASE_URL`，命令行参数优先。自定义网关密钥使用 `UNUS_API_KEY`，推理强度使用 `UNUS_OPENAI_REASONING_EFFORT`。

桌面应用会连接现有守护进程，未运行时会在本机启动一个。在仓库根目录运行以下命令。

```sh
cd desktop && npm ci && npm start
```

### 接入宿主

```sh
unus hooks-config --agent codex
unus mcp-config --agent codex
```

将输出片段合并到宿主配置，也可从桌面端的 Hook / MCP 抽屉复制。Codex 的 MCP 配置使用 TOML，其余片段使用 JSON。请在 Codex 中批准可信的 Hook。

**推送**需要守护进程运行。**按需查询**在守护进程停止后仍可读取已存数据。MCP 支持列出文档、读取文档、搜索历史和列出最近会话。OpenCode 还提供对应前三项操作的原生工具 `unus_list_docs`、`unus_read_doc` 和 `unus_search_history`。

### 构建桌面发行包

完成根目录构建后，在各目标系统的仓库根目录运行以下命令。

```sh
npm ci --prefix desktop
npm --prefix desktop run package
```

`desktop/dist/` 中会生成 Windows NSIS 安装包或 macOS 的 DMG 和 ZIP 文件（arm64 和 x64）。[发布工作流](.github/workflows/desktop-release.yml)支持手动运行或通过 `v*` 标签触发，并上传构建产物。

## 架构

采集器将本地事件统一写入 SQLite。配置模型后，系统会整理已完成的回合、更新 Markdown，并为相关会话准备简报。Hook 在下一个受支持的事件触发时领取简报。

![本地会话采集、SQLite 索引、Markdown 记忆及推送与查询流程](assets/architecture.svg)

## 安全与隐私保障

- **默认 100% 本地优先。** 数据在本机采集，默认保存在 `~/.unus/`。启用远程模型后，会向服务商发送选定的上下文。接入的智能体也可能将查询结果发给其模型服务商。
- **显式授权。** 守护进程按项目路径和智能体白名单运行，查询工具每次调用都重新检查权限。独立的 `ingest` 命令可导入未注册项目的历史。
- **本地控制面。** HTTP 和实时事件流仅监听 `127.0.0.1`，均需令牌鉴权。
- **自动脱敏。** 系统遮蔽可识别的密钥模式。请妥善保管会话记录、状态文件和配置片段。
- **回声过滤。** 通过简报标记和指纹，避免已注入的内容再次进入回合摘要。

## 文档与仓库导航

| 路径 | 内容 |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | 核心与 CLI · Electron 应用 · 测试套件 |
| [设计决策](docs/decisions.md) · [开放问题](docs/open-questions.md) | 已定方案与待验证事项 |
| [智能体对比](docs/research/comparison.md) · [数据模型](docs/design/unified-data-model.md) | 宿主调研与事件结构 |
| [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [MIT 许可](LICENSE) | 开发流程、私密报告与使用许可 |
