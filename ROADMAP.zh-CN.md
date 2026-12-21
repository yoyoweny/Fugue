[English](./ROADMAP.md) | **简体中文**

# Fugue（赋格）分阶段研发演进路线图 (ROADMAP v5.1 · `0.8.0`)

> **架构基准**：所有阶段严格围绕 [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) 定义的「三层主干 + 从属子系统 + 跨端共享内核」架构推进。  
> **工程与开源安全规范**：所有代码实现、密钥脱敏、零债务结构门禁、远程构建与团队禁用 Swarm 纪律严格遵循 [AGENTS.zh-CN.md](./AGENTS.zh-CN.md)。

---

## Stage 0：工程骨架、开源安全防线与远程 CI 初始化

- [x] 初始化 `pnpm workspaces` Monorepo 结构、严格 TypeScript 配置与脱敏 `.env.example` 模板。
- [x] 落地 `packages/protocol` 公共契约（`EventEnvelope`、统一 `MessagePart[]`、JSON-RPC 协议、`ExecutionMode` 与协同消息结构）。
- [x] 建立脱敏远程同步构建脚本（`scripts/remote-dev.sh`）、隐私密钥防泄漏门禁（`scripts/check-hygiene.sh`）以及自动化结构棘轮与三层边界门禁（`scripts/check-structure.mjs`）。

---

## Stage 1：Layer 3 运行时内核与三大从属子系统

- [x] **从属子系统 3A（`packages/providers`）**：`Model Registry`（支持按模型配置 `effectiveContextLimit`）、`OpenAICompatAdapter`、`AnthropicAdapter` 与 `GeminiAdapter`，支持推理思考签名无损透传与确定性工具 Schema 清洗。
- [x] **运行时内核（`packages/core`）**：无限轮流式状态机、`Doom Loop Detector` 纠偏、读并发/写串行工具调度器与原生 `Plan → Build` 执行模式门禁。
- [x] **从属子系统 3B（`packages/tools`）**：三阶段容错 `edit_file` 与编辑前快照回滚、进程组隔离 `run_shell`、目录级会话放行白名单与标准 MCP Client 集成。
- [x] **从属子系统 3C 与无头 CLI（`packages/trace`、`packages/cli`）**：脱敏 `.jsonl` 轨迹记录器、`Tier 0` 磁盘锚点库与无头命令行入口。

---

## Stage 2：四层防漂移上下文引擎与时态混合知识库

