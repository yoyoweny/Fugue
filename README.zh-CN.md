[English](./README.md) | **简体中文**

# ConsumAgent

**零黑盒框架、全链路可透视的 AI Agent Harness 核心运行时与多项目多智能体协同工作台。**

ConsumAgent 从第一性原理正向构建（拒绝引入重度黑盒 Agent 框架），将国内外异构大模型接口（OpenAI、Anthropic、Google Gemini、DeepSeek、千问 Qwen、MiniMax、智谱 GLM 及本地推理端点）与合规外部运行时桥接统一收纳进一套完全透明、可逐帧观测、可量化调优的跨平台桌面端与 CLI 环境。

---

## 核心特性

* **零黑盒原生内核 + Harness 实时透视面板**：原生状态机驱动，内置 **Harness Inspector** 抽屉，实时透视每一轮发往大模型的原始 JSON 报文、前缀缓存命中率、工具执行耗时与上下文压缩前后差异。
* **多项目严格隔离 + 同项目多 Agent 并发互通**：不同 `Project Workspace` 之间实现路径沙箱、SQLite 分区与记忆锚点的硬隔离；同一项目内部支持多 Agent 通过**项目级消息总线**、**共享黑板（Task DAG 与结构化产物）**、`File Lease` 文件租约锁与 `Git Worktree` 分支隔离实现高并发分工协同。
* **无限长程连续会话 + 四层防漂移上下文引擎**：无人工对话轮次上限与强制阻断锁；支持按模型自由配置有效上下文“甜品区”（`effectiveContextLimit`），配合 **Tier-0 三锚点磁盘状态库**、**Tier-1 零推理开销滑动负载归档**、**Tier-2 七段式状态卡增量合并**与 **Tier-3 溢出异常自愈**，跨越数百轮与十余次压缩依然保持目标零偏移。
* **自研内核与外部桥接混编协同**：支持在同一项目空间内将自研 Native Agent 与通过公开协议桥接的外部运行时（如 OpenCode 本地服务 / ACP、Codex CLI）并排混编分工。
* **全局/项目分级与时态版本化知识库**：支持企业全局级与项目专属级双层挂载、密级权限隔离、确定性时态版本链溯源（精准区分现行有效制度与历史修订演变），采用嵌入式 `SQLite FTS5 + Vector` 双路混合检索与后台静默增量索引，保证高准确率与客户端零启动卡顿。
* **外围量化评测闭环**：配备独立的 `packages/evals` 自动化基准套件，覆盖多文件工程修复、长程跨多次压缩约束保真与多 Agent 协同评测。

---

## 文档导航

| 文档主题 | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **系统技术架构规范** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **分阶段研发演进路线图** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **研发协作与开源安全规范** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **远程构建与发布细则** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |
