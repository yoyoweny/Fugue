[English](./ipad-desktop-workbench.md) | **简体中文**

# Fugue Go iPad 与 Apple Silicon Mac 桌面级工作台交互与视觉规范（v0.8.5）

> **权威等级与继承关系**：本规范作为 `v0.8.5`（iOS Build 13 / App Store 1.1）大屏升级的冻结交互与视觉契约，由 `@ux-chief` 锁定并持有 Stage 3 像素级一票否决权。色彩、材质、6 大定制品牌 SVG 徽标、无 `CLI` 术语红线与扁平无套娃原则完全继承 [warm-atelier-2026.zh-CN.md](./warm-atelier-2026.zh-CN.md)；手机端（`< 768pt`）基线完全继承 [mobile-v1-spec.zh-CN.md](./mobile-v1-spec.zh-CN.md) 且严守**零回归**。

---

## 1. 三级响应式断点与栏宽几何

在 [mobile/src/theme/tokens.ts](../../mobile/src/theme/tokens.ts) 中新增 `desktopWorkbenchBreakpoint: 1024`（保留 `splitBreakpoint: 768`），并统一导出 `resolveAdaptiveLayout(width, height)` 供 [mobile/App.tsx](../../mobile/App.tsx) 驱动布局：

| 档位 | 窗口宽度 | 典型设备 / 形态 | 栏数结构 | 左栏（`LeftDrawer`） | 中央对话舞台 | 右工作台（`RightWorkbenchPanel`） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1 · 手机** | `< 768pt` | iPhone / Android 手机 / iPad Slide Over | **1 栏** | 左侧手势抽屉覆盖层（零改动） | 全宽单舞台 + 50pt 手机单行胶囊 | 沿用现有底部弹窗（`DiffViewerSheet` / `MobileArtifactModal` / `ToolDetailSheet`） |
| **Tier 2 · 平板双栏** | `768–1023pt` | iPad 11" 竖屏（`834pt`）/ iPad 分屏 Split View | **2 栏 + 右侧滑出层** | 可折叠停靠栏：**`256pt`**（收起为 `0pt`） | `flex: 1`，内容阅读列居中 `maxWidth: 688pt`，水平内距 `24pt` | **右侧滑出覆盖层**（宽 `clamp(340, width * 0.52, 420)pt` + 柔遮罩 `scrim`），点击遮罩或关闭钮收起，**严禁挤压中央舞台** |
| **Tier 3 · 桌面三栏** | `≥ 1024pt` | iPad 11"/13" 横屏（`1194pt` / `1376pt`）、13" 竖屏（`1032pt`）、Apple Silicon Mac 运行 iPad 版 | **3 栏可自由折叠** | 可折叠停靠栏：`1024–1179pt` 为 **`244pt`**；`≥ 1180pt` 为 **`260pt`** | `flex: 1`（硬底线 `minWidth ≥ 440pt`），内容阅读列与宽幅输入岛统一居中 **`maxWidth: 688pt`**（严格落在 `664–700pt` 黄金阅读列） | **右侧内嵌停靠第三栏**：`1024–1179pt` 为 **`340pt`**；`1180–1319pt` 为 **`380pt`**；`≥ 1320pt` 为 **`420pt`**（如 13" 横屏 `1376 = 260 + 696 + 420`） |

