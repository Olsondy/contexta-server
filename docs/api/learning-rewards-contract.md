# 学习奖励 Client API 契约

> 状态：服务端学习奖励协议 `4.1.0` 与 `5.2.0` 的今日汇总已实现，Client 跨仓联调待验收。依据 [ADR 0047](../decisions/0047-configure-learning-rewards-and-record-grants.md)、[ADR 0049](../decisions/0049-register-buddies-with-server-delivered-asset-bundles.md) 、[ADR 0050](../decisions/0050-preview-question-xp-and-scope-rules-by-question-type.md)、[ADR 0052](../decisions/0052-let-operators-rename-buddies-and-add-eyewear-layers.md) 与 [ADR 0058](../decisions/0058-return-daily-reward-summary-by-wordbook-and-wordbook-learning-totals.md)。正式机器契约见 [`openapi.v1.json`](openapi.v1.json) 与 [`fixtures.v1.json`](fixtures.v1.json)；公开素材接口见[伙伴素材包契约](buddy-assets-contract.md)。

## 协议边界

[ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md) 的服务端修订已交付工作区：成长概览通过 `badgeAssets` 返回全部启用定义以及本账户已获得的停用定义（含初始及管理员新增项），包含当前名称、说明、勋章等级及彩色／灰度资源；初始金色 `firstWordbookCompletion` 仍为账户内仅一次。注册欢迎与欢迎补发均静默，日期采用账户原始 `createdAt`，认证响应不增加 `newlyGrantedBadges`。当前生成契约为 `11.0.0`，新增服务端练习心跳并停用旧时段写入，见下方心跳契约；`10.0.0` 的内容版本升级及阅读标题见[词条内容契约](content-contract.md)；`9.0.0` 相对 `8.1.0` 只改动账户 `avatar` 与新增头像接口，见 [ADR 0076](../decisions/0076-store-learner-uploaded-avatars-in-object-storage.md)，保留 `6.0.0` 的系统时区修订；Client 对接已于 2026-10-16 由用户确认完成；微信真机与生产部署仍需独立证据。当前未上线，不提供金色历史补发。

- 路径均使用 `/api/v1`，JSON 字段使用 `camelCase`，时间为带时区的 ISO 8601，日历日期为 `YYYY-MM-DD`。所有响应包含 `requestId`，所有错误继续使用 `{ code, message, requestId, details? }`，Client 只依赖 `code`。
- 账户奖励、学习记录及伙伴拥有关系端点要求 Learner Account 的有效 Bearer Session；公开伙伴目录与素材清单可匿名读取。`suspended`、`closurePending` 和 `closed` 账户不获得普通学习能力。请求体不包含 `accountId`；它只从 Session 取得。
- 所有写操作要求 `Idempotency-Key`。相同账户、命令、key 和规范请求仅执行一次；相同 key 配不同请求返回 `409 IDEMPOTENCY_CONFLICT`。重放返回首次 mutation 的身份及固定发放结果，余额、目标进度、装备等资源投影从最新已提交事实重新读取。每次响应生成新的 `requestId`。
- 规则金额、单次发放与余额均为非负整数，账本中的兑换扣减用负整数表示；单位是 XP 或积分，不使用小数或货币单位。客户端不传奖励金额、正确率、余额、Session 完成状态或积分扣减值。
- 奖励记录与学习事实的日期计算统一使用服务端运行环境的系统时区；API 显式返回日期和时区。XP 总量和积分余额均属于账户，不按 Wordbook 分账。积分不限制学习能力。
- `clientApiVersion` 为 `4.1.0`：在 4.0.0 伙伴协议之上，同一次发布增加逐题 `xpPreview`、账户 `level`、事件 `sessionLevelUp` 和七日答题/目标统计。请求、路径与 `client-content.v1` 不变；新增响应字段通过兼容性检查。旧 `/api/v1/me/companion*` 与 `/api/v1/companion/appearances` 路径保持移除。Client 应在启用新展示前一次同步完整契约。
- `clientApiVersion` `5.0.0`：按 [ADR 0051](../decisions/0051-separate-wordbook-learning-purposes-from-content-scenes-and-safeguard-release-replacement.md) 把公开词本目录、详情和个人词本中的 `directionCode`／`directionName` 替换为必填的 `purposeCode`／`purposeName`，不保留旧字段，属于不兼容变更；奖励、等级与统计协议不变。
- `clientApiVersion` `5.1.0`：按 [ADR 0052](../decisions/0052-let-operators-rename-buddies-and-add-eyewear-layers.md) 在伙伴目录与形态状态的每个形态增加必填 `name`，并在素材包图层增加 `eyewear` 角色与 `slide`；只新增响应字段，通过兼容性检查。

- `clientApiVersion` `8.0.0`：勋章标识从七枚封闭枚举改为服务端目录约束的稳定字符串，`badgeAssets` 增加必填 `name`、`description`，返回全部启用定义及本账户已获得的停用定义；初始及新增项遵循相同展示边界，DTO 字段形状不变。旧 Client 的封闭枚举校验不兼容，须同步目录渲染及契约后接入。认证与事件通知形状保持不变。
- 历史 `clientApiVersion` `6.0.0`：`timezone` 从固定上海字面量扩展为经过校验的 IANA 标识（例如 `UTC`、`America/New_York`）；业务日期、每日目标、XP 与统计使用此时区。Client 必须移除字面量校验和设备日期推导，先适配并锁定新契约，再协调服务端时区切换；旧 Client 不保证兼容。示例中的 `Asia/Shanghai` 只是合法示例。
- 历史 `5.2.0`：按 [ADR 0058](../decisions/0058-return-daily-reward-summary-by-wordbook-and-wordbook-learning-totals.md) 新增 `GET /api/v1/me/today`，在 `GET /api/v1/me/rewards` 增加必填 `learnedWordCount`，并在 `GET /api/v1/me/wordbooks` 每个词本的 `learning` 增加必填 `firstLearnedAt` 与 `totalHandledQuestionCount`、顶层增加必填 `completedWordbookCount`；只新增路径与响应字段，通过兼容性检查。

## 伙伴协议

