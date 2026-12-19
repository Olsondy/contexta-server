# ADR 0102：服务端下发《用户服务协议》并记录每个账户的同意版本

- 状态：已接受（用户 2026-11-27 确认：协议正文由服务端返回一个文件内容，所有未确认当前版本的用户都要弹窗确认，不同意则退出小程序）；服务端已于 2026-11-27 实施（Client API 12.1.0），部署与 Client 接入待完成
- 日期：2026-11-27
- 对应 Client：[Client ADR 0041](../../../contexta-client/docs/decisions/0041-require-acceptance-of-the-current-user-agreement.md)
- 范围：Client API；不涉及管理端、内容生命周期与《隐私保护指引》

## 背景

- 小程序准备上架。微信账户、积分、XP、伙伴兑换和账户注销都需要一份《用户服务协议》约定双方权利义务。
- Client 目前把协议正文打包在小程序内，每改一次协议都要重新提交微信审核；而且没有任何地方记录用户同意过哪一版。
- 按 Client ADR 0039，新用户打开即静默登录，从未对协议表示同意。协议更新后，已有用户也需要重新确认。
- 《隐私保护指引》由微信公众平台托管，同意状态由微信宿主管理（`agreePrivacyAuthorization` / `requirePrivacyAuthorize`），不在本决策范围。

## 决策

### 1. 协议正文是仓库中的版本化文件

- 正文放在 `resources/legal/user-agreement/<version>.md`，`version` 为生效日期 `YYYY-MM-DD`（同日多次修订加后缀 `-2`）。已发布的文件不可修改，修订只能新增文件。
- 代码中用唯一常量登记当前版本（如 `CURRENT_USER_AGREEMENT_VERSION`）；发布新协议 = 新增文件 + 更新常量 + 部署服务端，不需要 Client 发版或微信审核。
- 文件只允许受限 Markdown：一个一级标题（协议名）、可选的前言段落、二级标题（章节）和普通段落。不支持列表、链接、表格、强调和内嵌 HTML。服务端启动时（及单元测试中）解析当前版本，格式不符时启动失败，不在运行时下发半解析内容。

### 2. 公开读取接口

`GET /api/v1/legal/user-agreement`

- 无需登录：明确退出后的登录抽屉也要能打开协议。
- 返回当前版本的结构化内容，Client 不需要 Markdown 解析器：

  ```json
  {
    "version": "2026-11-27",
    "effectiveDate": "2026-11-27",
    "title": "用户服务协议",
    "preamble": ["…"],
    "sections": [{ "title": "一、服务内容", "paragraphs": ["…"] }]
  }
  ```

- 内容只随部署变化，可设置 `ETag` 与短时 `Cache-Control`；不提供历史版本查询。

### 3. 账户的同意状态

- 新增表 `user_agreement_acceptances`：`account_id`、`version`、`accepted_at`、`source`（`login` / `prompt`）。按 `(account_id, version)` 唯一，只追加不更新，便于说明某账户在何时同意了哪一版。
- `GET /api/v1/me` 增加：

  ```json
  "userAgreement": {
    "currentVersion": "2026-11-27",
    "acceptedVersion": "2026-11-27",
    "acceptanceRequired": false
  }
  ```

  `acceptedVersion` 为该账户最近一次同意的版本，从未同意为 `null`；`acceptanceRequired` 在其不等于当前版本时为 `true`。存量账户上线后全部为 `true`。

- `PUT /api/v1/me/user-agreement-acceptance`，请求体 `{ "version": "2026-11-27" }`：
  - 与当前版本一致时记录同意（`source = prompt`），重复提交同一版本不产生新记录（按版本天然幂等，不要求 `Idempotency-Key`），返回更新后的 `userAgreement`。
  - 与当前版本不一致时返回 `409 USER_AGREEMENT_VERSION_OUTDATED`，Client 需重新读取协议后再请求同意，避免用户同意的是已被替换的旧文本。
- 微信登录请求体增加可选字段 `acceptedUserAgreementVersion`：明确登录抽屉中用户勾选同意后随登录一起提交，服务端在登录成功后按上一条规则记录（`source = login`）；版本过期或记录失败时登录照常成功、不记录（实施时由“同一事务”调整为登录后记录：登录不应因协议记录失败而失败，漏记的后果只是再弹一次），由 `/me` 的 `acceptanceRequired` 让 Client 再次弹窗。静默登录不携带该字段。

### 4. 不做的事

- 服务端不因未同意而拒绝学习类请求。是否阻断使用由 Client 的同意弹窗负责；服务端只提供事实与记录，避免网络或版本切换的瞬间把已登录用户整体锁在门外。
- 账户关闭时，同意记录按 [ADR 0026](0026-adopt-reversible-waiting-period-and-irreversible-learner-account-closure.md) 的账户关闭规则与其他账户数据一并处理，本决策不另设保留期。

## 后果

- 修订协议不再需要小程序发版；协议的发布节奏与服务端部署一致。
- 每次更新常量后，全部账户都会在下一次读取 `/me` 时被要求重新同意。
- Client API 新增一个公开接口、一个账户接口、`/me` 字段和登录请求字段，需要升级契约版本并由 Client 重新锁定。
- 待实施：文件解析与启动校验、迁移、两个接口、`/me` 与登录字段、契约 fixture 与测试。
