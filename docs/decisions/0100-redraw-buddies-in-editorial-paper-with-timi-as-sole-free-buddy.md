# ADR 0100：上线前以 Editorial Paper 重制全部伙伴，唯一免费伙伴为 Timi，robot 转为付费

- 状态：已接受
- 日期：2026-11-24
- 修订：[ADR 0049](0049-register-buddies-with-server-delivered-asset-bundles.md)（免费伙伴、默认伙伴、视觉与素材来源、素材包清单）、[ADR 0052](0052-let-operators-rename-buddies-and-add-eyewear-layers.md)（名称默认值、素材包图层）
- 关联：Client ADR 0040（以 Editorial Paper 呈现伙伴并用扒墙探头入场）

## 背景

- 现在注册了 9 只伙伴：两只免费的 `robot-free`（读书机器人，跳过选择时的默认伙伴）和 `robot`（黄色机器人），以及 7 只积分兑换伙伴；斑点狗、小牛各有 3 个进阶形态。默认名称都是中文物种名，太直白。
- 素材是从 AI 栅格原图用 k-means 描摹出 SVG 母版再拆图层：熊猫和布偶猫是另一套带描边的画风；原图的模型和提示词大多没有记录；耳朵从扁平色块里切不自然；只有读书机器人有手部图层。
- 旧素材的身体本来就斜着、裁在画布一侧，所以现有探头（侧向滑入、停顿、落稳）自带"躲在墙后"的读感。端正的完整半身像套用同一条轨迹，会像从地板里直着冒出来。
- 兑换逻辑只查有没有兑换记录，不查是否已经拥有。staging 上免费领过 `robot` 的账户如果在 `robot` 改为付费后再兑换，会被重复扣分。
- 产品还没正式上线。这是统一画风、收口伙伴体系、改稳定 ID 成本最低的时候。用户已确认 Editorial Paper（低饱和纸感插画）画风、15 套分层母版和扒墙探头原型。

## 决策

### 1. 伙伴目录与命名

| 稳定 ID | 默认名称 | 类型 | 获取方式 | 初始积分价格 | 自然角 |
| --- | --- | --- | --- | --- | --- |
| `timi`（原 `robot-free`） | Timi | `animal` | 免费，唯一默认伙伴 | — | 以母版 `data-corner` 为准 |
| `robot` | Sunny | `object` | 积分兑换（原为免费） | 30 | 同上 |
| `strawberry` | Jam | `food` | 积分兑换 | 20 | 同上 |
| `american-shorthair-cat` | Miso | `animal` | 积分兑换 | 40 | 同上 |
| `dalmatian` | Pip | `animal` | 积分兑换 | 60 | 同上 |
| `calf` | Clover | `animal` | 积分兑换 | 70 | 同上 |
| `happy-fox` | Amber | `animal` | 积分兑换 | 90 | 同上 |
| `panda` | Patch | `animal` | 积分兑换 | 120 | 同上 |
| `ragdoll-cat` | Velvet | `animal` | 积分兑换 | 120 | 同上 |

- 形态默认名称：所有伙伴的 `base` 为 Original；`dalmatian` 的 `detective` / `street-cool` / `gentleman` 为 Sleuth / Shades / Dapper；`calf` 的 `scholar` / `gardener` / `explorer` 为 Scholar / Gardener / Explorer。
- 名称只是代码默认值；运营仍按 ADR 0052 在后台改名，1–20 字符的规则不变。名称不使用知名 IP、商标或第三方品牌名。伙伴不是品牌、Logo 或产品名（Client ADR 0024 不变）。
- Timi 的设定是 7 岁英短蓝猫，活泼但胆小：圆脸、短圆耳、大圆琥珀眼，小圆爪扒在屏幕边沿。
- 现有价格目录行优先；没有目录行时用上表的初始价格，所以 Sunny 不需要预置目录行。
- 一共 9 只伙伴，保持伙伴页 3×3 布局。

### 2. 领取与兑换规则

