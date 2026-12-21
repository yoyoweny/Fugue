[English](./warm-atelier-2026.md) | **简体中文**

# Fugue 2026 唯一跨端视觉语言与 Token 契约：温润编辑室（Warm Atelier）

> **最高视觉权威**：经 Founder 正式拍板，**方案 B · 温润编辑室（Warm Atelier — Claude × Things 3 × DSHGo 2026）** 成为 Fugue 全四端（macOS / Windows / Android / iOS）唯一视觉语言与 Token 基准，**直接覆盖**此前桌面冷灰（`#12/#18/#1e`）与移动端割裂色板。全端严禁使用 `CLI` 术语，统一称 **本机智能体**（`DSH` / `Claude Code` / `Codex` / `Gemini` / `OpenCode`，严格使用 **`Gemini`**，绝不出现 `Gemini CLI`）。

---

## 1. 四端统一色彩与光学材质 Token 表（全量 WCAG AA ≥ 4.5:1 数学验算通过）

Desktop 修改 [workbench.css](../../apps/desktop/src/styles/workbench.css)；Mobile 修改 [tokens.ts](../../mobile/src/theme/tokens.ts)、[palettes-dark.ts](../../mobile/src/theme/palettes-dark.ts)、[palettes-light.ts](../../mobile/src/theme/palettes-light.ts)（并将默认 `graphite` 升级为 Warm Atelier 基准色，彻底消除桌面冷灰与移动暖米割裂）。

| 语义角色 | Desktop CSS 变量 | Mobile `StudioPalette` 字段 | Dark（焙炭丝绒黑） | Light（美术纸暖白） |
| :--- | :--- | :--- | :--- | :--- |
| 主画布 | `--surface-canvas` | `canvas` | `#131210` | `#FAF7F2` |
| 侧栏 / 导航轨 | `--surface-rail` | `rail` | `#191714` | `#F3EEE6` |
| 右侧工作台 | `--surface-workbench` | `settingsBg` | `#161412` | `#F4EFE7` |
| 浮起面 / 卡片 / 输入岛 | `--surface-elevated` | `elevated` / `settingsCardBg` | `#1D1A17` | `#FFFFFF` |
| 控件底 / 输入域 | `--surface-field` | `field` | `#24201C` | `#F4EFE7` |
| 嵌套次级面 / 悬停强化 | `--surface-field-nested` | `settingsCard` | `#2C2722` | `#EAE3D8` |
| 用户消息面片（无边框） | `--surface-user` | `userBubble` | `#25211C` | `#EFE9DF` |
| 代码块底面 | `--surface-code` | `codeSurface` | `#171512` | `#F5F1EA` |
| 行内代码柔和底 | `--surface-inline-code` | `inlineCodeBg` *(新增)* | `rgba(235, 198, 162, 0.10)` | `rgba(140, 88, 52, 0.08)` |
| 悬停 / 激活态 | `--surface-hover` / `--surface-active` | `pressed` / `accentSoft` | `rgba(255,244,230,0.048)` / `rgba(212,132,90,0.13)` | `rgba(42,32,20,0.042)` / `rgba(178,82,43,0.095)` |
| 极细分割线 | `--edge-whisper` | `hairline` | `rgba(255, 240, 224, 0.075)` | `rgba(48, 36, 22, 0.08)` |
| 中等结构边界 | `--edge-subtle` | `hairlineStrong` | `rgba(255, 240, 224, 0.13)` | `rgba(48, 36, 22, 0.13)` |
| **顶部 1px 光学高光边** | `--specular-top` | `specularTopEdge` *(新增)* | `rgba(255, 240, 224, 0.085)` | `rgba(255, 255, 255, 0.96)` |
| 主文字（16.1:1 / 16.4:1） | `--ink-primary` | `inkPrimary` | `#F3EDE4` | `#1C1915` |
| 次级文字（8.2:1 / 7.4:1） | `--ink-secondary` | `inkSecondary` | `#B4AA9D` | `#575046` |
| 辅助文字（≥4.77:1 / ≥5.23:1） | `--ink-muted` | `inkMuted` | `#948A7E` | `#6B6256` |
| 行内代码文字 | `--ink-code` | `synProp` | `#E7D5C0` | `#4C3322` |
| **烧陶铜金主 CTA 底** | `--accent` | `ctaBg` | `#D98254` | `#B2522B` |
| 主 CTA 悬停底 | `--accent-hover` | — | `#E4956B` | `#9E4622` |
| 主 CTA 前景字（6.5:1 / 4.9:1） | `--accent-contrast` | `ctaFg` | `#16110E` | `#FFFCF8` |
| 铜金强调字 / 开关激活色 | `--accent-ink` | `accentTint` | `#DF8E62` | `#B2522B` |
| 铜金柔和底 / 焦点环 | `--accent-soft` / `--accent-focus-ring` | `accentSoft` | `rgba(223,142,98,0.13)` / `rgba(212,132,90,0.48)` | `rgba(178,82,43,0.095)` / `rgba(178,82,43,0.40)` |
| 成功 / 就绪（9.0:1 / 5.3:1） | `--tone-emerald` / `-soft` | `emerald` / `emeraldSoft` | `#59C892` / `rgba(89,200,146,0.12)` | `#1A7548` / `rgba(26,117,72,0.10)` |
| 提醒 / 需登录（9.3:1 / 5.4:1） | `--tone-amber` / `-soft` | `amber` / `amberSoft` | `#E5AD5B` / `rgba(229,173,91,0.13)` | `#9A540E` / `rgba(154,84,14,0.10)` |
| 警告 / 破坏（7.0:1 / 6.0:1） | `--tone-rose` / `-soft` | `rose` / `roseSoft` | `#F07B82` / `rgba(240,123,130,0.13)` | `#B91C3B` / `rgba(185,28,59,0.10)` |
| 移动端暗色左滑删除 | — | Destructive Swipe | `#FFFFFF` on `#BE123C`（6.29:1） | `#FFFFFF` on `#B91C3B` |
| 遮罩 Scrim | `--scrim-base` | `scrim` | `rgba(10, 9, 8, 0.62)` | `rgba(28, 25, 21, 0.30)` |

