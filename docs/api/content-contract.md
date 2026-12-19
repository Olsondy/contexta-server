# Client 词条内容契约

当前 Client API 版本为 `12.9.0`（单题挑战作答后的题目总体正确率由 `12.9.0` 引入；跨模块勋章授予结果由 `12.8.1` 引入，见[学习奖励契约](learning-rewards-contract.md)；词本的内容主题名称由 `12.7.0` 引入；单题挑战由 `12.5.0` 引入，挑战的单词与发音由 `12.6.0` 补充；微信虚拟支付购买由 `12.4.0` 引入，见[购买 API](store-contract.md)；词本访问等级、试学与兑换码由 `12.3.0` 引入；微信登录的获客来源由 `12.2.0` 引入；《用户服务协议》下发与同意记录由 `12.1.0` 引入；`12.0.0` 为上线前以 rigVersion 2 替换伙伴素材包响应的破坏性升级；Timi 唯一免费伙伴与拥有关系兑换保护由 `11.5.0` 引入；词卡阅读点赞由 `11.4.0`、关联词与按词本范围的学习优先级由 `11.3.0`、报告题目问题由 `11.2.0`、词本描述由 `11.1.0`、服务端心跳计时由 `11.0.0`、阅读标题由 `10.0.0` 引入），内容版本为 `client-content.v2`。路径仍为 `/api/v1`；完整机器契约和示例见 [OpenAPI](openapi.v1.json) 与 [fixtures](fixtures.v1.json)。

`GET /api/v1/release-items/{releaseItemId}` 的 `cardReading.title` 返回冻结阅读的双语标题：`{ "en": "Digital Tools", "zh": "数字工具" }`。标题与正文、音频引用均来自同一个 Release Item；历史 v1 和当前 v2 Release Snapshot 的标题都可映射，无需重新发布内容。

相对 API `9.0.0`，`clientSchemaVersion` 从 `client-content.v1` 改为 `client-content.v2`，影响词条详情、词本成员分页和训练会话响应。旧客户端如果校验版本字面量，必须先适配新版本；服务端不提供版本协商，升级部署需与客户端协调。Client 应同步 OpenAPI 和 fixture，并在词卡阅读中消费标题；客户端跨仓联调及部署验收尚待完成。

## 词本描述

公开目录 `GET /api/v1/wordbooks` 的 `items[]`、详情 `GET /api/v1/wordbooks/{wordbookId}` 的 `wordbook` 和个人词本 `GET /api/v1/me/wordbooks` 的 `items[]` 共用词本元数据契约，均返回 `description: string | null`。字段始终存在，未填写时为 `null`；不从用途名称或生成方案拼接描述。已吊销词本的可读元数据同样保留描述，不恢复其练习内容。

描述与标题、封面一样读取词本当前元数据，不属于 Release Item 冻结内容；后台更新后无需重新发布。公开目录与详情的 ETag 随响应中的描述变化而变化。客户端可展示非空描述，并在为空时省略该区域；本次仅交付服务端字段、OpenAPI 和 fixture，未修改客户端展示或回填已有词本描述。API `11.1.0` 为响应增量字段，路径与 `client-content.v2` 内容版本保持不变。

同一词本元数据自 `12.7.0` 起还返回 `themeName`（内容主题名称），与 `purposeName` 一样读取当前名称，管理端改名后下次请求即生效。Client 只在词本选择页和词本详情等介绍词本的位置展示用途与主题。

## 词本封面

词本元数据的 `cover` 包含两张 7:10 图片（[ADR 0101](../decisions/0101-own-wordbook-cover-keys-and-titled-images-on-the-server.md)）：

- `cover.url`：服务端把中文名 `titleZh` 和英文名 `titleEn` 印在封面上半部分的 1008 × 1440 图片，形如 `/wordbook-covers/titled/<wordbookId>/cover-<hash>.webp`。用于词本选择页的大封面和词本详情弹窗。图片自带书名，Client 不要在封面上再叠书名，大封面附近也不必重复显示书名文字；读屏标签仍需提供中文名。
- `cover.thumbnailUrl`：同一张封面的无字 210 × 300 缩略图，形如 `/wordbook-covers/<key>-thumb.webp`。用于今日页、“我的”页等六十多像素宽的小封面，书名由旁边的文字表达。

书名或封面变化时 URL 随之变化，图片以不可变缓存返回，Client 不需要处理缓存失效。`thumbnailUrl` 是新增字段，API 版本不变。

## 用户服务协议

API `12.1.0`（[ADR 0102](../decisions/0102-serve-the-user-agreement-and-record-each-accounts-acceptance.md)）：

