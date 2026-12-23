<h1 align="center">Unus</h1>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/ci.yml?branch=main&amp;label=CI" alt="CI"></a>
  <a href="https://github.com/TigerkidYang/unus/actions/workflows/desktop-release.yml"><img src="https://img.shields.io/github/actions/workflow/status/TigerkidYang/unus/desktop-release.yml?label=Desktop%20Release" alt="Desktop Release"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-43853D" alt="Node.js 22+">
  <a href="package.json"><img src="https://img.shields.io/badge/Zero%20Core%20Dependencies-2563EB" alt="Zero Core Dependencies"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B" alt="License MIT"></a>
</p>

**The collective unconscious for your coding agents.** Unus reads local sessions, keeps project memory in Markdown, and delivers relevant changes when another agent starts work or asks for context.

![Claude Code changes the empty export response to an empty array. Codex receives the updated contract.](assets/hero-sync.webp)

## Desktop App

Follow four agents and Unus on a five-lane trace. Inspect a brief, review activity, or edit project documents alongside the timeline. This live workspace uses synthetic data.

![Desktop workspace with two projects, a pending Codex brief and the Ledger Service document tree](assets/desktop-preview.png)

## Agent support

Run each setup command with the `unus` CLI.

| Agent | Session ingest | Real-time push (hook/plugin) | On-demand pull (MCP/tools) | Setup commands |
| --- | --- | --- | --- | --- |
| Claude Code | JSONL | `SessionStart`, `UserPromptSubmit` | stdio MCP | `hooks-config --agent claude`<br>`mcp-config --agent claude` |
| Codex (CLI & Desktop) | SQLite + JSONL | `SessionStart`, `UserPromptSubmit` (trust required) | stdio MCP | `hooks-config --agent codex`<br>`mcp-config --agent codex` |
| Antigravity | JSONL + SQLite | `SessionStart`, `PreInvocation` | stdio MCP | `hooks-config --agent antigravity`<br>`mcp-config --agent antigravity` |
| OpenCode | SQLite (WAL) | v1 plugin · `experimental.chat.system.transform` | Native tools + stdio MCP | `hooks-config --agent opencode`<br>`mcp-config --agent opencode` |

Hook execution depends on the host version and permissions. Antigravity injection still needs live verification.

## Quick start

Use **Node.js 22.22.0 or later** and npm. From the repository root, build the CLI and register a project you want to share. Replace the example path with your own.

```sh
npm ci && npm run build
npm link
unus project add /workspace/ledger-service --agents claude,codex,antigravity,opencode
unus project list
```

`npm link` exposes the local build on your PATH. To skip linking, use `node dist/cli.js` in place of `unus`. New projects default to all four agents. Narrow the list with `--agents claude,codex`.

### Start the daemon or Desktop App

```sh
unus daemon
```

The foreground daemon (`unus start` also works) collects sessions by default. For automatic document updates and briefs, configure a [model provider](docs/research/model-providers.md) and start with a provider flag, for example `unus daemon --provider openai-responses` with `OPENAI_API_KEY` set. Check the mode with `unus status` in another terminal.

Set `UNUS_DATA_DIR` to override `~/.unus` and `UNUS_UI_PORT` to choose the local UI port. The CLI also reads `UNUS_LLM_PROVIDER`, `UNUS_LLM_MODEL` and `UNUS_LLM_BASE_URL`. Explicit flags take precedence. Use `UNUS_API_KEY` for a custom gateway and `UNUS_OPENAI_REASONING_EFFORT` to override reasoning effort.

Desktop connects to the running daemon or starts one locally. From the repository root, run

```sh
cd desktop && npm ci && npm start
```

### Connect a host

```sh
unus hooks-config --agent codex
unus mcp-config --agent codex
```

Merge the printed snippets into the host configuration or copy them from the Desktop Hook / MCP drawer. Codex MCP uses TOML. All other snippets use JSON. Approve trusted hooks in Codex.

**Push** needs a running daemon. **Pull** works against stored data even when the daemon stops. MCP lists and reads documents, searches history and lists recent sessions. OpenCode exposes the first three operations as `unus_list_docs`, `unus_read_doc` and `unus_search_history`.

### Build desktop releases

After the root build, run these commands from the repository root on each target OS.

```sh
npm ci --prefix desktop
npm --prefix desktop run package
```

Find the Windows NSIS installer or macOS DMG and ZIP files (arm64 and x64) in `desktop/dist/`. The [release workflow](.github/workflows/desktop-release.yml) uploads artifacts on manual runs and `v*` tags.

## Architecture

Readers normalize local events into SQLite. A configured model reviews completed turns, updates Markdown and prepares session-specific briefs. Hooks claim ready briefs at the next supported event.

![Local session readers, SQLite index, Markdown memory and push and pull delivery](assets/architecture.svg)

## Security & privacy guarantees

- **100% local-first by default.** Collection and storage run locally under `~/.unus/`. A remote provider receives selected context when enabled. Connected agents may send retrieved text to their own providers.
- **Opt-in scope.** The daemon uses project paths and agent allowlists. Pull tools recheck access on every request. Standalone `ingest` can import unregistered history.
- **Local control plane.** HTTP and live events bind to `127.0.0.1` and require a token.
- **Automatic secret redaction** masks recognized patterns. Treat transcripts, state files and configuration snippets as private.
- **Echo filtering** uses note markers and fingerprints to keep delivered briefs out of subsequent turn summaries.

## Documentation & repository map

| Path | Contents |
| --- | --- |
| [src/](src/) · [desktop/](desktop/) · [test/](test/) | Core and CLI · Electron app · test suite |
| [Decisions](docs/decisions.md) · [Open questions](docs/open-questions.md) | Design choices and remaining validation |
| [Agent comparison](docs/research/comparison.md) · [Data model](docs/design/unified-data-model.md) | Host research and event schema (Chinese) |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) | Development, private reporting and reuse |
