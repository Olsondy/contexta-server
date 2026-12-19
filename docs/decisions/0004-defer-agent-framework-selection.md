# ADR 0004：先设计受约束内容 Agent，再决定工作流框架

- 状态：已接受
- 日期：2026-08-13

## 背景

导入或创建单词后，LLM 将参与释义、例句、原创考试语境题、选项和固定解析候选的生成。这是离线内容生产 Agent，但“使用 Agent”不等于第一天必须引入 PocketFlow、LangGraph 等编排框架。

## 决策

- 在真实 LLM 接入前单独设计输入、输出 Schema、工具白名单、节点状态机、Prompt、模型、评测和成本护栏；
- 第一版优先使用 TypeScript 显式函数、Provider Adapter 和 Zod；
- Agent 只生成 Draft Revision，不得批准或发布；
- 出现多节点复用、复杂分支、暂停恢复或人工节点等证据后，再选择工作流框架；
- 阶段 A 只建立 Worker、Job 和模块边界，不实现 Agent 内部逻辑。

## 后果

项目保留 Agent 能力和可追溯性，同时避免在工作流尚未稳定时承担框架锁定和运维复杂度。

## 后续决定

[ADR 0011](0011-adopt-ai-sdk-runtime-and-aicss-visual-language.md) 在统一 Agent 工作台边界明确后，采用 Vercel AI SDK 作为隔离的轻量 Agent/流式协议基础，并继续暂缓 PocketFlow、LangGraph 等图编排框架。该后续决定不改变本文对领域契约、Provider Adapter、Zod、PostgreSQL Job 和 Draft-only 权限的要求。
