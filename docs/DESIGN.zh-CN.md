[English](./DESIGN.md) | **简体中文**

# Fugue（赋格）桌面端设计系统（v0.2.6 · Studio Standard）

Fugue（赋格）是一款透明、零黑盒的多项目多 Agent 桌面工作台。`v0.2.0` 视觉与交互体系全面采用 **Studio Standard（Operate 模式）**——对标 Antigravity、Codex、Grok Build、Claude Desktop 与 Linear 的当代无框 macOS 桌面端水准，实现零学习成本、诚实状态反馈与克制明净的色调层级。

## 1. 核心设计原则

1. **信任优先、冷启动零探测**：首次启动绝不在后台静默扫描本机 CLI 或软件。本地桥接（`Codex CLI`、`OpenCode`）默认保持关闭，仅当用户在「设置 → 模型提供商」主动点击启用并检测后才会探测与挂载。
2. **主画布严格三态（诚实状态机）**：
   - **未接入模型态（`!hasAnyActiveModel && !activeAgent`）**：居中无框极简引导，提供唯一主操作「配置模型提供商」并直达模型提供商页，**绝不显示聊天输入框**。
   - **有模型未选中态（`hasAnyActiveModel && !activeAgent && !newChatDraft`）**：安静开放留白，提供轻量内联入口（`新建对话`、`添加本地项目`），**绝不悬浮无主输入框**。
   - **新建对话草稿态（`Boolean(newChatDraft)`）**：在悬浮输入框正上方提供无边框单行上下文条（`归属项目：无项目 ▾`，仅当所选项目目录通过按需 `project.inspectGit` 确认为真实 Git 仓库时自动展开本地 `分支 ▾` 与 `分支隔离` 开关；普通目录自动隐藏假分支项）。发出第一条消息前绝不在侧栏残留空白会话。
   - **活跃 Agent 态（`Boolean(activeAgent)`）**：呈现无缝 `40px` 顶栏（锁定展示归属项目与分支徽章）、阅读宽度对话流、无边框悬浮底部输入框（顶沿内嵌 2px 甜品区上下文色带），以及按需呼出的 `⌘I` 透视抽屉。
3. **全供应商通用思考能力发现与现代协议适配（消除「自动」歧义）**：彻底移除含糊的「自动」选项与无效控件。面向全部现有及未来模型供应商（Anthropic `capabilities.effort`、DeepSeek `effort`、OpenRouter `reasoning` 与 `supported_parameters`、Google Gemini `thinking`、xAI/Ollama `capabilities` 及各类 OpenAI 兼容中转），统一优先直读 `/models` 实时返回的思考档位与上下文上限（重新拉取时自动回填已保存配置），无远端字段时按模型家族兜底并支持在模型参数弹窗手动校准；发送层同步适配 Claude 4.7+/5.x `output_config.effort`、Gemini 3+/4+ `thinkingConfig.thinkingLevel`、OpenAI/DeepSeek/Grok/GLM/Kimi `reasoning_effort` 与 Codex CLI。
4. **静默即健康（消除假绿灯）**：彻底移除面向工程师的底层进程「引擎已就绪」绿点。服务与模型均就绪时侧栏底部保持静默（仅保留左下角 `⚙ 设置`）；仅在未接入模型（可点击直达设置）或本地服务连接异常时呈现轻提示。
5. **无边框色调层级**：彻底废除卡片套卡片与 1px 边框围栏，纯靠明暗面差（`--surface-canvas` / `--surface-rail` / `--surface-elevated` / `--surface-field`）、呼吸留白与字阶立起结构。
6. **macOS 原生 Overlay 融合窗口**：侧栏全高无缝延伸至 macOS 红黄绿窗口按钮下方（`titleBarStyle: "Overlay"`、`hiddenTitle: true`、`core:window:allow-start-dragging`），统一 `40px` 顶栏高度与红黄绿三点垂直居中对齐，并固定左上角工具组位置（侧栏展开/收起零位移，收起态自动配对新建对话入口）。

## 2. 三层 Design Token 体系