- `GET /api/v1/legal/user-agreement` 无需登录，返回 `200 { agreement: { version, effectiveDate, title, preamble[], sections[{ title, paragraphs[] }] }, requestId }`，支持 `ETag` / `If-None-Match` 的 `304`。`version` 为生效日期 `YYYY-MM-DD`，同日后续修订加 `-n`。
- `GET /api/v1/me` 增加 `userAgreement: { currentVersion, acceptedVersion, acceptanceRequired }`。`acceptedVersion` 为最近一次同意的版本，从未同意为 `null`；当前版本未被同意时 `acceptanceRequired` 为 `true`。资料修改、头像上传与手机号绑定的响应不含该字段。
- `PUT /api/v1/me/user-agreement-acceptance`（Bearer，`{ version }`）只接受当前版本，重复提交不产生新记录，返回 `200 { userAgreement, requestId }`；版本已更新时返回 `409 USER_AGREEMENT_VERSION_OUTDATED`（`details.currentVersion`）。按版本天然幂等，不需要 `Idempotency-Key`。
- 微信登录请求体可选 `acceptedUserAgreementVersion`：普通登录成功后按当前版本记录同意（来源 `login`）；版本过期或记录失败时不记录，登录照常成功。
- 服务端不因未同意而拒绝其他请求；是否阻断使用由 Client 弹窗负责（Client ADR 0041）。

## 获客来源

API `12.2.0`（[ADR 0103](../decisions/0103-record-first-touch-acquisition-and-share-single-question-challenges.md)）：微信登录请求体新增可选 `acquisition: { scene?, channel? }`。

- `scene` 为微信启动场景值（`wx.getLaunchOptionsSync().scene`），`channel` 为启动参数中的渠道标识，格式为小写字母、数字和连字符，最长 32 位。
- 只在本次登录创建新账户时记录，之后不再修改；已有账户再次登录时忽略。
- 场景值或渠道标识不可用时服务端丢弃该值，登录照常成功；`channel` 超过 256 个字符时请求按参数错误拒绝，Client 应在提交前截断或省略。
- 账户关闭登录（`purpose: account-closure`）同样可以携带，但不会创建账户，因此不记录。

## 单题挑战

API `12.5.0`（[ADR 0103](../decisions/0103-record-first-touch-acquisition-and-share-single-question-challenges.md) 第 2 节），全部为兼容新增，三个接口都需要 Bearer：

- `POST /api/v1/training-sessions/{sessionId}/questions/{questionId}/share-challenge`（`Idempotency-Key`）：为本人会话中的任意一道题签发分享令牌，作答前后都可以，返回 `201 { challenge: { token, createdAt, shareImageUrl } }`；同一账户再次分享同一 Release Item 的同一道题返回 `200` 和已有令牌。题目不在本人会话中返回 `404 QUESTION_NOT_FOUND`。令牌为 22 位 base64url 字符串，分享链接只携带令牌，不携带账户 ID。
  - `shareImageUrl` 是微信卡片图的签名地址（1000×800 PNG，有效 1 小时）。图片只画题目的语境句并高亮目标词，不含分享人、考试名或词本名；按 Release Item、题目和版式版本生成一次，存入 `share_image` 用途的 `media` 对象，之后复用。
  - 第一次有人分享这道题时才生成。约 1.5 秒内未就绪或生成失败时返回 `null`，令牌照常签发，Client 使用默认卡片；超时的渲染会在后台继续完成，下次分享直接复用。卡片标题由 Client 拼写。