### 1.1 语法高亮 8 色（全量 ≥ 4.77:1）
| Token | Desktop CSS | Mobile `StudioPalette` | Dark (on `#171512`) | Light (on `#F5F1EA`) |
| :--- | :--- | :--- | :--- | :--- |
| Keyword | `--syn-keyword` | `synKeyword` | `#E7A480` | `#9F3E24` |
| Function | `--syn-fn` | `synFn` | `#D8C29A` | `#7A4B1C` |
| String | `--syn-string` | `synString` | `#96D1A4` | `#216A43` |
| Number | `--syn-number` | `synNumber` | `#F0BC72` | `#9A4A08` |
| Type | `--syn-type` | `synType` | `#82C8D5` | `#0F6B7A` |
| Comment | `--syn-comment` | `synComment` | `#8B8175` | `#6E6559` |
| Property | `--syn-prop` | `synProp` | `#E7D5C0` | `#3A332B` |
| Operator | `--syn-op` | `synOp` | `#A79D90` | `#635B50` |

### 1.2 光学深度、圆角嵌套与排印节奏
- **顶部微高光与弥散投影**：浮起组件（Desktop Composer、Popover、Mobile 浮岛与卡片）统一加 `inset 0 1px 0 var(--specular-top)`（RN 用顶部 `1px` 高光细边或外层包裹模拟）+ 双层弥散投影：
  - Dark Composer：`inset 0 1px 0 rgba(255,240,224,0.085), 0 14px 36px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.30)`
  - Light Composer：`inset 0 1px 0 #FFFFFF, 0 10px 30px rgba(64,46,26,0.09), 0 1px 3px rgba(64,46,26,0.05)`