### 1.1 表面分层、发丝线与开合状态机
- **表面温差（零框框叠框框）**：左栏 `palette.rail`（`#191714` / `#F3EEE6`）→ 中央舞台 `palette.canvas`（`#131210` / `#FAF7F2`）→ 右工作台 `palette.settingsBg`（`#161412` / `#F4EFE7`，与桌面 `--surface-workbench` 1:1 一致）。三栏之间仅以 `StyleSheet.hairlineWidth` 的 `palette.hairline` 分隔，严禁粗黑分割线或内嵌外框。
- **宽度保护规则（`1024–1079pt` 窄三栏，如 13" 竖屏 `1032pt`）**：当 `1024 ≤ width < 1080` 且左右两栏同时打开时，左栏自动收紧至 `236pt`、右工作台 `340pt`，确保中央阅读列恒定 `≥ 456pt` 无拥挤断行。
- **冷启动空态 vs. 有内容默认开合策略**：
  - **左栏**：`width ≥ 768pt` 默认展开；支持用户主动折叠/展开并在当前会话保持。
  - **右工作台**：维护 `workbenchPref: 'auto' | 'open' | 'closed'`（初始 `'auto'`）：
    - **冷启动空态 / 无变更无画布无执行记录**：默认**收起**，呈现安静舒展的 Warm Atelier 两栏主舞台。
    - **点击上下文直达（`width ≥ 768pt`）**：用户在聊天流中点击内联 Diff 卡片、画布 Artifact 卡片、执行计划或工具调用胶囊时，**不再弹出手机底部 Sheet**，而是直接展开 `RightWorkbenchPanel` 并定位到对应 Tab 与具体条目。
    - **尊重用户手动关闭**：若用户手动关闭右工作台（进入 `'closed'`），流式新数据到达时**绝不强行弹开**，仅在顶栏右工作台开关钮上显示安静的计数/呼吸点提示；切换至空会话且处于 `'auto'` 时自动收起。
- **开合动效**：遵循 `STUDIO_METRICS.drawerSpring`（或 `220ms cubic-bezier(0.22, 1, 0.36, 1)`），开启系统「减弱动态效果（Reduce Motion）」时自动降级为 `160ms` 淡入淡出/即时切换。

---

## 2. 去重后的 iPad 顶栏（`TopBar`，`width ≥ 768pt`）

彻底消除当前 `ipad-01-dark.png` / `ipad-02-light.png` 中 `TopBar` 右上角与 `LeftDrawer` 搜索栏右侧并存两枚 `NewChatIcon` 的冗余缺陷。顶栏高度保持 `52pt`（叠加 `insets.top`），底色 `palette.canvas`，仅在 `chatScrolled === true` 时显现底边 `palette.hairline`。

| 槽位 | Phone（`< 768pt`，零改动） | iPad / Mac（`≥ 768pt`，左栏展开态） | iPad / Mac（`≥ 768pt`，左栏收起态） |
| :--- | :--- | :--- | :--- |
| **左槽** | 抽屉菜单钮（含后台审批琥珀点） | **左栏折叠钮**（`PanelLeftIcon`，`36×36pt`，`hitSlop={6}`） | **左栏展开钮**（若后台有待审批则右上挂 `7pt` `palette.amber` 提示点）+ 紧邻 **`NewChatIcon`**（`gap: 4pt`，收起左栏后仍一键新建） |
| **中槽** | 居中 `引擎 · 模型` + 宿主状态触发器 | 克制居中会话标题（空态显示 `Fugue`；有会话显示当前标题，单行省略）+ 副行轻状态（如 `● MacBook Pro` 或 `随身直连`；点击仍可唤出 `ModelEngineSheet` / 未配置引导） | 同左栏展开态 |
| **右槽** | `NewChatIcon` | **严禁放 `NewChatIcon`！** 改为唯一 **右工作台开关钮**（`PanelRightIcon`，高 `36pt`，`hitSlop={6}`）：展开态用 `palette.accentSoft` 底 + `palette.accentTint` 图标；收起态透明底 + `palette.inkSecondary`；有内容时在图标右侧紧凑显示单行实时计数（优先显示 `activeDiffs` / `artifacts` 合计或运行中 `6pt` `palette.emerald` 呼吸点），空内容不显示数字。 | 同左栏展开态 |

---

## 3. iPad 桌面级宽幅 Composer（`width ≥ 768pt`）

对标桌面端 Warm Atelier 丝绒悬浮输入岛（[ComposerToolbar.tsx](../../apps/desktop/src/components/chat/composer/ComposerToolbar.tsx)），以双行宽幅架构替代手机单行 `50pt` 胶囊（`< 768pt` 保持手机单行胶囊不变），且**只放 100% 已接通的真实可控项，严禁放任何假按钮**。

