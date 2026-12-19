# 微信虚拟支付购买 Client API

当前 API `12.10.0`；购买接口由 `12.4.0` 引入，`12.8.1` 兼容新增订单勋章结果，`12.10.0` 兼容新增商品目录的可选正式价与切换时间。产品规则见 [ADR 0104](../decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md) 与 [ADR 0115](../decisions/0115-sell-wordbook-buyouts-through-price-tier-items.md)，官方协议版本见[微信虚拟支付协议核对](wechat-virtual-payment-protocol.md)。机器契约与示例分别由 [OpenAPI](openapi.v1.json) 和 [fixtures](fixtures.v1.json) 交付。

三个接口均要求微信正式账户的 Bearer Session、账户具备 `ordinaryAccess`，响应使用 `Cache-Control: private, no-store`。其他账户无法读取本账户订单，QQ Session 不开放购买。

## 商品

`GET /api/v1/store/products?wordbookId=<uuid>`，省略词本 ID 时只返回两种会员。响应为 `{ items, requestId }`，每项包含：

| 字段 | 说明 |
| --- | --- |
| `productId` | 微信道具 ID，也是下单使用的商品 ID |
| `kind` | `quarterly`、`yearly` 或 `wordbook` |
| `priceFen` | 正整数分，当前生效道具的价格；单本买断取指定价位，不随发布词数变化 |
| `regularPriceFen` | 可选正整数分，尚未到时的定时切换所指向道具的价格 |
| `priceSwitchAt` | 可选 ISO datetime 字符串（含时区），上述道具的切换时间；只返回尚未发生的切换 |
| `durationDays` | 会员为 `90` / `365`，单本永久为 `null` |
| `purchasable` | 当前是否可下单；不能代替提交时的再次校验 |
| `reason` | 可下单为 `null`，否则为下列原因 |

原因：`owned`（已永久拥有）、`membership_active`（会员期间不出售单本）、`pending_order`（本地已支付、尚未完成发放）、`unavailable`（未上架、词本无可售发布或支付未配置）。会员有效期内仍可购买两种会员续费。季度与年度会员共享已支付门禁，`created` 不整体锁住商品。

`productId` 是当前生效的微信道具 ID，Client 将其作为不透明字符串使用，不从词本 code 推导，也不依赖会员 ID 固定。单本买断使用指定价位的道具 ID；同价位词本共用道具，靠下单请求的 `wordbookId` 区分权益。词本在售须同时满足：付费、未归档、有可售 Active Release、已指定启用价位、该价位已上架。没有指定启用价位时，目录省略该词本的 `wordbook` 项，不返回旧哈希商品 ID、占位商品或占位价格。仍指定启用价位的词本归档或改为免费后，保留该价位对应的目录项并标记 `purchasable: false`；通常原因为 `unavailable`，已有权益或已支付待发放订单时，继续优先表达 `owned`、`membership_active` 或 `pending_order`，均不会恢复购买。取消价位即停售并省略目录项；发布新 Release 不改变价位或价格。

会员与价位均保存 `currentItem`，以及可选的 `scheduledSwitch: { item, switchAt }`。尚未到 `switchAt` 时，目录返回当前道具的 `productId`、`priceFen`，并同时返回 `regularPriceFen` 与 `priceSwitchAt`；无切换安排或当前时间已达到切换时间时，省略这两个字段，不返回 `null`。到时由服务端按当前时钟选取下一个道具，新订单使用其 ID 和价格；不依赖 cron，也不修改切换前订单的商业快照。切换后目录只返回当前生效道具，不为旧道具保留额外目录项；历史订单仍可按订单 ID 查询、发货和退款；重新发起购买只复用与当前道具及价格一致的未付订单。价位使用同一机制时，`regularPriceFen` 表示下一个道具的价格。

会员首发年度 199 元、季度 69 元，正式价分别为 299 元、99 元；两种会员使用同一运营设置的切换时间，正式上线时按上线后三个月设置具体日期。切换前购买页应同时显示当前价、正式价与恢复日期，切换后按当前价展示。单本价位不设首发价。两个新增字段均可省略，既有字段、必填项和错误码不变。