- `GET /api/v1/share-challenges/{token}`：Release 仍是该词本当前 Active Release 时返回 `{ challenge: { status: 'available', wordbookId, releaseId, releaseItemId, wordId, word, pronunciation, sharedByMe, question } }`；`word` 与 `pronunciation`（`12.6.0` 新增，形状同词本单词列表摘要）供挑战页复用练习页的单词与音标行，发音音频与题目语境音频一样按 Active Release 签发，不要求词本权益；`sharedByMe` 在读者就是分享者时为 `true`，Client 据此不提供作答；`question` 与训练会话中的题目内容相同但不含 `solution`；否则返回 `{ challenge: { status: 'unavailable', wordbookId } }`，Client 引导进入词本首页。令牌不存在返回 `404 SHARE_CHALLENGE_NOT_FOUND`。不要求词本权益，付费词本的题同样可读；题目语境音频按 Active Release 正常签发播放地址。
- `POST /api/v1/share-challenges/{token}/answers`（`Idempotency-Key`）：请求体 `{ answer: { kind: 'singleChoice', selectedOptionId } | { kind: 'trueFalse', value } }`，返回 `{ result: { correct, questionAccuracy, wordbookId, question } }`，`question` 含完整答案与解析。答案类型与题型不符返回 `422 INVALID_REQUEST`；Release 已不是 Active Release 返回 `409 SHARE_CHALLENGE_UNAVAILABLE`（`details.wordbookId`）；分享者作答自己的挑战返回 `409 OWN_SHARE_CHALLENGE`，避免在练习作答前从挑战看到答案。
  - `questionAccuracy`（`12.9.0` 兼容新增）始终存在，为 `0–100` 的整数百分比或 `null`。按同一 `environment`、同一 `questionId` 的所有分享令牌汇总答对次数与作答次数，相除后四舍五入；不足 20 次作答时返回 `null`。门槛固定在单题挑战模块代码中，不进入系统参数或管理端配置。
  - 在同一作答事务中先更新本令牌计数，再汇总，包含本次作答；正确率存入幂等响应，同一 `Idempotency-Key` 重放原值，不随后续作答重新计算。升级前保存、尚无该字段的幂等响应补为 `null`，同样不重新计算。
  - `questionId` 随冻结的 Revision 固定，同一 Revision 进入不同 Release 时继续累计，修订后的新题重新累计；不同环境与不同题目互不影响。不返回作答人数，累计口径为次数，不按人去重。
  - 正确率只出现在朋友作答后的 `result`，不出现在挑战读取、分享签发、分享卡片或训练会话中；分享者仍不能作答自己的挑战，管理端不新增展示。
- 挑战作答不是 Training Session，不产生学习事实、XP、积分、练习日或每日目标进度。服务端只为每个令牌累计打开、作答和答对次数，不按人保存作答明细，分享者本人的读取不计入；分享者看不到这些数据，也没有任何分享奖励。
- 朋友通过挑战链接打开小程序时，微信登录的 `acquisition.shareToken` 携带该令牌：只在本次登录创建新账户时记录为获客来源，令牌格式不对或不存在时丢弃，登录照常成功。
- 首期只支持分享给微信好友和群，不支持朋友圈（Client ADR 0043）。

## 词本权益与试学

API `12.3.0`（[ADR 0104](../decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md) 访问控制、权益与兑换），全部为兼容新增：

- 词本元数据（公开目录、详情、`/me/wordbooks`）新增 `accessTier: 'free' | 'paid'` 与 `trialWordCount`。付费词本按成员顺序的前 `trialWordCount` 个词可以试学；免费词本为 `null`。Client 在付费词本的锁定提示中进入购买页，兑换码为购买页底部入口（ADR 0104，付费功能一次上线）。
- 成员摘要（`/wordbooks/{wordbookId}/active-release/items`）新增 `access: 'free' | 'trial' | 'paid'`，与账户无关；`paid` 表示需要权益。
- `/me/wordbooks` 每项新增 `access: { learnable: 'all' | 'trial', expiresAt }`：免费词本或已有权益为 `all`；`expiresAt` 是当前权益链的结束时间，永久或免费为 `null`。
- 没有权益时，付费词本非试学词的 `GET /release-items/{releaseItemId}` 和 `POST /training-sessions` 返回 `403 WORDBOOK_ACCESS_REQUIRED`（`details.wordbookId`）。读取全文时携带 Bearer 才会按账户判断，未登录只能读取试学词。已在进行的 Session 继续恢复和作答，不受到期影响。
- `GET /api/v1/me/entitlements` 返回未撤销且未到期的权益（含已排队、尚未开始的限期权益），用于注销确认页列出有效权益。`scope` 为 `{ type: 'allPaid' }` 或 `{ type: 'wordbook', wordbookId, wordbookTitleZh }`，`source` 为 `grant`、`redemption` 或 `purchase`。
- `POST /api/v1/me/entitlements/redemptions` 需要 `Idempotency-Key`，请求体 `{ code }`，忽略大小写、空格和连字符。成功返回 `{ entitlement, badgesGranted, requestId }`；`12.8.1` 新增的 `badgesGranted` 仅在本次年度会员激活实际首次授予时包含 `yearlyMembershipActivated`，季度会员和单本权益返回空数组。同一账户再次提交已兑换的同一个码返回首次权益和空勋章数组，同一幂等键换码返回 `409 IDEMPOTENCY_CONFLICT`。错误：`404 REDEMPTION_CODE_INVALID`（不存在或已被他人使用）、`410 REDEMPTION_CODE_EXPIRED`、`409 ENTITLEMENT_ALREADY_OWNED`（已永久拥有该范围，码不消耗）、`429 RATE_LIMITED`（每个账户每小时最多 10 次无效尝试）。
- 同一范围的限期权益从当前到期时间往后顺延，响应中的 `startsAt` 可能晚于现在。
- 每条权益带 `durationDays`：会员为 `90`（季度）或 `365`（年度），单本永久为 `null`。Client 据此显示“季度会员 / 年度会员”，并把连续的会员合成一行、取最晚的 `expiresAt`。

