[English](./DESIGN.md) | **简体中文**

# Fugue（赋格）桌面端设计系统（v1.0 · Clean Flat Neutral 规范）

Fugue 桌面端（`apps/desktop`，`v0.8.0`）采用克制、高工艺的 **Clean Flat Neutral（扁平温润中性）** 设计体系，严格对齐 [desktop-v1-spec.zh-CN.md](./design/desktop-v1-spec.zh-CN.md)。界面以三阶中性面差、舒展留白与极简 `1px` 细线区隔层级，严禁卡片套卡片（带边框容器嵌套深度严格 `≤ 1`）。

---

## 1. 核心设计原则

1. **零框叠框与自然语言文案**：全端统一 `@phosphor-icons/react` 线性图标（严禁 Emoji 充当结构图标）；主流程彻底清零底层工程黑话（如 `Daemon`、`Harness`、`Sweet Spot`、`Worktree`、`Bridge` 等），统一自然语言表达。
2. **主舞台严格三态（零阻塞欢迎墙）**：
   - **未配置模型（Cold Empty）**：居中 `40px` `FugueMark` + 「连接模型即可开始」+ 至多 2 枚行动按钮（`配置模型或本地引擎`、`登录账号同步配置`），无全屏遮罩向导与多列功能介绍卡片。
   - **已就绪草稿（Ready Draft）**：居中 `32px` `FugueMark` + 「有什么可以帮你？」+ 至多 3 枚无框建议胶囊 + 自动聚焦的单层底部输入框；绑定项目时顶栏仅展示单行轻芯片 `项目名 · 当前分支`。
   - **活跃对话（Active Thread）**：`740px` 居中阅读栏配合真变高虚拟滚动（`200+` 轮锁定 `60fps`）、浅/深色完全一致的纯色无框用户气泡（`border: 0; box-shadow: none`）、全宽文档流 AI 回复、思考完成自动折叠（`ThinkingBlock`）、连续 `≥ 2` 次工具调用默认聚合折叠（失败自动展开），以及仅长对话 `≥ 8` 轮悬停显现的 `TurnMinimap`。
3. **永不锁死的输入框与 `Plan → Build` 流程**：
   - 单层浮起输入框（最大宽 `740px`，圆角 `18px`，底栏严格 `≤ 5` 项控件：`+ 附件`、`Plan / Build` 模式胶囊、模型/本地 CLI 选择器、按需思考深度、语音与发送/停止），默认撤下独立蜂群开关。
   - 显式 `PlanActionBar` 停靠于输入框上方，呈现编号步骤与「确认方案并开始执行（切至 Build）」/「补充修改意见」。
   - 三键审批卡（`允许一次` / `本次会话放行该目录` / `拒绝`）停靠于输入框正上方 `8px`；流式生成与待审批期间**输入框永不锁死**，随时可插话纠偏。
4. **常驻 4 主标签右侧工作台（`360px`–`60%` 自由拖拽）**：
   - 常驻标签严格为 **`变更 · 文件 · 终端 · 浏览器`**（`画布预览 Artifact`、`蜂群`、`运行详情` 仅在产出对应内容或开启「设置 → 高级与实验室」后动态浮现）。
   - **变更**：直接复用 `@fugue/client-core`（`parseUnifiedDiff` + `DiffHunkStateMachine`），支持单块 `保留 / 回滚`（底角 `4s` 可撤销轻提示）、代码软换行与悬停 `+` 行内批注直传 Agent。
   - **终端**：持久化多标签 `@lydell/node-pty` + 按需异步加载 `@xterm/xterm`，支持一键清屏及报错 `path:line` `Cmd/Ctrl+Click` 直跳文件高亮行。
   - **浏览器**：弹窗遮挡或拖拽分割线时以 `object-contain object-top` 冻结帧占位彻底消灭黑屏与裁切；「框选批注」支持拖拽矩形并裁剪高清 PNG + 来源 URL + 批注直插底部输入框。
5. **严格 5 项设置与静默后台更新**：
   - `192px` 左导览严格 5 项：**`通用与外观 · 模型与引擎 · 权限与安全 · 技能与知识库 · 高级与实验室`**（零“即将支持”占位 Tab，统一管理 API 供应商与 5 款本地 ACP CLI 引擎健康态）。
   - 后台更新绝不弹中断模态框或抢切设置页；下载就绪仅在扁平 2 项侧栏底栏（账号与云同步、设置）上方呈现单行轻提示 `新版本 vX.Y.Z 已就绪 · 重启更新`。
6. **双端原生窗口框架**：Electron 45 统一 `40px` 顶栏拖动区——macOS 预留 `76px` 交通灯安全区；Windows 11 无边框自绘原生热区（`46×32`）最小化/最大化/关闭按钮并支持 Snap 布局。动效统一 `180–220ms cubic-bezier(0.2, 0.8, 0.2, 1)`，全局遵循 `prefers-reduced-motion`。

---

## 2. 温润中性色与文字对比度 Token 体系

定义于 [apps/desktop/src/styles/workbench.css](../apps/desktop/src/styles/workbench.css)（Tailwind CSS v4，默认跟随系统并支持 `data-theme="light" | "dark"` 显式覆盖）：

| 语义 Token | 浅色模式 | 深色模式 | 用途 |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#FFFFFF` | `#121212` | 主对话舞台画布 |
| `--surface-rail` | `#F5F5F4` | `#181818` | `248px` 左侧导航与 `192px` 设置左栏 |
| `--surface-workbench` | `#FAFAFA` | `#171717` | 右侧工作台抽屉（`变更 / 文件 / 终端 / 浏览器`） |
| `--surface-elevated` | `#FFFFFF` | `#1E1E1E` | 单层浮起输入框、弹窗与审批停靠卡 |
| `--surface-user` | `#F0F0EE` | `#1F1F1F` | 纯色无边框用户消息气泡（`border: 0`） |
| `--surface-code` | `#F7F7F7` | `#141414` | 软换行代码块与块级 Diff 审查区 |
| `--ink-primary` | `#141414` | `#EDEDED` | 主标题与正文（对比度 `> 14:1`） |
| `--ink-secondary` | `#525252` | `#A3A3A3` | 辅助说明文本（对比度 `> 6.5:1`） |
| `--ink-muted` | `#6B6B6B` | `#8A8A8A` | 代码行号、元数据与标签（满足 WCAG AA `≥ 4.5:1`） |
| `--accent` | `#141414` | `#F2F2F2` | 哑光高对比中性主按钮 |
| `--accent-ink` | `#3B49C8` | `#8EA2FF` | 焦点环、选中态指示与文本链接 |

语义色（`--tone-emerald`、`--tone-amber`、`--tone-rose`）仅用于真实运行态（新增/已同步、待审批/警告、删除/报错），不作装饰用途。