Client 同步：现有 `contexta-client/src/data/learning/remote-repository.ts` 的 `listStoreProducts` 映射只保留 `productId`、`kind`、`priceFen`、`durationDays`、`purchasable`、`reason`，会丢弃新增的 `regularPriceFen` 与 `priceSwitchAt`；现有 `StoreProduct` 模型和购买页也未接入这两个字段。Client 需同步生成契约、扩展商品模型与映射，并更新购买页以同时展示当前价、正式价和恢复日期。该同步属于 Client 仓库后续工作，不在此次 server-only 工作树内修改 Client 代码。

现有 Client 的 HTTP 与认证传输层没有拒绝未知属性的严格商品解析器，仍可按返回的 `productId` 下单，但尚不显示正式价与恢复日期；其他严格拒绝未知属性的旧契约消费者须先兼容新增字段。

Client 仅对 `purchasable: true` 展示主购买操作；对 `pending_order` 展示支付确认中，不引导用户另开订单。产品页面对已拥有词本及会员期间的单本隐藏购买入口。

## 下单

`POST /api/v1/store/orders`，必填 `Idempotency-Key`（8–160 字符），请求体：

```json
{
  "productId": "membership_quarter",
  "loginCode": "<fresh wx.login code>"
}
```

单本买断额外传 `wordbookId`，会员不传；不接受 Client 提交金额、环境、OfferID、OpenID 或权益期限。

返回 `201`：

```json
{
  "orderId": "20000000-0000-4000-8000-0000000000f1",
  "mode": "short_series_goods",
  "signData": "<exact serialized payment JSON>",
  "paySig": "<64 lowercase hex characters>",
  "signature": "<64 lowercase hex characters>",
  "requestId": "<request id>"
}
```

将 `mode`、`signData`、`paySig`、`signature` 原样传给 `wx.requestVirtualPayment`；不要重新序列化 `signData`。`orderId` 是 Contexta 查询 ID，微信商户订单号在 `signData.outTradeNo` 内。

同一幂等键绑定一个商品及词本，改变这两项返回 `409 IDEMPOTENCY_CONFLICT`；新鲜 `loginCode` 不参与持久化请求摘要，重试可重新获取 code。

未付订单仅在商业目标和当前报价都一致时复用：买断匹配同一 `wordbookId`，会员匹配同一 `kind`（`quarterly` 或 `yearly`），并且历史订单的 `productId`、`priceFen` 都与当前目录一致。匹配的订单继续复用原商户订单号，重新确认微信身份后，`signData.productId` 与 `signData.goodsPrice` 使用当前选中的道具和价格。

同一目标的旧订单若道具或金额已变化，先查单确认：明确未付（`0/1`）、道具订单不存在，或本地已因不存在／未付到期关闭时，不再复用旧报价，以当前道具和价格创建新订单；若查单失败、无法排除付款且旧订单未本地关闭，则返回 `PENDING_ORDER`，不新建第二笔可扣款订单。绑定旧报价的幂等键不会改绑新订单，Client 应刷新目录并使用新键。同价位的其他词本不被该词本的订单拦截。切换前创建的订单仍按原快照查单、发放和退款，不原地修改历史道具或金额。

本地 `paid` 或实时查单确认状态 `2/3/4` 时同样返回 `409 PENDING_ORDER`；该错误也可能表示上述旧报价的付款状态尚未查明，不能据此推断已付款。查单结果显示支付成功时，先事务提交发放，再返回冲突，不能因为冲突回滚支付事实。

服务端不依据 Client 的 success、fail 或用户取消回调自动发放或关闭订单。取消支付后可以立即再买；未付的年度订单不阻止季度订单，反之亦然，若两者以后都支付则正常顺延会员。查单失败不等于未付：报价仍一致时可复用同一个商户订单号；同一目标的报价已变化且旧订单状态不明时须先等待查明，不同会员种类仍可继续购买。微信已确认关闭且未发货的订单可以结束；下一次购买使用新幂等键。

明确查单错误 `53100` / `930563` 视为订单不存在；其他错误不按消息文字猜测。自最近签名尝试满三分钟仍明确不存在时追加 `closed/provider_missing`；查到状态 `0/1`、且满二十四小时时追加 `closed/unpaid_expired`，两者均结束 Worker 调度。同一词本或同一会员种类再次购买时，仅当道具和价格仍与当前目录一致才复用该订单号，追加 `created/payment_attempt`、清理调度完成状态并重新计算年龄；报价已变化时按上述规则创建当前价订单。它们不代表微信订单已关闭，迟到的已验单支付仍可发放；全额退款或微信明确关闭的订单不这样重开。