- `POST /api/v1/me/buddies/claims` 结构不变：请求体 `{}` 或 `{ "buddyId": "timi" }` 都领取 Timi；`{ "buddyId": "robot" }` 和 `{ "buddyId": "robot-free" }` 返回 `404 BUDDY_NOT_AVAILABLE`。"跳过选择或未作选择时，首次需要伙伴时自动获得默认伙伴"继续有效。ADR 0049 中"引导时从免费伙伴里选一只"的规则作废。
- **兑换前先查拥有关系。** 已经拥有该伙伴（无论免费还是兑换得来）时返回新的稳定错误码 `409 BUDDY_ALREADY_OWNED`：不扣积分，不写兑换记录或拥有记录。幂等重放仍返回首次结果。
- `robot` 的稳定 ID 不变，**不做数据迁移**：已有的 `robot` 拥有记录原样保留，`acquisition = 'free'` 是当时的历史事实，不改写；不补扣积分，也不补写兑换记录；当前伙伴是 `robot` 的账户保持不变。

### 3. Timi 的数据迁移

不改表结构，也不新增 Drizzle 迁移。已有数据环境在部署前经备份和隔离演练后，以一次性运维操作在单个事务里按外键顺序转换：

1. `robot-free` 的拥有记录改为 `timi`，`acquired_at`、获取方式和选中形态都保留。
2. `current_buddy_id = 'robot-free'` 改为 `'timi'`。
3. 删除 `robot-free` 的伙伴和形态名称覆盖：它们描述的是已经不存在的读书机器人，不迁移到 Timi。
4. `robot-free` 没有进阶形态，不涉及形态解锁记录。

- 只拥有 `robot` 的账户不自动获得 Timi，以后调用 `claims {}` 仍可领取。
- 积分账本、兑换记录和已存幂等响应都不改写，不重建基线迁移；局域网环境有学习数据。
- 其他伙伴已有的中文名称覆盖不由迁移清理。上线前作为一次性运维步骤：先查名称覆盖表，有覆盖就由运营在后台恢复默认值，以便写入审计。
- 本地、局域网或 staging 存在旧数据时，部署前分别盘点冲突、备份并验证转换；新建空库没有旧数据，无需转换。转换不修改 Drizzle 账本，不由部署脚本自动执行。

### 4. Editorial Paper 母版

- 用户验收过的 15 套分层 SVG 母版（9 只伙伴的 `base` + 6 个进阶形态）是唯一素材来源，进入 `resources/buddies/masters/`。旧原图、描摹母版、parts 和 rigs 删除，历史留在 Git 记录里；`trace_buddy.py`、`compare_style.py` 一并删除。
- 母版硬规格写进 `resources/buddies/WORKFLOW.md` 的"画风规范"一节，作为唯一规范位置：
  - 画布 1254 × 1254；根元素带 `data-style="editorial-paper-1"`、`data-buddy`、`data-form`、`data-crop-side="none"` 和 `data-corner="bottom-left|bottom-right"`。
  - 构图端正对称，左右轮廓完整，只有底边越界裁切。左右边距至少 60，两眼离左右边缘至少 200。
  - 图层用 `<g data-role="ear|body|eye|eyewear|hand" data-side="left|right">` 标注，叠放顺序固定为 ear → body → eye → eyewear → hand。转轴用 `data-pivot`，耳朵另有 `data-hinge`；`data-range` 单位是度；眼睛用 `data-look="x y"` 表示瞳孔平移上限；眼镜用必填的 `data-slide`。
  - 基础 7 色白名单：ink `#24292e`、paper `#ece4d7`、terracotta `#d49a74`、sage `#6f8f89`、cream `#fffdf9`、lens `#2c3539`、blush `#e3afa4`（固定透明度 0.8）。每只伙伴最多 2 个专属色（HSL 饱和度 ≤ 50%，亮度 35%–85%），每个进阶形态最多再加 1 个。Timi 的专属色为 `#7c8a96`（英短蓝灰）和 `#c99d62`（琥珀眼）。
  - 描边只有三档：轮廓 21、细节 17、精细 14（±0.5），圆角端点和拐角，颜色只能是 ink 或 lens。
  - 禁止渐变、滤镜、遮罩、裁剪路径、嵌入位图、`<text>`、`<use>`、样式和类名。
  - 每个母版不超过 30 KB。
