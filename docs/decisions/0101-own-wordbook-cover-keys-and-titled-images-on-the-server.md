# ADR 0101：词本封面 key 由代码分配和校验，中英文书名由服务端合成进封面图

- 状态：已接受
- 日期：2026-11-25
- 部分取代：服务端字体的存放位置已由 [ADR 0119](0119-deliver-fonts-from-public-assets-and-host-mount.md) 取代，改为读取 `RENDER_FONTS_DIR`，不再读取 `public/fonts/`。
- 关联：[ADR 0087](0087-route-shared-reference-audio-separately-from-local-content.md)（静态素材与存储路由）；Client ADR 0028（词本详情）

## 背景

- 词本封面是 `src/modules/content/wordbook-cover-presets.ts` 注册的不可变预设 key（替换前为 10 个 `*-v1`）。`wordbooks.cover_preset_key` 在数据库里另有两处直接写死了这份 key 列表：
  - `wordbooks_cover_preset_key_check`：CHECK 约束，限定取值只能是注册集合。
  - 列默认值：`(ARRAY[...])[1 + floor(random() * 10)]`，在数据库里随机选封面。
- 封面和勋章要统一成 Editorial Paper 画风，旧封面会整批删除，换成新的 key。只要换 key，CHECK 和默认值就必须同步改；如果不改，新 key 会被 CHECK 拒绝。也就是说，每换一次封面库都要动一次数据库结构。
- 这两处约束在代码里已经有替代：
  - 管理端手动创建（`createWordbook`）由代码随机选 key。
  - 写入和更新时，`wordbookCoverPresetKeySchema`（Zod）会校验 key。
  - 读取时，`client-reader` 和 Assembler 也按注册集合做解析校验。
  - 只有 Agent 方案确认时自动建词本（`batch-service` 的 `createPurposeWordbook`）没有传 key，靠的是数据库默认值。
- 管理端词本封面是预设图加一条用 CSS 叠上去的英文书名色条；小程序只显示原图，书名以文字显示在图片旁边。在两个前端（React 管理端、Vue 小程序）各写一套叠字，排版会逐渐分叉，并且要维护两份。
- 产品尚未上线。按仓库先例（`39293a16`、`11b67a86`），上线前的结构调整可以直接修改领域 baseline migration，不新增序号。

## 决策

### 1. 数据库只保证非空

- 从 Drizzle Schema、`drizzle/0002_content.sql` 和其后各版 snapshot 中删除 `wordbooks_cover_preset_key_check` 与 `cover_preset_key` 的默认值。
- 列保留 `text NOT NULL`。
- 不新增 migration 序号。修改后 `pnpm db:generate` 必须产出空 diff。

### 2. key 由代码分配和校验

- `wordbook-cover-presets.ts` 提供唯一的随机分配函数 `pickRandomWordbookCoverPresetKey()`。所有创建词本的路径都必须显式写入 key，不得再依赖数据库默认值：
  - 管理端手动创建：`createWordbook`。
  - Agent 方案确认时自动创建：`createPurposeWordbook`。
  - 内容迁移导入（`scripts/content-migration/import-package.ts`）：源 key 不在当前注册集合中时，改为随机分配一个当前 key。词本照常导入，不会因为封面库版本不同而失败。
- 写入和更新继续由 Zod 校验，读取继续由 `safeParse` 校验。

### 3. 已执行过旧版 0002 的数据库走运维

从空库执行 migration 的环境（包括尚未执行过 migration 的 production）直接得到新结构，无需任何手工操作。已经执行过旧版 0002 的库（本地开发库、测试库及已部署的 staging）不会再执行一次 0002，由运维手工对齐。

- 删除约束和默认值，只改结构定义，不改动任何行：
  ```sql
  SET lock_timeout = '3s';
  ALTER TABLE wordbooks DROP CONSTRAINT IF EXISTS wordbooks_cover_preset_key_check;
  ALTER TABLE wordbooks ALTER COLUMN cover_preset_key DROP DEFAULT;
  ```
