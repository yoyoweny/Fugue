[English](./ROADMAP.md) | **简体中文**

# Fugue（赋格）分阶段研发演进路线图 (ROADMAP v5.0)

> **架构基准**：所有阶段严格围绕 [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) 定义的「三层主干 + 从属子系统 + 外围评测」架构推进。  
> **工程与开源安全规范**：所有代码实现、密钥脱敏与远程构建分工严格遵循 [AGENTS.zh-CN.md](./AGENTS.zh-CN.md)。

---

## Stage 0：工程骨架、开源安全防线与远程 CI 初始化

### 阶段目标
按三层架构初始化 Monorepo 包边界，建立零密钥泄漏防线，并打通远程 Linux 构建与 GitHub Actions CI 链路。

### 核心交付物
- [x] 初始化 `pnpm workspaces` Monorepo 结构（对齐 `ARCHITECTURE.zh-CN.md` 第 9 节目录映射）、严格 TypeScript 配置与脱敏 `.env.example` 模板。
- [x] 落地 `packages/protocol` 公共契约（携带 `{ projectId, agentId, runId }` 的多维 `EventEnvelope`、标准消息、工具与协同消息协议）。
- [x] 配置基于未入库 `.env.local` 驱动的远程同步测试脚本与 `.github/workflows/ci.yml`（类型检查、单元测试与自动密钥泄漏扫描）。

---

## Stage 1：Layer 3 运行时内核最小闭环与三大从属子系统

### 阶段目标
不借助任何黑盒框架，贯通 **Layer 3 运行时内核** 与其三大从属子系统（`3A 模型推理`、`3B 工具沙箱`、`3C 轨迹录制`）的单 Agent 最小闭环。

### 核心交付物
- [x] **从属子系统 3A（`packages/providers`）**：实现 `Model Registry`（支持用户配置 `effectiveContextLimit` 上下文甜品区）与 `OpenAICompatAdapter`（流式输出、思考块、原生 Tool Calling 与 Token 计量）。
- [x] **运行时内核（`packages/core`）**：实现无硬性轮次截断的无限轮状态机与 `Doom Loop Detector` 原地打转纠偏逻辑。
- [x] **从属子系统 3B（`packages/tools`）**：实现 `read_file`、精准局部块替换 `edit_file`、`search_files`、`run_shell` 及工作区根目录沙箱边界校验。
- [x] **从属子系统 3C 与无头 CLI（`packages/trace`, `packages/cli`）**：全链路原始请求/响应报文写入 `.jsonl` Trace，并通过命令行完成首个真实代码定位与修复闭环。

---

## Stage 2：四层防漂移上下文引擎与安全护栏

### 阶段目标
升级 Layer 3 运行时内核，使其具备数百轮交互、跨十余次压缩仍保持高注意力信噪比与目标零偏移的生产级稳定性。

### 核心交付物
- [x] **`Tier 0` 三锚点磁盘状态库**：持久化并自动重挂载项目规范文件、会话初始目标与硬约束原文锚点、结构化演进计划。
- [x] **`Tier 1` 滑动窗口负载归档器**：零推理调用开销归档陈旧大体积工具输出至 `.trace/artifacts/` 并替换为行号索引桩。
- [x] **`Tier 2` 七段式状态卡增量合并器**：精准在 `effectiveContextLimit - outputReserve` 触发增量合并（消除嵌套摘要失真），支持手动 `/compact`。
- [x] **`Tier 3` 分词偏差异常自愈器**：自动拦截 `413 / context_length_exceeded` 紧急归档合并并透明重试。
- [x] **前缀缓存对齐拼装器** + 补齐 **`AnthropicAdapter`** 与 **`GeminiAdapter`**。
- [x] **三级权限护栏**（`auto_allow` / `ask_user` / `deny`）、编辑前文件快照回滚与后置确定性校验 Hook。

---

## Stage 3：Layer 2 多项目隔离与同项目多 Agent 协同编排

### 阶段目标
交付 Layer 2 守护进程网关与协同编排中枢，实现“跨项目严格隔离、同项目多 Agent 互通并发”。

