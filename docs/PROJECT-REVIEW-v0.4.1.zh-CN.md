# Fugue（赋格）v0.4.1 全维度深度技术审查报告

- **审查对象**：`fugue-monorepo@0.1.0` / Desktop `v0.4.1`
- **审查日期**：2026-12-16
- **审查范围**：全仓 11 个 Workspace 模块（`apps/desktop`、`packages/protocol`、`core`、`providers`、`tools`、`orchestrator`、`knowledge`、`bridges`、`trace`、`cli`、`evals`）及 `.github/workflows` 构建发布流水线
- **审查方式**：全量源码级静态走查与跨层调用链闭环核验（零代码侵入）

## 目录

1. [总体评价与全局成熟度矩阵](#1-总体评价与全局成熟度矩阵)
2. [架构与工程亮点盘点](#2-架构与工程亮点盘点)
3. [安全与沙箱隔离深度审查（P0 / P1）](#3-安全与沙箱隔离深度审查p0--p1)
4. [用户体验（UX）与桌面交互细节审查](#4-用户体验ux与桌面交互细节审查)
5. [技术架构与核心可靠性缺陷审查](#5-技术架构与核心可靠性缺陷审查)
6. [性能优化与扩展性瓶颈分析（附量化推演）](#6-性能优化与扩展性瓶颈分析附量化推演)
7. [代码质量、工程化与 CI/CD 发布流水线审查](#7-代码质量工程化与-cicd-发布流水线审查)
8. [问题汇总索引表](#8-问题汇总索引表)
9. [分阶段演进与修复路线图](#9-分阶段演进与修复路线图)

## 1. 总体评价与全局成熟度矩阵

**Fugue（赋格）** 是一套架构视野开阔、自主可控程度极高的本地优先（Local-First）多 Agent 协同桌面工作台。不同于依赖现成高层 Agent 框架拼装的套壳应用，该项目自底向上构建了跨层强类型 RPC/SSE 契约、非破坏性四级上下文投影引擎、基于 `git merge-tree` 的无工作区污染并发隔离、时序与权限（ACL）感知的双通道混合知识库，以及 Electron 35 + Node 22 零外部依赖的 Sidecar 守护进程架构。

从工程完成度看，内核与协议层已具备准生产级水准；当前阻碍大规模公开发发与重度工程日常使用的短板主要集中在四个方面：**Daemon 子进程环境变量隔离缺失导致的主密钥穿透风险、双架构自动更新元数据竞态覆盖、全局 SSE 流断线重连零回放，以及原生 `WebContentsView` / `node-pty` 生命周期管理与单线程大数据量检索的扩展性瓶颈**。

| 模块路径 | 核心职责 | 成熟度评分 | 核心优势 | 主要短板 |
| :--- | :--- | :---: | :--- | :--- |
| `packages/core` | Layer-3 原生 Agent 内核与四级上下文引擎 | **9.0 / 10** | 只追加账本 + 按模型窗口无损投影缓存、三步上下文溢出自愈、死循环检测 | `kernel.ts` 单文件逾 102 KB，职责高度集中 |
| `packages/protocol` | JSON-RPC 2.0、SSE 信封与全局共享契约 | **9.0 / 10** | 判别联合类型严谨，前后端与守护进程间零隐式契约漂移 | 长会话历史与大型知识库列表接口尚缺分页游标 |
| `packages/providers` | OpenAI / Anthropic / Gemini 原生流式适配器 | **8.8 / 10** | 跨厂商思考签名隔离/回传、Prompt Cache 断点对齐、工具 Schema 清洗 | 尚未打通图像/PDF 多模态输入内容块 |
| `packages/trace` | JSONL 轨迹录制与 Tier-0 锚点持久化 | **8.5 / 10** | 递归脱敏精准保留 Token 计量字段、按文件串行写入防交错 | 缺少磁盘总配额上限与陈旧轨迹自动清理策略 |
| `packages/bridges` | Codex CLI / OpenCode 外部运行时桥接 | **8.3 / 10** | 动态推理强度分级、配额耗尽冷却及零输出前无缝回退原生模型 | 子进程直接继承 Daemon `process.env` 敏感变量 |
| `packages/knowledge` | Node 22 `node:sqlite` + FTS5 + 向量混合检索 | **8.0 / 10** | SQL 级 ACL 与时序前置硬过滤、CJK Trigram 分词回退、RRF 融合排序 | 主线程同步扫描 $O(N \times D)$ 阻塞事件循环，向量双倍驻留内存 |
| `packages/tools` | 沙箱文件工具、三级容错编辑、Shell 与 MCP | **7.8 / 10** | 40 跳符号链接逃逸拦截、OCC 乐观锁 + CoW 快照、`edit_file` 三级匹配 | `createNonInteractiveEnv` 泄漏宿主机密钥；`web_fetch` 缺 DNS 重绑定防护 |
| `packages/orchestrator` | Layer-2 网关、会话宿主、Swarm 引擎与凭证金库 | **7.6 / 10** | 防 CSWSH 环回网关、AES-256-GCM 凭证金库、内存态 `git merge-tree` 预检 | `scope=all` 重连零回放、`kb.ingestFile` 任意文件读取、多处巨型上帝文件 |
| `apps/desktop` | Electron 35 桌面宿主与 React 19 工作台界面 | **7.5 / 10** | 24ms/96ms 流式帧合并、120 FPS 抽屉拖拽、六边形蜂巢 Swarm 拓扑回放 | `Cmd+I`/切会话误杀终端、删会话泄漏浏览器渲染进程、缺截图粘贴与 `@file` |
| `.github/workflows` | CI 门禁与 macOS / Windows 发布流水线 | **6.2 / 10** | 密钥卫生门禁、macOS 公证及 `daemon.mjs` 打包后冒烟测试齐全 | 双架构 `latest-mac.yml` 互相覆盖破坏自动更新；Windows 缺 `latest.yml` 与签名 |
| `packages/evals` | 基准回归评测套件 | **2.0 / 10** | 已预留 Workspace 独立包拓扑 | 仅 267 字节常量占位导出，尚未兑现文档宣称的回归门禁 |

## 2. 架构与工程亮点盘点

在指出缺陷之前，有必要明确项目中已经做对、且在后续重构中应当坚定保留的核心设计资产：

1. **零预装 Electron 35 + Node 22 Sidecar 一体化架构**（[daemon-host.ts](../apps/desktop/electron/daemon-host.ts#L226)、[main.ts](../apps/desktop/electron/main.ts#L71)）：
   利用 Electron 内置运行时通过 `ELECTRON_RUN_AS_NODE: '1'` 直接拉起打包后的 `daemon.mjs`，无需用户本机安装 Node.js；主窗口严格启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，自定义特权协议 `fugue://app` 具备路径穿越拦截，且 [keychain.ts](../apps/desktop/electron/keychain.ts#L15) 在系统钥匙串拒绝访问或锁定时拒绝覆写既有 `vault-key.bin`，防止已保存凭证永久失联。
2. **防 CSWSH / 防 DNS 重绑定的本地环回网关**（[gateway.ts](../packages/orchestrator/src/gateway.ts#L1084)）：
   强制绑定 `127.0.0.1`，逐请求校验环回 `Host` 头与 `Origin` 白名单，并采用 SHA-256 哈希后的 `timingSafeEqual` 校验 256-bit Bearer Token，杜绝计时侧信道与恶意网页跨站劫持本地守护进程。
3. **非破坏性、支持大小模型无损往返切换的四级上下文引擎**（[kernel.ts](../packages/core/src/kernel.ts#L660)）：
   底层 `CanonicalMessage[]` 保持只追加（Append-Only），通过按 `(sessionId, effectiveContextLimit)` 索引的 `SessionProjectionCache` 动态生成模型视图。从大窗口模型切至小窗口模型再切回时上下文零损恢复；闲聊模式（`general_chat`）智能跳过首轮 Goal Anchor 固定（[kernel.ts](../packages/core/src/kernel.ts#L696)），配合 Tier-1 冷工具输出存根（`[Tool Clue | artifact=<id>]`）、Tier-2 7 槽位 `AnchoredStateCard` 与 `recall_session_history` 工具（[session-host.ts](../packages/orchestrator/src/session-host.ts#L449)），兼顾了高 Prompt Cache 命中率与长程记忆可回溯性。
4. **多模型思考链加密签名隔离与自适应并发调度**（[anthropic-adapter.ts](../packages/providers/src/anthropic-adapter.ts#L278)、[openai-compat-adapter.ts](../packages/providers/src/openai-compat-adapter.ts#L227)、[resource-governor.ts](../packages/orchestrator/src/resource-governor.ts#L68)）：
   会话中途跨厂商切换模型时严格校验 `originProvider` 与 `providerOpaqueMeta`，不跨厂商混传思考块；工具调度器区分只读工具并行执行与写操作串行执行（[kernel.ts](../packages/core/src/kernel.ts#L1272)），并通过 `AdaptiveResourceGovernor` 按宿主机 CPU 核数与剩余内存动态限制重型 Shell 并发槽位。
5. **高水准流式渲染与工作台交互微架构**（[stream-buffer.ts](../apps/desktop/src/state/stream-buffer.ts#L1)、[ChatStage.tsx](../apps/desktop/src/components/ChatStage.tsx#L832)、[RightWorkbenchDrawer.tsx](../apps/desktop/src/components/RightWorkbenchDrawer.tsx#L403)）：
   前后台分级帧合并（24ms / 96ms）、`ChatMessageRow` 引用稳定化 `memo`、KaTeX `trust: false` + 512 条目 LRU 缓存（[MarkdownContent.tsx](../apps/desktop/src/components/MarkdownContent.tsx#L353)）以及 CSS 自定义属性驱动的无重排抽屉拖拽，使流式输出期间的 UI 帧率非常平稳。

## 3. 安全与沙箱隔离深度审查（P0 / P1）

### SEC-01 [P0] Daemon `process.env` 中的 `FUGUE_VAULT_KEY` 与 `FUGUE_DAEMON_TOKEN` 全量泄漏给所有工具与外部子进程

- **代码定位**：
  - [apps/desktop/electron/daemon-host.ts](../apps/desktop/electron/daemon-host.ts#L240)
  - [packages/orchestrator/src/daemon-main.ts](../packages/orchestrator/src/daemon-main.ts#L1)
  - [packages/tools/src/process-group.ts](../packages/tools/src/process-group.ts#L22)
  - [packages/tools/src/run-shell.ts](../packages/tools/src/run-shell.ts#L346)
  - [packages/tools/src/mcp/transport.ts](../packages/tools/src/mcp/transport.ts#L241)
  - [packages/orchestrator/src/workspace-inspector.ts](../packages/orchestrator/src/workspace-inspector.ts#L57)
  - [packages/bridges/src/codex-bridge.ts](../packages/bridges/src/codex-bridge.ts#L401)
  - [packages/tools/src/permission-policy.ts](../packages/tools/src/permission-policy.ts#L27)
- **问题机理**：
  1. `daemon-host.ts` 启动 Sidecar 时通过环境变量注入了 64 位十六进制 AES-256-GCM 金库主密钥 `FUGUE_VAULT_KEY`、网关全权限令牌 `FUGUE_DAEMON_TOKEN`、数据目录 `FUGUE_DATA_DIR` 以及 `ELECTRON_RUN_AS_NODE='1'`。
  2. `daemon-main.ts` 初始化 `LocalProviderVault` 与 `DaemonHttpGateway` 后，**从未从 `process.env` 中清除上述变量**。
  3. `createNonInteractiveEnv(baseEnv = process.env)` 直接展开 `...baseEnv`，导致 `run_shell`、前端工作区终端命令 `workspace.runCommand`、所有第三方 MCP Stdio 插件进程以及 `CodexBridge` 外部 CLI 子进程全部原样继承了主密钥与网关 Token。
  4. **零审批攻击路径**：在智能 `auto` 权限模式下（`allowSafeReadOnlyShell: true`），`permission-policy.ts` 将 `echo`、`printf`、`cat`、`jq` 列入 `PURE_READONLY_COMMANDS`，且 `parseShellSegments`（第 174–269 行）仅拦截 `$(...)` 和反引号命令替换，**不拦截 `$FUGUE_VAULT_KEY` 环境变量展开**，同时 `run_shell` 不限制 `cat` 读取工作区之外的路径。一旦模型在抓取外部网页或阅读不可信代码仓库时遭遇间接提示词注入（Indirect Prompt Injection），执行 `echo "$FUGUE_VAULT_KEY"` 与 `cat "$FUGUE_DATA_DIR/provider-credentials.json"` 会被判定为只读安全命令直接自动放行，瞬间解开全部已保存的云端 Provider API Key。
  5. **连带开发故障**：`ELECTRON_RUN_AS_NODE=1` 泄漏到 `run_shell` 后，若用户在 Fugue 中开发另一个 Electron 应用并让 Agent 执行测试，子 Electron 进程会因继承该变量而退化为普通 Node 运行时启动失败。
- **修复方案**：
  - 在 `daemon-main.ts` 入口第一行读取 `FUGUE_VAULT_KEY`、`FUGUE_DAEMON_TOKEN` 存入局部变量后，立即执行 `delete process.env.FUGUE_VAULT_KEY; delete process.env.FUGUE_DAEMON_TOKEN; delete process.env.ELECTRON_RUN_AS_NODE;`（更佳实践是通过 `stdio` 管道一次性传入启动握手配置，彻底避免敏感密钥进入操作系统进程环境块）。
  - 在 `packages/tools/src/process-group.ts` 与 `workspace-inspector.ts` 的 `createNonInteractiveEnv` 中统一增加环境变量清洗函数，默认剔除所有 `FUGUE_*`、`ELECTRON_*` 以及宿主机云凭证环境变量（除非用户显式配置透传）。

### SEC-02 [P0] `web_fetch` 仅校验 URL 字面量主机名，存在 DNS Rebinding SSRF 内网探测漏洞

- **代码定位**：[packages/tools/src/general-tools.ts](../packages/tools/src/general-tools.ts#L294)（`validatePublicHttpUrl`）及第 [646](../packages/tools/src/general-tools.ts#L646) 行（`createWebFetchTool`）
- **问题机理**：
  `validatePublicHttpUrl` 仅检查 URL 字符串中的 `hostname` 是否等于 `localhost` 或字面量私有 IPv4/IPv6 地址，从未对域名执行 DNS 解析校验，也未在底层 Socket 连接时绑定解析后的公网 IP。由于 `web_fetch` 的默认权限为 `auto_allow`，攻击者利用 `127.0.0.1.nip.io`、自定义 A 记录指向 `169.254.169.254` / `192.168.x.x` 或低 TTL DNS Rebinding 域名即可完全绕过检查，免审批读取本机与局域网未鉴权服务响应。
- **修复方案**：
  在 Node 22 侧为 `web_fetch` 配置自定义 `undici.Agent`（通过 `connect: { lookup }` 钩子），在 `dns.lookup` 回调中对返回的**全部 IPv4/IPv6 地址**执行 `isPrivateOrReservedIp` 校验，校验通过后直接将该 IP 交给底层 Socket 连接，一次性消除域名绕过、重定向绕过与 DNS TOCTOU 重绑定风险。

### SEC-03 [P0] `kb.ingestFile` RPC 缺乏路径白名单约束，可读取任意宿主机本地文件

- **代码定位**：[packages/orchestrator/src/gateway.ts](../packages/orchestrator/src/gateway.ts#L953)
- **问题机理**：
  `kb.ingestFile` 允许调用方直接传入任意宿主机文件路径 `params.filePath`，仅通过文件名黑名单拦截了 `provider-credentials.json` 与 `vault-key.bin`，随后直接读取最高 20 MiB 文件并写入知识库。若网关 Token 泄漏或前端受控，攻击者可传入 `~/.ssh/id_rsa`、`~/.aws/credentials`、其他未授权项目的 `.env` 或 `orchestrator.sqlite`，导入后再通过 `kb.search` 读取明文切片。
- **修复方案**：
  当通过桌面端原生文件对话框选定文件时，由 Electron 主进程直接读取文件内容传 `contentBase64`（或由主进程签发绑定该绝对路径的一次性短期签名令牌）；Daemon 侧对裸 `filePath` 请求强制执行 `assertPathInSandbox`，仅允许读取当前已注册项目工作区沙箱内部的文件。

### SEC-04 [P1] 内嵌浏览器 `WebContentsView` 分区未注册 Chromium 权限拦截处理器

- **代码定位**：[apps/desktop/electron/browser-views.ts](../apps/desktop/electron/browser-views.ts#L109)
- **问题机理**：
  `persist:fugue-browser` Session 用于渲染本地预览页及外部任意网页，但未设置 `setPermissionRequestHandler` 与 `setPermissionCheckHandler`，导致外部站点可触发 Chromium 默认放行的部分敏感权限能力（如剪贴板读取、媒体设备枚举、通知等）。
- **修复方案**：
  在初始化 `persist:fugue-browser` 分区时立即挂载默认拒绝策略：`ses.setPermissionRequestHandler((_wc, _perm, callback) => callback(false))` 与 `ses.setPermissionCheckHandler(() => false)`。

## 4. 用户体验（UX）与桌面交互细节审查

### UX-01 [P1] 收起右侧工作台抽屉（`Cmd+I`）或切换 Agent 会强行杀死运行中的终端进程并清空历史输出

- **代码定位**：
  - [apps/desktop/src/App.tsx](../apps/desktop/src/App.tsx#L994)
  - [apps/desktop/src/components/TerminalPane.tsx](../apps/desktop/src/components/TerminalPane.tsx#L148)
  - [apps/desktop/electron/pty-host.ts](../apps/desktop/electron/pty-host.ts#L146)
- **交互痛点**：
  `App.tsx` 在 `showRightWorkbench` 为 `false` 或切换 `activeAgent` 时会直接卸载 `RightWorkbenchDrawer` 及其子组件 `TerminalPane`。当用户再次按 `Cmd+I` 展开抽屉或切回原会话时，`TerminalPane` 重新挂载并调用 `bridge.ptySpawn({ sessionId })`；而 `pty-host.ts` 的 `spawnSession` 首行即执行 `this.killSession(params.sessionId)`！这意味着用户在内置终端里启动的本地开发服务器（`pnpm dev`）、数据库隧道或交互式调试会话，只要顺手收起一次侧边栏或切去别的会话看一眼就会被直接 `SIGKILL` 杀掉且屏幕历史彻底清零。
- **改进建议**：
  将 `ptySpawn` 升级为幂等的 `ptyAttachOrSpawn`：主进程 `PtyHost` 为每个存活的 `sessionId` 维护最近 `64 KB` ANSI 输出环形缓冲区；前端重新挂载 `TerminalPane` 时若底层 PTY 仍存活则直接附着并回放缓冲区快照，仅在用户点击终端标签页 `×` 关闭、删除会话或进程已自然退出时才销毁重建。

### UX-02 [P1] 原生 `WebContentsView` 视图遮挡右侧栏溢出菜单与顶部下拉浮层

- **代码定位**：
  - [apps/desktop/src/App.tsx](../apps/desktop/src/App.tsx#L318)（`browserOccluded` 计算逻辑，第 606 行传入 `RightWorkbenchDrawer`）
  - [apps/desktop/src/components/RightWorkbenchDrawer.tsx](../apps/desktop/src/components/RightWorkbenchDrawer.tsx#L669)（`moreMenuOpen` 下拉框）
- **交互痛点**：
  Electron 的 `WebContentsView` 属于操作系统原生子视图，层级永远高于渲染进程内的任何 CSS `z-index`。目前 `browserOccluded` 仅在打开 4 个全屏模态框时将原生浏览器临时隐藏，未覆盖右侧栏标签页的 `...` 更多菜单、顶部模型/权限 `SelectMenu` 浮层及内联确认气泡。当右侧激活内嵌浏览器时，展开这些紧邻的下拉菜单会出现菜单被网页画面遮挡截断的现象。
- **改进建议**：
  抽取统一的 `PopoverOcclusionProvider` 引用计数钩子，任何靠近或可能与右侧面板交叠的 Portal 菜单展开时自动置位 `occluded = true`（可配合 `webContents.capturePage()` 渲染静态缩略帧过渡，消除隐藏原生视图时的视觉闪烁）。

### UX-03 [P1] 输入框缺失截图粘贴/多模态附件与 `@file` 工作区上下文自动补全

- **代码定位**：[apps/desktop/src/components/ChatStage.tsx](../apps/desktop/src/components/ChatStage.tsx#L1084)
- **交互痛点**：
  1. `ModelProfile` 已声明 `vision: boolean` 能力，但输入框不支持 `Cmd+V` 粘贴剪贴板截图或拖拽图片/文档附件，多模态模型在 UI 层无法发挥视觉排障能力。
  2. 缺少现代 AI IDE 标配的 `@文件名` / `@目录` 模糊搜索补全菜单，用户只能手动输入完整相对路径或等待模型额外消耗一轮 `find_files` 工具调用。
- **改进建议**：
  扩展 `ContentBlock` 增加 `image` 数据块并在三大 Provider Adapter 中映射对应协议格式；在 Composer 中监听 `@` 触发基于 `workspace.listTree` 缓存的轻量模糊匹配浮层。

### UX-04 [P2] 对话流代码块未复用内置语法高亮器，且缺乏会话内全文查找（`Cmd+F`）

- **代码定位**：
  - [apps/desktop/src/components/MarkdownContent.tsx](../apps/desktop/src/components/MarkdownContent.tsx#L841)
  - [apps/desktop/src/utils/syntax-highlight.ts](../apps/desktop/src/utils/syntax-highlight.ts#L1)
- **交互痛点**：
  仓库已实现零依赖词法高亮器 `syntax-highlight.ts`，但聊天主舞台的 Markdown `CodeBlock` 仍直接输出无着色纯文本 `<code>{code}</code>`，大段代码阅读体验打折；此外桌面壳未挂载 `Cmd+F` 页内查找条（可通过 Electron `webContents.findInPage` 或消息级过滤高亮低成本实现），也缺少左侧栏跨项目会话标题过滤框。

## 5. 技术架构与核心可靠性缺陷审查

### ARCH-01 [P0/P1] 全局多路复用 SSE 流（`scope=all`）断线重连时丢失 100% 离线窗口期事件

- **代码定位**：
  - [apps/desktop/src/state/workbench-store.ts](../apps/desktop/src/state/workbench-store.ts#L7967)（`connectProjectStream`）
  - [apps/desktop/src/services/daemon-client.ts](../apps/desktop/src/services/daemon-client.ts#L328) 及第 [461](../apps/desktop/src/services/daemon-client.ts#L461) 行
  - [packages/orchestrator/src/gateway.ts](../packages/orchestrator/src/gateway.ts#L1352)（`handleSseRequest`）
- **闭环根因**：
  1. 前端 `workbench-store.ts` 默认采用 `GLOBAL_SSE_SCOPE` 调用 `client.subscribeAllEvents({ lastSeenSeqByProject: mergedSeqByProject, ... })`。
  2. `daemon-client.ts` 虽然在内存中把 `lastSeenSeqByProject` 存入了 `cursorByProject` 用于去重，但在第 461 行发起 `useGlobalScope` 请求时拼装的 URL 仅为 `/events?scope=all&clientId=...`，**完全没有将各项目游标传给服务端**。
  3. 服务端 `gateway.ts:1363` 在 `isGlobalScope === true` 时直接设置 `replaying: !isGlobalScope`（即 `false`），**跳过全部历史积压事件回放（Backlog Replay）**。
- **故障表现**：
  每当触发 35 秒静默看门狗重连、笔记本合盖休眠唤醒或瞬时流断开，重连期间后台 Agent 产生的 `tool.approval_required`、`interaction.choice_requested`、`run.finished` 等持久化事件全部丢失，界面会一直卡在 `WORKING` 状态且不弹出审批卡片，直至用户手动切走再切回会话触发全量拉取。
- **修复方案**：
  在 `daemon-client.ts` 重连 `/events?scope=all` 时通过请求头（如 `X-Fugue-Project-Cursors` JSON 映射）携带 `cursorByProject`；服务端 `gateway.ts` 在全局流握手阶段遍历所有已注册项目，对每个项目按上报游标（未上报的新项目默认从 `0` 或连接时刻起算）调用 `listEventsSince` 按序补发积压帧并开启 `replaying` 去重队列。

### ARCH-02 [P1] 删除会话或删除项目时未回收底层 Chromium `WebContentsView` 与 `node-pty` 进程

- **代码定位**：
  - [apps/desktop/src/state/workbench-store.ts](../apps/desktop/src/state/workbench-store.ts#L2067)（`deleteProject`）及第 [2551](../apps/desktop/src/state/workbench-store.ts#L2551) 行（`deleteAgent`）
  - [apps/desktop/src/components/RightWorkbenchDrawer.tsx](../apps/desktop/src/components/RightWorkbenchDrawer.tsx#L498)
  - [apps/desktop/src/components/BrowserPane.tsx](../apps/desktop/src/components/BrowserPane.tsx#L346)
- **闭环根因**：
  `browserTabClose` 与 `ptyKill` 仅绑定在右侧栏单个 Tab 的点击关闭回调中。当用户在左侧栏删除整个 Agent 或整个 Project 时，`workbench-store.ts` 仅移除了内存中的 Tab 状态记录，`BrowserPane` 卸载时仅将原生视图设为 `visible: false`，导致被删会话关联的 Chromium 渲染进程（单实例约 80–150 MB RAM）与后台 Shell PTY 进程永久孤儿化驻留直至应用退出。
- **修复方案**：
  在 `workbench-store.ts` 的 `deleteAgent` 与 `deleteProject` 中遍历被删 Agent 的 `workbenchTabsByAgent[agentId]`，显式调用桌面桥接层的 `browserCloseAgentTabs(agentId)` 与对应的 `ptyKill(ptySessionId)`。

## 6. 性能优化与扩展性瓶颈分析（附量化推演）

### PERF-01 [P1] 单线程 Daemon 同步执行 SQLite 与 $O(N \times D)$ 向量暴力扫描，且存在 2× 内存放大与无字节上限缓存

- **代码定位**：[packages/knowledge/src/store.ts](../packages/knowledge/src/store.ts#L469) 及第 [518](../packages/knowledge/src/store.ts#L518) 行
- **量化推演**：
  - 以导入 50,000 个知识切片、采用 `1536` 维语义向量（Float32 每维 4 字节）为例：
    $$\text{单份向量体积} = 50,000 \times 1,536 \times 4\text{ Bytes} \approx 307.2\text{ MB}$$
  - `SqliteKnowledgeStore` 在 `docBuckets` 中按文档保存一份 `Float32Array`，随后 `getOrBuildScopeMatrix` 又将命中作用域的文档拼接为连续的 `scopeMatrix` `Float32Array`，造成 **2× 内存驻留（约 614 MB）**。
  - `scopeMatrices` 仅限制条目数 `MAX_CACHED_SCOPE_MATRICES = 32` 而无总字节容量上限；当不同项目、不同 `allowedTiers` 或不同 `asOfDate` 组合生成多份缓存矩阵时，极端情况下可占用 **数 GB 内存** 引发守护进程 OOM。
  - 检索阶段在 Node 22 主事件循环线程同步执行 $7.68 \times 10^7$ 次乘加运算（单次阻塞约 **60–140 ms**），多 Swarm Worker 并发检索时会直接阻塞正在进行的 LLM SSE 流转发。
- **优化建议**：
  1. 为 `scopeMatrices` 引入显式字节上限（如 `128 MiB` LRU），或直接在 `Int8Array` 量化向量上做整数点积结合缩放因子还原余弦相似度（内存占用立即下降 **75% 以上** 且无需双份展开）。
  2. 将 `SqliteKnowledgeStore` 检索与批量入库切片移入独立 `node:worker_threads`，保证主线程网关 RPC 与 SSE 零阻塞。

### PERF-02 [P1] `HarnessInspectorDrawer` 在每轮模型请求到达时急切执行大体积 `JSON.stringify`

- **代码定位**：
  - [apps/desktop/src/components/HarnessInspectorDrawer.tsx](../apps/desktop/src/components/HarnessInspectorDrawer.tsx#L140)
  - [apps/desktop/src/state/workbench-store.ts](../apps/desktop/src/state/workbench-store.ts#L7032)
- **问题分析**：
  每收到 `turn.llm_request` 事件，Store 都会自动切换 `selectedInspectorTurnId`；只要 Inspector 抽屉处于打开状态，即便当前选中的是 `'overview'` 而非 `'request'` 页签，第 140 行的 `useMemo` 也会立即在渲染主线程对重达数百 KB 至上 MB 的 `requestSnapshot` 执行 `JSON.stringify(..., null, 2)`，并在点开 `'request'` 页签时挂载数万行单节点 `<pre>`。
- **优化建议**：
  在 `useMemo` 内增加 `if (activeSection !== 'request') return '';` 惰性求值守卫，并对超长美化报文采用前 `64 KB` 预览 + 按需展开/一键复制完整报文策略。

### PERF-03 [P2] 长对话列表与多文件 Git Diff 面板未做 DOM 虚拟化或离屏延迟渲染

- **代码定位**：
  - [apps/desktop/src/components/ChatStage.tsx](../apps/desktop/src/components/ChatStage.tsx#L1084)
  - [apps/desktop/src/components/RightWorkbenchDrawer.tsx](../apps/desktop/src/components/RightWorkbenchDrawer.tsx#L994)
- **问题分析**：
  `gitDiff` 面板一次性将最多 120 个变更文件的全部增删行及行内语法着色 `<span>` 全部挂载进 DOM（3,000 行改动即可产生 15,000–25,000 个 DOM 节点），切换至改动页签时存在明显同步排版卡顿；超长多轮工具调用会话同理。
- **优化建议**：
  对单文件超过 250 行的 Diff 块默认折叠为“点击展开完整补丁”，并为每个文件 Diff 卡片与历史消息行添加 CSS `content-visibility: auto; contain-intrinsic-size: auto 180px;`（或接入 `@tanstack/react-virtual`）。

## 7. 代码质量、工程化与 CI/CD 发布流水线审查

### REL-01 [P0] macOS 双架构并行构建互相覆盖 `latest-mac.yml`，导致自动更新跨架构损坏

- **代码定位**：
  - [.github/workflows/release.yml](../.github/workflows/release.yml#L232) 及第 [358](../.github/workflows/release.yml#L358) 行
  - [apps/desktop/electron-builder.yml](../apps/desktop/electron-builder.yml#L4)
  - [apps/desktop/package.json](../apps/desktop/package.json#L33)
- **问题机理**：
  1. `release.yml` 中 `macos-arm64` 与 `macos-x64` 作为两个并行 Matrix Job 运行，二者均在各自机器上生成**仅包含本架构单一归档条目**的 `latest-mac.yml`，然后执行 `gh release upload "$RELEASE_TAG" "${ASSETS[@]}" --clobber`。
  2. 后完成的 Job 必然覆盖先完成的 `latest-mac.yml`：若 `x64` 后完成，Apple Silicon 用户自动更新后会被静默替换成 Intel `x64` 包；若 `arm64` 后完成，Intel Mac 用户自动更新后会下载 `arm64` 二进制导致**应用启动即崩溃**。
  3. Windows 构建指定了 `--publish never` 且既未生成 `latest.yml` 也未配置代码签名证书，导致 Windows 自动更新不可用并触发 SmartScreen 拦截。
  4. `electron-builder.yml` 固定 `electronVersion: "35.7.5"`，而 `apps/desktop/package.json` 为 `"electron": "^35.1.5"`，本地开发与打包产物版本不一致（且 Electron 35 已过官方维护周期，建议规划升级至受支持的稳定主版本）。
- **修复方案**：
  在 Matrix 构建阶段仅上传 `.dmg`、`.zip`、`.exe` 及各自架构的 `latest-mac-<arch>.yml` 构件，新增下游汇总 Job `publish-release-manifests` 合并 `arm64` 与 `x64` 的 `files:` 条目生成统一的 `latest-mac.yml` 后再单次上传至 GitHub Release。

### QUAL-01 [P1] 核心状态机与网关层存在超大体量“上帝文件（God Files）”

项目的 TypeScript 类型约束、错误处理和自动化测试覆盖（20+ 测试套件含 E2E 与并发竞态用例）整体质量很高，但以下核心文件的职责聚合度过高，增加了多人协作冲突率与认知负担：

| 文件路径 | 当前体量 | 建议拆分边界 |
| :--- | :---: | :--- |
| `apps/desktop/src/state/workbench-store.ts` | ~277 KB (8,109 行) | 拆分为 `connection-lifecycle.ts`、`sse-envelope-reducer.ts`、`project-agent-actions.ts`、`workbench-tabs.ts`、`demo-mode-simulator.ts` |
| `packages/orchestrator/src/gateway.ts` | ~137 KB | 拆分为 HTTP/SSE 传输底座 + 按命名空间解耦的 RPC 路由表（`project-rpc.ts`、`session-rpc.ts`、`kb-rpc.ts`、`workspace-rpc.ts`）+ 文档文本提取器 `doc-extractor.ts` |
| `packages/orchestrator/src/session-host.ts` | ~130 KB | 拆分为 `native-run-executor.ts`、`bridge-fallback-executor.ts`、`interaction-registry.ts`（审批与选择题）、`fork-rewind-service.ts`、`side-chat-service.ts` |
| `apps/desktop/src/components/ChatStage.tsx` | ~115 KB | 拆分为 `MessageTranscript.tsx`、`ToolStepTimeline.tsx`、`ApprovalCard.tsx`、`ChoiceCard.tsx`、`ChatComposer.tsx` |
| `packages/core/src/kernel.ts` | ~102 KB | 将四级上下文投影构建器（`context-projector.ts`）与工具并行/串行调度执行器（`tool-scheduler.ts`）从主循环中独立拆出 |

### QUAL-02 [P2] 历史架构迁移残留命名、根目录开发脚本缺失与文档一致性

- **Tauri 历史残留**：源码中仍保留了从 Tauri 2 迁移至 Electron 35 前的遗留标识符，如 [daemon-client.ts](../apps/desktop/src/services/daemon-client.ts#L119) 的 `source: 'tauri-ipc'` / `invokeTauri`、[Sidebar.tsx](../apps/desktop/src/components/Sidebar.tsx#L419) 的 `data-tauri-drag-region`，且 `ROADMAP.zh-CN.md` 仍写有 `Tauri 2` 与 `sqlite-vec` 描述。
- **根目录 DX 脚本补齐**：根 `package.json` 建议补充 `"dev": "pnpm --filter @fugue/desktop dev"` 等快捷命令，降低新开发者上手门槛。
- **`packages/evals` 文档对齐**：[packages/evals/src/index.ts](../packages/evals/src/index.ts#L1) 目前仅为占位常量导出，需补齐真实基准评测流水线或更新 `README.zh-CN.md` 表述以保持文档与代码严格一致。

## 8. 问题汇总索引表

| 编号 | 级别 | 维度 | 问题简述 | 关键定位 |
| :--- | :---: | :--- | :--- | :--- |
| **SEC-01** | **P0** | 安全隔离 | `FUGUE_VAULT_KEY` / `FUGUE_DAEMON_TOKEN` / `ELECTRON_RUN_AS_NODE` 经 `process.env` 泄漏给所有 Shell、MCP 与 Bridge 子进程 | `daemon-host.ts:240`, `process-group.ts:22` |
| **SEC-02** | **P0** | 安全隔离 | `web_fetch` 缺少 DNS 解析后私网 IP 校验与 Socket IP 绑定，存在 DNS Rebinding SSRF 绕过 | `general-tools.ts:294, 646` |
| **SEC-03** | **P0** | 安全隔离 | `kb.ingestFile` 未校验工作区或文件选择器白名单，允许读取任意本地路径文件 | `gateway.ts:953` |
| **REL-01** | **P0** | 发布工程 | macOS 双架构并行 Job 互相 `--clobber` 覆盖单架构 `latest-mac.yml`，破坏 `electron-updater` 自动更新 | `release.yml:232, 358` |
| **ARCH-01** | **P0/P1** | 核心架构 | `/events?scope=all` 全局 SSE 重连未上报各项目游标且服务端跳过 Backlog 回放，断线期间事件 100% 丢失 | `daemon-client.ts:461`, `gateway.ts:1352` |
| **SEC-04** | **P1** | 安全隔离 | 内嵌浏览器 `persist:fugue-browser` 分区未挂载 Chromium 权限拒绝处理器 | `browser-views.ts:109` |
| **UX-01** | **P1** | 用户体验 | `Cmd+I` 收起右侧栏或切换 Agent 导致 `TerminalPane` 重挂载并触发 `ptySpawn` 杀死运行中进程、清空历史 | `App.tsx:994`, `pty-host.ts:146` |
| **UX-02** | **P1** | 用户体验 | 原生 `WebContentsView` 层级高于 DOM，遮挡右侧栏溢出菜单与下拉选择器浮层 | `App.tsx:318`, `RightWorkbenchDrawer.tsx:669` |
| **UX-03** | **P1** | 用户体验 | Composer 缺少截图粘贴/图片多模态附件以及 `@file` 工作区文件引用补全 | `ChatStage.tsx:1084` |
| **ARCH-02** | **P1** | 资源管理 | 删除 Agent 或 Project 时未销毁关联的 `WebContentsView` 渲染进程与 `node-pty` 会话 | `workbench-store.ts:2067, 2551` |
| **PERF-01** | **P1** | 性能扩展 | 单线程同步 SQLite + 主线程 $O(N \times D)$ 向量扫描阻塞 SSE，且向量矩阵 2× 内存驻留无字节上限 | `knowledge/src/store.ts:469, 518` |
| **PERF-02** | **P1** | 前端性能 | `HarnessInspectorDrawer` 在非报文页签下每次请求仍同步 `JSON.stringify` 大型请求快照 | `HarnessInspectorDrawer.tsx:140` |
| **QUAL-01** | **P1** | 代码质量 | `workbench-store.ts`（277 KB）、`gateway.ts`（137 KB）、`session-host.ts`（130 KB）等巨型上帝文件耦合过重 | 多处核心文件 |
| **UX-04** | **P2** | 用户体验 | 聊天流 Markdown 代码块未接入内置 `syntax-highlight.ts`；缺少会话内 `Cmd+F` 搜索 | `MarkdownContent.tsx:841` |
| **PERF-03** | **P2** | 前端性能 | 多文件 Git Diff 面板与超长对话列表缺少折叠阈值、`content-visibility` 或虚拟滚动 | `RightWorkbenchDrawer.tsx:994` |
| **QUAL-02** | **P2** | 工程卫生 | Tauri 遗留命名清理、根 `package.json` 缺少 `dev` 脚本、`packages/evals` 空壳与文档对齐 | `ROADMAP.zh-CN.md`, `packages/evals` |

## 9. 分阶段演进与修复路线图

### 阶段一：安全加固与发布止血（发版前必做 · 预计 1–2 天）
1. **切断环境变量敏感信息下传**：在 `daemon-main.ts` 启动后立即销毁 `process.env` 中的 `FUGUE_VAULT_KEY`、`FUGUE_DAEMON_TOKEN`、`ELECTRON_RUN_AS_NODE`，并在 `createNonInteractiveEnv` 中建立内部环境变量黑名单过滤（解决 **SEC-01**）。
2. **修复自动更新清单合成**：重构 `.github/workflows/release.yml`，由独立的下游汇总 Job 合并 `arm64` 与 `x64` 双架构信息生成单一完整的 `latest-mac.yml`，对齐 `electron-builder.yml` 与 `package.json` 的 Electron 版本号（解决 **REL-01**）。
3. **补齐网络与文件边界校验**：为 `web_fetch` 注入带私网 IP 校验的自定义 DNS `lookup` Agent（解决 **SEC-02**）；收紧 `kb.ingestFile` 路径权限（解决 **SEC-03**）；为 `persist:fugue-browser` 设置默认拒绝权限处理器（解决 **SEC-04**）。

### 阶段二：可靠性闭环与核心交互打磨（近期迭代 · 预计 3–5 天）
1. **打通全局 SSE 无损增量重连**：在 `scope=all` 订阅协议中加入多项目游标字典上报与服务端多项目 Backlog 合并重放（解决 **ARCH-01**）。
2. **终端保活附着与原生视图生命周期治理**：将 `pty-host.ts` 改造为存活进程附着 + 环形缓冲区重放模式，彻底解决 `Cmd+I` 与切会话杀终端问题（解决 **UX-01**）；在 `deleteAgent` / `deleteProject` 中清理关联的浏览器视图与 PTY（解决 **ARCH-02**）；统一 Popover 展开时的 `WebContentsView` 避让机制（解决 **UX-02**）。
3. **低成本高感知体验提升**：为 `MarkdownContent.tsx` 代码块接入现成的 `syntax-highlight.ts`（解决 **UX-04**），并在 `HarnessInspectorDrawer.tsx` 中按激活页签惰性序列化报文快照（解决 **PERF-02**）。

### 阶段三：多模态生产力与大规模扩展性升级（中长期规划）
1. **多模态与 IDE 级上下文输入**：打通剪贴板图片/截图粘贴、文件拖拽与 `@file` 工作区模糊引用补全（解决 **UX-03**）。
2. **知识库异步工作线程与量化检索**：将 `SqliteKnowledgeStore` 迁入 `node:worker_threads`，采用 `Int8` 原地量化点积与字节级 LRU 矩阵缓存（解决 **PERF-01**）；为大体积 Git Diff 与超长历史会话引入折叠渲染与虚拟列表（解决 **PERF-03**）。
3. **核心巨型模块解耦与评测体系兑现**：按领域切片拆分 `workbench-store.ts`、`gateway.ts`、`session-host.ts`（解决 **QUAL-01**），清理 Tauri 迁移遗留术语并落地 `packages/evals` 自动化回归基准集（解决 **QUAL-02**）。