`GET /api/v1/buddies` 从九只代码注册的伙伴中返回已发布素材的伙伴，各有 `id`、`name`（运营可修改的当前名称）、`kind`、`acquisition: free | redeem`、`pricePoints`、`available` 和 `forms: [{ formId, name, requiredLevel, bundleVersion, assetBundleUrl }]`。唯一免费伙伴为 `timi`（Timi，`animal`），价格固定为 0 且始终可领取；八只兑换伙伴的初始价格见下表，已有价格目录行优先于代码初始值，Sunny 无目录行时为 30 积分。目录只包含通过清单校验且图层文件存在的伙伴。`assetBundleUrl` 是服务端解析后的完整地址；Client 请求该地址取得清单，并只使用清单中的完整图层 `url`。素材失效时该伙伴从目录隐藏，学习 API 继续可用。

`GET /api/v1/me/buddies` 返回 `{ buddies: { currentBuddyId, owned }, requestId }`。`currentBuddyId` 未领取时为 `null`；`owned` 中每项有 `buddyId`、`acquiredAt` 和 `selectedFormId`（初始为 `"base"`）。只读取已提交的账户事实，不会隐式领取。

`POST /api/v1/me/buddies/claims` 需要 `Idempotency-Key`，请求体 `{}` 或 `{ "buddyId": "timi" }` 领取唯一免费默认伙伴 Timi。跳过选择后首次需要伙伴时仍通过该入口领取 Timi。领取 `robot` 或 `robot-free` 返回 `404 BUDDY_NOT_AVAILABLE`。重复领取不扣积分，首次领取会选为当前伙伴，已有选择不变。

| ID | 默认名称 | 类型 | 初始积分价格 |
| --- | --- | --- | --- |
| `timi` | Timi | `animal` | 免费 |
| `robot` | Sunny | `object` | 30 |
| `strawberry` | Jam | `food` | 20 |
| `american-shorthair-cat` | Miso | `animal` | 40 |
| `dalmatian` | Pip | `animal` | 60 |
| `calf` | Clover | `animal` | 70 |
| `happy-fox` | Amber | `animal` | 90 |
| `panda` | Patch | `animal` | 120 |
| `ragdoll-cat` | Velvet | `animal` | 120 |

全部 `base` 形态默认名为 Original；`dalmatian` 的 `detective` / `street-cool` / `gentleman` 为 Sleuth / Shades / Dapper；`calf` 的 `scholar` / `gardener` / `explorer` 为 Scholar / Gardener / Explorer。运营名称覆盖仍按 ADR 0052 生效。

ADR 0100 数据迁移将 `robot-free` 的拥有关系和当前选择改为 `timi`，保留获取时间、获取方式和形态选择，删除旧读书机器人的名称覆盖。历史免费领取的 `robot` 原样保留，不补扣积分，也不自动领取 Timi。新素材由 #154 生成并登记，Timi 已有可读取的基础形态素材；旧机器人素材 fixture 已由 Timi 新素材替换。素材包响应的破坏性变更使协议主版本升至 `12.0.0`，详见[素材包契约](buddy-assets-contract.md)；静态素材登记不代表真机验收或生产发布完成。

`PUT /api/v1/me/buddies/current` 需要 `Idempotency-Key`，请求体 `{ "buddyId": "robot" }`，只能选择已拥有伙伴，成功返回最新 `buddies` 状态；未拥有返回 `409 BUDDY_NOT_OWNED`。免费领取请求中的未知或非免费伙伴返回 `404 BUDDY_NOT_AVAILABLE`，畸形请求返回 `422 INVALID_REQUEST`。读取使用 `Cache-Control: private, no-store`，写操作沿用账户级幂等规则。这些账户端点都要求有效 Learner Session。

`POST /api/v1/me/buddies/redemptions` 需要 `Idempotency-Key`，请求体 `{ "buddyId": "strawberry" }`；成功返回 `{ redemption: { redemptionId, buddyId, pointsSpent, redeemedAt }, buddies, pointsBalance, badgesGranted, requestId }`。服务器在账户事务中按接受时价格检查余额，写入永久兑换事实、积分扣减与伙伴拥有关系；首次取得伙伴时设为当前伙伴。兑换前在账户锁内检查拥有关系；已拥有（免费或兑换）返回 `409 BUDDY_ALREADY_OWNED`，不扣积分，不写账本、兑换或拥有记录。相同幂等键重放保留首次价格和兑换 ID，余额及伙伴状态取最新事实；同一幂等键不能用于不同伙伴。余额不足返回 `409 INSUFFICIENT_POINTS`，免费、未知或未上架伙伴返回 `404 BUDDY_NOT_AVAILABLE`。已拥有的伙伴下架后仍可切换，新幂等键重复兑换仍返回 `409 BUDDY_ALREADY_OWNED`。Admin 在 `/dashboard/settings/parameters?section=buddies` 仅能调整八只已注册兑换伙伴的价格和上架状态，变更带审计记录。

## 按题 XP 预告

Training Session 的创建、读取及追加事件响应为每道题提供 `xpPreview: { base, correctBonus, claimedToday }`。预告读取当前有效规则、账户题目处理历史与当天重复练习剩余额度，和结算共用取值逻辑；今天已计题时两个金额均为 0。它不写入账本、不预占额度，也不保证随后规则变化或其他会话消费额度后的实际奖励。多个待做题分别展示当前剩余额度，不将额度提前分配到题目。

## 题型奖励与重复练习上限

奖励参数支持已注册题型 `single-choice.v1` 与 `true-false.v1` 的首次基础 XP、重复基础 XP 和首次答对加成覆盖。未配置覆盖时使用全局默认；覆盖停用时该项为零，删除覆盖恢复默认。结算使用冻结题目的题型，Admin 在奖励规则页配置，修改保留审计。

重复练习 XP 按账户与上海自然日累计，达到可配置的每日上限后发放为零，跨越上限的题只发剩余额度。每日题数、目标与学习进度仍正常计算，首次练习不占用额度。未配置或停用每日上限时，重复练习额度为零；已接受的历史发放不重算。

## 既有答题端点的增量响应

