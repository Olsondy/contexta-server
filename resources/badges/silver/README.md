# Contexta 勋章源图记录

十二枚默认勋章采用手绘钢笔淡彩、复古藏书票圆章：八枚银章、四枚金章，齿孔外框和书房／博物收藏意象统一。用户于 2026-12-13 指定定版原图映射；内置目录与生命周期见 [ADR 0067](../../../docs/decisions/0067-grant-account-medals-and-report-new-awards.md)。素材与目录交付属于 [#332](https://github.com/Olsondy/contexta-server/issues/332)，新增授予接线属于 #333、#334，素材存在不代表账户已获得。

## 定版来源

原始交付文件名为 `Gemini_Generated_Image_d30ixkd30ixkd30i(N).jpeg`。仓库按下表原样保存 JPEG 字节，不重新生成、重绘或覆盖已确认内容；来源 SHA-256 在 `derived/manifest.json` 中记录。

| N | 仓库源文件 | 名称 | 材质 |
| --- | --- | --- | --- |
| 1 | silver/accountWelcome.jpeg | 初次相遇 | 银 |
| 2 | silver/firstWordCompletion.jpeg | 点亮第一词 | 银 |
| 3 | silver/firstReviewSession.jpeg | 温故知新 | 银 |
| 4 | silver/firstDailyGoal.jpeg | 今日有成 | 银 |
| 5 | silver/firstCorrectedMistake.jpeg | 拨云见晴 | 银 |
| 6 | silver/thirtyWordsCompletion.jpeg | 积微成著 | 银 |
| 7 | silver/perfectWordGroup.jpeg | 一气呵成 | 银 |
| 8 | silver/firstBuddyRedemption.jpeg | 结伴同行 | 银 |
| 9 | gold/firstWordbookCompletion.jpeg | 一册功成 | 金 |
| 10 | gold/sevenPracticeDays.jpeg | 七日同行 | 金 |
| 11 | gold/maxAccountLevel.jpeg | 登峰造极 | 金 |
| 12 | gold/yearlyMembershipActivated.jpeg | 岁岁相伴 | 金 |

生成提示词原件归档于 [prompts/](https://github.com/Olsondy/contexta-resources/tree/main/assets/server/badges/prompts/)：`badge-prompts.md` 是初始方向对比，`badge-prompts-a-v2.md` 是藏书票新意象，`badge-prompts-a-extra4.md` 是补充四枚。提示词保留探索时的名称和标识，正式映射以上表与代码为准；任何作废的分享／邀请方案不进入正式目录。四组风格比较见[品牌探索原型](https://github.com/Olsondy/contexta-resources/blob/main/assets/server/prototypes/brand/badge-exploration/index.html)，旧 Style A 只保留在原型的 WebP 预览，不再保存 SVG 母版或旧默认发布目录。

## 离线抠图、压缩与发布

`scripts/badges/prepare-assets.py` 只处理上表明确登记的原图，不扫描目录推断勋章。移除与画布外边连通的白色背景，保留章内浅色纸面；裁切有效区域并按最长边 480px 等比缩放，居中放入 512 × 512 透明画布。缩放和边缘透明度处理完成后压缩 PNG，允许索引透明 PNG（color_type 3）或 RGBA PNG（color_type 6）。彩色目标约 60–95 KB，Rec.601 灰度目标约 35–55 KB；灰度由最终彩色成品派生并保留相同 alpha，Client 不使用 CSS 滤镜。

背景判定为 RGB 最小通道 ≥ 220 且通道差 ≤ 30，只移除与外边连通的区域。彩色使用 imagequant 无抖动调色板，按 128、96、64、48、32 色依次选择首个不超过 95,000 bytes 的结果。灰度先按 Rec.601 计算亮度，再选择满足 55,000 bytes 的均匀量化步长（2–16），亮度误差最多 8/255；重建索引调色板时逐像素保留最终彩色图的 alpha。PNG 使用 optimize 和 compression level 9。

派生需要固定版本 Pillow 与 imagequant，发布和只读检查只依赖 Python 标准库：

```bash
python3 -m venv .local/badge-tools
.local/badge-tools/bin/pip install -r resources/badges/tools/requirements.txt
.local/badge-tools/bin/python scripts/badges/prepare-assets.py
pnpm badge-assets:publish
pnpm badge-assets:check
```

Windows 可使用 `python` 与虚拟环境的 `Scripts/python.exe` 执行同一脚本。`derived/manifest.json` 记录来源 SHA-256、工具版本、处理规格、彩／灰成品字节数和 SHA-256；`derived/<badgeId>/` 是离线成品，公开目录与 Client fixture 必须逐字节相同。发布生成 `public/badge-assets/<badgeId>/<contentHash>/` 与服务端默认索引，相同内容版本拒绝不同字节覆盖，`--check` 不写文件。

本轮按用户要求清除被替代的仓库旧版本，再发布十二枚新版本；不删除运行环境持久化的历史版本。运营上传仍由运行时 `sharp` 派生，与默认素材的离线流程分别维护；公开读取统一遵守 Server 本地持久化目录规则。