- 每个母版旁边登记风格参考图的模型、提示词、尺寸和 SHA-256；没有参考图时明确写 `null`。

### 5. 素材包清单 `rigVersion: 2`

- `rig_buddy.py` 直接读母版的分组生成图层和清单，不再靠瞳孔中心推断。`cropSide` 固定为 `none`，`naturalCorner` 取自 `data-corner`。
- 图层角色：`body`、`ear`（带 `hinge`、`range`）、`eye`（可带 `look: { x, y }`）、`hand`（带 `range`）、`eyewear`（带 `slide`），以及新增的 `silhouette`：
  - 由离线工具从轮廓外扩生成的单色剪影，Client 不需要对图片重新着色。
  - `variant: "shadow" | "rim"`：`shadow` 是墨线色细外扩，浅色模式下做纸片投影；`rim` 是纸色粗外扩，深色模式下做贴纸白边。
  - `part: "figure" | "hand"`：`figure` 是去掉两只手后的整体轮廓；`hand` 每只手各一张（带 `side` 和与该手相同的 `pivot`），叠在 `figure` 之上、所有正片图层之下，跟随对应的手移动。这样挥手和扒墙爪子都有自己的白边，原位也不会留下手的剪影。
  - 一个形态一共 6 张剪影：2 个变体 ×（1 张整体 + 2 张手）。
- `entrance` 改为扒墙探头，所有几何由离线工具按母版预先算好：

  ```text
  entrance: {
    type: "wall-peek",
    tilt: 1.25, cut: 340,                       // 定稿调参，仅作记录
    poses: { hidden, crown, bob, split, overshoot, settle, rest, out }  // 每个 { x, y, r }：画布坐标平移 + 角度，绕底边中点 (627, 1254)
    grip:  { side, x, outX, y2, y3, r },        // 扒墙爪子：外侧手的平移与固定角度
    wave:  { side, x, y, r },                   // 挥手：内侧手抬起后的平移与摆动幅度
    arcs:  { head: { x, y, r, radii }, hand: { x, y, r, radii } }  // 动感弧线的圆心、朝向和半径
  }
  ```

  - **四帧几何**：基础角度为 -35° / -24° / -19°，乘以倾角倍率 `tilt` 和角向（右下角 +1、左下角 -1）。每一帧把脸上的一个点钉在墙线上：第 1 帧只露头顶；第 2 帧墙线劈开鼻子；第 3、4 帧把离中轴 `cut` 的那一点钉在墙线上，靠墙一侧的肩膀始终藏着。`bob`、`overshoot`、`settle` 是三个过渡姿态，`settle` 对应原型的回弹姿态 `pb`。`rest` 对应第 3/4 帧的静止姿态 `p3`，也是退场起点；`out` 是退场终点。
  - **扒墙爪子**：外侧手旋转 72° 扒在墙边，高度固定在被钉住的脸部点下方 400 个画布单位，和倾角无关。
  - **挥手**：内侧手抬到脸旁的固定屏幕高度（抬高幅度限制在 140–420），水平方向让手的中心落在该高度的身体外沿上：一半在身上，一半在背景上。身体外沿由离线工具逐行测出（去掉胡须等细线）。
  - **定稿参数**：倾角倍率 **1.25**、墙线位置 **340**。它们是离线工具常量，修改需要重新发布素材包。
- 清单的 `background` 统一为 paper 色，只作兜底。
- 旧画风的版本目录在上线前从 `public/buddy-assets/` 删除，此时没有生产 Client 缓存它们。Client 只支持 `rigVersion: 2`；遇到不支持的版本按现有规则隐藏伙伴，不阻断学习。