`POST /api/v1/training-sessions/{sessionId}/events` 的请求体、`Idempotency-Key`、状态码和既有字段保持原样。成功响应包含必填 `reward`。Client 只能在成功响应后展示奖励；`skip` 的发放金额为零。重放同一 Learning Event 时，`eventXpGranted`、`completionPointsGranted`、`badgesGranted` 和 `goalReachedByEvent` 保留首次接受结果，`xpTotal`、`pointsBalance`、`daily`、`sessionXpGranted`、`level` 与 `sessionLevelUp` 读取当前已提交事实。下例只用字符串代替既有的 `trainingSessionV1` 对象，其余字段是实际 DTO 形状。

```json
{
  "acceptedEvent": "answer",
  "completed": true,
  "idempotent": false,
  "session": "现有 trainingSessionV1 对象",
  "reward": {
    "eventXpGranted": 2,
    "sessionXpGranted": 20,
    "level": { "level": 4, "levelStartXp": 90, "nextLevelXp": 140 },
    "sessionLevelUp": null,
    "completionPointsGranted": 2,
    "xpTotal": 120,
    "pointsBalance": 7,
    "badgesGranted": ["firstWordCompletion"],
    "goalReachedByEvent": true,
    "daily": {
      "date": "2026-09-25",
      "timezone": "Asia/Shanghai",
      "goalQuestionCount": 10,
      "handledQuestionCount": 10,
      "goalReached": true
    }
  },
  "requestId": "req_example"
}
```

`sessionXpGranted` 是该 Session 到响应时已提交的 XP 发放合计，用于题组完成页；`completionPointsGranted` 只在当前被接受事件首次形成 Word Completion 时可能大于零。`badgesGranted` 是本事件直接授予的徽章 ID，可能为空。`goalReachedByEvent` 仅表示本事件接受时首次跨越当时设置的目标阈值；未设置目标、未跨越或 `skip` 时为 `false`，Client 对 `idempotent: true` 的重放不再次播放达标动画。后来修改目标只改变当前 `daily` 状态，不改此事件结果。

同日同账户对同一稳定 `questionId` 再次有效处理，`eventXpGranted` 为零；事件仍按现有 Learning Facts 规则接受或拒绝。答错和 `reveal` 可得基础 XP，但不计主动答对加成。首次练习按账户与稳定 `questionId` 的历史有效处理判定：此前没有被接受的 `answer` 或 `reveal` 才属于首次，与 Session purpose、词本和 Word Completion 无关。首次主动答对才有加成；后续重复练习只使用重复练习基础值。`skip` 不算有效处理；被接受的 `answer` 或 `reveal` 即使发放为零，也计入历史处理和每日题数。未完成的暂放题不能触发首次积分。重复 `clientEventId` 对应同一规范 Learning Event 时，按照 ADR 0032 返回原事件结果和当前安全 Session 投影；不同事件复用该 ID 返回 `409 CLIENT_EVENT_ID_CONFLICT`。

首次积分只在 `practice` Session 的最后一道 pending 题被有效处理、且该三元组首次形成 Word Completion 时结算。主动答对率的分子是本冻结题组中最终状态为 `answeredCorrect` 的题数，分母是该 Session 冻结的完整基础题数；`answeredIncorrect`、`revealed` 均在分母中且不进入分子。达到规则阈值时才发主动答对率奖励。结算读取该完成事件被接受时生效的规则，早先 XP 不重算；所有相关账本记录、Word Completion 和余额变化在同一事务提交。Client 不提交单独的结算命令。

## 账户奖励与练习概览

`GET /api/v1/me/rewards`，返回 `200`、`Cache-Control: private, no-store`。该读取把答题页与“我的”页需要的账户事实合并，避免 Client 自行聚合事件或跨多个端点拼接余额。账户奖励与伙伴拥有关系端点都要求有效学习者 Bearer Token。下例仅保留目录的第一项，完整目录见 fixture。

```json
{
  "xpTotal": 120,
  "level": { "level": 4, "levelStartXp": 90, "nextLevelXp": 140 },
  "pointsBalance": 7,
  "daily": {
    "date": "2026-09-25",
    "timezone": "Asia/Shanghai",
    "goalQuestionCount": 10,
    "handledQuestionCount": 10,
    "goalReached": true
  },
  "practiceDays": {
    "currentStreak": 3,
    "longestStreak": 7,
    "totalDays": 9,
    "lastCompletedDate": "2026-09-25"
  },
  "badges": [
    { "badgeId": "firstWordCompletion", "grantedAt": "2026-09-25T08:00:00.000Z" }
  ],
  "badgeAssets": [
    {
      "badgeId": "firstWordCompletion",
      "name": "点亮第一词",
      "description": "首次完整学完一个单词",
      "material": "silver",
      "version": "074b12fed661db51",
      "colorUrl": "https://api.example.com/badge-assets/firstWordCompletion/074b12fed661db51/color.png",
      "grayscaleUrl": "https://api.example.com/badge-assets/firstWordCompletion/074b12fed661db51/grayscale.png",
      "width": 512,
      "height": 512,
      "format": "image/png"
    }
  ],
  "learnedWordCount": 4,
  "requestId": "req_example"
}
```

`goalQuestionCount` 为正整数或 `null`；为 `null` 时 `goalReached` 固定 `false`。`handledQuestionCount` 对同一账户、同一稳定题目、同一上海日期只计一次，包含被接受的 `answer` 与 `reveal`，不含 `skip`。`currentStreak` 在今天尚未完成完整 Session 但昨天已完成时仍表示截至昨天的连续值；今天和昨天都没有完成时为零。`lastCompletedDate` 为日期或 `null`。`totalDays` 为去重后的累计练习日数。奖励概览与事件奖励均包含必填 `level: { level, levelStartXp, nextLevelXp }`，按当前累计 XP 与同一份等级参数计算；最高已配置等级的 `nextLevelXp` 为 `null`。事件另含 `sessionLevelUp: { from, to } | null`：比较当前累计 XP 扣除本 Session 已提交 XP 后的等级与当前等级，没有跨级时为 `null`，重放同样读取当前已提交事实。等级本身不记账。

`badgeId` 为服务端目录中的稳定标识，格式为首字符英文字母、后续为英文字母／数字／下划线／连字符，总长 1–100。Client 不维护七枚白名单，通过 `badgeAssets` 取得展示元数据；无法识别或缺失目录项时安全跳过，不能执行服务端的授予条件。勋章只由有效账户或学习事实授予，同一账户每种最多一次，不扣积分。

`learnedWordCount` 是账户在任意词本完整学完过的不同单词数，按稳定 `wordId` 去重，与近七日统计的新学单词同一口径：在另一个词本再次学完、重练或内容换版都不重复计数，词本归档、吊销或成员移除后不减少。Client 用它展示全部词本的累计学完词数，不把各词本的 `completedWordCount` 相加。

## 今日汇总

`GET /api/v1/me/today`，返回 `200`、`Cache-Control: private, no-store`，要求有效学习者 Bearer Token。响应是当前账户在响应 `timezone` 所指业务日当天的汇总，读取不写入任何账本或学习事实。

```json
{
  "date": "2026-10-11",
  "timezone": "Asia/Shanghai",
  "handledQuestionCount": 12,
  "xpGranted": 102,
  "pointsGranted": 3,
  "wordbooks": [
    {
      "wordbookId": "opaque-id",
      "name": "学术阅读词汇",
      "handledQuestionCount": 9,
      "completedWordCount": 2,
      "xpGranted": 74,
      "pointsGranted": 2,
      "lastActivityAt": "2026-10-11T02:42:00.000Z"
    }
  ],
  "requestId": "req_example"
}
```

顶层 `handledQuestionCount` 与 `/me/rewards.daily.handledQuestionCount` 是同一事实，不以每日目标为上限，达标后继续答题仍会增加。`xpGranted` 与 `pointsGranted` 只累计当天发放的数额，不扣除当天的积分兑换。本接口不返回每日目标或是否达标，两者仍只来自 `/me/rewards`；两个接口分别读取，Client 不做交叉校验。

`wordbooks` 包含当天至少有一个被接受的 `answer` 或 `reveal` 的词本，按 `lastActivityAt` 降序；只有 `skip` 的词本不出现，当天没有练习时为空数组。每道当天计入的题目只归属当天第一次有效处理它的词本：同一题当天又在另一个词本被处理时，不计入后者的题数，也不产生 XP，因此词本项的 `handledQuestionCount` 与 `xpGranted` 可以为 0。各词本的 `handledQuestionCount`、`xpGranted`、`pointsGranted` 之和等于顶层对应值。

词本项的 `completedWordCount` 是该词本当天首次完整学完的单词数，与该词本积分的发放条件一致；它不按账户去重，同一单词收录在多个词本时各计一次，顶层不提供合计，Client 不把各词本的值相加，也不与近七日统计的新学单词数互相校验。

词本项带当前 `name`，封面与学习用途用 `wordbookId` 关联 `GET /api/v1/me/wordbooks`。已归档、没有生效 Release 或已吊销的词本只要当天有练习仍会返回；它们可能不在个人词本目录中，此时 Client 只用 `name` 展示。

契约 fixture `today-without-practice` 是没有练习的一天；`today-across-two-wordbooks` 中第二个词本只重复处理了当天已计入的题目，题数与 XP 为 0，但仍有首次学完的单词与积分。

## 词本的开始学习时间与累计答题数

`GET /api/v1/me/wordbooks` 每个词本的 `learning` 在 `hasLearningHistory`、`completedWordCount`、`lastLearnedAt` 之外返回：

- `firstLearnedAt`：账户在该词本内最早一次被接受的 `answer`、`reveal` 或 `skip` 的时间，从未学过时为 `null`。事件范围与 `lastLearnedAt` 相同，两者同时为 `null` 或同时有值。
- `totalHandledQuestionCount`：归属该词本的累计题目处理次数，口径与每日题数一致：同一题同一天只计一次，不同日期再次练习再计，`skip` 不计，题目按今日汇总的规则归属到当天第一次处理它的词本。从未学过时为 0。

两个字段覆盖该词本的全部历史 Release，不因内容修订、Release 切换、回滚或吊销归零。fixture `learner-wordbooks-with-and-without-history` 覆盖有记录与从未学习两种词本。

同一响应的顶层返回 `completedWordbookCount`：当前可用、且生效 Release 的全部单词都已完整学完的词本数，即 `items` 中 `availability` 为 `available`、`totalWordCount` 大于 0 且 `learning.completedWordCount` 不小于 `totalWordCount` 的词本数。它反映当前状态而不是历史成就：词本发布新增单词后未学完、被归档或吊销时不再计入，因此数值可以减少。

## 等级与伙伴形态

`GET /api/v1/me/buddies/{buddyId}/forms` 返回 `{ buddyId, accountLevel, selectedFormId, forms, requestId }`。每个形态包含 `formId`、`name`、`requiredLevel`（基础形态为 `null`）、`unlocked`、`unlockedAt`、`available`、`bundleVersion` 和 `assetBundleUrl`。素材未发布或未通过校验时，`available` 为 `false`，素材引用为 `null`；未解锁时 `unlockedAt` 为 `null`。

`PUT /api/v1/me/buddies/{buddyId}/form` 接收 `{ formId }`，要求 `Idempotency-Key`，返回同样的形态状态。未拥有伙伴返回 `409 BUDDY_NOT_OWNED`；未知或无可用素材形态返回 `404 BUDDY_FORM_NOT_AVAILABLE`；未达门槛返回 `409 BUDDY_FORM_LOCKED`。切换不扣积分，不改变当前伙伴，并独立保存每只伙伴的选择。重放读取最新选择，不重复应用过去的切换；不同请求复用 key 返回 `409 IDEMPOTENCY_CONFLICT`。

等级门槛和进阶形态所需等级由 Admin 参数表提供，最高 30 级与可配置的形态身份在代码中登记，伙伴与形态名称由管理员在伙伴定义中修改（ADR 0052）。等级按账户累计 XP 计算，达到门槛即生效；没有等级参数时仅返回结构性起点 Lv 1、门槛 0 与 `nextLevelXp: null`，伙伴的 `accountLevel` 同样为 1；不会推断更高级门槛，结构迁移不会自动写入首期数值。保存拒绝会让活动账户降级的门槛修改。当前进阶目录登记 Pip 的 `detective`（Sleuth）、`street-cool`（Shades）、`gentleman`（Dapper）与 Clover 的 `scholar`（Scholar）、`gardener`（Gardener）、`explorer`（Explorer），其他伙伴仅返回 Original；未配置所需等级的形态不出现在响应中。