错误均为 `{ code, message, requestId }`：

| HTTP | code | Client 行为 |
| --- | --- | --- |
| 409 | `PRODUCT_UNAVAILABLE` | 商品暂不可购买，刷新商品列表 |
| 409 | `ENTITLEMENT_ALREADY_OWNED` | 刷新权益并隐藏该词本购买入口 |
| 409 | `MEMBERSHIP_ACTIVE` | 隐藏单本购买，会员仍可续费 |
| 409 | `PENDING_ORDER` | 保持支付确认中，继续查询已知订单 |
| 503 | `PAYMENT_SIGNING_FAILED` | 稍后使用新鲜 `wx.login` code 重试，不展示 Provider 原始错误 |
| 403 | `STORE_ACCOUNT_UNAVAILABLE` | 当前账户或渠道不可购买 |
| 404 | `ORDER_NOT_FOUND` | 订单不存在或不属于当前账户 |

微信客户端的 `-15013` 表示道具价格不匹配，由 Client 将本次商品置为暂不可购买并刷新，不能更改传入金额绕过校验。本地 HMAC 成功不代表微信已接受价格或发生扣款。

## 查询与发放

`GET /api/v1/store/orders/{orderId}` 返回 `{ orderId, status, entitlement, badgesGranted, requestId }`。`status` 为 `created | paid | granted | failed | closed`，尚无权益或权益已撤销时 `entitlement: null`，其他情况沿用 `/me/entitlements` 的权益 DTO。全额退款后订单为 `closed`，不删除历史记录。

`badgesGranted: string[]` 是订单级固定结果：该订单发放年度会员权益时真正首次授予 `yearlyMembershipActivated`，才返回此标识。服务端在同一交付事务中，通过现有 `purchase_order_events` 追加 `cause = badge:yearlyMembershipActivated`、`status = granted` 记录，不新增表、列或 migration，也不改写已有事件。兑换码或运营此前已授予、已有勋章后的续费、季度会员、单本权益、停用期间交付及无标记的历史订单均返回 `[]`；查询不从账户当前拥有勋章反推结果或补发。

重复通知、确认查询和刷新都读取同一订单结果，不新授予；全额退款后权益为空，订单原始勋章结果及历史获得事实仍保留。Client 按账户与订单去重展示庆祝，不能把每次查询返回的数组当成一次新授予。不可逆注销后的迟到支付只保留财务及立即撤销的权益事实，不恢复勋章。

支付窗口返回后轮询此接口；只有服务端 `granted` 且返回权益才可刷新学习访问能力。Client 不乐观解锁，不用 `wx.requestVirtualPayment` 的 success 替代发货结果。

查询 `created/paid`（以及本地到期／不存在关闭）的订单时主动查微信，以数据库 `lastQueriedAt` 和账户锁保证同一订单至少间隔五秒；失败也记录节流并返回本地状态，不让连续轮询击穿 Provider。查到付款即走同一发放事务，并立即安排 Worker 补确认发货；无需等三分钟。真实微信关闭和退款终态不自动刷新重开。

发货推送先核对订单快照，再独立调用 `query_order`，仅状态 `2/3/4`、金额与环境等一致才在同一事务追加 `paid`、发放权益、追加 `granted` 并写审计；查单失败或尚未付款时回复非零 `ErrCode`，让微信重试。明文消息签名不覆盖 body，不能仅凭签名或消息中的付款信息授予权益；GET/POST 均校验时间戳在服务器时间前后五分钟内。重复和乱序不会重复发放。会员按账户共享锁与发放／兑换串行，从当前会员到期日与当前时间的较晚者顺延。

Worker 三分钟后查单，以 `FOR UPDATE SKIP LOCKED` 领取独立对账记录，租约两分钟可回收；查单确认付款后走同一事务，再调用微信补确认发货接口。补确认失败后继续处理已发权益的订单，不重复发权益。连续失败上限默认 12 次、指数退避最高一小时；超过上限保留已知财务状态和失败码，供运维重启对账，不把网络失败猜成未付或关闭。正常未支付查询清零连续失败次数，三分钟后再查询，至上述年龄上限即停止。Worker 收到停止信号后不领取新任务，在途请求受十秒 HTTP 超时约束。

