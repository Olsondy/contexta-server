# ADR 0032：幂等命令重放当前资源状态

- 状态：已接受
- 日期：2026-09-13
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

## 背景

P0 原先把幂等统一描述为“重放原响应”。对于创建或恢复 Training Session、设置 Bookmark 等资源型命令，首次请求可能已经成功，但在 Client 重试前资源又被同账户的另一设备推进。严格返回首次响应会把已回答题目或其他较新状态重新交给 Client；若响应包含 Credential，还会迫使服务端保存可恢复的秘密原文。

## 决策

- `Idempotency-Key` 保证同一主体、命令、key 与规范请求只执行一次 mutation；它不保证资源型响应永远返回首次读取到的旧投影。
- 资源型命令重放首次 mutation outcome 与同一资源身份，再从服务端事实源读取并返回该资源的最新已提交安全投影。不同规范请求复用同一 key 仍返回 `IDEMPOTENCY_CONFLICT`。
- Training Session 创建或恢复在同一账户、Wordbook 与 Word 已存在有效 `inProgress` Session 时始终返回同一个 Training Session；跨设备和网络重试不会创建分叉 Session。已接受的 answer/reveal 立即体现在后续读取与重放中，未被服务端接受的操作不改变状态。
- Learning Event 的 `clientEventId` 继续标识不可变的逻辑事件：重复事件返回首次接受的事件事实，同时附带当前安全 Session 投影。Session 完成由服务端从已接受的题目事件推导，Client 不提交独立的“题目完成”或“Session 完成”指令。
- 幂等记录不得保存微信 code、QQ code、手机号、Access/Refresh Token 或其他秘密原文。每次 HTTP 响应生成新的 `requestId`。

## 后果

- Client 在超时重试和换设备恢复后看到服务端最新已提交事实，不会因旧幂等响应回退题目状态。
- 幂等基础设施需要区分不可变 mutation outcome、资源身份和可刷新公开投影；Route Handler 不能简单缓存并原样回放完整 HTTP body。
- 测试必须覆盖同一请求首次成功、资源随后推进、旧 key 重放仍返回同一资源及其最新状态，并证明不同账户即使复用相同 key 也完全隔离。
