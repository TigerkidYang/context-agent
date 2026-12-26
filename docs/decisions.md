# Project decisions (ADR log)

This log records product, architecture and engineering decisions so future work can build on them.

## D1. Initial coding agents (accepted)

Support Claude Code, Codex (CLI and Desktop), Antigravity and OpenCode. The [comparison](research/comparison.md) summarizes local tests and reviews of official documentation for all four.

## D2. Cross-platform support (accepted)

Support Windows and macOS as well as Linux. Without a physical Mac, use three safeguards.

1. Isolate default paths, path normalization (`\\?\`, `file://` URIs and symlinks), shell hook wrappers and file watching in a thin adapter. Keep the core platform independent.
2. Run unit tests on GitHub Actions `macos-latest` using the free Apple Silicon runner for open-source repositories. Reuse isolated directories and a local mock model endpoint for real macOS end-to-end tests of Claude Code, Codex and OpenCode CLIs.
3. Cover desktop GUI differences beyond CI with the built-in `doctor` command, community reports and cloud Macs as needed.

## D3. TypeScript and Node.js (provisional, review before coding)

Use TypeScript and Node.js with ESM. One codebase runs on all three platforms and ships via `npm` or `npx`, avoiding macOS cross-compilation and Apple notarization for native binaries. OpenCode plugins already use JS/TS. The ecosystem supports MCP and LLM SDKs, file watching and SQLite. A future web UI can share types with the backend. Strong typing helps map four distinct transcript and database schemas to one event model.

Keep hook scripts small and free of heavy dependencies. Read precomputed local context directly or contact the local daemon to minimize latency on every `UserPromptSubmit` and `PreInvocation`.

## D4. Product direction (accepted)

Unus runs independently. Beyond collecting transcripts, it maintains documents, identifies cross-session relationships and proactively delivers relevant context. Passive vector retrieval alone cannot meet this goal. Prefer native hooks or plugins before the next model request. Combine local delivery fingerprints with host-specific filters to prevent loops.

## D5. Model access and architecture (accepted)

Keep data local by default, with no cloud sync or vector database. Three HTTP protocols cover most backends, namely OpenAI Chat Completions, OpenAI Responses and Anthropic Messages. See [model providers](research/model-providers.md).

- **P0** includes Sign in with ChatGPT (SIWC, official open-source local OAuth PKCE), local models (Ollama, LM Studio, llama.cpp and vLLM), and user API keys or compatible endpoints. These include OpenAI, Claude with Max/Ultra/Team monthly credits, Gemini with AI Pro credits or its free tier, OpenRouter, OpenCode Zen/Go, Chinese providers' standard developer platforms and enterprise gateways.
- **P1** includes official `codex exec` or `app-server`, the GitHub Copilot SDK, OpenRouter PKCE and cloud identities for Bedrock, Vertex and Azure Entra.
- Never import another client's `auth.json`, repurpose Claude or Antigravity OAuth as API access, or automate restricted Coding Plans in the background.

SQLite holds eight core tables in seven groups for cursors, normalized events, file access, knowledge indexes and the delivery ledger. Five types of project Markdown documents live outside the target repository. Each short task starts with an empty context, bounded read-only evidence retrieval and a hard token budget of 4K for lightweight decisions or 12K for curation. This limits growth and summary drift over time.

See the [data model](design/unified-data-model.md) and [architecture](design/unus-architecture.md).

## D6. Push and pull by host (accepted)

**Push** is primary. The background agent detects changes, decides what matters and prepares context before the next model request. **Pull** lets agents investigate decisions, other sessions and file history through focused `TurnView` results or document entries, avoiding raw transcript noise and dependence on vector similarity.

All adapters share local daemon IPC.

| Host | Push | Pull |
| --- | --- | --- |
| Claude Code | Thin global `SessionStart` and `UserPromptSubmit` hooks | Local stdio MCP via `~/.claude.json` |
| Codex | Global `hooks.json` with `/hooks` trust | Local stdio MCP via `~/.codex/config.toml` |
| OpenCode | Global ESM plugin using `experimental.chat.system.transform` | Native plugin `tool` registration or MCP |
| Antigravity | Global `hooks.json` with `PreInvocation` and `SessionStart`, pending live verification | Local stdio MCP via `~/.gemini/config/mcp_config.json` |

Provide `unus query` as a universal CLI fallback.

## D7. Opt-in access, cold starts and overview size (accepted)

Configure project paths, including multiple directories or worktrees, and participating agents in `<dataDir>/config.json` via `project add`, `list` and `remove`. Unlisted projects and unselected agents stay invisible. They incur no collection, storage, inference or injection.

When `OVERVIEW.md` exists, maintain a project baseline in the background. A new session whose `cwd` matches can immediately claim it at the first `SessionStart` or `PreInvocation`. Record the claim to prevent duplicates.

Above roughly 5,000 characters, move historical and module details to topic documents without truncation. Keep all active goals, hard constraints and the topic index in the overview.

## D8. Delivery and brief quality after benchmarking (accepted)

Use a neutral `<unus-note id="..." fp="..." source="local-project-memory">` envelope to reduce false prompt-injection alarms. Identify the external Unus memory store and explain that newer notes supersede older ones. Never expose internal `decisions.md`, `OVERVIEW.md` or `index.md` as repository files to the target agent.

- Curate only `turn.complete` so unfinished `user_input` cannot hold the lock. Supply `OVERVIEW.md` and `decisions.md` (up to 6,000 bytes) up front. Use eight-character citations such as `(ref: xxxxxxxx)`. Skip confirmation turns after writes. OpenAI reasoning models default to `reasoning.effort = "low"`, overridable via `UNUS_OPENAI_REASONING_EFFORT`.
- Any document write atomically invalidates all unclaimed `ready` briefs for that project in the same transaction. During project curation or briefing, `claim` sends leading whitespace as a keepalive and waits up to seven seconds. The hook has a 500 ms first-byte timeout and exits silently in under 100 ms offline.
- `curate` keeps session assignments local, preserves other sessions' active contracts and copies headers, endpoints, field names and error codes exactly. `briefSession` must never repeat the target's `recent`. Allow 1,000 characters per brief (700 on cold start) for multi-field changes. Prefer full `gpt-5.4` for background inference because smaller models sometimes reverse the order of superseding decisions.

## D9. Desktop architecture (accepted)

Keep `src/` free of external runtime dependencies. A `node:http` control API binds to `127.0.0.1`, authenticates with a token and streams live events via SSE. Write the address and port to `<dataDir>/run/ui.json`. The separate `desktop/` Electron shell uses `electron-builder` for Windows and macOS. It provides a persistent tray, native directory picker and automatic local daemon startup or connection.

Use a restrained dark DevTools/Honeycomb-style live trace. Five lanes show four agents and Unus over time, including turns, ingestion, curation, invalidation and transitions from ready to claimed. Below, pair activity, briefs and ingested turns with a shared Markdown editor. Avoid glowing orbs and decorative science-fiction animations.

## D10. Push and on-demand queries for all four agents (implemented)

Claude Code, Codex and Antigravity claim briefs through hooks. The OpenCode v1 plugin injects through `experimental.chat.system.transform` and supplies three native tools to list documents, read documents and search history.

All four share a stdio MCP service with no external runtime dependencies. MCP also lists recent sessions. Push requires the daemon. Queries can read local data directly. Each call rechecks project authorization and the host allowlist and redacts secrets from results. Revocation blocks subsequent calls.

The desktop Hooks & MCP drawer uses the same generators as `hooks-config` and `mcp-config`. Users copy the per-host push and query snippets and merge them into host configuration themselves.

## D11. Rename Context Agent to Unus

The name **Unus** draws on Jung's discussion of *Unus Mundus* (one world) and the collective unconscious. Agents work in separate sessions while sharing project experience and decisions.

The tagline is “The collective unconscious for your coding agents.” The Chinese README carries its localized equivalent. The command, package and MCP service all use `unus`. Data defaults to `~/.unus` and environment variables use the `UNUS_` prefix.

## D12. Agent registry, project lanes and Cursor

The registry defines agent IDs, display names, badges, capabilities and Desktop defaults. The daemon publishes it through `GET /api/status`. Desktop shows enabled agents in registry order with Unus last. Project Settings keeps every registered agent available.

Cursor uses the same profile and conversation identity for hooks, JSONL transcripts and SQLite bubbles. Read `state.vscdb` and its WAL through a private snapshot. Pair matching messages across formats one occurrence at a time so repeated prompts survive. Apply project authorization, secret redaction and echo filtering before content reaches project history. Cursor claims briefs over stdio hooks and queries the shared MCP service.

## D13. Model protocols and local credentials

Desktop and the daemon share one active model configuration. API connections select OpenAI Responses, OpenAI Chat or Anthropic Messages with an optional Base URL. Only loopback endpoints may use HTTP or omit credentials. A saved API key is bound to its protocol and endpoint.

ChatGPT subscriptions use the [public client flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) with loopback PKCE and a verified identity. Register Unus on first use or supply an issued client ID. Send access tokens only to OpenAI's [streaming Responses endpoint](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Share refresh requests and retry a rejected token once.

Keep keys and rotating tokens in a separate, atomically replaced secrets file. Expose connection state and expiry to Desktop. Cancel the previous worker on model changes and keep collection, project permissions and pause state intact.
