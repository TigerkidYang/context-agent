# Open Questions & Next Decisions

本文档追踪尚未拍板的关键设计与产品问题；已拍板的决策已迁移至 [decisions.md](decisions.md)。

---

## 当前最核心的 3 个待决问题

### 1. Context Agent 的核心工作流与文档机制（最高优先级）
拿到四家统一的会话数据后，Context Agent 具体怎么运作？
- **文档形态**：它自主维护哪些项目文档（例如项目概览、决策记录、活跃主题、试错记录），目录是半结构化模板还是完全由 Agent 自主演进？
- **跨 Session 关联与注入判断**：如何判断 Session A 里的某个新决策/变化会影响正在运行的 Session B？如何为每个活跃 Session 动态维护一份精简、高信噪比的“待注入上下文”？
- **触发时机与成本控制**：什么事件触发 Context Agent 推理（例如每轮结束、需求变化、定时/空闲整理），如何控制 Token 消耗与注入延迟？
- **信息分级与防幻觉**：如何区分「用户明确要求」、「已验证代码/测试事实」与「Agent 临时推测」，避免错误判断跨 Agent 扩散？

### 2. 统一事件格式与本地存储设计
结合 [四家调研对比](research/comparison.md) 的实测结果，设计统一的中间数据模型：
- 最小统一字段集需要覆盖哪些信息？（`project_id` / `worktree_root`、`agent`、`session_id`、`event_id`、`timestamp`、`kind`、`role`、`content`、`files_touched`、`source_ref` 等）
- 存储分层：原始规范化事件与游标/防回环指纹用 SQLite 还是 JSONL？Context Agent 维护的知识层与各 Session 待注入上下文用纯 Markdown 文件？
- 如何妥善处理四家特异点（Codex SQLite + JSONL 互补、Antigravity 重复 `step_index`、Claude Code `role=user` 混含 `tool_result`、OpenCode `part` 就地更新）？

### 3. MVP 验证路径与首个里程碑
- **路线 A（先做离线回放实验）**：先实现四家（或先 2 家）的只读采集与统一归一化，拿本机真实项目的历史 Session 按时间顺序回放，验证 Context Agent 自主维护文档 + 生成预注入上下文的真实质量，再接 Hook 注入。
- **路线 B（最小闭环直通）**：直接选两个最顺手的 Agent（例如 Claude Code + Codex 或 OpenCode），先跑通「实时采集 → Context Agent 处理 → Hook 无感注入」端到端最小可用版，再扩展到全部四家。

---

## 已拍板（归档索引）
- ~~第一版支持的 Coding Agent 范围~~ → 见 [D1](decisions.md#d1-首期目标-coding-agent已定)（Claude Code、Codex、Antigravity、OpenCode）
- ~~跨平台支持策略~~ → 见 [D2](decisions.md#d2-跨平台策略windows--macos已定)（Windows + macOS，薄适配层 + GitHub Actions `macos-latest`）
- ~~技术栈与运行时选型~~ → 见 [D3](decisions.md#d3-核心技术栈typescript--nodejs暂定主选待进入编码前复核)（TypeScript + Node.js）
