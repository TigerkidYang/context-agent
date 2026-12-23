# Project concept

## Starting assumptions and goals

Claude Code, Codex, Antigravity and OpenCode store session transcripts on local disk. Developers should be able to work on the same project with several agents **at once**, without copying background information between them or repeating requirements.

Collecting transcripts by project is relatively straightforward. A common representation can capture what each host records, whether stored in a structured database or Markdown. The harder question is what to do with that information.

**Unus is itself an agent.** A passive vector index exposed through MCP requires the coding agent to initiate retrieval. Semantic similarity alone often misses the context that matters in complex development work. Unus should maintain project documents independently, identify business and technical relationships between sessions and decide which outside information each active session needs.

## Early ideas to evaluate

These proposals came from brainstorming and were still open at this stage.

### Integration

Combine incremental transcript monitoring with native hooks or plugins such as `SessionStart`, `UserPromptSubmit` and `PreInvocation`. This avoids modifying host source code or proxying API requests. Test each current host version to establish which hooks work and when they can inject context.

### Use cases

- **History** — Find an earlier investigation or decision by another agent.
- **Handoff** — Start a task with one agent and resume it with another.
- **Live parallel work** — The strongest differentiator is automatic notification when a change in requirements, design or findings affects agents working on other modules of the same project.

### Two levels of context

Unus maintains project Markdown documents covering decisions, topics, open questions and experiments. As the project evolves, it updates, merges or retires entries. Each active session gets a short, tailored account of what changed. Sending only the differences limits noise, repeated summaries and feedback loops.

### Triggers and cost

Record routine reads and writes in code. Reserve inference for new requirements, milestones, overlapping work or background maintenance during idle time.

### First experiment

Replay dozens of real local sessions from one project in chronological order. With no access to future events, have Unus maintain documents continuously and prepare context at the start of each session. Compare those briefs with the background the user actually had to repeat.