### 3.1 容器几何与光学材质
- **宽度与定位**：居中于中央舞台底部，`maxWidth: 688pt`，外层水平留白 `24pt`，底部距安全区 `Math.max(16, bottomInset + 8)`（软键盘弹出时紧贴键盘 `8pt`）。
- **单层丝绒岛（零套娃）**：背景 `palette.elevated`，外圆角 **`24pt`**（严格遵守 `outer = inner + pad`：内距 `10pt` → 内嵌工具胶囊 `14pt` / 圆形发信钮 `999pt`），`borderWidth: 1`、`borderColor: isFocused ? accentFocus : palette.hairlineStrong`、**顶边 `borderTopColor: palette.specularTopEdge`** + `composerShadowDark` / `composerShadowLight`。
- **消除重复悬浮芯片**：`width ≥ 768pt` 下隐藏手机版输入框上方独立的 `ComposerContextChip`（因引擎与宿主已原生并入底栏），仅保留必要的居中 `28pt` 跨引擎接续胶囊、`QueuedPromptStrip`、`MobileActionSheet`（工具审批 / 用户选择）与 `LiveActivityStrip`。

### 3.2 双行结构与严格 `≤ 4` 真实工具栏
1. **上行 · 多行输入区**：
   - 有图/文附件时，顶部内嵌 `ComposerAttachmentStrip`（`marginBottom: 6`）。
   - 多行 `TextInput`：`minHeight: 44pt`、`maxHeight: 180pt`、`fontSize: 15.5`、`lineHeight: 23`、`paddingHorizontal: 14`、`paddingTop: 12`、`paddingBottom: 6`。语音录制/转写态直接原位切换为 `ComposerVoiceWaveformRow`。
2. **下行 · 左右控制栏（高 `36pt`，`paddingHorizontal: 10`，`paddingBottom: 10`）**：
   - **左侧工具栏（严控 `≤ 4` 枚真实控件）**：
     1. **`+` 附件与斜杠钮**（`32×32pt` 圆形，`hitSlop={6}`）：打开图片 / 相机 / 文件 / 斜杠指令菜单。
     2. **引擎 · 模型胶囊**（高 `30pt`，圆角 `14pt`，点击打开居中 `ModelEngineSheet`）：渲染第 2 节 6 大定制品牌 SVG（`EngineBrandIcon`：`DSH` / `Claude Code` / `Codex` / `Gemini` / `OpenCode` / 直连 API，绝无 `>_` 或 `CLI`）+ 紧凑模型名 + 微下拉箭。
     3. **思考深度胶囊（严格按能力条件渲染）**：**仅当当前模型 `supportsThinking === true` 时渲染**；显示当前档位（`低` / `中` / `高` / `极深`），点击切换或弹出 4 档轻选条，直接调用 `store.setActiveReasoningEffort(level)`。不支持思考的模型必须隐藏。
     4. **远端宿主状态胶囊（条件渲染）**：仅当已配对电脑或处于远端宿主会话时显示（`6pt` 状态点 + 电脑名，点击直达 `ModelEngineSheet` 的「电脑」分段；未配对时仅保留前 2–3 枚控件，更显留白克制）。
     - **硬性禁令**：移动端 Relay RPC 暂未提供 `executionMode (Plan/Build)` 与 `permissionMode` 写接口，**严禁在 Composer 放置假切换按钮**。
   - **右侧控制栏**：
     - 键盘微提示（仅 `width ≥ 1024pt` 且非语音录制态时显示 `11pt` `palette.inkMuted` 柔字，如 `⌘⏎ 发送`，窄屏自动隐藏）。
     - **语音听写钮**（`32×32pt`，复用 `useComposerVoice`）。
     - **烧陶铜金圆形主印章钮**（`34×34pt`，`borderRadius: 17`，`palette.ctaBg` `#D98254` / `#B2522B` + `palette.ctaFg` `#16110E` / `#FFFCF8`）：有内容发信 `↑`；运行中无内容变为停止 `■`；运行中有内容并行展示「插话/排队 `↑` + 停止 `■`」双圆钮（对齐桌面端 `ComposerToolbar.tsx`）。

---