已拥有伙伴的进阶解锁随被接受的学习事件及 XP 入账在同一事务写入永久记录；读取奖励、伙伴或形态以及领取、兑换伙伴时补齐遗漏解锁。账户锁与唯一键防止并发重复发放。规则调整不撤回已取得的解锁，后领取的伙伴按现有 XP 补发。素材可用性独立于解锁事实：可先解锁，发布素材后才允许切换。账户关闭删除形态选择并级联清理解锁记录。

## 每日目标

`PUT /api/v1/me/daily-goal`，需要 `Idempotency-Key`。请求体为 `{ "goalQuestionCount": 10 }`；传 `null` 表示关闭目标。非空值必须是 `1..100` 的整数；这是输入安全上限，不代表 Client 应展示 100 个选择项。成功返回 `200`：

```json
{
  "daily": {
    "date": "2026-09-25",
    "timezone": "Asia/Shanghai",
    "goalQuestionCount": 10,
    "handledQuestionCount": 10,
    "goalReached": true
  },
  "requestId": "req_example"
}
```

修改目标按当前已接受 Learning Event 重算今日状态，不改历史事件或发放，也不授予 XP/积分。Client 只呈现新状态，不因调低目标而补播“首次达标”反馈。

设置、修改与关闭目标都在当前目标更新的同一事务追加历史，幂等重放不会再次写入或恢复旧值。同一时刻连续修改以事务内追加顺序判定最后值。账户关闭时删除目标历史，与当前每日目标一并处理。迁移只把已有目标从迁移时刻起保存为基线，不推测更早日期的目标。

## 近七日答题与目标记录

`GET /api/v1/me/statistics?window=7d` 按响应 `timezone` 返回今天及前六个自然日，按日期升序。每个日桶包含 `date`、`newWordCount`、`handledQuestionCount` 与 `goalReached`；响应包含 `totalNewWordCount`、`totalHandledQuestionCount` 和 `goalReachedDayCount`，分别等于七个日桶的新词数合计、答题数合计与 `goalReached: true` 的天数。

`handledQuestionCount` 直接读取与 `/me/rewards` 相同的同账户、同题、同日有效处理事实，因此今天的题数保持同一口径，即使没有发放 XP 也计数。新学单词继续遵守 ADR 0031 的账户唯一首次完成口径。

历史日期以当天结束前最后有效的目标判定是否达成，今天以读取时有效的目标判定。已有目标跨日继续有效；调低今日目标可把今天变为 `true`，关闭则为 `null`，均不改变过去日期。没有目标历史或当天最终已关闭目标时为 `null`，有目标但题数不足时为 `false`。这与 `/me/rewards.daily.goalReached` 在未设目标时保持 `false` 的既有协议不同。

契约 fixture `account-wide-seven-day-statistics` 覆盖达成、未达成和未设置；`seven-day-statistics-after-lowering-todays-goal` 表示今天已处理五题后把目标从十题调低至五题的结果。Client 接入由跨仓联调单独验收。

## 发放与扣减记录

`GET /api/v1/me/reward-transactions?limit=20&cursor=<opaque>`，返回当前账户可见的账本，按 `occurredAt` 降序且以稳定 ID 打破同一时间排序；`limit` 默认为 20、最大 50。`nextCursor` 为不透明字符串或 `null`。该列表用于核对金额，不要求 Client 在首期展示独立历史页面。

```json
{
  "items": [
    {
      "transactionId": "opaque-id",
      "unit": "xp",
      "amount": 2,
      "reason": "questionHandled",
      "source": { "type": "learningEvent", "id": "opaque-id" },
      "occurredAt": "2026-09-25T08:00:00.000Z"
    },
    {
      "transactionId": "opaque-id-2",
      "unit": "points",
      "amount": -3,
      "reason": "buddyRedemption",
      "source": { "type": "pointRedemption", "id": "opaque-id-3" },
      "occurredAt": "2026-09-24T08:00:00.000Z"
    }
  ],
  "nextCursor": null,
  "requestId": "req_example"
}
```

`unit` 为 `xp | points`。`reason` 为 `questionHandled | correctAnswerBonus | firstWordCompletion | activeCorrectnessBonus | appearanceRedemption | buddyRedemption`，代码注册，不由配置表扩展。`source.type` 为 `learningEvent | wordCompletion | pointRedemption`。XP 记录只允许正数；积分发放为正数，兑换扣减为负数。规则禁用或金额为零时不写零金额账本行，答题响应仍明确返回零。历史行保留发放当时的金额，不按现行配置回算。列表只暴露当前账户可读取的安全来源 ID，不返回题目答案、完整 Session、Provider 或其他账户资料。

## 错误码与状态

所有新增端点共享现有 `422 INVALID_REQUEST`、`401 AUTHENTICATION_REQUIRED` / `SESSION_EXPIRED`、`403 ACCOUNT_SUSPENDED` / `ACCOUNT_CLOSURE_PENDING`、`500 INTERNAL_ERROR`。写入端点另共享 `400 IDEMPOTENCY_KEY_REQUIRED` 和 `409 IDEMPOTENCY_CONFLICT`。伙伴领取、选择与兑换使用 `BUDDY_NOT_AVAILABLE`、`BUDDY_NOT_OWNED`、`BUDDY_ALREADY_OWNED` 和 `INSUFFICIENT_POINTS` 等稳定业务错误码；Client 不根据 `message` 判断失败原因。既有答题端点保留原有 Session、Release、Version、Question 和 `clientEventId` 错误码。

## 落地与跨仓同步

服务端当前生成的 `12.0.0` OpenAPI 和 fixture 包含奖励、等级、预告与统计（`4.1.0` 引入）以及今日汇总与词本、账户累计字段（`5.2.0` 引入）。Client 接入时执行 `pnpm contract:sync` 与 `pnpm contract:check`；协议 DTO 仅在 repository/adapter 边界使用。Admin 全局规则、题型覆盖、每日重复上限及等级参数，与伙伴名称、形态名称及付费伙伴价格统一在 `/dashboard/settings/parameters` 的奖励规则与伙伴定义分区管理；勋章目录、有限动作／阈值和图片在同一工作台的勋章定义分区维护。旧 `/dashboard/settings/rewards`、`/dashboard/settings/buddies` 兼容跳转至对应分区。未配置 Reward Rule 时发放为零；伙伴按代码注册的初始价格可读取，Admin 改价只影响后续兑换。

