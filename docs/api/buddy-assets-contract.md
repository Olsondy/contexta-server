# 伙伴素材包 Client API 契约

依据 [ADR 0049](../decisions/0049-register-buddies-with-server-delivered-asset-bundles.md) 、[ADR 0052](../decisions/0052-let-operators-rename-buddies-and-add-eyewear-layers.md) 与 [ADR 0100](../decisions/0100-redraw-buddies-in-editorial-paper-with-timi-as-sole-free-buddy.md)。当前发布九只伙伴的 `base` 形态，以及斑点狗的 `detective`、`street-cool`、`gentleman` 和小牛的 `scholar`、`gardener`、`explorer` 进阶形态；伙伴目录、领取、兑换及切换见[学习奖励契约](learning-rewards-contract.md)。机器契约见 [OpenAPI](openapi.v1.json) 与 [fixture](fixtures.v1.json)，当前版本从[学习奖励契约](learning-rewards-contract.md#协议边界)读取。

`GET /api/v1/buddies/{buddyId}/forms/{formId}/asset-bundle` 公开读取，无需 Learner Session。成功返回 `200`，结构为 `{ bundle, requestId }`；未注册伙伴或形态返回 `404 BUDDY_ASSET_BUNDLE_NOT_FOUND`，路径格式无效返回 `422 INVALID_REQUEST`。清单可缓存 5 分钟，图层文件位于 `https://<Client API origin>/buddy-assets/<buddyId>/<formId>/<version>/<file>`，使用一年不可变缓存。Client 只使用返回的完整 `url`，不自行拼接路径或域名。环境必须配置供 Client 访问的 `CLIENT_API_ORIGIN`；本地开发回退到 `http://127.0.0.1:3100`。

`bundle` 包含 `rigVersion: 2`、`buddyId`、`form`、内容版本 `version`、画布边长 `canvas: 1254`、兜底背景色 `background: "#ece4d7"`、`cropSide: "none"`、母版指定的 `naturalCorner`、`entrance`，以及按 `z` 叠放的 `layers`。每个图层包含 `role`、`z`、`pivot`、`bytes`、`format: "image/svg+xml"`、`url`。

- 正片按 ear → body → eye → eyewear → hand 叠放。ear/eye/hand 带 `side`；ear 带 `hinge: { from: [x,y], to: [x,y], normal: [x,y] }` 与 `range: [min,max]`，hand 带 range，eye 可带 `look: { x,y }`。eyewear 必须带 `slide: { x,y }`，平移后露出下方眼睛，再归位。
- 六张 `silhouette` 位于正片之前，含 `variant: "shadow"|"rim"` 和 `part: "figure"|"hand"`。Client 按当前主题只显示一组变体：浅色主题使用 `shadow`，深色主题使用 `rim`，切换主题时同步切换整组。figure 排除双手；每个 hand 带 side，与对应正片手共用 pivot，随手独立运动。shadow 使用 ink/21 单位描边，rim 使用 paper/52 单位描边，Client 无需重着色。
- `entrance.type` 为 `wall-peek`，记录 tilt 1.25、cut 340。`poses` 含 hidden/crown/bob/split/overshoot/settle/rest/out，各为 `{ x,y,r }`，单位是画布坐标和度，绕 `(627,1254)` 旋转。settle 为原型 pb（入场 72% 处的回弹姿态），rest 为原型 p3（第 3/4 帧停留及退场起点），out 与 hidden 相同。`grip: { side,x,outX,y2,y3,r }` 给出外侧手独立于身体的变换；`wave: { side,x,y,r }` 给出内侧手平移与 16° 摆幅。`arcs.head` 和 `arcs.hand` 各含 `{ x,y,r,radii }`。原型计算与轮廓采样规则见制作流程，不由 Client 重新测量。

Client 只接受支持的 `rigVersion`；遇到不支持的版本、清单无效或素材加载失败时隐藏伙伴，不阻断学习。本次素材包响应替换是破坏性变更，Client API 从 `11.5.0` 升级主版本至 **`12.0.0`**，路径仍为 `/api/v1`；上线前明确接受旧 rigVersion 1 DTO 无法解析新响应。兼容检查仍对 `3f5f3d9f` 基线执行并完整记录输出，仅接受该 asset-bundle 响应的已声明变化，其他端点不得出现破坏。此版本替换不代表 Client 已完成真机与跨仓验收。

素材制作与来源见 [伙伴素材记录](../../resources/buddies/README.md)。`pnpm buddy-assets:publish` 校验源包、生成不可变公开文件和服务端注册索引；`pnpm buddy-assets:check` 检查发布文件与源包一致。公开版本哈希覆盖完整源清单和全部图层文件；源清单的 `version` 是离线 rig 版本，两者可能不同。`public/buddy-assets/` 随 Web standalone 构建复制，无需对象存储、签名 URL 或运行时上传。`timi` 基础形态与 `dalmatian` 的 `street-cool`（含 `eyewear`）完整测试包同时保存在 [`docs/api/fixtures/buddy-assets/`](fixtures/buddy-assets/)，供 Client 离线契约测试使用；测试时将 fixture URL 的 Origin 指向本地静态服务即可。微信真机的 SVG 渲染、动画与下载域名仍需在 Client 侧验收。

素材发布脚本支持每个已注册伙伴下的多个安全形态目录 `resources/buddies/bundles/<buddyId>/<formId>/`，仍要求基础形态存在，并沿用相同清单、图层及不可变版本校验。发布素材不会自动登记等级规则或给予所有权；可选择形态以伙伴领域的代码注册表及账户解锁事实为准。