## 4. 右侧可折叠工作台（`RightWorkbenchPanel`）3 个 Tab 规格

面板整体置于 `palette.settingsBg`（`#161412` / `#F4EFE7`），**顶栏高 `52pt`**（叠加 `insets.top`，与 `TopBar` 底边发丝线精准齐平），左侧单条 `1px` `palette.hairline` 分隔，内部严禁卡片套卡片。

### 4.1 顶栏 Tab 条与关闭钮
- 仅设 **3 个基于真实同步数据的 Tab**（严禁伪造桌面 Terminal / Browser 假 Tab）：
  1. **`变更` / `Changes`**（数据源：`activeDiffs`）：有变更时附等宽 `+N / -M`（`palette.emerald` / `palette.rose`）或文件数轻标。
  2. **`画布` / `Canvas`**（数据源：`artifacts`）：有画布时附数量轻标。
  3. **`动态` / `Activity`**（数据源：`activePlan` + 消息内 `toolSteps` + 条件 `activeSwarm`）：有步骤运行中时亮 `6pt` `palette.emerald` 呼吸点，否则在有记录时显示总步数。
- 选中态：`palette.accentSoft` 浅铜金底 + `palette.accentTint` 文字（`borderRadius: 10`，高 `30pt`）；未选中态透明底 + `palette.inkSecondary`。最右侧放唯一关闭钮（`CloseIcon`，`32×32pt`，`hitSlop={6}`）。

### 4.2 各 Tab 内嵌复用规格与空态文案
- **Tab 1 · `变更`（`Changes`）**：从 [DiffViewerSheet.tsx](../../mobile/src/components/DiffViewerSheet.tsx) 抽取纯内容组件 `DiffViewerContent` 直接内嵌（复用 `DiffFileSelector`、`DiffHunkBlock`、`DiffUndoToastBar` 与 4 秒撤销状态机，保留 Hunk 级 `保留 / 撤回 / 复制` 及长按行批注；Phone 端 `DiffViewerSheet` 继续包裹该内容组件）。
  - 空态：居中极简 Diff 图标 + `暂无代码变更` / `No file changes yet` + 副文 `当前会话产生的文件修改将汇聚在此，支持逐块审阅与回退。` / `File edits from this thread will appear here for block-level review.`
- **Tab 2 · `画布`（`Canvas`）**：从 [MobileArtifactModal.tsx](../../mobile/src/components/MobileArtifactModal.tsx) 抽取纯内容组件 `ArtifactPreviewContent` 直接内嵌（复用 `buildStandaloneCanvasHtml` WebView 实时渲染 HTML / SVG / Mermaid、`预览 / 源码` 切换、复制与分享）。多份 Artifact 时顶部显示单行轻胶囊切换条，下方 WebView `flex: 1` 平铺占满。
  - 空态：居中画布图标 + `暂无画布预览` / `No canvas artifacts yet` + 副文 `生成的 HTML、SVG 与 Mermaid 图表将自动在此实时渲染。` / `Generated HTML, SVG, and Mermaid diagrams render live here.`
- **Tab 3 · `动态`（`Activity`）**：新建 `RightWorkbenchActivityTab.tsx`（`< 260L`），按以下顺序平铺分区，区间仅以 `1px` `palette.hairline` 与 `16pt` 留白分隔：
  1. **执行计划（`activePlan` 存在时显示）**：标题 `执行计划 · 已完成/总数` + 扁平步骤行（绿勾 / 铜金进行环 / 柔灰待办点）。
  2. **多智能体协作（`activeSwarm` 存在时显示，默认彻底隐藏）**：复用 `swarm-sheet/SwarmLists.tsx` 成员状态与停止控制。
  3. **工具调用时间线（聚合当前会话全部 `toolSteps`）**：每行展示本地化动作动词（`translateToolActionVerb`）、目标摘要、状态点与耗时（`ms` / `s`）；点击任一行原地手风琴展开内嵌参数与输出高亮区（直接复用 `tool-detail/ToolCodeBlock.tsx` 的 `ToolDetailCodeSection` + 复制钮），无需再弹二级弹窗。
  - 空态：居中时间线图标 + `暂无执行记录` / `No activity yet` + 副文 `智能体的执行计划、工具调用与输出详情会实时记录在此。` / `Plans, tool calls, and live outputs appear here as agents work.`

