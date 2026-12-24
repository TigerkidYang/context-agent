# Open questions and validation plan

## Still to verify

- **Host compatibility** — Test `SessionStart` and `PreInvocation` injection in real Antigravity sessions and record host versions and permissions. Verify hook trust separately in Codex CLI and Desktop.
- **Handoff quality** — Replay sessions offline to identify missed updates, irrelevant briefs and stale decisions. Check exact interface fields and error codes.
- **Distribution** — Test the tray, reconnection, multiple worktree paths and configuration copying in Windows and macOS packages.

## Resolved

| Area | Outcome |
| --- | --- |
| Scope and stack | [D1–D3](decisions.md) cover four agents, Windows and macOS, TypeScript and Node.js. |
| Storage and validation | The [event model](design/unified-data-model.md) uses SQLite indexes and shared Markdown docs. Offline replay and the live daemon are implemented. |
| Curation and briefs | [D7–D8](decisions.md) cover authorization, cold starts, turn curation, invalidation and loop prevention. |
| Desktop | [D9](decisions.md) provides project and agent management, a five-lane trace, brief inspection and document editing. |
| Pull and MCP | [D10](decisions.md) implements authorized, redacted, read-only queries and four stdio MCP tools. |
| Native OpenCode plugin | [D10](decisions.md) implements system context injection and three native query tools. Users can copy push and pull configuration from the desktop app. |