- [x] **四层防漂移上下文治理**：`Tier 0` 磁盘三锚点、`Tier 1` 零推理滑动负载归档、`Tier 2` 七段式状态卡增量合并（严格分离 Segment 2 静态前缀与 Segment 4 动态协同尾段）及 `Tier 3` HTTP `413`/溢出自愈。
- [x] **分级与时态混合知识库（`packages/knowledge`）**：基于嵌入式 `SQLite (WAL) + FTS5 + InProcessBlobVectorIndex`，提供单副本 Int8 量化 LRU 缓存（默认 `64 MiB`）与 `SharedArrayBuffer` 零拷贝 `node:worker_threads` 线程隔离检索（`KnnWorkerPool`，`≥ 2,048` 向量自动卸载）、纯 Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` 文档导入（`kb.ingestFile`）、实时热切换 Embedding 模式（`auto` / `openai-compat` / `gemini` / `hash`）、密级 ACL 与确定性时态版本族谱。

---

## Stage 3：Layer 2 多项目编排、ACP 桥接与云端端到端加密中继

- [x] **鉴权守护网关（`packages/orchestrator`）**：基于 `POST /rpc`（JSON-RPC 2.0）与单连接多路复用 SSE（`GET /events?scope=all&clientId=<id>`），实现 O(1) SQLite 增量消息写入、零 `MAX(seq)` 全表扫描、`File Lease` 文件租约锁、带脏检查保护的 `Git Worktree` 隔离、`workspace.revertDiffHunk` 单块回滚/撤销、原生 Swarm 断点恢复与意图驱动 `CollabGroups`。
- [x] **通用本地 ACP CLI 引擎（`packages/bridges`）**：内置 5 款本地 CLI 预设（`Claude Code`、`Codex`、`Gemini CLI`、`DSH CLI`、`OpenCode`），按需启用探测并提供结构化健康诊断。
- [x] **可选端到端加密云同步与宿主中继（`services/cloud`）**：提供跨设备端到端加密同步、OAuth 与邮箱验证码登录、设备配对及移动端远程宿主执行中继。

---

## Stage 4：Layer 1 跨平台客户端（桌面端 `v0.8.0` 与移动端 `Fugue Go`）

- [x] **跨端共享内核（`packages/client-core`）**：统一沉淀 Markdown AST/语法高亮、统一 Diff 解析与 `DiffHunkStateMachine`、端到端加密信封、SSE/RPC 传输、事件投影器与 ACP 健康态派生。
- [x] **Electron 45 + React 19 桌面客户端（`apps/desktop`）**：
  * 零前置依赖内置 Chromium 156 与 Node 24（`ELECTRON_RUN_AS_NODE=1` Sidecar 与 `daemon.mjs` 打包）、`safeStorage` AES-256-GCM 钥匙串凭证箱、静默后台 `electron-updater` 更新。
  * 全面对齐扁平克制设计规范（`docs/design/desktop-v1-spec.zh-CN.md`）：严格三态主舞台、基于 `MessagePart[]` 的 60fps 虚拟滚动、思考自动折叠与多工具聚合折叠、永不锁死的单层 `Plan / Build` 输入框、三键目录级审批停靠卡、严格 5 项左侧导览设置，以及常驻 4 主标签右侧工作台（`变更 · 文件 · 终端 · 浏览器`）含单块 Diff `保留 / 回滚`（`4s` 撤销）+ 行内批注、零黑屏冻结帧浏览器与框选裁剪批注、持久化多标签终端与 `path:line` 跳转。
- [x] **移动伴侣客户端（`mobile/`，Expo React Native `Fugue Go`）**：直连局域网渐进式 SSE 与云端端到端加密中继，复用 `@fugue/client-core`、移动端审批/Diff/语音输入体验，全量清零结构债务。

---

## Stage 5：全仓零债务重构、高负载压测与发布就绪

- [x] **全仓架构重构清债（Phase 0–5）**：彻底拆清 `packages/**`、`apps/desktop/**`、`mobile/**` 与 `services/cloud/**` 全部历史大文件（`scripts/structure-debt-allowlist.json` **清零至 `0` 条**，全仓生产文件严格 `≤ 450L`）。
- [x] **离线确定性评测套件（`packages/evals`，`pnpm evals`）**：已实现并稳定通过 6 组离线确定性评测用例，覆盖 4 大核心场景（上下文投影与压缩、三阶段 `edit_file` 精准编辑、沙箱与安全边界、SQLite 读写延迟，含场景清单/分位计算校验与端到端聚合套件运行）。*（外部在线大模型多轮打分评测仍作为可选外围能力维护。）*
- [x] **高负载耐久压测与真包验货**：完成 200+ 轮对话 / 4 并发 Agent / 20,000 知识切片高负载回归、双主题真实渲染核验，以及 Windows x64（`.exe` + ASAR 原生能力校验）与 macOS arm64（`.dmg`/`.zip`）真实构建验货。
- [ ] **正式代码签名与公开发布**：待解锁 macOS Apple Developer ID 签名/公证环境与 Windows 代码签名证书后，执行 `v0.8.0` / `v1.0` 正式公开发布，并补充交互式架构演练专题。

---

## Stage 6：跨智能体统一记忆与 ACP-First 全端架构（`Phase U1–U5`）

- [x] **Phase U1 — 共享契约、跨引擎交接内核与确定性状态卡**：完成 `@fugue/protocol` ACP/Sync 契约扩展、`@fugue/client-core/src/handoff/` 共享交接引擎、SQLite `session_engine_handles` 与结构化 ACP 账本，以及零 LLM 确定性 `AnchoredStateCard`。
- [x] **Phase U2 — 内存分档常驻进程池与防脑裂调度**：落地内存分档常驻 `AcpProcessPool`、`reuse_warm` / `delta_catchup` / `full_projection` 三态调度、`session/load` 恢复与动态 `set_model` / `set_config_option`，以及覆盖 `Rewind`、`Fork`、`Worktree`、`Compact` 的四类防脑裂句柄驱逐。
- [x] **Phase U3 — 内置最小权限 Loopback `/mcp/memory`**：实现内置回环只读 `/mcp/memory` 服务（5 个只读工具、单会话短时 SHA-256 令牌、宿主机钉死 `archivedArtifactPath` 白名单与符号链接防逃逸），配套 `ELECTRON_RUN_AS_NODE=1` 安全 Stdio 垫片（`mcp-memory-bridge.mjs`）。
- [x] **Phase U4 — 桌面端 v1.1 ACP-First UX 与 S1/S2 精简 E2EE 同步**：落地桌面端 v1.1 ACP-First 体验（选项 A 零越权冷启 + 选项 B 授权刷新、`DSH` 优先统一级联切换器、居中 `1px` 安静交接分隔与差异来源微标），并完成 S1 整卡 `card:<convId>` 单粒度 LWW 与 S2 永久 `deletedConversationIds` 不可复活墓碑机制。
- [x] **Phase U5 — 移动端 `Fugue Go` 统一线程、离线随身直连与四端联调收敛**：统一移动端 `conversationId` 线程、将转录本与状态卡迁出 `SecureStore` 至 `expo-file-system`、打造 `360dp` 单 Sheet 原地手风琴切换器、实现电脑离线随身直连无缝降级与联机自动回流、加固单飞云 Token 自动刷新与加密 Relay 防降级，完成四端（Android 真机 + 远端云 E2EE 中继 + 桌面 Daemon + 本地 ACP CLI）T1–T14 实战收敛与浅色/深色双主题真机实拍终审。
