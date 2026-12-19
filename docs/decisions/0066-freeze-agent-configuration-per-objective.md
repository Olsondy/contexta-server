# ADR 0066：助手配置按 Objective 冻结

- 状态：已接受
- 日期：2026-10-13

## 背景

[ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 规定 Conversation 创建时冻结解析后的助手配置快照，之后该 Conversation 的全部 Turn、澄清、方案编译与批准只读这份快照，文案保存只影响新 Conversation。

一个 Conversation 可以顺序处理多个 Objective，每个内容生成 Objective 形成一份方案。运营人员长期复用同一个会话时，修改助手配置后在这个会话里继续提新需求，配置不生效；必须另开会话。冻结的本意是让一份方案的制定过程始终处在同一份配置下，把整个会话锁住超出了这个需要。

## 决策

### 1. 冻结点从 Conversation 下移到 Objective

- 每个 Objective 开始时，把代码定义与各作用域当前文案合并为解析后配置快照，连同 hash 冻结在该 Objective 上。
- 该 Objective 的 Turn、澄清、建议、方案提案、方案编译与批准只读这份快照，不回查当前文案。
- 方案确认时，Approved Scheme 记录的配置引用与 Prompt 版本取自该 Objective 的快照。已确认的方案、Batch、Run 和历史任务不变。
- 文案保存只影响之后开始的 Objective。同一个 Conversation 在上一个 Objective 结束后开始的下一个 Objective 使用新配置。

### 2. 进行中的 Objective 保持原配置

已经开始、尚未结束的 Objective 继续使用它开始时的配置，包括被暂停后恢复的 Objective。原因：已确认的 Facts 是按当时的取值范围、澄清选项和 Prompt 变量校验的，中途换配置可能与它们对不上，也让同一份方案前后几轮使用不同规则，难以追溯。

### 3. 每个 Turn 按它所属的 Objective 解析模型与提示词

Turn 的模型选择与 Interaction Prompt 在确定 Objective 之前解析，因此使用同一条规则预判配置：

- Conversation 有前台 Objective → 用它的快照。
- 没有前台 Objective，且这条消息要求继续之前的需求、存在已暂停的 Objective → 用最近暂停的那个 Objective 的快照。
- 其余情况 → 用当前配置，随后开始的 Objective 冻结同一份。

Objective 确定后核对两者的配置 hash；不一致（配置恰好在这两步之间被保存）时该 Turn 失败并提示重新发送，不使用不一致的组合继续。

一个 Turn 中途因查询意图不同而另起的 Objective，沿用该 Turn 正在使用的配置，不重新读取当前配置。

### 4. 兼容

- `agent_conversation_objectives` 新增可空的 `agent_configuration` 与 `agent_configuration_hash`，两者同时为空或同时有值。
- 此前开始、没有自身快照的 Objective 继续读取所属 Conversation 的快照。Conversation 仍在创建时保存快照，不回填历史 Objective。
- 当前代码无法解析某个 Objective 的快照时，该 Objective 不能继续，处理方式与 ADR 0046 对 Conversation 的规定相同。

## 取代关系

取代 ADR 0046 中“Conversation 冻结解析后配置快照”“文案保存只影响新 Conversation”两条。ADR 0046 的其余结论不变：结构由代码定义、文案按作用域追加不可变版本、保存即生效、不兼容文案回退到代码默认值。

## 影响

- 修改助手配置后不必另开会话；在同一会话里开始下一个需求即可生效。
- 配置页的提示由“只影响新对话”改为“只影响之后开始的需求”。
- Objective 创建的审计记录增加配置 hash。Turn 轨迹和方案中的配置 hash 取自 Objective。
- 每个 Objective 保存一份完整快照，存储随 Objective 数量增长。

## 已知取舍

- 进行中的需求无法切换到新配置；当前没有在同一会话内放弃进行中需求并重新开始的入口，需要先完成它或另开会话。
- 会话列表 DTO 中的配置 hash 仍是 Conversation 创建时的值，界面目前不展示。
