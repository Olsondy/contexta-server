# ADR 0030：注销身份由近期认证解析，取消注销与 Session 签发分离

- 状态：已接受
- 日期：2026-09-13
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

## 背景

ADR 0026 要求 `active` 与 `suspended` 学习者都能自行关闭账户，并曾决定在取消注销时向原 `active` 账户签发当前设备的新 Session。`suspended` 账户没有可用普通 Session，若 Client 还必须提交本地保存的 `accountId`，清除本地数据或更换设备后便可能无法行使关闭权，且账户编号本身不能证明主体身份。另一方面，若取消命令同时签发 Access/Refresh Credential，又要求七日内严格重放原响应，服务端就必须可恢复地保存原始凭证，扩大凭证暴露面。

## 决策

- 发起账户关闭所使用的新鲜微信或 QQ 认证证明同时解析目标 Learner Account 并授权关闭动作；Client 不提交 `accountId` 作为账户定位或授权依据。已有普通 Bearer 只能用于一致性校验，不能代替关闭专用的近期认证。
- 用户取消注销只把 Learner Account 恢复到 Closure Request 冻结的原状态，不恢复旧 Client Session，也不签发新的 Access 或 Refresh Credential。
- 原状态为 `active` 时，Client 在取消成功后重新执行正常微信或 QQ 登录，由该登录创建当前设备的新 Session；原状态为 `suspended` 时，账户恢复为 `suspended`，不能签发普通 Session 或恢复学习权限。
- 取消命令的幂等响应只包含账户与关闭申请的非敏感结果，不保存或重放任何登录凭证。

## 后果

- Client 的取消注销流程比原 ADR 0026 多一次明确的正常登录，但不会依赖本地保留的 Account ID，也不会为了幂等重放而持久化可恢复的 Session Credential。
- 关闭身份验证、关闭状态变更和普通 Session 签发形成清晰边界；未来如果要在取消时自动登录，必须重新设计凭证重放与存储边界。