- **严格圆角嵌套公式（`outer = inner + pad`）**：Desktop Composer 外圆角 `24px`（内距 `10px` → 内嵌胶囊 `14px` / 圆形主发信钮 `999px`）；Popover `18px`（内距 `8px` → 行项 `10px`）；Mobile 分组卡片 `16px`、输入胶囊 `999px`、用户消息气泡非对称编辑圆角 `20px 20px 6px 20px`（Desktop `22px 22px 6px 22px`）。
- **排印体系**：
  - 正文无衬线栈：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`
  - 编辑室标题衬线栈（用于冷启动主标题、会话标题与极克制首屏锚点）：`"New York", "Iowan Old Style", "Songti SC", "STSong", Georgia, serif`
  - 等宽代码栈：`"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`
  - 桌面正文 `15px / 1.80`（黄金阅读列 `664px–700px`）；移动端正文 `15px / 1.68`；行内代码 `0.86em`、柔和 `--surface-inline-code` 底 + `5px` 圆角（**绝不用刺眼亮灰方块切碎中文**）。

---

## 2. 六大品牌定制矢量徽标规范（彻底清零 `>_` 占位图标）

所有品牌徽标使用 `currentColor` 着色，桌面端（React SVG）与移动端（`react-native-svg`）1:1 共用以下精确几何路径，严禁混用 Emoji 或 `>_` 终端框占位。全端统一命名：**`Fugue` / `DSH` / `Claude Code` / `Codex` / `Gemini` / `OpenCode`**（严禁出现 `Gemini CLI` 或任何 `CLI` 缩写）。

1. **Fugue**（`viewBox="0 0 240 240"`，`fill="currentColor"`）：
   - Path 1: `M 60 78 A 40 40 0 0 1 100 38 L 170 38 A 12 12 0 0 1 182 50 L 182 68 A 12 12 0 0 1 170 80 L 114.72 80 A 6.72 6.72 0 0 0 108 86.72 L 108 91.51 A 6 6 0 0 1 106.24 95.76 L 70.24 131.76 A 6 6 0 0 1 60 127.51 Z`
   - Path 2: `M 116.24 105.76 A 6 6 0 0 1 120.49 104 L 156 104 A 12 12 0 0 1 168 116 L 168 132 A 12 12 0 0 1 156 144 L 118 144 A 10 10 0 0 0 108 154 L 108 190 A 12 12 0 0 1 96 202 L 72 202 A 12 12 0 0 1 60 190 L 60 164.49 A 6 6 0 0 1 61.76 160.24 Z`
2. **DSH**（`viewBox="0 0 24 24"`，六角晶核）：
   - `<path d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" fill="none"/>`
   - `<path d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z" fill="currentColor" opacity="0.22"/>`
   - `<path d="M12 7.2L16.2 12L12 16.8L7.8 12L12 7.2Z" fill="currentColor"/>`
3. **Claude Code**（`viewBox="0 0 24 24"`，八芒放射星芒）：
   - 8 条圆头射线（`stroke="currentColor" stroke-width="1.8" stroke-linecap="round"`）：`(12,3→12,8.2)`、`(12,15.8→12,21)`、`(3,12→8.2,12)`、`(15.8,12→21,12)`、`(5.6,5.6→9.3,9.3)`、`(14.7,14.7→18.4,18.4)`、`(18.4,5.6→14.7,9.3)`、`(9.3,14.7→5.6,18.4)` + `<circle cx="12" cy="12" r="2" fill="currentColor"/>`
4. **Codex**（`viewBox="0 0 24 24"`，旋涡环抱六边形）：
   - `<path d="M12 3.2C15.2 3.2 17.8 5.2 18.6 8.1C20.4 9.5 21 12.1 19.8 14.3C19.5 17.4 16.9 19.9 13.7 20.1C11.9 21.3 9.3 21.1 7.6 19.5C4.7 18.9 2.9 16.1 3.4 13.1C2.6 10.9 3.6 8.4 5.7 7.3C6.8 4.8 9.3 3.2 12 3.2Z" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" fill="none"/>`
   - `<path d="M12 7.5L15.9 9.75V14.25L12 16.5L8.1 14.25V9.75L12 7.5Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" fill="none"/>`
