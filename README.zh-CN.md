<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-light.svg" width="260" height="56" alt="Unus">
  </picture>
</p>

<p align="center"><em>为你的 Coding Agents 打造的集体潜意识。</em></p>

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

Claude Code 刚改完转账接口。你打开 Codex，只说了一句「给转账接口写重试测试」。在 Codex 写下第一条断言之前，Unus 已经把新的幂等规则送进了会话。

## 为什么用 Unus？

| 没有 Unus | 使用 Unus |
| --- | --- |
| 每次换智能体，都要复制上一段对话。 | 宿主触发钩子时，Unus 会送入准备好的项目简报。 |
| 接口为什么改，要翻聊天记录才知道。 | 打开 Markdown 文档就能查看和修订决策。 |
| 测试失败了，得先想起来是谁改过接口。 | 搜索会话历史，或在桌面时间线上追踪交接过程。 |

## 桌面应用

![Unus 桌面应用展示五条实时轨迹，在右侧抽屉中打开 Claude Code 发给 Codex 的简报，再展开 Markdown 目录并预览转账接口文档。](assets/desktop-demo.webp)

在同一条时间线上查看四个智能体和 Unus 的活动，点开简报就能看到发给 Codex 的内容。<br>
切换到 Markdown 目录，查看简报对应的接口约定。演示使用模拟项目数据。

## 智能体支持

| 智能体 | 主动推送 · 钩子与插件 | 按需拉取 |
| --- | --- | --- |
| Claude Code | `SessionStart`、`UserPromptSubmit` | stdio MCP |
| Codex CLI 和桌面版 | `SessionStart`、`UserPromptSubmit`，需授予信任 | stdio MCP |
| Antigravity | `SessionStart`、`PreInvocation`，实际注入效果待验证 | stdio MCP |
| OpenCode | v1 插件 · `experimental.chat.system.transform` | 原生工具和 stdio MCP |

主动推送需要守护进程运行，并获得宿主授权。即使守护进程已停止，MCP 仍可读取已存文档、搜索历史和列出近期会话。

## 快速开始

### 1. 构建并注册项目

使用 **Node.js 22.22.0 或更高版本**和 npm，在仓库根目录执行以下命令。请将示例路径换成自己的项目目录。

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex
```

省略 `--agents` 即可允许全部四个智能体。跳过 `npm link` 时，用 `node dist/cli.js` 代替 `unus`。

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

<details>
<summary>存储目录与本地界面</summary>

通过 `UNUS_DATA_DIR` 修改默认数据目录 `~/.unus`，通过 `UNUS_UI_PORT` 指定本地界面端口。

</details>

<details>
<summary>模型服务与自定义网关</summary>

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

![本地会话经采集后写入 SQLite，项目记忆保存在 Markdown 中。钩子推送简报，MCP 提供按需查询。](assets/architecture.svg)

Unus 用 SQLite 索引本地会话。配置模型后，模型会整理已完成的对话轮次，更新 Markdown，并为各个会话生成简报。

## 安全与隐私

- 守护进程按项目路径和智能体名单限制采集范围。拉取工具每次请求都会重新检查权限。单独运行 `ingest` 可导入未注册的历史记录。
- 启用远程模型后，选定的上下文会发送给模型服务商。智能体也可能将读取的内容转发给自己的服务商。
- 本地界面仅监听 `127.0.0.1`，访问需要令牌。自动脱敏只覆盖可识别的模式，请妥善保管会话、状态文件和配置。
- Unus 通过标记和指纹识别已送达的简报，减少重复写入。

## 路线图

- [ ] 适配 Cursor 和 Windsurf
- [ ] 支持通过 npm 和 Homebrew 一行命令安装
- [ ] 提供 Ollama 本地模型预设
- [ ] 为 macOS 应用签名并完成公证

## 文档与仓库导览

| 路径 | 内容 |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | 核心与命令行 · Electron 应用 · 测试套件 |
| [设计决策](docs/decisions.md) · [开放问题](docs/open-questions.md) | 设计取舍与待验证事项 |
| [智能体对比](docs/research/comparison.md) · [数据模型](docs/design/unified-data-model.md) | 宿主调研与统一事件结构 |
| [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [MIT 许可](LICENSE) | 参与开发、私下报告漏洞与使用许可 |
