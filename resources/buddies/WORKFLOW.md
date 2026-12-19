# 伙伴素材制作流程

唯一来源是经过人工批准的 Editorial Paper 分层 SVG 母版。依据 [ADR 0100](../../docs/decisions/0100-redraw-buddies-in-editorial-paper-with-timi-as-sole-free-buddy.md)；批次与来源见 [素材记录](README.md)。不再从栅格图描摹或按瞳孔中心猜测部件。

## 画风规范

- 画布固定 1254 × 1254，`viewBox="0 0 1254 1254"`。根属性必填：`data-style="editorial-paper-1"`、`data-buddy`、`data-form`、`data-crop-side="none"`、`data-corner="bottom-left|bottom-right"`。
- 构图端正对称，左右轮廓完整，只有底边可以越界。主体左右边距至少 60，眼睛左右边距至少 200（均为画布单位）。
- 直接子分组按 ear → body → eye → eyewear → hand 叠放；body 恰好一个，eye、hand 各左右一个，ear 可无，否则左右各一个；eyewear 最多一个。嵌套组不能再声明图层角色。
- `data-side="left|right"` 标注耳、眼和手。body/ear/eye/hand 必须有 `data-pivot="x y"`；body 使用底边中点 `627 1254`。eyewear 可省略 pivot（默认底边中点），但必须有 `data-slide="x y"`。
- ear 必须有 `data-hinge="x0 y0 x1 y1"`（不能退化为一点）和 `data-range="amplitude"`；hand 必须有 range。幅度为正数，单位为度，发布为 `[-amplitude, amplitude]`。hinge 发布为 `from`、`to` 和朝耳外侧的单位 `normal`。eye 可有 `data-look="x y"`，表示非负平移上限。
- 基础 7 色：ink `#24292e`、paper `#ece4d7`、terracotta `#d49a74`、sage `#6f8f89`、cream `#fffdf9`、lens `#2c3539`、blush `#e3afa4`。blush 的 opacity 固定 0.8；镜片高光可用其他透明度。允许 `fill="none"`。
- 每只伙伴最多 2 个专属色，HSL 饱和度 ≤ 50%、亮度 35%–85%；进阶形态保留基础专属色，最多再加 1 色。Timi 固定蓝灰 `#7c8a96` 和琥珀 `#c99d62`。每份 `<form>.meta.json` 的 `palette.exclusive` 登记该形态专属色。
- 描边仅 21 / 17 / 14，容差 ±0.5；颜色仅 ink 或 lens。端点与拐角为 round；`line` 无拐角，可省略 linejoin。
- 禁止渐变、滤镜、遮罩、裁剪路径、位图、text、use、style、class、事件、外链。仅允许 svg/title/g/path/circle/ellipse/rect/line/polyline/polygon；transform 仅支持 rotate。母版每份 ≤ 30,000 字节。
- 眼镜静止时必须以实际不透明像素遮住完整瞳孔、全部 look 位移及额外 4px 余量；不以矩形包围盒替代遮挡检查。

## 收图与来源登记

母版按 `masters/<buddyId>/<formId>.svg` 存放，原样复制，不覆盖工作区外输入。旁边的 `<formId>.meta.json` 登记 buddyId、formId、style、palette 和 reference。有参考图时 reference 必须包含 model、prompt、size、sha256；没有时明确为 `null`，不得推测。批次 `manifest.json` 记录母版路径、大小、SHA-256 和来源。母版修改必须重新人工批准并更新登记。

## 离线生成

仅生成需要 Python 第三方包，不进入 Web/Worker 环境。使用 Python 3.12 独立环境：

```bash
python3.12 -m venv .local/buddy-tools
.local/buddy-tools/bin/pip install --only-binary=:all: -r resources/buddies/tools/requirements.txt
.local/buddy-tools/bin/python resources/buddies/tools/rig_buddy.py --all
# 单独生成
.local/buddy-tools/bin/python resources/buddies/tools/rig_buddy.py timi --form base
```

工具直接读取属性，输出 `bundles/<buddyId>/<formId>/`。普通图层保留原叠放顺序；每个形态另有六张 silhouette，放在正片之前：shadow/rim 各一张 figure 和左右 hand。figure 排除双手；每张 hand 使用对应手的 pivot。shadow 全部重着色为 ink、描边 21；rim 为 paper、描边 52，均与原型一致。所有 SVG 全画布、透明背景，清单 background 统一为 paper。

入场几何固定 `tilt=1.25`、`cut=340`，绕底边中点旋转。按原型 wallGeom 解算 face pin，输出 hidden/crown/bob/split/overshoot/settle/rest/out、grip、wave 和 arcs。`settle` 是原型 pb（72% 处回弹），`rest` 是原型 p3（第 3/4 帧停留及退场起点），`out` 是 p0（退场终点）。grip 位于脸部固定点下 400；wave 抬升钳在 140–420，手框中心贴身体轮廓。身体逐行轮廓先做上下各 12 单位垂直侵蚀去掉胡须，再每 8 行采样，与原型 edge.py 相同。修改这些参数需要重新生成和发布版本。

## 校验与发布

```bash
pnpm buddy-assets:publish
pnpm buddy-assets:check
pnpm exec vitest run test/buddy-bundle-publishing.test.ts test/buddy-asset-bundles.test.ts test/buddy-progression.test.ts
```

publish/check 使用标准库 Python 与仓库现有 Node/sharp，不依赖 resvg 或离线 Python 环境。两者均校验母版硬规格、实际像素安全区和眼镜遮挡、参数、派生图层一致性和版本哈希。每个形态（清单加全部 SVG）≤ 40,000 字节，同时保留 150 KiB 硬上限；超限应简化素材，不得放宽阈值。

公开路径含清单和图层内容哈希，已存在版本不能覆盖。生成 `registry.generated.json`，并复制 timi/base 与 dalmatian/street-cool 离线测试包。日常更新不删除历史版本；ADR 0100 的上线前一次性替换移除了全部旧画风版本。协议及机器 fixture 同步遵循 [API 契约](../../docs/api/buddy-assets-contract.md)。

生成后检查静止叠放、眨眼、耳朵、挥手、扒墙与推镜姿态。纯视觉和微信真机性能仍由人工/Client 验收，命令通过不等于已经上线。新增伙伴的身份、价格和解锁规则须先确定产品决策，不由素材工具推断。
