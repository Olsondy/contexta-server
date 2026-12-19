# ADR 0029：Release 吊销后保留安全的只读词汇浏览

- 状态：已接受
- 日期：2026-09-12

## 背景

最初 P0 产品定义允许已经学习过某个 Wordbook 的用户在 Release 被紧急吊销后继续只读查看单词，但禁止答题。ADR 0028 在收敛学习事实边界时把该能力进一步限制为只返回用户学过的 Word lemma，并排除了 Sense 和完整成员。这一限制改变了已经确认的用户体验，也与 Client 侧保留的只读词卡契约不一致。

Release Item 已保存不可变冻结快照，因此无需读取当前 Revision，也无需恢复可训练内容，就能从被吊销版本生成一个字段白名单明确的历史只读投影。

## 决策

- 只有对该 Wordbook 存在已接受 Learning Event 或 Word Completion 的账户，才能取得吊销后的个性化只读投影；Bookmark、Current Wordbook 或空 Session 不单独构成资格。无学习历史的用户不再看到该 Wordbook。
- 有资格的账户可以按被吊销 Release 的冻结顺序浏览全部成员。每个成员只返回 `wordId`、位置、lemma、基础发音，以及 Sense 的 `senseId`、位置、词性和中文释义。
- 只读投影不得返回 Revision 身份、学习优先级、词卡阅读、例句、题目语境、题干、选项、答案、证据、解析、辨析或 Provider/Prompt 等内部事实。
- 只读投影必须从最后一次被吊销 Release 的不可变 Content Snapshot 生成并校验 Schema、Word/Revision 身份和 Snapshot Hash；不得动态读取当前 Revision 拼接历史内容。
- Release Item 完整内容，以及 Training Session 的创建、恢复、读取和事件写入，仍统一拒绝并由正式 API 映射为 HTTP 410 `RELEASE_REVOKED`。吊销时相关进行中 Session 仍原子进入 `revoked`。
- 公共已知 Wordbook metadata 查询继续只返回无成员的 tombstone。完整只读成员仅属于经过身份和学习历史资格校验的个性化学习投影。
- 吊销后的历史进度以被吊销 Release 的完整成员集合为分母；`learnedWords` 仍单独表示该账户实际产生学习事实的成员。

## 对既有决策的影响

- 部分取代 ADR 0028 中“只返回已学 Word lemma、不返回 Sense 或完整成员”以及“不是只读词卡”的结论。
- 不改变 ADR 0027 的不可逆吊销、安全回滚、无自动回退和原子 Session 失效规则。
- 不改变 ADR 0028 的 Wordbook 范围学习事实、追加事件、复习投影和账户关闭规则。

## 后果

- 吊销继续彻底停止训练和问题内容读取，但不会无故剥夺用户已确认的单词浏览体验。
- Client API 必须为个性化吊销投影定义独立白名单 DTO，不能复用完整 Release Item DTO 后再依赖前端隐藏字段。
- 测试需要同时证明允许字段完整、进度分母正确，以及禁止字段没有通过嵌套对象或错误详情泄露。