5. **Gemini**（`viewBox="0 0 24 24"`，经典四芒双弧切角星辉）：
   - `<path d="M12 2.5C13.1 8.1 15.9 10.9 21.5 12C15.9 13.1 13.1 15.9 12 21.5C10.9 15.9 8.1 13.1 2.5 12C8.1 10.9 10.9 8.1 12 2.5Z" fill="currentColor"/>`
6. **OpenCode**（`viewBox="0 0 24 24"`，双尖括弧环抱光核）：
   - `<path d="M8.5 6.5L3.8 12L8.5 17.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
   - `<path d="M15.5 6.5L20.2 12L15.5 17.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
   - `<circle cx="12" cy="12" r="2.3" fill="currentColor"/>`
7. **直连 API 通用徽标**（`viewBox="0 0 24 24"`）：
   - `<circle cx="12" cy="12" r="7.5" stroke="currentColor" stroke-width="1.55" fill="none"/>` + `<path d="M8.5 12C8.5 10.1 10.1 8.5 12 8.5C13.9 8.5 15.5 10.1 15.5 12C15.5 13.9 13.9 15.5 12 15.5" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" fill="none"/>` + `<circle cx="12" cy="12" r="1.4" fill="currentColor"/>`

---

## 3. Desktop 必改清单（`@pc-lead` 逐屏验收标准）

1. **左侧栏减负去硬线**：宽度 `236px–244px`，取消硬分割黑线，靠 `--surface-rail` 与 `--surface-canvas` 自然温差区分；彻底去掉双层厚灰块堆叠，选中会话使用柔和 `--accent-soft` 轻暖底，活跃会话旁配 `6px` 呼吸点。
2. **极简顶栏与黄金阅读列**：顶栏取消满宽重横线，会话标题采用编辑室衬线体（`16px`），项目分支以柔和胶囊轻点；正文阅读列收束于 `664px–700px`；行内代码改用 `--surface-inline-code` + `--ink-code`（严禁亮灰大方块切碎中文段落）；代码块单层 `--surface-code` + 顶部 `1px` 细线。
3. **丝绒悬浮输入岛（Composer）**：圆角 `24px–26px`、单层 `--surface-elevated` + 顶部 `1px` 高光边 + 柔和弥散阴影 + 聚焦铜金细环（`--accent-focus-ring`）；右侧主发送按钮采用**圆形烧陶铜金印章钮**（`--accent` / `--accent-contrast`）；底栏左至右严控 `≤ 4` 枚轻控件。
4. **2026 级冷启动空态**：彻底移除“居中大字 + 三颗灰药丸”；展示精致 `FugueMark` 徽章 + 衬线标题「今天想推进什么？」+ **5 列本机智能体发现矩阵**（使用第 2 节 5 枚定制品牌 SVG 徽标：DSH / Claude Code / Codex / Gemini / OpenCode，保留 Option A 授权主钮 `一键扫描本机智能体` 与次钮 `添加 API 密钥或登录账号`）。
5. **引擎级联切换器（保留 `37d3359` 交互并升维视觉）**：严格保留“左栏点选就绪引擎不关闭弹窗、右栏点选真实模型、选定具体模型才显思考深度”的既定逻辑；全面换装 Warm Atelier 材质（`18px` 圆角、顶部高光边、6 大品牌 SVG 徽标、无嵌套盒），弹窗开启时自动淡化底栏上方摘要柔条（`opacity: 0.2`）避免焦点竞争。
6. **模型与引擎设置页（1:1 复刻获批图 `option-b-settings-light.png` 及深色对应态）**：严格保持 5 Tab；左栏引擎清单配定制品牌 SVG + 极轻 `6px` 状态点 + 柔和文字（`已就绪` / `需登录`，淘汰刺眼饱和色药丸）；右栏洁净无框详情（可用模型采用柔和可选芯片，`启动时自动刷新本机智能体` 与 `跨引擎共享对话记忆` 统一使用**烧陶铜金轨道 + 纯白/炭黑圆钮**开关，彻底消除 2022 原生 `<select>` 表单味）。