### 6. 校验与发布

- `pnpm buddy-assets:check` / `publish` 增加以下检查：
  - 根属性、分组顺序和属性格式；
  - 填充和描边只用白名单颜色，描边宽度只用三档；
  - 不出现禁止元素；
  - 每种图层角色的必填参数齐全；
  - 眼镜静止时完整遮住瞳孔加 `look` 范围（4px 余量）；
  - 每个形态的素材包不超过 40 KB（原 150 KB 保留为硬上限）。
- 发布方式不变：带内容哈希的不可变路径，随部署发布。

### 7. 契约

- Client API 路径不变，以下内容变化，素材包响应为破坏性变更，协议从 `11.5.0` 升级主版本至 **`12.0.0`**；此替换在上线前明确接受：
  - 默认伙伴 ID 变为 `timi`；`robot` 的获取方式变为兑换，价格为 30；
  - 新增错误码 `409 BUDDY_ALREADY_OWNED`；
  - 素材包清单升级为 `rigVersion: 2`：`role` 增加 `silhouette`，新增 `variant`、`part`、`look`，`entrance` 改为 `wall-peek` 结构。
- 对 `3f5f3d9f` 旧契约运行原有兼容检查器，并完整记录输出；预期破坏范围仅限 `/api/v1/buddies/{buddyId}/forms/{formId}/asset-bundle` 的响应（版本常量、入场结构、图层与联合结构、裁切侧及相关字面量表示变化）。其他端点的破坏仍必须修复，不修改或绕过检查器。
- 同步 OpenAPI、`fixtures.v1.json`、学习奖励契约和素材包契约；离线 fixture 素材包换成 `timi/base`（手、耳朵、剪影）和 `dalmatian/street-cool`（眼镜）。

## 对既有决策的影响

- **ADR 0049**：免费伙伴由两只改为一只，默认伙伴改为 `timi`，`robot` 改为兑换伙伴；"扁平风格、从原图描摹"改为 Editorial Paper 分层矢量母版；"熊猫、布偶猫用另一套描边画风"的修订作废；素材包从 `rigVersion: 1` 升级为 `2`，入场由侧向滑入改为扒墙探头。不可变发布、代码注册、积分兑换和等级解锁规则不变。
- **ADR 0052**：名称默认值改为英文，运营改名机制不变；眼镜图层规则不变。

## 后果

- **代码**：伙伴注册表和形态名称、兑换服务（拥有关系检查）、`publish-bundles.py` 的伙伴列表、`registry.generated.json`、Client API fixture 和错误码、引用 `robot-free` 的单元和集成测试；后台伙伴参数页只剩一只免费伙伴。
- **素材**：`rig_buddy.py` 重写为读分组 + 生成剪影 + 预计算扒墙几何；15 个素材包重新发布；`resources/buddies/README.md` 按新流程重写批次记录。
- **文档**：两份契约、`WORKFLOW.md`、`README.md`、阅读地图。

## 风险

| 风险 | 缓解 |
| --- | --- |
| 扒墙几何在离线工具里预先算好，调参需要重新发布素材包 | 参数已经过原型定稿；以后调参走正常发布流程 |
| 剪影把一个形态的文件数从约 7 个增加到约 13 个 | 每张剪影 1–2 KB，素材包总量仍受 40 KB 约束 |
| 微信真机上多层 SVG 的描边粗细、缩略图清晰度和动画性能没有把握 | 真机验收；缩略图不够清晰时由离线流程另出 WebP，清单按图层声明格式 |
| 数据迁移不可逆 | 执行前按现有流程备份；在测试库验证真实执行 |

## 验收（未完成前不得宣称上线）

- `buddy-assets:check` 和 `db:check` 通过；既有数据的运维转换在隔离库演练并对账；相关集成测试通过；`api:check` 与 `api:compat` 的已声明破坏范围核对完成。
- 微信真机渲染、包体积和跨仓联调由 Client 侧真机验收工单跟踪。