### 4.3 模块拆分约束（单文件严守 `< 400L`）
建议 `@mobile-lead` 拆分：`AdaptiveSheetModal.tsx`（~120L）、`RightWorkbenchPanel.tsx`（~200L）、`RightWorkbenchActivityTab.tsx`（~240L）、`WideComposerBar.tsx`（~260L）、`DiffViewerContent.tsx`（抽自 `DiffViewerSheet.tsx`）、`ArtifactPreviewContent.tsx`（抽自 `MobileArtifactModal.tsx`），全量满足结构门禁。

---

## 5. iPad 居中悬浮模态窗与外接键盘 / 指针交互

### 5.1 统一居中悬浮模态壳（`AdaptiveSheetModal`，`width ≥ 768pt`）
Phone（`< 768pt`）保持全宽底部抽屉（顶圆角 `28pt` + 顶部抓手条 + `slide` 动效）；`width ≥ 768pt` 统一切换为 macOS/iPadOS **居中悬浮对话框**：
- **通用形态**：遮罩 `palette.scrim` 点击关闭、`fade` 入场、**隐藏底部抽屉抓手条**、四角统一圆角 **`20pt`**、背景 `palette.rail`（设置页用 `palette.settingsBg`）、`borderWidth: 1`、`borderColor: palette.hairlineStrong`、顶边 **`palette.specularTopEdge`** + 弥散阴影。
- **各窗体精确尺寸**：
  - `ModelEngineSheet`：`width: min(540, W - 64)`、`maxHeight: min(680, H - 80)`；
  - `SettingsNavigator`：iOS 沿用原生居中 `pageSheet`；Android 平板与非 `pageSheet` 容器统一居中 `width: min(720, W - 64)`、`height: min(760, H - 80)`；
  - `ConnectHostSheet`：`width: min(520, W - 64)`、`maxHeight: min(640, H - 80)`；
  - `QuickProviderSheet`（含未配置引导 Sheet / `ComposerPlusSheet`）：`width: min(480, W - 64)`、`maxHeight: min(580, H - 80)`。