## 词卡阅读点赞

API `11.4.0`（[ADR 0097](../decisions/0097-let-learners-like-a-card-reading.md)）新增资源 `/api/v1/release-items/{releaseItemId}/card-reading/like`，三个方法都需要 Bearer：

- `GET`：读取 `200 { like: { count, likedByMe }, requestId }`。
- `PUT` 点赞、`DELETE` 取消，均需 `Idempotency-Key`；已是目标状态时直接返回当前状态。成功均返回 `200 { like: { count, likedByMe }, requestId }`，`count` 已包含本次操作。同一幂等键与相同操作重放原响应，换成相反操作返回 `409 IDEMPOTENCY_CONFLICT`。
- 计数对象是“Word + 阅读指纹”：指纹由冻结阅读的标题、各段英文与中文译文、目标词位置计算，不含音频。同一份阅读跨 Release、回滚和只改题目的 Revision 累计；阅读文字改变后从 0 重新计算。客户端只提交 `releaseItemId`。
- 错误与 `GET /api/v1/release-items/{releaseItemId}` 一致：`404 RELEASE_ITEM_NOT_FOUND`、`409 RELEASE_CHANGED`（`details.currentReleaseId`）、`410 RELEASE_REVOKED`；未登录返回 `401`。
- 点赞数不进入词条内容响应；点赞不影响进度、XP、积分、每日目标、勋章或奖励。

本次只交付服务端接口、OpenAPI 与 fixture；客户端接入按 Client ADR 0037 另行安排。

## 报告题目问题

API `11.2.0` 新增 `POST /api/v1/training-sessions/{sessionId}/questions/{questionId}/reports`（[ADR 0094](../decisions/0094-let-learners-report-question-problems.md)），学习者对自己训练会话中的一道题报告问题。需要 Bearer 与 `Idempotency-Key`，请求体为 `{ "category": "answer_wrong", "note": "可选说明" }`。

- `category` 取值：`answer_wrong`（答案有误）、`question_problem`（原文、题目或选项有问题）、`explanation_unclear`（解析看不懂）、`translation_wrong`（翻译有误）、`audio_problem`（发音或音频有问题）、`other`（其他）。
- `note` 可省略或为 `null`；去除首尾空白后为空按未填写处理，最多 200 字。
- 新建返回 `201 { report: { reportId, category, createdAt }, requestId }`；同一账户对同一题已有待处理报告时不新建，返回 `200` 及已有报告。客户端两者都按“已收到”处理。
- 会话不属于当前账户、题目不在该会话中或会话不存在均返回 `404 QUESTION_NOT_FOUND`；畸形请求返回 `422 INVALID_REQUEST`；每个账户每个业务日最多新建 30 条，超过返回 `429 REPORT_LIMIT_REACHED`。同一幂等键与相同请求重放原响应，请求体不同返回 `409 IDEMPOTENCY_CONFLICT`。
- 服务端从会话冻结数据解析 Release、内容版本与题目，客户端不上传题目内容、版本或设备信息。报告不影响作答判定、XP、积分、进度、每日目标或奖励。

本次只交付服务端接口、OpenAPI 与 fixture；客户端接入按 Client ADR 0035 另行安排。

## 关联词与学习优先级

API `11.3.0`（[ADR 0096](../decisions/0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md)）在 `GET /api/v1/release-items/{releaseItemId}` 增加 `relatedVocabulary`：

- 每项为 `{ term, relation, noteZh }`，按内容中的顺序排列；`relation` 取 `synonym`、`antonym`、`derivative`、`collocation`、`confusable`。不包含词义归属。
- 字段始终存在；`release-content-snapshot.v3` 之前冻结的 Release Item 和没有关联词的内容返回 `[]`，Client 据此不显示入口。
- 词本成员分页 `releaseWordSummary` 不带关联词。

`learningPriority` 字段形状不变（`high | medium | low | null`），来源改为运营按词本的学习用途与主题设置的值，在 Release Item 激活时冻结；未设置为 `null`。Release 激活后的修改要发布新版本才可见；v3 之前的快照保持原冻结值。

客户端已按 Client ADR 0036 接入，2026-11-18 连接本地服务完成微信真机验收。API `11.3.0` 为响应增量字段，路径与 `client-content.v2` 内容版本不变。