全额退款只撤销该订单的权益并写 `purchase_refund` 审计；部分退款保留权益，账户详情显示订单号、累计退款额及待处理标记。iOS 退款问询按已发货拒绝／未发货建议退款应答，问询不改变权益。

账户最终注销按 ADR 0026 擦除订单的身份摘要与加密 OpenID，并停止查单调度；商业快照、追加式状态及退款历史保留在匿名 tombstone 下。数据库只允许处于不可逆关闭流程的账户擦除这两个身份字段，禁止修改金额或其他商业字段。注销开始后迟到的已验签通知仍可记账，新增权益立即标记 `accountClosed`，不会恢复身份或学习访问。

## 沙箱配置与运营入口

默认启用沙箱模式，购买开关默认关闭；生产 AppKey 与真实下单不在本次运行范围。服务端沙箱环境变量：

- `WECHAT_VIRTUAL_PAYMENT_ENABLED=true`
- `WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT=sandbox`
- `WECHAT_MINI_APP_ID`、`WECHAT_MINI_APP_SECRET`（沿用现有微信应用）
- `WECHAT_VIRTUAL_PAYMENT_OFFER_ID`
- `WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY`
- `WECHAT_MESSAGE_TOKEN`，可选 `WECHAT_MESSAGE_ENCODING_AES_KEY`
- `LEARNER_IDENTITY_SECRET_KEY`（沿用稳定的账户身份保护密钥；不能临时更换）

小程序后台消息地址配置为本环境的 `/wechat/messages`，启用道具发货与退款通知；如使用 EncodingAESKey，POST 消息入口拒绝明文降级。密钥只通过服务端环境传入，不放系统参数、Client 配置、URL 或日志。原始 `session_key` 在 Adapter 调用结束后丢弃；Worker 用的 OpenID 按订单上下文加密，订单及幂等记录不保存登录 code 或签名响应。

支付 Provider 的配置与消息推送配置独立：缺少消息 Token 时不接受推送，但只要微信查单凭据、OfferID 与应用配置齐备，Client 实时查询和 Worker 补发货仍可运行，不把推送未配置变成三分钟内无法确认。

`deploy/nginx/contexta.conf` 的两个 API 域名均精确放行此路径（GET 验证、POST 通知，128 KiB 包体上限），不经过管理端 Basic Auth；此路径关闭 access log，避免记录可重放的消息签名参数，其他 `/wechat/*` 路径仍不可达。模板变更需由用户按[部署手册](../architecture/deployment.md)安装并执行目标主机 `nginx -t`、reload 后才会生效。本次没有修改服务器。

系统参数 `store.virtual_payment` 保存会员、价位与词本价位指定，不新增数据表：

- `memberships.quarterly`、`memberships.yearly`：各有 `currentItem`、可选 `scheduledSwitch: { item, switchAt }` 与 `listed`；道具含 `productId`、面向学习者的 `name` 与整数分 `priceFen`。默认当前道具分别为 `membership_quarter`（6900 分）与 `membership_year`（19900 分），均未上架、未安排切换；运营配置正式价道具和共同切换时间。当前与下一个道具 ID 均由运营填写，须与微信后台登记的道具一致；服务端为新切换计划建议一个 ID 作默认值，建议值不写入商品配置。
- `tiers`：每个价位有独立 ID、`currentItem`、可选 `scheduledSwitch`、`listed` 与 `active`。道具 ID 由运营填写，须与微信后台登记的道具一致，新建时以服务端生成的随机 ID 作默认值；当前与定时切换道具 ID 均可修改，所有会员与价位道具 ID 不得重复；名称不超过 20 字，描述单本永久解锁，不写书名和价格，多个价位用描述档次的后缀区分；新建默认名称为“单本词本永久解锁”。不同启用价位的当前及定时切换道具名称均不得重复，同一价位的两个道具可沿用同名。上架控制关联词本是否可售，停用控制价位是否可用；仍有未归档付费词本指定的价位不能停用；指向已归档或免费词本的遗留指定在停用时随同一次配置保存清除并审计。
- `wordbookTiers`：词本 ID 到价位 ID 的指定关系；不再逐本上架，也不按词数定价。默认没有价位或指定关系。

