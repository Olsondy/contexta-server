# ADR 0028：按词本隔离学习事实并原子失效已修正内容

- 状态：已接受
- 日期：2026-09-12

> 后续修订：吊销后的只读内容范围由 [ADR 0029](0029-retain-safe-read-only-vocabulary-after-release-revocation.md) 部分取代；本 ADR 的 Session 阻断、学习事实隔离和原子失效决策继续有效。
>
> 后续修订：面向账户的近七日新增单词统计由 [ADR 0031](0031-count-account-wide-unique-new-words.md) 改为跨词本按 Word 去重；本 ADR 的 Wordbook Completion、Needs Review 与训练隔离决策继续有效。

## 背景

同一个 Word 可以属于多个 Wordbook，并在不同学习方向下使用不同 Revision 和题组。若完成与复习状态跨 Wordbook 共享，用户可能在没有完成当前词本训练时被标记为“完整学完”。另一方面，Release 换版、Revision 修正和紧急吊销会改变内容可用性；若只在下次读取时惰性修正 Session，激活成功后仍可能短暂恢复旧题。原规格还把 Training Session 与 Word Attempt 混用，并错误假定存在独立于 Revision 的基础 Sense，导致账户关闭与吊销投影没有稳定边界。

## 决策

- Training Session 是一次 `practice` 或 `review` 练习尝试的唯一聚合，不另建 Word Attempt。已接受的 Learning Event 只追加；当前题目、进度和可恢复 Session 是可重建投影。
- Word Completion 按 `(account, wordbook, word)` 隔离，Needs Review 按 `(account, wordbook, word, revision, question)` 隔离。Bookmark 继续作为明确例外按 `(account, word)` 全局唯一。
- P0 不新增复习列表或复习中心。首页当前 Word 的唯一主按钮优先恢复已有 Session；没有进行中 Session 时，有 Needs Review 就创建只含对应题目的 review Session，没有则创建完整题组的 practice Session。已有 Session 始终返回其真实 purpose，不被另一种创建意图自动替换。
- Bookmark 的 contextWordbookId 是最近一次显式选择的历史上下文。来源失效时保留并标记不可用，同时提供当前可用 contexts；只有用户明确选择才更新。Bookmark 不因来源失效被删除，也不构成吊销 Wordbook 的历史展示资格。
- 新 Release 激活且某个 Word 的 Revision 已变化时，Release Service 必须在同一事务通过 Learning Facts participant 将相关 `inProgress` Session 标记为 `superseded`。Revision 未变，或 Word 仅从新 Release 移除而未发生内容修正时，已开始 Session 继续使用原冻结内容。
- Release Revocation 后，有学习历史的账户只能读取 Wordbook Tombstone、历史进度和自己实际学习过的 Word lemma；不返回 Release 完整成员、Sense、阅读、题目、答案或解析。未学账户不再看到该 Wordbook。
- 账户关闭删除可恢复学习投影并解除个人 Session 恢复关系；已接受的 Learning Event 保留为无身份映射的匿名历史，不能用于恢复个人 Session 或学习明细。

## 后果

- 两个 Wordbook 即使包含同一个 Word，也分别计算各自的完整学完与复习；面向账户的近七日新增单词统计按 ADR 0031 独立投影，不能反向把一个学习方向的完成事实写入另一个 Wordbook。
- Client 继续使用首页现有单一练习入口；后续联调只需修正按钮状态与 Session purpose，不新增页面或一级导航。收藏上下文失效时需要提供明确的不可用状态与用户选择路径。
- Release 激活事务需要稳定的 Learning Facts participant，并承担相关 Session 失效写入；测试必须覆盖激活与 supersede 的原子性和失败回滚。
- 吊销后的页面不再是完整“只读词卡”，而是无发布内容的学习历史降级视图。Sense 属于 Revision 内容，不能作为所谓基础数据绕过吊销。
- Training Session、Learning Event、Word Completion、Needs Review 和 Wordbook Tombstone 成为后续 Service、Schema 与 Client API 必须统一使用的领域语言。
