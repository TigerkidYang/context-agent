<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-light.svg" width="260" height="56" alt="Unus">
  </picture>
</p>

<p align="center"><em>The collective unconscious for your coding agents.</em></p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/ci.yml?branch=main&amp;label=CI&amp;logo=githubactions&amp;logoColor=white&amp;style=flat-square" alt="CI"></a>
  <a href="https://github.com/TigerkidYang/unus/releases/latest"><img src="https://img.shields.io/github/v/release/TigerkidYang/unus?label=Release&amp;logo=electron&amp;logoColor=white&amp;style=flat-square" alt="Release"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22%2B-387557?logo=nodedotjs&amp;logoColor=white&amp;style=flat-square" alt="Node.js 22+"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Zero-Core%20Deps-387557?labelColor=424248&amp;style=flat-square" alt="Zero Core Deps"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?labelColor=424248&amp;style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/releases/latest">Download</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#desktop-app">Desktop App</a> ·
  <a href="#agent-support">Agent Support</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

![In side-by-side terminals, Claude Code changes the transfer API. Unus passes the new retry contract to a fresh Codex session, which writes tests for mismatched payloads.](assets/hero-sync.webp)

Claude Code changes an API. You open Codex and ask for retry tests. Unus brings the new contract into the session before Codex writes its first assertion.

## Why Unus?

| Without Unus | With Unus |
| --- | --- |
| You paste the last conversation into a new agent. | A hook delivers a short project brief at the next supported event. |
| The reason for a change is buried in a transcript. | Review and edit the decision in a Markdown file. |
| A test fails and you have to remember which agent changed the contract. | Search session history or follow the handoff in the desktop trace. |

## Desktop App

![The Unus desktop app traces five lanes, opens a Claude Code to Codex brief, then displays the Markdown tree and transfer API preview.](assets/desktop-demo.webp)

Follow four agents and Unus on one timeline. Open a brief to see what Codex received.<br>
Browse the Markdown tree to inspect the contract behind it. The demo uses synthetic project data.

## Agent Support

| Agent | Push · hooks and plugins | Pull · on demand |
| --- | --- | --- |
| Claude Code | `SessionStart`, `UserPromptSubmit` | stdio MCP |
| Codex CLI & Desktop | `SessionStart`, `UserPromptSubmit` · requires trust | stdio MCP |
| Antigravity | `SessionStart`, `PreInvocation` · pending live verification | stdio MCP |
| OpenCode | v1 plugin · `experimental.chat.system.transform` | Native tools and stdio MCP |

Push requires a running daemon and host permission. MCP can read stored documents, search history and list recent sessions even when the daemon is offline.

## Quick Start

### 1. Build & register

From the repository root, use **Node.js 22.22.0 or later** and npm. Replace the sample path with your project.

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex
```

Omit `--agents` to allow all four agents. To skip linking, use `node dist/cli.js` in place of `unus`.

### 2. Run the daemon or desktop app

```sh
unus daemon
```

The default mode only collects local sessions. **Automatic Markdown updates and briefs require a model.** For example, with `OPENAI_API_KEY` set, start with `unus daemon --provider openai-responses`. Check the active mode with `unus status` in another terminal.

For the desktop app, run `npm ci --prefix desktop && npm start --prefix desktop` from the root. It connects to the running daemon or starts one locally.

### 3. Connect a host

```sh
unus hooks-config --agent codex
unus mcp-config --agent codex
```

Merge the printed snippets into the host configuration, then approve the hooks in Codex. Codex MCP uses TOML. Repeat for Claude Code with `--agent claude`. You can also copy snippets from the desktop Hook / MCP drawer.

<details>
<summary>Storage and local UI</summary>

Set `UNUS_DATA_DIR` to override the default `~/.unus` directory. Set `UNUS_UI_PORT` to select the local UI port.

</details>

<details>
<summary>Model providers and custom gateways</summary>

Set `UNUS_LLM_PROVIDER`, `UNUS_LLM_MODEL` and `UNUS_LLM_BASE_URL` to select the protocol, model and endpoint. Explicit CLI flags take precedence. Use `UNUS_API_KEY` for a custom gateway and `UNUS_OPENAI_REASONING_EFFORT` to adjust reasoning effort. See [provider notes](docs/research/model-providers.md).

</details>

<details>
<summary>Package the desktop app manually</summary>

After building the core, run these commands from the root on each target OS.

```sh
npm ci --prefix desktop
npm --prefix desktop run package
```

Find the Windows NSIS installer or macOS DMG and ZIP files in `desktop/dist/`. The [release workflow](.github/workflows/desktop-release.yml) also builds on manual runs and `v*` tags.

</details>

## Architecture

![Local readers feed SQLite and Markdown project memory. Hooks deliver briefs and MCP serves queries.](assets/architecture.svg)

Unus indexes local sessions in SQLite. A configured model reviews completed turns, updates Markdown and prepares briefs for individual sessions.

## Security & Privacy

- The daemon limits collection by project path and agent. Pull tools recheck access on every request. Standalone `ingest` can import unregistered history.
- A remote model receives selected context when enabled. Agents may forward retrieved text to their own providers.
- The UI binds to `127.0.0.1` and requires a token. Keep transcripts, state and configuration private even with pattern-based redaction.
- Note markers and fingerprints help keep delivered briefs out of later summaries.

## Roadmap

- [ ] Add Cursor and Windsurf adapters
- [ ] Offer one-line installs via npm and Homebrew
- [ ] Ship presets for local Ollama models
- [ ] Sign and notarize macOS builds

## Documentation & Repository Map

| Path | Contents |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | Core and CLI · Electron app · test suite |
| [Decisions](docs/decisions.md) · [Open questions](docs/open-questions.md) | Design choices and remaining validation |
| [Agent comparison](docs/research/comparison.md) · [Data model](docs/design/unified-data-model.md) | Host research and event schema (Chinese) |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) | Development, private reporting and reuse |