旧配置仍可读取：旧词数阈值、两档单本价格与 `enabledItemIds` 中按词本派生的哈希道具 ID 不参与新目录定价或在售判断；已有订单仍使用历史快照，不需要改写历史数据。旧会员价格与上架状态按配置兼容规则保留。参数中禁止放 AppKey。

日常配置使用管理端「业务配置 → 商品」（[ADR 0115](../decisions/0115-sell-wordbook-buyouts-through-price-tier-items.md)），分为两块：

1. **会员**：维护当前道具、正式价道具及共同切换时间、上架状态。道具 ID 填写微信后台已登记的道具（微信道具登记后不能删除，优先复用已登记的 ID），核对 ID、名称与价格后再保存和上架。
2. **价位**：新增价位时填写微信后台已登记的道具 ID（默认值为服务端生成的随机 ID，可在微信后台按它登记），核对同 ID、同名、同价后再上架；可改道具 ID、改名、改价、安排定时切换、上下架，以及停用（须无未归档付费词本使用）；使用词本列保留数量，并列出未归档付费词本的名称和详情链接。调价若沿用同一道具，先在微信后台编辑价格并重新发布，再修改本地价格；定时切换则预先登记下一个道具。

词本价位在词本详情的编辑抽屉中指定，与访问等级同次保存；只有 `rewardRule: ['write']` 角色可见并修改，Service 再次校验。免费词本不显示价位选择，付费可选启用价位或“不指定价位（停售）”。打开抽屉时固定商品配置 revision；服务端发现提交价位与当前指定相同时跳过商品写入与版本检查，文字编辑不受无关商品改动影响。实际修改价位时检查版本和有效性；版本冲突提示“商品配置已更新，请重新打开编辑”，价位无效提示重新选择，词本元数据、访问等级和价位整笔回滚并保留原指定。详情页在访问旁显示价位名称、价格与在售状态，未在售时依次说明“无 Active Release”“未指定价位”或“价位未上架”。

归档或转免费（单本与批量）在同一数据库事务内锁定商品配置行、移除对应词本的指定、更新 revision 并写 `systemParameter.save` 审计。这是原操作的系统清理，不额外要求商品配置权限，且只可删除目标词本的指定；清理失败时原操作回滚。取消归档或恢复付费不会恢复指定。

修改已上架会员或价位的价格、道具或定时切换时必须确认，并提醒先在微信后台更新或登记道具。价格以元输入、按分保存；配置保存复用 `saveStoreConfiguration`、系统参数写权限、打开编辑时冻结的乐观版本与审计；同时校验打开时的当前道具 ID，切换后拒绝旧表单，避免将旧输入应用到新道具。所有到时切换按时钟计算，无需 cron 或新表；订单、资金与退款仍在微信后台管理。

`pnpm store:configure --file` 保留为脚本化备用入口。将参数 JSON 保存到本地文件，使用已有管理员 ID 运行预览；加 `--apply` 才写入：

```bash
pnpm store:configure --file <parameters.json> --admin-id <admin-id>
pnpm store:configure --file <parameters.json> --admin-id <admin-id> --apply
```

修正 Provider 配置后，可只重启指定未完成、未锁定订单的对账，不修改历史状态或重新发权益：

```bash
pnpm store:configure --retry-order <order-id> --admin-id <admin-id>
pnpm store:configure --retry-order <order-id> --admin-id <admin-id> --apply
```

运行前核对当前环境的应用数据库连接；命令默认预览、实际操作写审计，拒绝应用环境与支付环境不匹配，不自动切换环境。真沙箱验收仍需要用户提供沙箱 AppKey、OfferID、已登记道具及消息推送配置；Apple 支付不支持沙箱，后续 iOS 真实验收另行执行。

`pnpm build:ops` 同时生成 `dist/ops/store/configure.js`，可在同一 Application Release 的 Operations 环境中以 `node dist/ops/store/configure.js` 使用上述参数；本次仅构建验证，未在任何服务器执行配置写入。

生产发布由用户另行验收与配置：显式选择 `WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT=production`，仅从 `WECHAT_VIRTUAL_PAYMENT_PRODUCTION_APP_KEY` 取密钥；不能回退到沙箱 AppKey。生产应用拒绝沙箱支付，非生产应用拒绝生产支付。本次未设置生产密钥或运行生产模式支付调用。