定义于 [apps/desktop/src/styles/workbench.css](../apps/desktop/src/styles/workbench.css)，基于 Tailwind CSS v4（`@tailwindcss/vite`）与原生 `light-dark()`（默认跟随系统外观，支持显式 `data-theme` 切换）：

| 语义 Token | 浅色模式 | 深色模式 | 用途 |
|---|---|---|---|
| `--surface-canvas` | `#FAFAFB` | `#0E0F12` | 主画布底面 |
| `--surface-rail` | `#F1F2F5` | `#141519` | 全高侧栏、透视抽屉、设置左栏 |
| `--surface-elevated` | `#FFFFFF` | `#191B22` | 悬浮输入框、基础弹窗主体、审批面板 |
| `--surface-modal-nested` | `#FFFFFF` | `#20232D` | 嵌套二级弹窗（`ModelConfigModal`、`CitationDialog`）与浮层菜单 |
| `--surface-field` | `#EBEDF2` | `#20232C` | 基础面板内的输入框、选择器、轻量标签 |
| `--surface-field-nested` | `#F2F3F7` | `#171921` | 嵌套弹窗内的内凹输入框、分段控件槽与下拉触发器 |
| `--surface-code` | `#F3F4F7` | `#12141A` | 代码块与统一 Diff 审阅区 |
| `--ink-primary` | `#111318` | `#F2F3F6` | 主正文与标题（对比度 >15:1） |
| `--ink-secondary` | `#4A5160` | `#9EA4B2` | 辅助说明文本（对比度 >6.5:1） |
| `--ink-muted` | `#646B7B` | `#7D8496` | 元数据与标签（满足 WCAG AA ≥4.6:1） |
| `--accent` | `#4F5BD5` | `#7281FF` | 主按钮、聚焦环与上下文水位强调色 |

语义色（`--tone-emerald`、`--tone-amber`、`--tone-rose`）严格限定于真实运行态（执行中、待审批、压缩阈值、错误告警），绝不作装饰用途。

## 3. 组件原语与图标规范

- **统一图标库**：全面采用 `@phosphor-icons/react`（笔画粗细统一，装饰性图标标注 `aria-hidden="true"`）；手写矢量仅保留三声部对位品牌徽标 `FugueMark`。
- **无障碍原语与定制控件**：使用 `@radix-ui/react-dialog`（`DialogShell`，区分 `base` 与 `nested` 双层遮罩/阴影/亮阶，彻底避免二级弹窗与底栏融合）、`@radix-ui/react-switch`（`Switch`）、`@radix-ui/react-tabs`（Agent 透视抽屉），并全面采用定制 `SegmentedControl` 分段控件、`SelectMenu` 浮层菜单（替代生硬的原生 `<select>`）、定制 `.fg-range` 滑块，以及模型参数弹窗中默认折叠的「高级参数」（上下文窗口与单次最大输出上限）。
- **排版与交互默认**：无衬线系统字体栈 + `tabular-nums` 等宽数字；默认跟随系统主题与语言（`zh-CN` / `en`）、`Enter` 发送（内置中文输入法选词保护，`Shift+Enter` 换行）；全局快捷键 `⌘B` 侧栏、`⌘N` 新对话、`⌘I` 透视、`⌘,` 设置。
- **全链路即时状态反馈、按供应商严格隔离的密钥槽与报错直达路由**：发出消息瞬间即呈现脉动状态行（`正在连接模型…` / `正在深度思考…` / `正在执行工具…` + 耗时计时）、流式思考过程自动展开、运行态底部按钮切换为「停止生成」中断键；任何前置校验或远端接口报错均在对话流中以行内错误卡明确展示，并提供「前往配置密钥」与「重试」一键操作。`OpenAI`、`DeepSeek`、`Anthropic Claude`、`Google Gemini` 与自定义 OpenAI 兼容端点均拥有严格隔离的凭据槽位、Base URL 与拉取模型列表，彻底杜绝跨供应商串键与模型污染；点击行内报错卡的「前往配置密钥」会直达当前报错模型对应的供应商配置页（直接进入模型提供商页时亦优先定位至已启用模型所属预设）；输入新密钥并成功拉取远端模型列表时自动保存至该供应商的独立隔离槽位。
