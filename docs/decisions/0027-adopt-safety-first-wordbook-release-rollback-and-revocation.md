# ADR 0027：采用安全优先的 Wordbook Release 回滚与不可逆吊销

- 状态：已接受
- 日期：2026-09-11

## 后续修订（2026-11-10）

本 ADR 的“当前最新 Revision”已先按 ADR 0051 收窄到用途，再由 [ADR 0091](0091-scope-content-by-purpose-and-source-owned-theme.md) 收窄到同 Word／用途／确切主题。其他主题的新版本不遮蔽本词本候选；既有不可变快照、当前版本校验、原子切换与不可逆吊销边界不变。以下正文保留历史表述。

## 背景

ADR 0002 确立了通过重新激活历史 Release 回滚，ADR 0016 将 Active Release 的唯一范围收窄为 `(environment, wordbook)`，但二者没有规定历史内容何时仍然安全。若允许任意重新激活历史 Release，已经由新 Word Revision 修正的版权、安全、合规或内容错误可能再次公开；若紧急吊销自动回退到旧版本，同样会在事故处理中重新暴露未经重新检查的内容。

## 决策

- 普通回滚不是无条件恢复历史版本。目标 Release 必须属于同一 Deployment Environment 和 Wordbook、从未被吊销，并且每个 Release Item 仍引用对应 Word 当前最新且 Approved 的 Word Revision；激活前必须通过与新版本相同的 Activation Readiness。
- 新版本激活和合法历史回滚都使用预期 Active Release、幂等键和 `(environment, wordbook)` 事务锁。原 Active 转为 Inactive、目标转为 Active 与 Active 指针切换必须原子完成，不产生短暂无版本窗口。
- 重新激活历史 Release 不创建伪版本，也不修改其成员、顺序或 Release Content Snapshot。
- 紧急吊销只针对当前 Active Release，由 admin 在受控原因类别、说明和 Wordbook 名称复核后执行。事务保存不可变吊销事实、将目标置为 Inactive、清除 Active 指针、调用已注册的 Learning Facts participant 并写审计；不得自动激活任何历史 Release。
- 被吊销 Release 永久禁止重新激活。误操作或事故修复只能创建、审核并激活新的安全 Release 向前处理。
- Wordbook 归档只用于从未激活且没有学习事实的 Wordbook，不能替代普通换版、回滚、Draft Release 废弃或紧急吊销。

## 对既有决策的影响

- 收窄 ADR 0002 和 ADR 0016 中“重新激活历史 Release”的一般表述：只有仍满足当前安全条件的历史 Release 才能直接回滚。
- 延续 ADR 0016 的按 `(environment, wordbook)` Active 唯一性、成员子集发布和历史不可变原则。

## 后果

- 内容安全优先于事故期间的自动可用性；紧急吊销后 Wordbook 可以暂时没有 Active Release。
- 修正过的旧 Revision 不会因普通回滚重新公开，运营人员必须基于当前安全内容创建新 Release。
- Release 吊销与后续 Learning Facts 接入需要共享事务边界；真实 participant 尚未接入前只能证明吊销事实与空实现协议，不能声称 Session 已进入 `revoked`。

## 实施状态更新

- 2026-09-12：`feat/learning-facts` 已实现并注册真实 activation/revocation participant；当前代码会在同一 Release 事务内 supersede Revision 已变化的 Session 或 revoke 被吊销 Release 的 Session。正式 Client API 仍未交付。
