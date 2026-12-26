<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-light.svg" width="260" height="56" alt="Unus">
  </picture>
</p>

<p align="center"><em>Unus — 并行编程智能体的集体无意识。</em></p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/ci.yml?branch=main&amp;label=CI&amp;logo=githubactions&amp;logoColor=white&amp;style=flat-square" alt="CI"></a>
  <a href="https://github.com/TigerkidYang/unus/releases/latest"><img src="https://img.shields.io/github/v/release/TigerkidYang/unus?label=Release&amp;logo=electron&amp;logoColor=white&amp;style=flat-square" alt="Release"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22%2B-387557?logo=nodedotjs&amp;logoColor=white&amp;style=flat-square" alt="Node.js 22+"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Zero-Core%20Deps-387557?labelColor=424248&amp;style=flat-square" alt="Zero Core Deps"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?labelColor=424248&amp;style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/releases/latest">下载安装包</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#桌面应用">桌面应用</a> ·
  <a href="#智能体支持">智能体支持</a> ·
  <a href="#架构">架构</a> ·
  <a href="README.md">English</a>
</p>

![左右两个终端中，Claude Code 修改转账接口，Unus 将新的重试规则送入 Codex 新会话，Codex 随即补上请求体不一致时的冲突测试。](assets/hero-sync.webp)

Claude Code 在改转账接口，Codex 同时在写重试测试。它们看得到同一份代码，却只有一方知道新约定：同一个幂等键配上不同的请求体，接口应返回 `409 Conflict`。

## 为什么用 Unus？

资料存得再全，也得先有人想到去查。**可 Codex 怎么知道接口约定刚刚变了？**

荣格用 *Unus Mundus*（一元世界）描述彼此独立的心灵之下共同的现实。Unus 让并行会话也有了这样的共同基础——无论你是**单个 Agent 多开/跨时间接续多个会话**，还是**跨多个不同 Agent 协同**，都同样自动拉通。它优先在本地工作，配置模型后，便能在后台从已完成的对话中提炼出共享的 Markdown 文档，并为受影响的会话准备简报。

| 协作场景 | Unus 如何交接 |
| --- | --- |
| 只用单一 Agent，同时开多个窗口或隔天新开会话。 | Unus 按会话 ID 路由简报，同一个 Agent 的并行会话与新会话也会自动保持同步，无需重复交代背景。 |
| Claude Code 修改了重试规则。 | 下次触发支持的钩子时，Codex 就能收到已备好的新规则。 |
| 任务中途换了工具。 | Claude Code、Codex、Cursor、Antigravity 和 OpenCode 可以共用一套项目文档，无需复制对话，也不必绑定一家厂商。 |
| 测试仍按旧规则断言。 | 沿时间线查看简报，核对决策，直接修订共享文档。 |

## 桌面应用

![Unus 桌面应用展示五条实时轨迹，在右侧抽屉中打开 Claude Code 发给 Codex 的简报，再展开 Markdown 目录并预览转账接口文档。](assets/desktop-demo.webp)

沿着五条时间轨迹看一次交接。点开简报，查看 Codex 收到了哪条重试规则，再打开共享文档核对转账接口的约定。演示使用模拟项目数据。

## 智能体支持

| 智能体 | 主动推送 · 钩子与插件 | 按需拉取 |
| --- | --- | --- |
| Claude Code | `SessionStart`、`UserPromptSubmit` | stdio MCP |
| Codex CLI 和桌面版 | `SessionStart`、`UserPromptSubmit`，需授予信任 | stdio MCP |
| Antigravity | `SessionStart`、`PreInvocation`，实际注入效果待验证 | stdio MCP |
| OpenCode | v1 插件 · `experimental.chat.system.transform` | 原生工具和 stdio MCP |
| Cursor | `sessionStart`、`beforeSubmitPrompt` | stdio MCP |

主动推送需要守护进程运行，并获得宿主授权。即使守护进程已停止，MCP 仍可读取已存文档、搜索历史和列出近期会话。

## 快速开始

### 1. 构建并注册项目