旧 `appearanceRedemption` 账本原因和 `pointRedemption` 来源仅用于历史追溯；旧宠物存储表暂存历史记录和账户关闭清理，不再提供读取或写入入口。后续如需物理删除旧表，须先按 ADR 0045 备份并核验数据恢复。等级解锁与形态选择机制已实现，斑点狗与小牛各三个进阶形态素材已发布，正式数值投放另待确认；服务端素材和契约通过不表示微信真机视觉或跨仓联调已完成。

## 按环境初始化 ADR 0050 参数

本节是首期建议值的操作入口。参数写入独立于结构迁移，不放进 drizzle migration：参数必须经过 Service 校验（含活动账户不降级）并写审计，且每个环境由人决定何时初始化。没有参数时不会自动填入建议金额或高等级门槛。先在 staging 完成配置与验收，再在正式投放确认后为 production 单独执行；环境各自保存参数和审计，不能用测试环境结果代表生产已配置。

`scripts/rewards/initialize-parameters.ts` 只补齐尚未配置的项，不覆盖已有的运营决定；初始值集中在 `scripts/rewards/reward-parameter-plan.ts`，运行时代码不会回退到这些值。不带 `--apply` 时只打印计划。

| 项 | 初始值 |
| --- | --- |
| 全局 XP | 首次练习 `1`、重复练习 `1`、主动答对加成 `1`、重复练习每日上限 `30` |
| 全局积分 | 首次完成单词 `1`；主动答对率达到 `80%` 再加 `1`（ADR 0047 采用 Client ADR 0024 示例） |
| `single-choice.v1` | 首次 `1`、重复 `1`、首次主动答对加成 `5` |
| `true-false.v1` | 首次 `1`、重复 `1`、首次主动答对加成 `3` |
| 账户等级 | [ADR 0050 的 Lv 1–30 门槛表](../decisions/0050-preview-question-xp-and-scope-rules-by-question-type.md#账户等级)，Lv 1 为 `0`，Lv 30 为 `20640` |
| 进阶形态 | 斑点狗 `detective` Lv `10`、`street-cool` Lv `20`、`gentleman` Lv `30`；小牛 `scholar` Lv `12`、`gardener` Lv `22`、`explorer` Lv `30` |

伙伴价格不由脚本写入，沿用代码注册的初始价格或各环境的已有配置。

服务器上的前提、逐步命令与记录要求见[部署流程 7.2](../architecture/deployment.md#72-初始化学习奖励参数)。本地开发库用 `REWARD_INIT_ADMIN_EMAIL=<email> pnpm rewards:init`，确认计划后加 `--apply`。

初始化后用测试学习者核对：首次答对单选 `6 XP`、判断 `4 XP`，首次答错或查看答案 `1 XP`；下一上海日重复题 `1 XP`、每日最多 `30 XP`；同题同日再次处理为 `0 XP`。读取 `/me/rewards` 和事件 `reward` 核对门槛，再核对逐题 `xpPreview` 与随后结算。

初始化不回算历史 XP、不补发旧事件、不修改已发布内容，也不推断迁移前的每日目标。正式投放前仍须按真实题组构成确认建议门槛；服务端实现和测试不表示这些数值已经生产启用。

## 勋章完整目录与素材映射（8.0.0 字段形状，2026-12-13 目录修订）

[ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md) 定义业务配置中的新增、编辑及有限动作／阈值。`GET /api/v1/me/rewards` 在同一账户授权与读取快照内取得获得事实和当前目录；`badges` 保持 `{ badgeId, grantedAt }`，仅表示账户已获得事实。`badgeAssets` 返回全部启用的初始与新增定义，不因尚未获得而省略；停用定义仅向已获得它的账户保留展示，未获得者不再看到。

每个目录项包含必填 `badgeId`、`name`（1–20 个字符）、`description`（1–100 个字符）、`material`（`silver | gold`，界面称「勋章等级」）、内容 `version`（16 位小写十六进制）、完整 `colorUrl`／`grayscaleUrl`、整数 `width`／`height` 和 `format: image/png`。当前默认输出为 512×512 透明 PNG（`color_type` 为 3 或 6），彩色与 Rec.601 灰度共用内容版本并保留透明度。名称、说明和图片随管理员保存更新，已获得日期与历史事件奖励保持原样；动作、阈值及管理端内部字段不对 Client 公开。

当前内置十二枚按八银、四金排列：`accountWelcome`、`firstWordCompletion`、`firstReviewSession`、`firstDailyGoal`、`firstCorrectedMistake`、`thirtyWordsCompletion`、`perfectWordGroup`、`firstBuddyRedemption`、`firstWordbookCompletion`、`sevenPracticeDays`、`maxAccountLevel`、`yearlyMembershipActivated`。后四枚为 `gold`，其余为 `silver`；管理员新增项按创建顺序追加并由 Server 生成稳定标识。Client 按目录渲染当前名称、说明、分类和图片，不维护本地名称表，也不拼接图片地址或将图片打包进小程序。

十二枚目录、素材和管理能力由 #332 交付；#333 将 `thirtyWordsCompletion`、`perfectWordGroup`、`maxAccountLevel` 接入学习事件结算，判定边界见 ADR 0067 的十二枚目录修订。实际新插入的标识按当前目录顺序写入该事件固定的 `rewardOutcome.badgesGranted`，沿用现有 `reward.badgesGranted` 响应；重放保留原数组。目录读取和参数修改不触发授予或历史补发。`12.8.1` 通过 #334 接入跨模块授予：首次成功积分兑换付费伙伴在同一事务授予 `firstBuddyRedemption`；新激活 `allPaid`、365 天年度会员权益时，在购买确认、兑换码兑换或运营发放事务内授予 `yearlyMembershipActivated`。季度会员和单本权益不授予。两枚勋章均受停用阻断，每账户只授予一次，不追溯补发。

伙伴兑换和兑换码响应新增顶层 `badgesGranted: string[]`，只返回本次真正新插入的标识；重放、重复兑换已使用的码或已有勋章后的续费返回 `[]`。免费伙伴领取响应不增加此字段，失败请求不授予。运营手工发放保持原返回值且静默获得；退款、停用和续费不修改既有获得日期。购买订单返回该订单首次交付时固定的授予结果，轮询不会再次授予，详见[购买契约](store-contract.md)。

管理员可停用、恢复勋章；只有未曾授予的新增定义可删除，十二枚内置勋章不能删除。停用覆盖学习授予、账户创建与欢迎补发，已有 `badges`、日期和事件重放结果保持不变，已有拥有者仍能读取素材。恢复只影响后续真实相关事件，不即时补发。管理状态与删除资格不进入公开 DTO，本轮保持 `8.0.0` 的响应字段形状；Client 继续使用服务端按账户返回的目录。

全部勋章图片由 Server 的环境隔离持久化目录交付，不使用 S3。资源 URL 由受控 Client API origin 解析，形式为 `/badge-assets/<badgeId>/<version>/color.png` 或 `grayscale.png`，一年不可变缓存；成长概览继续 `private, no-store`。离线 fixture 保留十二枚实际发布的默认图片，不伪造后台新增图片；新增目录项、运营文案与内部条件不泄露另由 HTTP 契约测试覆盖。

训练事件仍返回 `reward.badgesGranted` 与 `idempotent`。首次授予按当前目录顺序返回；重放保存原数组，Client 映射为 replayed 后排除重复庆祝，题组中途的新授予也刷新概览获取日期。注册欢迎始终不进入事件奖励或登录通知；新增「创建正式账户」模板同样静默，只参与其保存后的新账户创建，不扫描历史账户。读取素材或历史记录不触发授予、补发、通知或已读变更。

相对 Server `7.0.0`，概览获得列表、素材目录及事件奖励的勋章标识均移除封闭枚举，兼容性检查会报告三个响应枚举约束移除，作为升级至 `8.0.0` 的依据；新增名称与说明不改变路径、请求或认证字段。该交付时 Client 来源锁为 `5.2.0`，同步须包含此前的系统时区修订；2026-10-16 用户已确认 Client 对接实现。本轮仅扩展管理生命周期，不修改 Client 运行时或来源锁，不新增微信真机实测证据。

## 注册勋章受控补发

`pnpm rewards:backfill-welcome` 默认仅预览，不写勋章或审计；显式 `--apply` 才应用。`--batch-size` 默认 100、范围 1–500，`--cursor` 使用上次稳定账户游标，`--account-id` 可限定单个正式账户。输出执行请求 ID、预览／应用模式、扫描／符合资格／实际授予／跳过／失败数量、批次数及最后游标。失败返回非零退出码；有失败时从原始游标重跑，不使用最后游标跳过失败账户。

```bash
pnpm rewards:backfill-welcome
pnpm rewards:backfill-welcome --apply --batch-size 100
```

应用在每个账户事务中锁定关闭请求和账户、复核活动身份及奖励资格；到期、finalizing、清理 Participant 已完成或 closed 时跳过，避免清理后重新插入；欢迎勋章停用时，预览与应用均跳过。新补发记录取原注册时间，实际执行时间记入有留存期的学习者操作记录，汇总审计不保存 Provider 身份、手机号或凭证。不会发 XP／积分、弹窗或恢复访问权限。该命令已进入独立 operations 构建，生产仅运行目标环境的同版本制品；当前未执行正式补发。

## 两题引导与每日三项目标

[ADR 0071](../decisions/0071-register-onboarding-goal-presets-and-daily-achievements.md) 的服务端实现入口与验证状态见 [Server #78](https://github.com/Olsondy/contexta-server/issues/78)；正式契约如下。Client 领域／UI／Mock 已由用户确认完成，remote adapter、契约来源锁定与联调交接至 [Client #55](https://github.com/Olsondy/contexta-client/issues/55)。


## 三项目标契约（8.1.0，ADR 0071）

> 目标配置与统计接口继续有效；旧绝对时间区间接口于 `11.0.0` 停用，由下方“练习心跳契约”替代。本节旧时段及延迟补传说明仅用于解释历史已接受数据。Client 心跳接入与真机联调待完成。

- `GET /api/v1/me/goal-plan`：返回 `goalPlan` 与七个业务日的 `history`。
- `POST /api/v1/me/goal-plan/answers`：提交 `schedule`、`intensity`（A–D）及可选 `intent`（默认 `initial`；主动重填用 `replace`）。初次提交后重试或另一 key 的 `initial` 均不覆盖已保存目标。
- `PUT /api/v1/me/goal-plan`：提交 `targets: { minutes, questions, words }` 和 `enabled`；须先完成问答。
- 历史 `POST /api/v1/me/practice-intervals`（`11.0.0` 起停用）：提交 `sessionId`、带时区的 ISO 起止时间 `startedAt` / `endedAt`。三类写操作要求 Idempotency-Key（8–160 字符，记录保留七天），时间先规范为 UTC，同 key 不同规范请求返回冲突。重放返回当前目标安全投影，并设置 `replayed: true`、`achievedByRequest: false`。

目标范围：分钟 1–1440、有效题数 1–100、完成词数 1–1000，均为整数。旧题数接口继续服务 legacy 账户；三项账户通过旧接口修改会返回 INVALID_REQUEST，防止旧端静默降级。

`goalPlan` 返回 mode（legacy/threePart）、onboarding（required/exempt/completed）、targets、enabled、legacyQuestionCount、业务 date/timezone、progress（questions/seconds/words）、satisfied 和不可撤回的 achievement（at/reason）。整体达成与现有 daily.goalReached、goalReachedByEvent 的题数语义分开。Rewards、Today 和训练事件奖励增补 goalPlan；事件奖励的 goalPlanAchievedByEvent 只表示本次新接受事件首次促成整体达成，重放为 false。近七日旧统计保留题数口径，三项日期另附 goalPlan 历史；Client 应使用独立 achievement 展示整体达成。

旧时段契约为左闭右开区间，单次最多 300 秒，起点不早于接收时刻前 24 小时，终点不得晚于服务端接收时间（未来偏差返回 INVALID_REQUEST，客户端校时后重试）。区间必须完全落在所属会话创建至完成期间；允许完成会话的末段延迟补传，拒绝已 superseded/revoked 或发布已吊销的会话。校验不等于服务端能独立观察设备前台状态。按账户跨设备取并集，按业务日拆分，累计毫秒后向下取整秒。

历史延迟时段归入真实发生业务日；对过去日期使用当日结束前最后生效的三项目标快照，首次达成时间记服务端接受补传的时刻，reason 为 practice。过去日期不请求即时庆祝；只有当日新获达成的写响应才设置 achievedByRequest。修改阈值和重新开启可以记录 adjustment/reenabled，但不请求练习庆祝。关闭期间不新判定，当日重开使用当天全部已接受事实；已获达成不撤销。

配置通过管理员参数工作台维护；初次使用事务初始化四套及完整映射，初始化标记保留，不因重复读取或发布恢复删除的默认套组。配置 revision 乐观并发校验与配置事务锁同时保护映射替换、套组删除和问答快照读取。现有账户迁移为 exempt，新账户在正式注册事务内标记 required。

错误沿用正式错误形状：请求校验 INVALID_REQUEST（422）、缺少幂等键 IDEMPOTENCY_KEY_REQUIRED（400）、幂等冲突 IDEMPOTENCY_CONFLICT（409）、会话不属于账户或不存在 SESSION_NOT_FOUND（404）、失效会话 SESSION_TERMINAL（409）、吊销内容 RELEASE_REVOKED（410）；鉴权／账户不可用沿用公共边界，完整枚举以 OpenAPI 为准。

系统时区迁移重建已进入三项目标统计范围的完成词日期，时间区间按新日历读取；目标历史按原始修改时刻定位。已获得的整体达成属于不可撤回事实，保留授予时的业务日期、首次时间与原因，迁移不重判或补发。此处理沿用既有奖励历史保持原则。


## 练习心跳契约（11.0.0，ADR 0083）

依据 [ADR 0083](../decisions/0083-measure-practice-time-from-server-received-heartbeats.md)，新增 `POST /api/v1/me/practice-heartbeats`（operationId `reportMyPracticeHeartbeat`），要求正式 Bearer Token 与 8–160 字符 `Idempotency-Key`。Client Session 从认证结果取得，不接受客户端指定账户或登录会话。所有请求是严格对象，拒绝 `startedAt`、`endedAt`、`seconds` 等额外字段；内容版本继续为 `client-content.v2`。

| 动作 | 请求体 | 成功后的用法 |
| --- | --- | --- |
| 开始／恢复 | `{ "sessionId": "<Training Session ID>", "action": "start" }` | 取得新的 `clock.clockId`，序号从 0 开始；仅建立锚点，不补算历史时间 |
| 心跳 | `{ "sessionId": "…", "action": "heartbeat", "clockId": "…", "sequence": 1 }` | 采用上次成功响应序号加一；约 15 秒一次 |
| 暂停／结束 | `{ "sessionId": "…", "action": "pause", "clockId": "…", "sequence": 2 }` | 结算有效末段并停止计时；恢复必须重新 `start` |

响应为 `{ clock, goalPlan, replayed, achievedByRequest, requestId }`。`clock` 包含 `clockId`（UUID）、`sequence`（非负整数）、`status`（active/paused）、`serverTime`（本请求服务端采样的 UTC ISO 时间）、`heartbeatIntervalSeconds: 15` 和 `timeoutSeconds: 45`。状态按账户、Client Session、Training Session 隔离。新 `start` 替换同一计时流的旧 clockId，旧心跳／暂停不再有效，不结算旧流断档。

相邻请求按服务端经过的时间生成区间；间隔恰好 45 秒仍可结算，超过 45 秒不补算断档，心跳以新时间继续。暂停则清除活跃状态。服务器没有收到后续请求时累计值不继续增长。完成会话的有效末段最多计至服务端 `completedAt`，回应 paused；不能为完成会话重新 start。服务器时钟回退时保留此前时间高水位，不生成负数或再次计入相同时段。按 [ADR 0105](../decisions/0105-stop-practice-time-after-an-idle-limit.md)，区间终点不超过最近一次 start 或本会话 answer／reveal／skip 之后 180 秒；超出后心跳仍确认且 `status` 保持 active，但不累计，直到再次作答或重新 start。

请求在同一计时流内必须串行：等上次确认后才能发送下一序号。未确认时重试原 body 和原 key，不能另造 key 猜测已成功，也不能在恢复后重放旧开始动作。成功重放返回原始 `clock` 确认和当前安全 `goalPlan`，`replayed: true`、`achievedByRequest: false`；不更新锚点，不续期。幂等有效期七天，同 key 改请求或换 Client Session 返回 `IDEMPOTENCY_CONFLICT`（409）。Client 应忽略已过时的确认，网络恢复以新的 start 建立计时，不补发遗漏心跳或离线时长。

无有效 clockId、计时已暂停或 sequence 不是已确认序号加一时，返回 `PRACTICE_CLOCK_CONFLICT`（409），Client 停止旧流并在仍具备前台练习资格时重新 start。会话不存在或属于其他账户返回 `SESSION_NOT_FOUND`（404）；superseded 或尝试重新开始已完成会话返回 `SESSION_TERMINAL`（409）；会话／发布吊销返回 `RELEASE_REVOKED`（410）；鉴权与账户不可用、请求格式、缺少幂等键沿用公共错误。旧入口保留认证后的兼容拒绝，统一返回 `PRACTICE_INTERVALS_RETIRED`（410），不解析或保存旧区间，不再进入正式 OpenAPI 路径。

服务端对已生成及历史已接受区间按账户取并集、按业务日拆分。三项目标达成在同一账户事务重算；只有新接受心跳首次促成当日整体达成时 `achievedByRequest` 为 true，修改／重开仍为静默原因。XP、积分与题数勋章不改为按心跳结算。

这是旧写入口移除的不兼容升级。Client 必须锁定本次生成的 OpenAPI／fixtures，按 [Client ADR 0033](../../../contexta-client/docs/decisions/0033-report-practice-presence-for-server-owned-timekeeping.md) 改造生命周期与旧队列。先完成 Client 适配与联调，再协调部署 Server `11.0.0` 和新 Client；旧 Client 仍调用旧入口会被拒绝，不提供自动降级。历史已接受区间与已获达成保留，未接受的旧队列不能迁移成新时长。
