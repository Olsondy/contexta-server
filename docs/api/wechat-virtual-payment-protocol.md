# 微信虚拟支付协议核对

本文记录 [#198](https://github.com/Olsondy/contexta-server/issues/198) 的官方协议依据；产品范围见 [ADR 0104](../decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md)。本文不是已经实现或通过真实支付验收的声明。

## 官方文档快照

核对日期：2026-12-02。通过直接 HTTPS 读取微信开放文档 HTML 和该页面「查看 Markdown」提供的正文，未使用浏览器自动化。官方未提供统一协议版本号，以页面最后编辑日期（有显示时）、核对日期及 Markdown 正文 SHA-256 标识版本；未显示编辑日期的页面不推测版本。

| 文档 | 官方页面最后编辑日期 | 官方正文 SHA-256 |
| --- | --- | --- |
| [虚拟支付：企业、个体户](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment.html) | 2026-11-13 | `3da3edb06c2bc9dda2b965a526f6a6be4458ab22f20a7910d2b8d91d7a225dcf` |
| [wx.requestVirtualPayment](https://developers.weixin.qq.com/miniprogram/dev/api/payment/wx.requestVirtualPayment.html) | 未显示 | `9c5204d02b82e21eb42a2ffc7885997e27b2679fe52196e7f5e94293f20ba3b2` |
| [query_order](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_query_order.html) | 2026-10-08 | `2f6e806919d754d7c58fe61f792e3f80d8cc1b223211e3a398eae2b020ba9080` |
| [notify_provide_goods](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_notify_provide_goods.html) | 2026-03-30 | `2b3b8ff33114c041664489a9ce5081f73cb759e792afac815e55cf52f3b446a0` |
| [消息推送](https://developers.weixin.qq.com/miniprogram/dev/framework/server-ability/message-push.html) | 未显示 | `442bd29c8dc5df833c9fcdd67b57332ea84579e04df2ea122b70a26bb96a63a2` |
| [start_upload_goods](https://developers.weixin.qq.com/miniprogram/dev/server/API/VirtualPayment/api_start_upload_goods.html) | 2026-07-02 | `ada67b65dc43d4e4bd6a4981afed1ca53bef153c575fc12ac7f60fb4c59179d9` |
| [code2Session](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html) | 2026-07-04 | `9ea00cfe39457b761f290537ed4efc4fb4f38b671ba48f90a6904d51879ece06` |
| [getStableAccessToken](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-access-token/api_getstableaccesstoken.html) | 2026-07-04 | `f4444280669c3ac27f5bc1ad409b20e882bc47f1051b56f396daf66e4a4de9f1` |
| [云函数接收虚拟支付回调（完整 iOS 回包示例）](https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/wechatpay/virtual-payment-callback.html) | 2026-07-28 | `afa429abc69c449c80b330456e7840caa27102b4f366f07f96d33a90d9935c90` |
| [query_order 引用的通用错误码](https://developers.weixin.qq.com/doc/oplatform/developers/errCode/README.html) | 未显示 | `bf353f6b36e12603024d7a1ee20000250cffcea55c3de1a3dfa9c1c68fe0dd3d` |

表中哈希对应同路径以 `.md` 替换 `.html` 后返回的解压正文原始 UTF-8 字节，不包含 HTTP 压缩和 HTML 导航。

## 下单与签名

- 道具直购的 `mode` 为 `short_series_goods`。服务端生成参数，真正的微信侧下单由客户端调用 `wx.requestVirtualPayment` 触发。
- `signData` 必须是 JSON 字符串，原样传给客户端。包含字符串 `offerId`、`buyQuantity: 1`、`env: 1`（本工单只用沙箱）、`currencyType: "CNY"`、`productId`、以分计的 `goodsPrice`、`outTradeNo` 和透传的 `attach`。
- `paySig = hex(HMAC-SHA256(AppKey, "requestVirtualPayment&" + signData))`。
- `signature = hex(HMAC-SHA256(session_key, signData))`。`signature` 的密钥是当次 `jscode2session` 返回的 `session_key`，不是 AppKey。`session_key` 只在 Provider 调用内使用，不持久化、不记录、不返回。
- AppKey 与 `env` 对应；沙箱为 `1`，现网为 `0`。本工单不使用生产 AppKey 或发起真实下单。
- 商户订单号长度为 8–32，可用数字、大小写字母及 `_-|*@`，不能以下划线开头；不复用订单号。官方同时提示极端情况下微信侧不保证唯一，因此不能只依赖客户端或微信侧去重。
- `start_upload_goods` 明确道具 ID 长度为 1–20，只使用 ASCII 字母、数字、下划线和连字符即可满足字符限制。词本代码可能较长，派生 ID 应满足长度上限并在登记时检测碰撞；会员使用固定 ID。
- `goodsPrice` 由微信与道具配置校验；不匹配时客户端错误码为 `-15013`。本地 HMAC 本身无法读取微信道具价格，也不会因价格不匹配而计算失败。Client 应将这个支付失败映射为商品暂不可购买，不能因已返回签名就认为支付成功。
- 新登记的道具在生效前拉起支付返回 `-15014 COIN_OR_PRODUCT_ID_CREATED_IN_RECENTLY`，不出现支付弹窗，微信侧也不创建订单（2026-12-21 沙箱实测）。同日在后台新增另一个道具后，已能支付的道具也随即无法拉起、微信侧同样无订单，约十余分钟后恢复；未取得该次错误码，按时间推断新增或发布道具会让已有道具一起重新等待生效。沙箱测试中途不要新增道具；需要的测试道具应先登记，等生效后再开始测试。
- 官方明确 Apple 支付不支持沙箱，只能使用现网；本工单的沙箱验证不能被表述为 iOS 真实支付验收。
- 沙箱支付会真实扣款（2026-12-21 Android 实测）：沙箱下单先弹出「即将进入测试环境，任何充值都无法在真实环境中使用」提示，确认后进入正常的微信支付页并从银行卡扣款，虚拟支付后台「沙箱环境」订单显示支付成功、待结算。沙箱联调应使用低价测试道具（如 0.01 元），测试后可在后台退款。

## 查单与补发货

- `POST https://api.weixin.qq.com/xpay/query_order`，官方查询参数为 `access_token` 和 `pay_sig`。请求体包含 `openid`、`env`，以及二选一的 `order_id` / `wx_order_id`。
- 出站支付签名为 `hex(HMAC-SHA256(AppKey, uri + "&" + 原始请求体))`，`uri` 不包含域名和查询字符串。参与签名的字符串必须与发送字节一致。
- 查询返回 `order.status`：`0` 初始化、`1` 已创建、`2` 已支付待发货、`3` 发货中、`4` 已发货、`5` 退款商户扣款完成、`6` 关闭、`7` 退款失败、`8` 退款用户收款完成、`9` 广告金回收完成、`10` 分账回退完成。不能把非零状态一律视为已支付。
- `order.env_type` 为 `1` 现网、`2` 沙箱，与请求的 `env` 编码不同。金额、订单归属和环境均需核对。
- 2026-12-21 沙箱 Android 实测：用户在支付弹窗取消后，该商户单号查单为状态 `6`，响应中没有 `paid_fee` 字段；同一单号再次调用 `wx.requestVirtualPayment` 返回 `-15012 ORDER_CLOSED`。因此 `paid_fee` 只在已支付状态下要求存在并核对，状态 `6` 的旧单不再复用，重新购买时新建单号。
- `POST https://api.weixin.qq.com/xpay/notify_provide_goods` 用于推送未完成时补确认发货。官方此页列出的查询参数只有 `access_token`，没有 `pay_sig`；不能把其他 `/xpay/*` 的参数要求无条件套到此接口。请求体为 `env` 和二选一的 `order_id` / `wx_order_id`。
- 已成功应答发货推送时，不需要再次调用补确认接口。补确认失败必须可恢复，不能因为本地已发权益就永久停止重试。
- `query_order` 专用错误表未单列“订单不存在”，但链接的官方通用表明确列出 `53100 / order not found` 与 `930563 / order not exists`。Adapter 仅在此查单接口识别这两个明确数值返回为 missing，不按 `errmsg` 匹配，不猜测未列出的 `268490010` 等码；其他错误保持失败。2026-12-21 沙箱实测：拉起支付因道具未生效（`-15014`）而未出现支付弹窗的订单，查单返回 `268490002 / 数据不存在`，因此也将该码识别为 missing；`53100`、`930563` 仍未实测。
- 本地以最近一次签名尝试为起点，missing 三分钟后关闭，明确未付（状态 `0/1`）二十四小时后关闭并停止调度；这些状态不等价于微信关单，复用原订单或迟到支付验证成功后仍可重新处理。Client 主动查询以持久化时间戳按每单五秒节流，与 Worker 共用同一发放入口。

## 发货推送与消息安全

- 事件为 `xpay_goods_deliver_notify`；身份取 `OpenId`，不能取 `FromUserName`，后者在此事件中固定为微信官方的 openid。
- 主体字段为 `OutTradeNo`、`Env`、`GoodsInfo`；`GoodsInfo` 包含 `ProductId`、`Quantity`、`OrigPrice`、`ActualPrice`、`Attach`。
- `WeChatPayInfo` 包含 `MchOrderNo`、`TransactionId`、`PaidTime`；官方注明非微信支付渠道可能没有此对象，不能把该对象存在作为所有终端发货的前提。
- 推送及查单补发货必须汇入同一个事务入口；推送须先独立查单确认状态 `2/3/4`，核对订单号、环境、金额、类型后才能发放一次权益并写审计。可用时比对微信支付交易标识；重复与乱序不重复发放，查单失败不应答成功。
- 明文消息签名：Token、`timestamp`、`nonce` 字典序排序、拼接、SHA-1，校验查询参数 `signature`。GET URL 校验成功原样返回 `echostr`。
- 明文签名不覆盖 body，不能作为财务事实的唯一证明。服务端对 GET/POST 时间戳应用前后五分钟的新鲜度窗口，模板关闭该路径 access log，发货仍必须经过上述独立查单。
- 安全模式签名：Token、`timestamp`、`nonce`、`Encrypt` 排序、拼接、SHA-1，校验 `msg_signature`。以 EncodingAESKey 解码出的 32 字节密钥进行 AES-256-CBC 解密，IV 为密钥前 16 字节；按 32 字节块移除 PKCS#7 填充，读取 16 字节随机数、4 字节网络序正文长度、正文及 AppID，并校验 AppID。
- 成功应答可以是与推送格式对应的 `{"ErrCode":0,"ErrMsg":"success"}` 或 XML；官方也明确空串及 `success` 表示成功。安全模式下如返回结构化正文，则按消息推送文档加密响应；空串与 `success` 无需加密。业务事务失败不得回复成功。
- 支付业务推送最多重试 15 次；不能把普通消息推送文档的三次即时重试当作支付通知的全部重试范围。

## 退款协议

官方 2026-11-13 正文已经提供 `xpay_refund_notify`：包括 `MchOrderId`、`WxOrderId`、`WxRefundId`、`MchRefundId`、`RefundFee`、`RetCode` 和退款时间。`RetCode: 0` 才表示退款成功。iOS 退款成功也使用此事件；通知可能重复，退款金额也不应假定总是订单全额。

通知按 `WxRefundId` 去重，累计成功退款金额；累计全额后撤销该订单的权益，部分退款保留权益并标记人工处理。退款先于发货到达时，已全额退款的订单不得再发放权益。产品决策见 ADR 0104 §4，2026-12-02 已由用户确认。

`xpay_subscribe_ios_refund_query_notify` 是退款前问询，要求在三秒内返回 `IosRefundQueryResponse`，包括 `result_code`（`0` 建议退款、`1` 拒绝退款）及必填的 `evidence`。最终决定仍由 Apple 作出。连续三次未及时答复时，微信向 Apple 返回「不确定」；问询本身不代表退款成功，不得据此撤销权益。

官方云函数回调示例明确完整回包是 `{ ErrCode: 0, ErrMsg: "success", IosRefundQueryResponse: { result_code, result_info, evidence } }`；`IosRefundQueryResponse` 不能省略。事件专属的 `pay_order_id`、`product_id` 等字段与 `Event` 同级。实现从本地追加式发货记录生成 evidence，不采信消息中的 `provide_status` 来改变权益。

## 代码与沙箱边界

服务端实现位于 `src/modules/purchases/`，Client 契约见[购买 API](store-contract.md)。微信消息入口为 `/wechat/messages`，不属于 Client OpenAPI；成功发货回复 `success`，iOS 问询按上述结构回包，启用 EncodingAESKey 时对结构化回包加密。

运行时默认关闭购买；缺少沙箱配置时商品不可购买，不用 mock 伪装可支付商品。自动化测试显式注入 Fake Provider 验证业务事务，并通过 HTTP fixture 验证真实 Adapter 的序列化、签名和解析；这些测试不等于微信沙箱联调。

支付环境默认 `sandbox`，按显式环境只选择对应的服务端 AppKey，禁止沙箱／生产之间回退。生产应用必须显式选择生产支付环境并由用户配置生产 AppKey 后才能开放；本次开发与验证仅使用沙箱模式及测试凭证，不配置生产密钥、不发起真实下单。Apple 不支持沙箱，不能以沙箱测试代替 iOS 真实支付验收。

官方 GET URL 验证独立于 POST 的消息加密模式：即使配置 EncodingAESKey，也应按 Token、timestamp、nonce 校验 signature 后原样返回 echostr；不能把安全模式 POST 的明文降级限制应用到这个握手。
