# Context Agent

> An agent-driven, local-first shared context layer for working across multiple coding agents simultaneously.

## 愿景

如今开发者经常会在同一个项目上同时使用多种本地 Coding Agent（**Claude Code、Codex、Antigravity、OpenCode**）。这些工具的 session transcript 都保存在本地，但彼此之间上下文完全隔离。

**Context Agent** 的目标是实现跨 Coding Agent 的**无感上下文互通**——而且这个工具本身不是一个被动的向量检索库，而是**一个独立运行的 Agent**。它持续读取各家 Agent 的本地会话记录，统一归纳、自主维护项目文档与上下文关联，并在合适的时候将其他 Session 中的关键信息主动注入到正在工作的 Agent 中。

## 当前阶段

已完成四家目标 Agent 的本机实测与 **v1 统一数据模型及系统架构设计定稿**，准备进入 **Milestone 1（统一采集 + 离线回放验证）** 实现阶段。

## 文档导航

- [概念与核心思考](docs/concept.md)：项目的原始出发点、核心定位与候选思路。
- [已拍板决策 (ADR)](docs/decisions.md)：目标 Agent、跨平台策略、技术栈与核心设计基线。
- [v1 统一数据模型](docs/design/unified-data-model.md)：三层数据粒度、统一 TS 类型、四家精确映射与 7 张 SQLite 核心表。
- [v1 系统架构与工作流](docs/design/context-agent-architecture.md)：文档体系、3 级事件驱动、Session 认知追踪、主动注入防回环与自身 Context Management。
- [四家 Agent 技术调研与实测](docs/research/comparison.md)：Claude Code、Codex、Antigravity、OpenCode 的本机实测对比与单项报告。
- [待决问题](docs/open-questions.md)：剩余待验证项与演进记录。
