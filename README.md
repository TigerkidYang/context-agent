<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-light.svg" width="260" height="56" alt="Unus">
  </picture>
</p>

<p align="center"><em>Unus — The collective unconscious for parallel coding agents.</em></p>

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
  <a href="README.zh-CN.md">Simplified Chinese</a>
</p>

![In side-by-side terminals, Claude Code changes the transfer API. Unus passes the new retry contract to a fresh Codex session, which writes tests for mismatched payloads.](assets/hero-sync.webp)

Claude Code changes the transfer API while Codex writes retry tests. Both see the same codebase. Only one knows that reusing a key with a different payload should return `409 Conflict`.

## Why Unus?

A passive store helps when you know what to ask. **How would Codex know the contract changed?**

Jung’s *Unus Mundus* describes one reality beneath separate minds. Unus gives parallel sessions a **live, local-first shared substrate** — whether you run multiple sessions of the same agent or work across different agents. With a model configured, it quietly distills completed turns into shared Markdown and prepares a brief when a change matters to another session.

| What changes | How Unus hands it off |
| --- | --- |
| You run multiple sessions of one agent (parallel windows or a fresh session later). | Unus routes briefs by session ID, so sibling and new sessions of the same agent stay aligned automatically. |
| Claude Code revises the retry contract. | A hook can bring the new rule into Codex at the next supported event. |
| You switch tools mid-task. | Claude Code, Codex, Cursor, Antigravity and OpenCode can draw on the same project notes without copy-paste or vendor lock-in. |
| A test still expects the old behavior. | Trace the brief, check the decision and edit the shared doc. |

## Desktop App

![The Unus desktop app traces five lanes, opens a Claude Code to Codex brief, then displays the Markdown tree and transfer API preview.](assets/desktop-demo.webp)

Follow the handoff across five lanes. Open the brief to see which retry rule reached Codex, then inspect the transfer contract in the shared docs. The demo uses synthetic project data.

## Agent Support

| Agent | Push · hooks and plugins | Pull · on demand |
| --- | --- | --- |
| Claude Code | `SessionStart`, `UserPromptSubmit` | stdio MCP |
| Codex CLI & Desktop | `SessionStart`, `UserPromptSubmit` · requires trust | stdio MCP |
| Antigravity | `SessionStart`, `PreInvocation` · pending live verification | stdio MCP |
| OpenCode | v1 plugin · `experimental.chat.system.transform` | Native tools and stdio MCP |
| Cursor | `sessionStart`, `beforeSubmitPrompt` | stdio MCP |

Push requires a running daemon and host permission. MCP can read stored documents, search history and list recent sessions even when the daemon is offline.

## Quick Start

### 1. Build & register

From the repository root, use **Node.js 22.22.0 or later** and npm. Replace the sample path with your project.

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex
```

Omit `--agents` to allow all registered agents. To skip linking, use `node dist/cli.js` in place of `unus`.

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

For Cursor, enable it in Project Settings. Merge the output of `unus hooks-config --agent cursor` into `.cursor/hooks.json` or `~/.cursor/hooks.json`, and `unus mcp-config --agent cursor` into `.cursor/mcp.json`. Unus reads local agent transcripts and a read-only snapshot of Cursor's global storage.

<details>
<summary>Storage and local UI</summary>

Set `UNUS_DATA_DIR` to override the default `~/.unus` directory. Set `UNUS_UI_PORT` to select the local UI port.

</details>

<details>
<summary>Model providers and custom gateways</summary>

Click the bottom-left model pill in Desktop to open **Model Settings**. Changes apply immediately.

- **OpenAI Subscription** uses [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). Choose a model available to your plan. Leave Client ID blank to reuse the saved ID or register Unus on this device. You can also set `UNUS_OPENAI_OAUTH_CLIENT_ID` or provide your own issued ID with `--client-id ID`.
- **API Protocol** supports `openai-responses`, `openai-chat` and `anthropic-messages`. Enter a model and optionally a custom Base URL such as `http://127.0.0.1:11434/v1`. Loopback servers can run without a key. Saved keys and tokens live in `secrets.json` in the data directory.

```sh
unus auth login openai  # add --no-browser to open the URL manually on this machine
unus auth status
unus auth logout openai
```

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

![Local readers feed a shared project index and Markdown notes. Hooks and a plugin deliver briefs. MCP handles queries.](assets/architecture.svg)

Unus indexes local sessions in SQLite. A configured model updates shared Markdown, compares changes with each session’s recent work and can stay silent when there’s nothing new to share. A host hook or plugin picks up a ready brief. MCP lets agents dig deeper on demand.

## Security & Privacy

- **Project boundaries.** The daemon limits collection by project path and agent. Pull tools recheck access on every request. Standalone `ingest` can import unregistered history.
- **Local by default.** Session indexes and shared docs stay on disk. A remote model receives selected context when enabled. Agents may forward retrieved text to their own providers.
- **Local access.** The UI binds to `127.0.0.1` and requires a token. Pattern-based redaction can miss secrets. Keep transcripts, state and configuration private.
- **Feedback loops.** Note markers and fingerprints help Unus recognize its own briefs and keep them out of later summaries.

## Documentation & Repository Map

| Path | Contents |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | Core and CLI · Electron app · test suite |
| [Concept](docs/concept.md) · [Decisions](docs/decisions.md) · [Open questions](docs/open-questions.md) | How handoffs work, design choices and remaining validation |
| [Agent comparison](docs/research/comparison.md) · [Data model](docs/design/unified-data-model.md) | Host research and event schema |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) | Development, private reporting and reuse |