- 语句可重复执行；用改过的 baseline 新建的库执行它等于空操作。执行完即丢弃，不写入 `scripts/`。
- 执行顺序：先部署新代码，再执行这两条语句。新代码所有路径都显式写 key，在旧结构上照常运行；反过来，如果先删默认值，旧版 `createPurposeWordbook` 会因缺 key 而失败。
- 以后更换封面库时，在新代码上线的同一窗口执行一次性的 `UPDATE`，把旧 key 映射到新 key。执行前先备份 `wordbooks`。这条 `UPDATE` 不写成常驻代码。
- 原因：`client-reader` 遇到未注册的 key，会把整本词本当作无效，Client 将看不到这本词本。映射 SQL 与新代码之间不能留时间差。

### 4. 中英文书名由服务端合成进封面图

书名叠字只实现一次：服务端把中文名（`name`）和英文名（`titleEn`）合成进封面图，管理端和 Client 都直接显示带字的图片，不再各自叠字。

- **地址：** `/wordbook-covers/titled/<wordbookId>/<variant>-<hash>.webp`。
  - `variant` 为 `cover`（1008×1440）或 `card`（420×600）。缩略图不印字，见第 6 节。
  - `hash` 取 `sha256(renderVersion | coverPresetKey | name | titleEn)` 的前 16 位十六进制。
  - 书名、封面或排版版本变化时，地址随之变化。不需要重新生成任务，也不需要清理缓存。
- **按需渲染：** Route Handler 读取词本当前的 `coverPresetKey`、`name` 和 `titleEn`，把书名合成到预设底图上，返回 WebP。
  - 响应头为 `Cache-Control: public, max-age=31536000, immutable`。图片不落存储，暂不加 Nginx 缓存，需要时再加。
  - Web 进程按文件名在内存里保留最近 256 张渲染结果，并发的同一请求共用一次渲染。地址随内容变化，所以缓存不会过期失效；重启后第一次请求重新渲染。
  - 词本不存在、key 未注册、`hash` 与当前值不一致时返回 404，避免旧地址被缓存成新内容。
- **字体与渲染方式：**
  - 中文名使用仓耳渔阳体 W05，英文名使用 Satoshi 700，都读取 `public/fonts/` 下已随应用部署的字体文件。仓耳字体的授权允许商用和嵌入（见 `resources/fonts/tsanger-yuyang/NOTICE.txt`）。
  - 用 `fontkit` 把文字排成矢量路径，生成 SVG 后由 sharp 合成。不用 sharp 自带的文字渲染：实测它在本地加载不了仓耳字体，会静默回退到系统字体，渲染结果还会随主机的字体配置变化。改用矢量路径后，本地和服务器的渲染结果一致。