使用 **Node.js 22.22.0 或更高版本**和 npm，在仓库根目录执行以下命令。请将示例路径换成自己的项目目录。

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex
```

省略 `--agents` 即可允许全部已注册的智能体。跳过 `npm link` 时，用 `node dist/cli.js` 代替 `unus`。

### 2. 启动守护进程或桌面应用

```sh
unus daemon
```

默认模式只采集本地会话。**自动更新 Markdown 和生成简报需要配置模型。** 例如，设置 `OPENAI_API_KEY` 后，改用 `unus daemon --provider openai-responses` 启动。在另一个终端执行 `unus status` 可查看当前模式。

使用桌面应用时，在仓库根目录运行 `npm ci --prefix desktop && npm start --prefix desktop`。应用会连接已有的守护进程，或在本机启动一个。

### 3. 连接宿主

```sh
unus hooks-config --agent codex
unus mcp-config --agent codex
```

将输出的配置片段合并到宿主配置中，并在 Codex 中信任钩子。Codex 的 MCP 配置使用 TOML。把参数换成 `--agent claude`，即可为 Claude Code 生成配置。也可以从桌面应用的「Hook 配置 · MCP」抽屉复制。

使用 Cursor 时，请先在项目设置中启用它。将 `unus hooks-config --agent cursor` 的输出合并到 `.cursor/hooks.json` 或 `~/.cursor/hooks.json`，将 `unus mcp-config --agent cursor` 的输出合并到 `.cursor/mcp.json`。Unus 会读取本地会话记录和 Cursor 全局存储的只读快照。

<details>
<summary>存储目录与本地界面</summary>

通过 `UNUS_DATA_DIR` 修改默认数据目录 `~/.unus`，通过 `UNUS_UI_PORT` 指定本地界面端口。

</details>

<details>
<summary>模型服务与自定义网关</summary>

点击桌面端左下角的模型按钮，打开 **Model Settings（模型设置）**。保存后立即生效。

- **OpenAI Subscription**：通过 [ChatGPT 登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)，选择订阅可用的模型。Client ID 留空时会复用已保存的 ID 或为本机注册 Unus。也可设置 `UNUS_OPENAI_OAUTH_CLIENT_ID`，或用 `--client-id ID` 指定自己的客户端 ID。
- **API Protocol**：支持 `openai-responses`、`openai-chat` 和 `anthropic-messages`。填写模型名，可选填自定义 Base URL，例如 `http://127.0.0.1:11434/v1`。本机回环服务可不填密钥。密钥和令牌保存在数据目录的 `secrets.json` 中。

```sh
unus auth login openai  # 添加 --no-browser 可在本机手动打开登录链接
unus auth status
unus auth logout openai
```

通过 `UNUS_LLM_PROVIDER`、`UNUS_LLM_MODEL` 和 `UNUS_LLM_BASE_URL` 设置协议、模型和服务地址。命令行参数优先。自定义网关使用 `UNUS_API_KEY`，推理强度可通过 `UNUS_OPENAI_REASONING_EFFORT` 调整。详见[模型接入说明](docs/research/model-providers.md)。

</details>

<details>
<summary>手动打包桌面应用</summary>

构建核心后，在各目标系统的仓库根目录运行以下命令。

```sh
npm ci --prefix desktop
npm --prefix desktop run package
```

Windows NSIS 安装包或 macOS DMG 和 ZIP 文件位于 `desktop/dist/`。[发布工作流](.github/workflows/desktop-release.yml) 支持手动触发，也会在推送 `v*` 标签时运行。

</details>

## 架构

![本地读取器汇集会话，形成共享索引和 Markdown 文档。钩子或插件送达简报，MCP 提供按需查询。](assets/architecture.svg)

Unus 用 SQLite 索引本地会话。配置模型后，模型会更新共享的 Markdown 文档，对照各会话最近的工作判断变化是否相关。没有新信息时，Unus 可以保持安静。宿主通过钩子或插件领取已备好的简报，智能体也可以通过 MCP 深入查询。

## 安全与隐私

- **项目边界。** 守护进程按项目路径和智能体名单限制采集范围。拉取工具每次请求都会重新检查权限。单独运行 `ingest` 可导入未注册的历史记录。
- **本地优先。** 会话索引和共享文档保存在本地。启用远程模型后，选定的上下文会发送给模型服务商。智能体也可能将读取的内容转发给自己的服务商。
- **本地访问。** 界面仅监听 `127.0.0.1`，访问需要令牌。自动脱敏可能有遗漏，请妥善保管会话、状态文件和配置。
- **避免重复。** Unus 通过标记和指纹识别已送达的简报，减少后续整理时的重复收录。

## 文档与仓库导览

| 路径 | 内容 |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | 核心与命令行 · Electron 应用 · 测试套件 |
| [核心理念](docs/concept.md) · [设计决策](docs/decisions.md) · [开放问题](docs/open-questions.md) | 交接机制、设计取舍与待验证事项 |
| [智能体对比](docs/research/comparison.md) · [数据模型](docs/design/unified-data-model.md) | 宿主调研与统一事件结构 |
| [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [MIT 许可](LICENSE) | 参与开发、私下报告漏洞与使用许可 |
