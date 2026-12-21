[English](./README.md) | **简体中文**

# Fugue（赋格）

**零黑盒框架、全链路可透视的 AI Agent Harness 核心运行时、跨端协同工作台（`桌面端 · 移动端 · 端到端加密云中继`）与多项目多智能体编排引擎（`v0.8.4`）。**

[官网与下载](https://fugue.ravokitor.com) · [隐私政策](https://fugue.ravokitor.com/privacy.html) · [服务条款](https://fugue.ravokitor.com/terms.html) · [Apache-2.0 开源协议](./LICENSE)

Fugue（赋格）从第一性原理正向构建（拒绝引入重度黑盒 Agent 框架），将国内外异构大模型接口（OpenAI、Anthropic、Google Gemini、DeepSeek、千问 Qwen、MiniMax、智谱 GLM 及自定义 OpenAI 兼容端点）与 5 款本地 ACP CLI 引擎（`Claude Code`、`Codex`、`Gemini CLI`、`DSH CLI`、`OpenCode`）统一收纳进桌面端、移动端（`Fugue Go`）与可选端到端加密云同步体系中。

---

## 核心特性

* **跨智能体统一记忆与内置只读 `fugue-session-memory` MCP**：同一会话内可随时在 `DSH` / `Claude Code` / `Codex` / `Gemini CLI` / `OpenCode` 与直连大模型之间自由切换而不断记忆——由零 LLM 确定性 `AnchoredStateCard` 交接引擎、内存分档常驻 `AcpProcessPool` 三态调度（`reuse_warm` / `delta_catchup` / `full_projection`）以及内置最小权限 Loopback 只读 `fugue-session-memory` MCP（5 个只读工具、单会话短时 SHA-256 令牌、宿主机钉死归档白名单）驱动。
* **零前置依赖 Electron 45 桌面工作台（`apps/desktop`）**：内置 Chromium 156 与 Node.js 24（`ELECTRON_RUN_AS_NODE=1` Sidecar，用户无需额外安装 Node.js），提供基于统一 `MessagePart[]` 的 60fps 虚拟化对话流、常驻 4 主标签右侧工作台（`变更 · 文件 · 终端 · 浏览器`）、单块 Diff `保留 / 回滚`（`4s` 撤销）与行内批注直传、零黑屏冻结帧与矩形框选批注多标签 `WebContentsView` 浏览器、切页/收起不断连的 `@lydell/node-pty` + `xterm.js` 终端（支持 `Cmd/Ctrl+Click` 定位 `path:line`）、系统钥匙串（`safeStorage`）AES-256-GCM 凭证保险箱与左下角静默自动更新。
* **跨端共享内核、S1/S2 整卡 E2EE 同步与 `Fugue Go` 移动伴侣（`packages/client-core`、`mobile/`、`services/cloud/`）**：Markdown AST/语法高亮、统一 Diff 状态机、跨引擎交接投影、端到端加密信封、SSE/RPC 传输与 ACP 健康态派生均沉淀在 `@fugue/client-core`，统一驱动桌面端与 `Fugue Go`（iOS/Android）。可选端到端加密云同步与宿主节点中继（`services/cloud`）采用 S1 整卡（`card:<convId>`）LWW 同步与 S2 永久 `deletedConversationIds` 不可复活墓碑；`Fugue Go` 支持跨端统一线程，电脑离线时无缝切换随身直连并在恢复联机后自动回流同步。
* **原生 `Plan → Build` 规划执行与目录级会话授权**：支持只读 `Plan` 模式生成结构化计划并在显式确认后切换 `Build` 执行；审批卡标配三档操作（`允许一次` / `本次会话放行该目录` / `拒绝`），等待审批或流式输出期间绝不锁死输入框，随时插话纠偏。
* **无限长程连续会话 + 四层防漂移上下文引擎**：无人工轮次上限，按模型配置有效上下文甜品区（`effectiveContextLimit`），结合 **Tier-0 三锚点磁盘状态库**、**Tier-1 零推理滑动负载归档**、**Tier-2 七段式状态卡增量合并**与 **Tier-3 溢出自愈**，配合前缀缓存对齐与按需开启的**运行详情**面板（`设置 → 高级与实验室`）。
* **多项目硬隔离、按需协同与原生 Swarm**：不同 `Project Workspace` 之间实现文件系统、SQLite（`WAL`）与记忆硬隔离；本地通道采用 `POST /rpc` + 单连接多路复用 SSE（`GET /events?scope=all`），支持 `File Lease` 乐观锁、脏检查保护的 `Git Worktree` 分支隔离与按需触发的原生 `/swarm` 协同。
* **时态混合知识库引擎（`packages/knowledge`）**：支持全局与项目级双层挂载、密级访问控制、纯 Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` 本地导入（`kb.ingestFile`）、可热切换的 Embedding 配置（`auto` / `openai-compat` / `gemini` / `hash`）、确定性时态版本族谱，以及基于 `SQLite FTS5 + InProcessBlobVectorIndex` 与 `SharedArrayBuffer` `node:worker_threads` 线程隔离（`KnnWorkerPool`）的混合检索。
* **全仓零结构债务与自动化验证闭环**：所有生产源码通过 `scripts/check-structure.mjs` 强制满足 `≤ 450L` 门禁（`0` 条豁免债务）与三层边界校验，配合 `scripts/check-hygiene.sh` 隐私扫描与独立离线基准套件 `packages/evals`（`pnpm evals`）。

---

## 文档导航

| 文档主题 | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **系统技术架构规范** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **分阶段研发演进路线图** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **桌面端设计系统规范** | [docs/DESIGN.md](./docs/DESIGN.md) | [docs/DESIGN.zh-CN.md](./docs/DESIGN.zh-CN.md) |
| **桌面端 v1.1 交互与视觉红线** | [docs/design/desktop-v1-spec.md](./docs/design/desktop-v1-spec.md) | [docs/design/desktop-v1-spec.zh-CN.md](./docs/design/desktop-v1-spec.zh-CN.md) |
| **移动端 v1.1 交互与视觉红线** | [docs/design/mobile-v1-spec.md](./docs/design/mobile-v1-spec.md) | [docs/design/mobile-v1-spec.zh-CN.md](./docs/design/mobile-v1-spec.zh-CN.md) |
| **工程待办清单** | [docs/BACKLOG.md](./docs/BACKLOG.md) | [docs/BACKLOG.zh-CN.md](./docs/BACKLOG.zh-CN.md) |
| **研发协作与开源安全规范** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **远程构建与发布细则** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |

---

## 官网、下载与开源协议

* **官网与安装包下载**：[https://fugue.ravokitor.com](https://fugue.ravokitor.com)
* **隐私与条款**：[隐私政策](https://fugue.ravokitor.com/privacy.html) · [服务条款](https://fugue.ravokitor.com/terms.html)
* **开源协议**：本项目基于 **Apache-2.0** 协议开源，详见 [LICENSE](./LICENSE)。
