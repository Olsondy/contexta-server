# Wordbook cover source record

2026-12-12 起，词本封面库更新为「手绘草图·复古色纸」（`hand-drawn-tinted-paper`）系列封面（初始 6 张，2026-12-20 扩充至 16 张），取代原先的 10 张 Style B 几何纸片封面（产品尚未上线，按 [ADR 0101](../../docs/decisions/0101-own-wordbook-cover-keys-and-titled-images-on-the-server.md) 直接替换，不保留旧版本）。画面为原创铅笔淡彩静物速写，经正片叠底融进低饱和复古色卡纸后由 `ffmpeg`（`libwebp`）压制导出，图中不含文字或标志，适配小程序默认深色与浅色双主题。

- `masters/`：16 张 1008 × 1440（7:10）无字复古色纸手绘母版 WebP（quality 90）。画面位于下半部分，上半部分为柔和单色纸面留白，供服务端合成中英文书名。
- [prompts.md](https://github.com/Olsondy/contexta-resources/blob/main/assets/server/wordbook-covers/prompts.md)：手绘风提示词模板、已归档封面的完整提示词、复古色卡纸参数与 `ffmpeg` 压制流程；后续新增主题封面可直接复用本规范扩展，不改数据库结构。
- [manifest.json](manifest.json)：每张封面的 id、名称、书名颜色 `titleTone`（当前全部为 `dark`）、复古纸底色 `paperColor`、母版及三种交付 WebP 的尺寸、字节数与 SHA-256。

交付资产位于 `public/wordbook-covers/`：`<id>.webp` 1008 × 1440 展示图（quality 82）、`<id>-card.webp` 420 × 600 卡片图（quality 80）、`<id>-thumb.webp` 210 × 300 缩略图（quality 78），均为无字底图。书名由服务端按 ADR 0101 合成，不写入这些文件。

封面 key 即素材 id，名称、路径与 `titleTone` 只在 `src/modules/content/wordbook-cover-presets.ts` 注册。后续扩充新主题封面直接追加新 key 与文件即可；上线以后修改已有封面画面必须新建 key 和文件，不覆盖已交付资源。运行规则见[服务端架构](../../docs/architecture/server.md)，界面交互见[管理端设计规范](../../docs/design/UI_DESIGN.md#词本封面)。
