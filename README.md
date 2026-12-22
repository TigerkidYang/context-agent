<h1 align="center">Context Agent</h1>

<p align="center">A local-first context layer for coding agents working in parallel on the same project.</p>

<p align="center">
  <a href="https://github.com/TigerkidYang/context-agent/actions/workflows/ci.yml"><img src="https://github.com/TigerkidYang/context-agent/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI Status" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.22-10B981" alt="Node.js &gt;=22.22" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-38BDF8" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Runtime%20Deps-0-CBD5E1" alt="Zero Runtime Deps" />
</p>

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a></p>

<img src="assets/hero-sync.webp" width="100%" alt="Context Agent reads four local sessions and records Claude Code’s decision to return [] for empty exports in decisions.md. Only Codex needs the update. Antigravity and OpenCode keep working uninterrupted." />

**Available today** · Milestone 1 reads local transcripts and builds an offline SQLite index. The animation shows the planned delivery flow. The CLI does not install hooks or inject messages.

## Why Context Agent?

- **Keep parallel sessions in sync.** Claude Code changes the export API to return `[]` for empty results. Codex needs that contract for the caller on its next request. OpenCode can keep working on login without an interruption.
- **Keep decisions readable.** A dedicated agent will follow changes across sessions, revise Markdown files and link decisions to their sources. You can review what changed without reconstructing a decision from vector search results.
- **Bound each task.** The runner starts fresh for each routing or editing job. It reads only the relevant turns and splits large jobs by topic. Project history stays on disk.

## Supported Coding Agents

All four readers ship today. Push and pull describe the [planned integrations](docs/design/context-agent-architecture.md). Status reflects [isolated Windows tests](docs/research/comparison.md) of the host applications.

| Agent | Storage | Push | Pull | Status |
| --- | --- | --- | --- | --- |
| Claude Code | JSONL | `SessionStart` / `UserPromptSubmit` | stdio MCP | Hook context captured |
| Codex | SQLite + JSONL | Same hooks, trust required | stdio MCP | Trusted hooks captured |
| Antigravity | JSONL + SQLite | `SessionStart` / `PreInvocation` | stdio MCP | Live reads verified, injection unverified |
| OpenCode | SQLite WAL | Plugin · `experimental.chat.system.transform` | Native tools and stdio MCP | System context captured |

## Architecture

<img src="assets/architecture.svg" width="100%" alt="Target architecture with four local readers, SQLite, Markdown memory, a stateless runner and push and pull delivery." />

The four readers normalize events into seven SQLite tables and group them into `TurnView` digests. The planned runner caps input at 4,000 tokens for routing and 12,000 for document updates. Fingerprints and platform markers keep delivered text from feeding back into memory.

## Quick Start (Milestone 1 — Read-Only Foundation)

From the repository root with Node.js **22.22.0 or later** and npm installed, run

```sh
npm install
npm run build
node dist/cli.js doctor
node dist/cli.js ingest
node dist/cli.js inspect
```

1. `doctor` checks which local sources are present and readable.
2. `ingest` reads available histories and writes to `~/.context-agent/state.sqlite` plus a project index under `~/.context-agent/projects/`. Source files stay untouched. Use `ingest --agent codex` to limit collection to one agent.
3. `inspect` lists projects and sessions as JSON. Add `--turns --limit 5` to see up to five recent turn digests for the first session returned.

The index may contain private transcript content. Keep it local. To change the destination, pass the same `--data-dir DIR` to all three commands.

## Connect an agent

```sh
node dist/cli.js project add /path/to/repo
node dist/cli.js hooks-config --agent opencode
node dist/cli.js mcp-config --agent codex
node dist/cli.js start
```

Use `claude`, `codex`, `antigravity` or `opencode` with either config command. Merge the output into the host configuration, preserving existing entries. Codex MCP uses TOML. The other snippets use JSON. The desktop Hook drawer also copies each snippet.

Push requires a running daemon. The OpenCode v1 plugin adds three native tools for listing and reading documents and searching history. MCP adds recent sessions too. Queries check project opt-in on each call and work with the daemon stopped. Use the same `--data-dir` throughout if you change the default.

```sh
node dist/cli.js query --cwd /path/to/repo --search SQLite --limit 5
node dist/cli.js query --cwd /path/to/repo --doc OVERVIEW.md
```

## Roadmap

- ✅ **Milestone 1** · Read-only adapters, SQLite storage and offline turn inspection.
- 🚧 **Milestone 2** · Evaluate document quality through offline replay, then test Claude Code → Codex delivery and loop prevention in isolation.
- 📋 **Milestone 3** · Verify Antigravity injection and test the full CLI workflow on macOS.

## Documentation

The design notes and research reports are in Chinese.

- [Concept](docs/concept.md) · [Decisions](docs/decisions.md) · [Open questions](docs/open-questions.md)
- [Unified data model](docs/design/unified-data-model.md) · [Architecture and workflows](docs/design/context-agent-architecture.md)
- [Cross-agent comparison](docs/research/comparison.md) · [Claude Code](docs/research/claude-code.md) · [Codex](docs/research/codex.md) · [Antigravity](docs/research/antigravity.md) · [OpenCode](docs/research/opencode.md)
- [Model providers & subscription auth](docs/research/model-providers.md)

## License

[MIT](LICENSE) © 2026 TigerkidYang
