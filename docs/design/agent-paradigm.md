# Unus as a project agent

Milestone 2A replayed real work from `trendfetti`. Requiring exact file overlaps and `#tag` matches missed semantic dependencies and produced **100% silence**. A rigid JSON form also constrained how the model could organize knowledge. This redesign treats Unus as a resident senior project assistant and keeps only four modules. Reflection and self-checks stay inside the reasoning loop.

## Three developer needs

Developers using Claude Code, Codex, Antigravity and OpenCode on one project face three recurring problems.

1. **Handoff or cold start.** A developer settles product direction, architecture or design rules with agent A. A new session with B needs those decisions without another briefing from the developer.
2. **Parallel work.** A changes a requirement or discovers a pitfall while B works on an affected module. B needs the change before acting on stale assumptions.
3. **Investigation.** B encounters legacy behavior and needs the rationale for an earlier choice or the findings from another agent's investigation yesterday.

## Four modules

| Module | Deterministic code | Model responsibility | Why |
| --- | --- | --- | --- |
| Perception | Collect, clean, attribute and aggregate | None | Reliable processing of large logs without inference cost |
| Shared context | SQLite evidence and atomic Markdown storage | Organize, merge and retire knowledge | Both people and agents need readable, flexible records |
| Reasoning | Triggers, fresh contexts, step and token limits | Decide what to investigate, preserve or share | File matches alone miss business dependencies |
| Action | Hooks, plugin, MCP and delivery fingerprints | Use five restricted tools to produce documents and briefs | Fast delivery and reliable loop prevention |

### 1. Perception

Read the four hosts' local JSONL and SQLite records in read-only mode. Remove `thinking`, signatures, oversized tool stdout and injection echoes. Assign events to projects and worktrees and build clean `TurnView` records. Sessions can contain hundreds of thousands of lines in different formats. Code handles collection, deduplication, filtering and echo detection to target millisecond latency and complete coverage without spending model context on raw logs.

### 2. Shared context

Keep two layers without a vector store.

- **Episodic evidence.** SQLite `events` retains the full cleaned history for later verification.
- **Shared docs.** Store project Markdown in `~/.unus/projects/<id>/` outside the target Git repository. Code enforces directory boundaries and atomic writes. The model maintains `OVERVIEW.md` with current goals, confirmed decisions and links. It can create, update, merge or retire topic, decision and troubleshooting documents as a developer would maintain a wiki.

Business judgments, visual styles, interface contracts and the conditions behind failures need different forms of explanation. Flexible Markdown lets both developers and agents read them directly.

### 3. Reasoning

Deterministic events wake two short, stateless loops. The model makes the semantic decisions.

#### Curate

Debounce and batch completed, substantive turns. Give the model `OVERVIEW.md` and the new `TurnView`. It decides if there are durable decisions, verified facts or pitfalls. Skip small talk. Read existing documents as needed to avoid duplication and contradictions, then update relevant Markdown and keep the overview concise and accurate.

#### Brief

Run when a session starts or first expresses a concrete task, or when an important document changes while other sessions have been active recently. Code selects recent sessions in the same project, excludes the author and suppresses duplicates. Neither tags nor exact filenames are prerequisites.

Give the model the overview, changed excerpts and the target's last one to three turns. Ask whether missing this context would cause a mistake, a departure from project direction or duplicate work. If so, prepare a focused, sourced brief with a limit of roughly 300–500 characters. Otherwise stay silent.

#### Bound each run

Start with a fresh context and discard temporary reasoning at the end. Persist the documents. Even after a year and 500 sessions, the input budget stays fixed. Load the overview and current changes first, then retrieve details on demand. Cap input tokens and allow at most three to five tool steps per run. Preserve both ends of oversized user pastes instead of dropping the turn.

### 4. Tools and delivery

| Internal tool | Purpose |
| --- | --- |
| `read_doc(path)` | Read a shared project document |
| `write_doc(path, content)` | Create or atomically replace a document within that directory |
| `search_history(query)` | Find SQLite `events` excerpts by keyword or path |
| `read_session(session_id, last_n_turns)` | Read recent clean `TurnView` records |
| `save_brief(target_session_id, content, source_ref)` | Queue a sourced brief for an active target |

**Push** uses thin Claude Code, Codex and Antigravity hooks or OpenCode's `system.transform` plugin callback. Fetch prepared briefs in milliseconds before the next request. Record delivery fingerprints immediately so ingestion cannot feed an injection back into the system. The foreground never waits for inference.

**Pull** supports investigation through local stdio MCP for Claude, Codex and Antigravity, and native tools for OpenCode. Agents can read `OVERVIEW.md`, search project documents or consult Unus on demand. Code enforces loop prevention independently of model behavior.
