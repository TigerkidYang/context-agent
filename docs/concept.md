# Unus — The collective unconscious for parallel coding agents

Jung’s *Unus Mundus* means “one world,” a shared reality beneath separate minds. In a codebase, the files are already shared. The decisions that give them meaning often live in separate conversations.

Imagine Claude Code settles a retry rule while Codex writes tests. A search tool can find the discussion, but Codex has no reason to search for a change it never saw. Unus can bring the rule to Codex when the host next asks for context.

## One project, two views

- **Shared docs** capture the evolving contract. You can inspect and edit the Markdown outside the repository, even after the session that made the decision ends.
- **A session brief** covers what matters to one agent now. For the retry test, that might be just the condition that triggers a conflict and the exact HTTP status. If the session already knows the rule, Unus can stay silent.

## How a handoff works

1. **Observe.** The daemon reads local session records for registered projects and allowed agents. It indexes turns in SQLite. Collection alone is the default.
2. **Distill.** With a model configured, Unus reviews completed turns and updates project Markdown. It compares changes with a target session’s recent work and earlier briefs to decide whether to prepare a new one.
3. **Deliver.** A permitted hook or plugin can collect a ready brief at a supported host event. Markers and fingerprints help prevent the brief from feeding back into later summaries.

The desktop trace lets you follow a handoff across sessions. For deeper investigation, agents can use MCP to read shared docs and search indexed history even while the daemon is offline. See [agent support](../README.md#agent-support) for host-specific delivery points.