### 核心交付物
- [x] **本地守护网关与多项目注册表（`packages/orchestrator`）**：支持同时挂载多个独立 `Project Workspace`，强制隔离路径沙箱、SQLite 会话分区与锚点命名空间。
- [x] **默认独立 + 意图驱动动态结组系统（`Ad-Hoc CollabGroups`）**：项目内新建的所有 Agent 默认彼此独立、零上下文干扰；当用户向任意 Agent 用自然语言交代组队意图（如从 10 个 Agent 中点将 8 个组成含负责人、设计、多前端、多后端的开发组，留 2 个独立闲聊）时，通过轻量协作原语（`workspace_list_agents`、`collab_form_or_update_group`）动态组建局部协作组，并将自由角色职责锚定至组员 `Tier 0`（无死板角色枚举或硬编码禁写锁，保持模型 100% 灵活智商）。
- [x] **组级共享契约、任务 DAG 与自动解锁**：在 `CollabGroup` 作用域内共享设计/接口契约与自包含任务单，前置依赖达成时自动解锁唤醒下游成员。
- [x] **组级看板、定向 `@mention` 反应式唤醒与零 Token 停滞看门狗**：仅在同组成员内按点名精准唤醒（未入组独立 Agent 与未点名休眠组员零开销），全组静默停滞时自动脉冲唤醒组负责人。
- [x] **并发写协调器**：实现共享目录轻量协同的 `File Lease` 文件租约锁与重度并行模块的 `Git Worktree` 自动分支挂载管理。
- [x] **分级与时态版本化知识库（`packages/knowledge` — 从属子系统 3D 与 Layer 2 权限绑定）**：
  * 基于嵌入式 `SQLite (WAL) + FTS5 + 缓存连续 Float32Array 向量矩阵` 构建双路混合索引（< 10ms 冷启动懒加载、支持热切换 `OpenAI 兼容` / `Google Gemini` / `本地哈希` Embedding、纯 Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` 文档解析导入，以及后台低优先级 `SHA-256` 增量索引队列，确保前台零卡顿）。
  * 支持全局（企业级）与项目专属双层挂载、密级与模型信任域访问控制（`public` / `internal` / `confidential`），以及确定性时态版本族谱路由（`active` 现行规章硬过滤 vs. `superseded` 历史版本修订演变与 `asOfDate` 查询）与强制章节引用溯源。

---

## Stage 4：Layer 1 跨平台桌面端、Harness 透视面板与外部引擎桥接

### 阶段目标
交付完整的 Electron 45 跨平台桌面客户端、实时运行时透视面板、异构外部引擎混编桥接与云端多架构签名公证发布流水线。

### 核心交付物
- [x] **Electron 45 + React 19 桌面客户端（`apps/desktop`）**：
  * 零前置依赖内置 Chromium 156 与 Node 24（`ELECTRON_RUN_AS_NODE=1` Sidecar）、具备 ANSI 环形缓冲断线重连的持久化 `@lydell/node-pty` + `xterm.js` 终端、权限加固且支持浮层防闪烁快照的多标签 `WebContentsView` 浏览器，以及 fail-closed 系统钥匙串（`safeStorage`）AES-256-GCM 凭证保险箱。
  * 多项目工作区导航栏与快捷筛选、同项目多 Agent 并发拓扑与原生 Swarm 蜂巢视图、带脏检查保护的 `Git Worktree` 安全删除提示、多模态图片附件输入、流式对话视图与代码语法高亮，以及全局/项目知识库修订版本链与引用溯源卡片。
  * **右侧「Harness 运行时透视抽屉（Inspector）」**：实时查看甜品区填充水位、前缀缓存命中率、只读美元成本估算、按需惰性序列化的逐轮原始 JSON 报文与压缩前后对照。
- [x] **外部引擎桥接与 MCP 集成（`packages/bridges`, `packages/tools`）**：
  * 通过公开服务/CLI 协议实现 `OpenCode Bridge` 与 `Codex Bridge`（携带显式能力矩阵声明），支持在同一项目内与自研 Native Kernel 实例混编并发。
  * 接入标准 MCP Client。
- [x] **跨平台云端多架构发布流水线（`.github/workflows/release.yml`）**：自动完成 Apple `Developer ID` 签名与官方公证，下游统一合并多架构 `latest-mac.yml` 清单，发布 macOS（`arm64` + `x64`）`.dmg`/`.zip` 与 Windows `.exe`。

---

## Stage 5：独立外围自动化 Eval 套件与开源精品化打磨

### 阶段目标
通过外围自动化评测基准量化验证防漂移与多 Agent 协同表现，沉淀高含金量开源工程资产。

### 核心交付物
- [x] **外围自动化评测套件（`packages/evals`，可通过 `pnpm evals` 运行）**：覆盖多文件工程修复、长程跨多次压缩约束保真、时态知识库防幻觉与同项目多 Agent 协同评测，自动输出多维度 JSON/Markdown 评分报告。
- [ ] 完善中英双语开源文档体系、Inspector 交互演示与基于真实 Eval 数据的《Agent Harness 架构与调优实战》系列专题。
