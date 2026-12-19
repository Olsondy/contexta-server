# 伙伴素材记录

2026-11-24 按 [ADR 0100](../../docs/decisions/0100-redraw-buddies-in-editorial-paper-with-timi-as-sole-free-buddy.md) 替换为用户已批准的 Editorial Paper 分层 SVG，9 个基础形态与 6 个进阶形态。制作硬规格与重跑命令见 [WORKFLOW.md](WORKFLOW.md)，交付边界见 [素材包契约](../../docs/api/buddy-assets-contract.md)。

## 本批来源

从主 checkout 的 `.local/buddy-previews/editorial-paper-1/<buddyId>/<formId>.svg` 与同名 `.meta.json` 逐字节复制到 `masters/`，包含 Timi。全部 15 份元数据的 `reference` 均为 `null`：输入未提供栅格参考图、模型或提示词，不虚构来源。每份母版的尺寸、大小与 SHA-256 见 [manifest.json](manifest.json)，专属色及 reference 见旁边元数据。

旧 originals、描摹 masters、parts、rigs 及 trace/compare/measure/preview/pose 工具已删除，历史由 Git 保存。现在母版是唯一输入，不再借眼睛、拟合手或重建被遮挡脸部。

## 本批制作

直接读取分组，生成 rigVersion 2、六张独立剪影和 wall-peek 几何。原型来源为同一预览目录的 `peek-tools/template2.html`（wallGeom）与 `edge.py`（轮廓），参数锁定 tilt 1.25、cut 340。几何回归参考见 [buddy-wall-peek.json](../../test/fixtures/buddy-wall-peek.json)，由批准的 peek-demo-v2.html 内嵌 BUDDIES 和原始 wallGeom 在 Node 中求值，记录来源哈希，不需要浏览器。

```bash
.local/buddy-tools/bin/python resources/buddies/tools/rig_buddy.py --all
pnpm buddy-assets:publish
pnpm buddy-assets:check
```

| 伙伴 / 形态 | 自然角 | 图层数（含 6 张剪影） | 包字节数（含清单） |
| --- | --- | --- | --- |
| `timi/base` | bottom-right | 13 | 14123 |
| `robot/base` | bottom-right | 11 | 11965 |
| `strawberry/base` | bottom-left | 11 | 12552 |
| `american-shorthair-cat/base` | bottom-left | 13 | 17380 |
| `dalmatian/base` | bottom-left | 13 | 12757 |
| `dalmatian/detective` | bottom-left | 13 | 14539 |
| `dalmatian/gentleman` | bottom-left | 13 | 15173 |
| `dalmatian/street-cool` | bottom-left | 14 | 15481 |
| `calf/base` | bottom-right | 13 | 14497 |
| `calf/explorer` | bottom-right | 13 | 16521 |
| `calf/gardener` | bottom-right | 13 | 17946 |
| `calf/scholar` | bottom-right | 13 | 17677 |
| `happy-fox/base` | bottom-left | 13 | 13744 |
| `panda/base` | bottom-left | 13 | 14857 |
| `ragdoll-cat/base` | bottom-right | 13 | 15781 |

静态文件按内容哈希发布，注册索引由 publish 生成；本次上线前替换清除了旧画风公开版本。Timi 和 Shades 同时复制为离线素材 fixture。OpenAPI 与机器 fixture 已随素材 schema 重新生成；本次破坏性素材包变更将 Client API 主版本升级为 `12.0.0`；本任务不代表正式发布、微信真机渲染或跨仓验收通过。
