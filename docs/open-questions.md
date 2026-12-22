# 开放问题与验证计划

## 待验证

- **宿主兼容性**：在真实 Antigravity 会话中验证 `SessionStart` 和 `PreInvocation` 注入效果，记录宿主版本和权限。分别验证 Codex CLI 与桌面版的 Hook 信任流程。
- **记忆质量**：通过离线回放评估跨会话简报的遗漏、误推和过期决策，检查接口字段与错误码是否保真。
- **跨平台交付**：在 Windows 和 macOS 安装包中验证托盘、重连、多工作树路径和配置复制。

## 已解决

| 事项 | 结论 |
| --- | --- |
| 首期范围与技术栈 | [D1–D3](decisions.md) 确定四个智能体、Windows 和 macOS、TypeScript 与 Node.js。 |
| 数据模型与验证路径 | [统一事件模型](design/unified-data-model.md)采用 SQLite 索引和 Markdown 记忆。离线回放与实时守护进程均已实现。 |
| 整理与简报 | [D7–D8](decisions.md) 记录项目授权、冷启动、回合整理、简报作废与防回环策略。 |
| 桌面管理界面 | [D9](decisions.md) 已实现项目和智能体管理、五泳道轨迹、简报检查及文档编辑。 |
| Pull 查询接口与 MCP | [D10](decisions.md) 已实现带授权检查和脱敏的只读查询及四个 stdio MCP 工具。 |
| OpenCode 原生插件 | [D10](decisions.md) 已实现系统上下文推送和三个原生查询工具，桌面端可复制推送和查询配置。 |