- **排版：** 以终审原型 [`brand/final-art-review`](https://github.com/Olsondy/contexta-resources/blob/main/assets/server/prototypes/brand/final-art-review/index.html) 的小程序同框区（封面宽 170px）为准，换算成封面宽度的比例，三种尺寸共用。
  - 文字块左对齐，距顶部为封面高度的 9.5%，左右各留封面宽度的 10.5%。
  - 中文名在上：仓耳渔阳体 W05，字号为封面宽度的 9.4%，行高 1.18，最多两行，按字换行，标点不放在行首。中文名超过 10 个字或英文名超过 22 个字符时，缩小到 7.6%，行高 1.2。
  - 英文名在下：Satoshi 700，透明度 0.8，字号为封面宽度的 5.3%（缩小档 4.8%），行高 1.26，与中文名间隔 1.8%，按单词换行，最多三行。64 个字符在缩小档下通常排两行。
  - 书名下方加一条短横线：宽 9.4%、高 1.2%、圆角，颜色与书名相同，透明度 0.45，与书名间隔 3.5%。
  - 书名颜色随封面而定：浅色字 `#fbf8f0` 或深色字 `#24292e`。每张封面用哪种写在封面注册表里（`titleTone: 'light' | 'dark'`），取值来自素材包 `manifest.json`。
  - 新封面素材的画面都在封面下半部分（从高度约 51% 处开始），上半部分是纯色留白，书名放在这块区域。以后新增的封面也必须遵守：上半部分留白、不画任何文字，并给出 `titleTone`。
  - 排版参数写在代码里。修改排版时把 `renderVersion` 加一。
  - 兜底：直接写库等绕过校验的超长书名，超出行数上限时，按字（中文）或按单词（英文）从末尾截断并加 `…`，保证不压到画面。
- **`titleEn` 为空时**只印中文名。管理端草稿词本可能还没有英文名；Client 读取侧本来就会排除没有 `titleEn` 的词本。
- **管理端：** 词本列表的书本卡片用带字的 `card` 图，删除 CSS 叠加的书名色条；词本详情页不显示封面；封面选择器和运营概览的小图标用无字图。

### 5. 书名长度：中文最多 12 个字，英文最多 64 个字符

书名要印在封面上，应当是短书名，不是一句说明。原来 `name` 和 `titleEn` 都允许 120 个字符：实测英文名超过约 60 个字符后，210px 宽的小图上字号只剩 11px，已经看不清；到 100 个字符小图会溢出，到 120 个字符大封面也会溢出。

- **上限：**
  - 中文名 `name`：最多 12 个字。按 Unicode 字符计数，标点（如 `·`）也算一个字。
  - 英文名 `titleEn`：最多 64 个字符。先 trim 并合并连续空白，再计数。约 5–10 个英文单词。
  - 两个上限各自只在 `wordbook-cover-presets.ts` 旁边定义一个常量，下列写入入口都引用它：
    - 管理端新建、编辑词本（`wordbook-service`），输入框同时设置 `maxLength`；
    - 确认 Agent 方案时运营提交的书名（`scheme-approval-contracts`），方案卡片的输入框同样设置 `maxLength`；
    - Agent Recipe 中 `wordbookName`、`wordbookTitleEn` 两个 Fact 的 `validation.maxLength`。
- **字形覆盖：** 仓耳渔阳体收录约 7000 个字形，覆盖常用汉字；Satoshi 只有拉丁字符。写入入口同时检查中文名的每个字在仓耳渔阳体里、英文名的每个字符在 Satoshi 里都有字形，没有就拒绝并提示换字，避免封面上出现缺字方框。
- **Agent 推荐提示：** 两个 Fact 的候选建议提示分别写明"不超过 12 个字的中文书名"和"5–10 个单词、不超过 64 个字符的英文书名"。Agent 推荐的名称超长时会在 Fact 校验阶段被拒绝，需要重新给出候选。
- **不收紧的地方：** 已保存的方案提案、已批准方案的读取 Schema（`approved-scheme-proposal.v1`、`approved-generation-scheme.v1`）和根据已确认 Facts 生成提案的解析保持 120，避免历史记录读不出来。超长的旧提案在确认时会被写入入口拦下，运营在方案卡片里改短即可。
- **现有数据：** 现有词本中文名最长 10 个字，英文名最长 35 个字符，不需要迁移。

### 6. 带字封面和无字缩略图两个版本，Client 按显示尺寸选用

Client 有四处显示封面：词本选择页的大封面、词本详情弹窗、今日页最近学习列表（60×76）和“我的”页当前词本（64×80）。后两处只有六十多像素宽，印在上面的书名看不清，右侧本来也有中文名文字。

- **Client API：** `cover` 从 `{ url }` 扩展为 `{ url, thumbnailUrl }`。
  - `url`：带中英文书名的 `cover` 图（1008×1440）。
  - `thumbnailUrl`：无字预设缩略图（210×300），即现有的 `public/wordbook-covers/<key>-thumb.webp`，服务端不另外渲染。
  - 只是新增字段，API 版本不变。契约文档写明哪个字段用在哪里，并注明 Client 不要再自己叠书名。
- **各处显示：**

  | 位置 | 图片 | 书名文字 |
  | --- | --- | --- |
  | 词本选择页大封面 | `url` | 删除封面下方的中文名和英文名两行，保留学习用途、完整学完数和简介；`aria-label` 保留中文名 |
  | 词本详情弹窗 | `url` | 不变。弹窗只露出封面下半部分（Client ADR 0028），书名区被裁掉，书名由弹窗自己叠的中文显示 |
  | 今日页、“我的”页 | `thumbnailUrl` | 不变，书名由右侧的中文文字显示 |

- 今日页和“我的”页原来用 1008px 的大图显示六十多像素的缩略图，改读 `thumbnailUrl` 后加载量也会下降。
- Client 的改动单独开工单，在服务端带字封面上线后实施。

### 7. 实施顺序与封面库更换

第 1–3 节先行实施，已在 PR #160 合入分支。新封面素材已交付（`resources/unified-assets-v2/wordbook-covers/`，10 张 Style B 北欧杂志几何纸片），第 4–6 节与封面库更换一起实施：

- **直接替换，不留版本：** 产品尚未上线，新素材直接取代旧素材，不保留旧版本文件，也不给 key 加版本后缀。
  - key 直接使用素材 id，例如 `study-window`。注册表只保留这 10 个 key 及其 `titleTone`。
  - `public/wordbook-covers/` 中的旧图片全部删除，换成新素材的三种尺寸。
  - `resources/wordbook-covers/` 的来源记录改为新素材：保留 10 张无字 SVG 母版和 `manifest.json`，README 改写为新素材的来源说明。
  - 旧封面专用的书名底条逻辑一并删除，不为旧封面做书名排版。
  - 实施完成后删除交付目录 `resources/unified-assets-v2/`。
- **已有词本：** 按第 3 节的方式，在新代码上线的同一窗口执行一次 `UPDATE`，把旧 key 去掉 `-v1` 后缀映射到新 key。唯一改名的是 `study-planner-v1` → `study-plan`。执行前先备份 `wordbooks`。尚未执行过 migration 的 production 没有词本，不需要执行。
- **上线以后：** 已经交付给 Client 的图片可能被缓存，修改封面画面要新建 key 和文件，不覆盖原图。
- **Client：** 第 6 节的改动单独开工单，服务端上线后实施。

勋章素材同在交付目录中，走现有的勋章素材发布流程（`badge-assets:prepare/publish/check`），不属于本 ADR。

## 影响

- 以后更换封面库，只需要改 `wordbook-cover-presets.ts`、替换素材，并执行一次运维映射 SQL，不再修改 Schema，也不新增 migration。
- 数据库不再阻止写入未注册的 key。直接用 SQL 写入时，要由操作人自己保证 key 合法；读取侧的校验会让写错的 key 表现为"词本不可读"，而不是被静默接受。
- 集成测试里直接用 SQL 插入词本的地方必须显式提供 `cover_preset_key`。
- 书名排版只有服务端一处实现，管理端和 Client 显示的效果一致。代价是书名属于图片内容，屏幕阅读器读不到，因此显示封面的地方仍要保留文字标题或 `aria-label`。
- 每个 Web 进程启动后，每张封面的第一次请求要渲染一次（2 核 staging 上大图约 250ms），之后从内存返回。规模变大后再加 Nginx 缓存。
- 新增 `fontkit` 依赖。
- 中文名和英文名的上限从 120 收紧到 12 个字和 64 个字符，生僻字会被拒绝。
- 新增封面素材必须上半部分留白、不画文字，并给出书名颜色 `titleTone`。本 ADR 不规定封面画风。
