# ADR 0002：分离 Revision、Job 与不可变 Release

- 状态：已接受
- 日期：2026-08-13

> 2026-08-14：本文中的旧产品名已由 [ADR 0007](0007-adopt-contexta-server-identifiers.md) 取代；Revision、Job 与不可变 Release 的生命周期决策继续有效。

## 背景

Contexta 内容由导入或人工创建基础词条后触发 LLM 生成候选。模型生成、人工审核、TTS 等资产准备和 Client 发布具有不同责任。如果把它们压缩为一个 `published` 状态，会无法表达已审核但资产未完成、历史答案追溯和安全回滚。

## 决策

- Job 使用 `pending/running/succeeded/failed/cancelled`；
- 内容 Revision 使用 `draft/in_review/approved`；
- `approved` 表示审核完成和文本冻结，不表示已发布；
- Release 使用 `draft/active/inactive`；
- Active Release 引用确定 Revision 和资产版本，激活后成员不可变；
- 修改 approved 或已发布内容时创建新 Revision；
- 回滚通过重新激活历史 Release，不覆盖内容；
- Agent 只能写入 Draft Revision，不能审核和发布。

## 后果

数据模型会增加 Revision 和 Release Item 关系，但可以保证训练历史可复现、TTS 与文本一致、发布可审计并支持安全回滚。