---

## 4. Mobile 必改清单（`@mobile-lead` 逐屏验收标准）

1. **跨端视觉完全同源**：默认 `graphite` 色板直接对齐 Warm Atelier（Dark `#131210` / `#1D1A17` / `#D98254`，Light `#FAF7F2` / `#FFFFFF` / `#B2522B`），顶部引擎切换器去厚边框，改用清爽轻盈的编辑室风格居中标题 + 品牌 SVG + 下拉微箭；底部悬浮圆胶囊输入岛配圆形烧陶铜金发送钮。
2. **根治 4 大实机粗糙点（零妥协）**：
   - **① 根治 `↓` 回底按钮压盖正文**：回底按钮放置于滚动列表底部独立安全定位层，并在消息列表 `contentContainerStyle.paddingBottom` 预留独立高度缓冲（`+ 52dp`），任何滚动位置下绝不压盖用户气泡或 AI 正文。
   - **② 跨引擎接续提示轻量化**：彻底废除全宽厚条贴死输入框导致的三层堆叠；改为居中悬浮的极克制 `28px` 高圆角胶囊（`已整理前 N 轮要点接续`），距输入框保持 `8px–10px` 清晰留白，切回联机/收敛时自动消失。
   - **③ 底部引擎切换 Sheet 全面升级**：使用 6 大定制 SVG 徽标 + 单层连续扁平分组（无双套思考强度、无白卡吊灰盒）；淘汰厚重纯白分段砖块，改为轻柔温差胶囊切换与柔和模型/思考深度圆芯片。
   - **④ 模型与引擎设置页复刻获批图手机态**：`settingsBg`（`#F4EFE7` / `#131210`）配无边框 `settingsCardBg`（`#FFFFFF` / `#1D1A17`，`borderRadius: 16`）、6 大定制品牌 SVG、极简 `● 已就绪` / `去登录` 柔字、统一**烧陶铜金开关**（彻底消除一切撞色 Switch），`AndroidSafeModal` 继续严守暗色雪白状态栏。

---

## 5. 微动效契约与 Stage 3 视觉否决门禁

- **统一微动效曲线**：弹簧入场 `cubic-bezier(0.22, 1, 0.36, 1)`，退出略快于入场；全端尊重 `prefers-reduced-motion`：
  - 按钮/悬停/开关拨动：`150ms`；Popover / Bottom Sheet 展收：`220ms–260ms`；思考/工具折叠：`200ms`；运行态呼吸点：`1.8s ease-in-out` 柔和铜金/柔绿脉动（严禁刺眼闪烁）。
- **Stage 3 双主题视觉终审必交截图清单（由 `@ux-chief` 像素级一票否决）**：
  - **Desktop（Light + Dark，共 8 张）**：① 对话主舞台（DSH → Codex 跨引擎交接 + 折叠态 + 丝绒输入岛）；② 级联引擎切换器展开态（定制 SVG + 左选不关 + 右选模型）；③ 2026 空态冷启动（5 品牌发现矩阵，零三颗灰药丸）；④ 模型与引擎设置页（零 2022 表单味 + 烧陶铜金开关）。
  - **Mobile（360dp–390dp 真机 Light + Dark，共 8 张）**：① 对话主舞台（轻量化居中接续胶囊 + 独立安全区零压正文）；② 底部引擎切换 Sheet 展开态（定制 SVG + 零厚白砖 + 零叠框）；③ 2026 空态冷启动；④ 模型与引擎设置页（洁净暖白/焙炭分组 + 烧陶铜金开关 + 暗色雪白状态栏）。
  - **硬性否决项**：任一端残留 `>_` 占位图标或 `Gemini CLI` / `CLI` 术语；桌面冷灰与移动暖米色温割裂；出现框框叠框框、正文对比度 `< 4.5:1`、回底钮压字、三层底部堆叠或 Switch 撞色，均直接 `[REJECT]`。