### 5.2 外接键盘快捷键与 React Native / iPadOS 可靠实现边界
- **目标快捷键表**：
  - `⌘N`：新建会话；
  - `⌘\`：折叠 / 展开左侧栏；
  - `⌘⇧B`：折叠 / 展开右侧工作台；
  - `⌘,`：打开设置；
  - `Esc`：关闭当前最顶层弹窗 / 覆盖层（不误中断正在运行的任务）；
  - `⌘⏎`（及原生支持时的 `Enter` 发送 / `Shift+Enter` 换行）：提交消息。
- **RN 0.76 / Expo SDK 52 实现边界说明（严防中文输入法误发）**：
  - **全局修饰快捷键（`⌘N` / `⌘\` / `⌘⇧B` / `⌘,` / `⌘⏎` / `Esc`）**：React Native 0.76 JS 层无跨全局 `UIKeyCommand` 监听，需在 `mobile/plugins/` 通过极简 iOS 原生模块向 `UIViewController.keyCommands` 注册并桥接事件至 JS（同时自动支持 iPadOS 长按 `⌘` 快捷键浮层及 Apple Silicon Mac「专为 iPad 设计」菜单键位）。
  - **`Enter` vs. `Shift+Enter` 换行安全边界**：标准 RN `TextInput` 的 `onKeyPress` 在 iOS 硬件键盘下无法可靠区分 `shiftKey` 与中文拼音输入法（IME）候选上屏回车。若 `v0.8.5` 阶段暂未做自定义 `UITextView` 原生子类拦截，**必须默认保留 `Enter` 换行 + `⌘⏎` 稳定发信**（或仅在原生侧确认为非 IME 组合态且无 `Shift` 修饰时触发 `Enter` 发送），**绝对禁止出现拼音选词按回车直接把半截拼音发出去的 P0 缺陷**。

### 5.3 指针（触控板 / 鼠标）Hover 反馈
- 封装轻量 `HoverablePressable`（利用 RN 0.76 iOS `onHoverIn` / `onHoverOut` 触发 `UIHoverGestureRecognizer`），为以下热区提供 `150ms` `palette.pressed` 轻暖悬停反馈（严禁缩放抖动）：左栏会话与电脑行、顶栏图标钮、宽幅 Composer 工具栏胶囊、右工作台 Tab 钮及 Diff / Tool 列表行。所有触控目标保持 `≥ 44×44pt`（`hitSlop` 补足）。

---

## 6. Stage 3 视觉像素一票否决矩阵（`@ux-chief` 验收门禁）

开发完成后，需提交以下 **12 张** 真实模拟器/设备双主题 PNG 截图交由 `@ux-chief` 逐张 `read_file` 严审：

| 序号 | 设备与逻辑分辨率 | 截图文件命名（Dark / Light 成对） | 必查关键帧 |
| :--- | :--- | :--- | :--- |
| 1–2 | iPad Pro 13" 横屏（`2752×2064` / `1376×1032pt`） | `ipad-land-01-empty-dark.png` / `02-light.png` | 冷启动空态：左栏 `260pt` 开、右工作台**默认收起**、顶栏无重复新建钮、居中 `FugueMark` + 宽幅双行丝绒 Composer |
| 3–4 | iPad Pro 13" 横屏（`2752×2064`） | `ipad-land-03-workbench-dark.png` / `04-light.png` | **三栏同屏**：左栏 + 中央黄金阅读列（含宽幅 Composer 与 6 大品牌 SVG）+ 右工作台展开（展示真实 `Changes` Diff 或 `Canvas` / `Activity` 内容） |
| 5–6 | iPad Pro 13" 横屏（`2752×2064`） | `ipad-land-05-dialog-dark.png` / `06-light.png` | 居中悬浮模态窗（`ModelEngineSheet` 或 `SettingsNavigator`）：`20pt` 圆角、顶边 `1px` 高光、无抓手条、半透明遮罩 |
| 7–8 | iPad Pro 13" 竖屏（`2064×2752` / `1032×1376pt`） | `ipad-port-07-stage-dark.png` / `08-light.png` | 竖屏左栏折叠/展开态 + 宽幅 Composer + 顶栏去重正确性（左栏收起后左槽才显新建钮） |
| 9–10 | iPad 11" 竖屏或分屏（`768–1023pt`，如 `1668×2388`） | `ipad-tier2-09-overlay-dark.png` / `10-light.png` | Tier 2 下右工作台以**右侧滑出覆盖层**展开，中央阅读列不被挤压变形 |
| 11–12 | iPhone 17 Pro（`1206×2622` / `402×874pt`） | `iphone-reg-11-chat-dark.png` / `12-light.png` | **手机零回归**：单栏舞台、3 槽手机顶栏（汉堡 + 右新建）、50pt 单行胶囊输入框、无宽幅双行泄露 |

### 硬性一票否决（命中任意一条直接 `[REJECT]`）
1. `LeftDrawer` 与 `TopBar` 同时出现两枚 `NewChatIcon`。
2. 宽幅 Composer 出现任何未接通真实 RPC 的假按钮（如假 `Plan/Build`、假权限开关，或对 `supportsThinking === false` 模型展示思考深度）。
3. `width ≥ 768pt` 下 `ModelEngineSheet` / `SettingsNavigator` / `ConnectHostSheet` / `QuickProviderSheet` 仍呈全宽贴底抽屉或残留顶部抓手条。
4. 右工作台出现框框叠框框、底色偏离 `palette.settingsBg`（`#161412` / `#F4EFE7`），或冷启动空态错误默认展开右工作台。
5. 残留 `CLI` 术语、`>_` 占位图标、暗/浅文字对比度 `< 4.5:1`，或三栏同开导致中央阅读列 `< 440pt`。
6. iPhone 手机端出现任何布局回归，或中文拼音输入法回车误触发消息发送。
