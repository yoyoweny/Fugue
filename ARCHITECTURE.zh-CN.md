[English](./ARCHITECTURE.md) | **简体中文**

# Fugue（赋格）系统技术架构与底层工程规范 (v5.1 · `0.8.0`)

> **文档定位**：本文不是功能梗概，而是面向系统架构师与核心开发者的**完整底层工程说明书**。阅读本文应当能够彻底看清：每一层进程如何通信、数据存在哪张表、流式状态机如何流转、不同大模型协议差异如何抹平、上下文如何精确计数与增量压缩、多项目多 Agent 如何并发防冲突，以及企业级时态 RAG 知识库从文档切片、向量化、双索引落盘到混合检索重排的每一步实现细节。  
> **原创性与理念边界**：在长程上下文治理与多智能体工作区交互上，本系统吸收了 **Claude Code** 与 **Google Antigravity** 的高维工程思路启发，但**绝非照搬任何现成实现**；所有协议、存储模型、防漂移合并算法与时态混合检索引擎均为面向异构多模型场景**从零独立正向设计**。

---

## 1. 系统宏观总架构（Top-Level Architecture）

运行时系统由自上而下单向依赖的 **3 个核心主干层** 构成（其中模型推理、工具沙箱、记忆轨迹、时态知识库均作为 **Layer 3 运行时内核的四大从属能力子系统** 受内核直接驱动），辅以一套独立在运行时外部的 **自动化评测基准套件（External Eval Suite）**：

```mermaid
flowchart TB
    subgraph L1["Layer 1: 客户端交互表现层 (Client & Presentation Layer)"]
        direction LR
        UI_WS["多项目与多 Agent 拓扑视图"] ~~~ UI_Chat["流式会话、Diff 审批与引用溯源视图"] ~~~ UI_KB["全局/项目知识库配置台"] ~~~ UI_Insp["Harness 运行时透视面板"]
    end

    subgraph L2["Layer 2: 工作区隔离与多 Agent 编排层 (Workspace & Orchestration Layer)"]
        direction LR
        OR_GW["本地安全守护网关 (HTTP JSON-RPC / SSE)"] ~~~ OR_Proj["多项目沙箱隔离、SQLite 存储与知识库权限网关"] ~~~ OR_Bus["项目内多 Agent 消息总线、共享黑板与并发锁"]
    end

    subgraph L3["Layer 3: Agent 核心运行时及四大从属子系统 (Agent Runtime & Subordinate Subsystems)"]
        direction TB
        Kernel["运行时内核 (Runtime Kernel): 无限轮流式状态机 · 四层防漂移上下文引擎 · 三级权限与确定性校验护栏 (含同层并列的外部桥接包装器)"]

        subgraph Subs["四大从属能力子系统 (无独立主动生命周期，作为 Ports & Adapters 受 Runtime Kernel 直接调度)"]
            direction LR
            SubA["3A. 模型注册表与多协议推理适配"] ~~~ SubB["3B. 核心工具集 / MCP / Worktree 沙箱"] ~~~ SubC["3C. 三锚点状态库 & JSONL Trace"] ~~~ SubD["3D. 时态版本化混合知识检索引擎"]
        end

        Kernel --> Subs
    end

    Eval["独立外围模块: 自动化评测套件 (packages/evals) — 从外部驱动 Layer 2/3 并审计 Trace 生成量化调优报告"]

    L1 ==>|"JSON-RPC 指令 & 多维 EventEnvelope (projectId / agentId / seq)"| L2
    L2 ==>|"项目作用域沙箱绑定、知识密级注入与并发 Agent 调度"| L3
    Eval -.->|"外部注入测试场景并校验落盘轨迹"| L2
```

### 四条全局设计准则
1. **多项目硬隔离，同项目多 Agent 并发互通**：`Project Workspace` 是严格的沙箱、存储与记忆租户边界；同一项目内多个 Agent 拥有各自独立的对话窗口，通过项目消息总线、共享黑板、文件租约锁与 `Git Worktree` 实现并发协作。
2. **连续无截断会话生命周期**：不设硬性对话轮数上限，也不设强行中断用户的配额封顶，支持数百至上千轮跨周期持续协作；通过前缀缓存对齐、零推理开销滑动归档与子代理上下文隔离保障高注意力信噪比与高 Token 利用效率。
3. **尊重异构模型物理规格的动态“甜品区”治理**：支持为不同厂商模型（128K 至数 M 窗口）在物理上限内配置有效上下文甜品区（`effectiveContextLimit`），精准用足甜品区后再触发增量合并压缩。
4. **高性能零重型中间件原则**：桌面客户端严禁捆绑 Docker、Python 运行时或重型独立向量数据库进程；所有持久化与混合检索均基于嵌入式单文件引擎与异步后台队列构建，确保应用毫秒级冷启动与满帧交互。

---

## 2. Layer 1：客户端交互表现层（Client & Presentation Layer）

### 2.1 内部架构与进程关系

```mermaid
flowchart TB
    Host["跨平台 Layer 1 客户端: Electron 45 桌面端 (Chromium 156 + 内置 Node.js 24) · Fugue Go 移动端 (Expo React Native) · 无头 CLI · 共享 @fugue/client-core"]

    Host --> Boot["Sidecar 守护进程管理器 (ELECTRON_RUN_AS_NODE=1 · 随机端口 + 256-bit 令牌 + safeStorage AES-256-GCM 保险箱密钥)"]
    Host --> NativeWB["嵌入式原生工作台 (4 主标签 变更/文件/终端/浏览器 · 零黑屏冻结帧与框选批注 · @lydell/node-pty + 按需加载 xterm.js · electron-updater)"]
    Host --> StoreUI["前端状态同步引擎 (POST /rpc + 单连接多路复用 SSE GET /events?scope=all · MessagePart[] 投影器 · 60fps 虚拟列表 · 可选端到端加密云中继)"]
    StoreUI --> Views["核心工作视图: 三态主画布 · 块级 Diff 保留/回滚 · 5 项精简设置 · 分级知识库 · 按需开启运行详情与 Swarm"]
```

### 2.2 关键技术实现细节

1. **Electron Sidecar 零前置依赖启动、OS 钥匙串保险箱与本地 HTTP/SSE 安全握手（防 CSRF / DNS 重绑定攻击）**：
   * 如果后台守护进程固定监听本机某个无鉴权端口（如 `localhost:3000`），用户浏览器里打开的任意恶意网页都可能通过跨站请求或 DNS 重绑定攻击连接本地 Agent 执行任意 Shell 命令。
   * **具体实现方案**：
     1. Electron 45 主进程启动时生成随机 32 字节（256-bit）`daemonToken`，并通过 Electron `safeStorage`（macOS 钥匙串 / Windows DPAPI / Linux libsecret）生成或解密持久化的 256-bit 主密钥注入 `FUGUE_VAULT_KEY`，随后直接利用 Electron 内置的 Node.js 24 运行时（`process.execPath` + `ELECTRON_RUN_AS_NODE=1`，**桌面用户零外部 Node.js 依赖**）拉起打包好的无头守护进程 `daemon.mjs`，绑定至 `127.0.0.1:0`（操作系统分配空闲随机端口）。
     2. `LocalProviderVault` 使用 `FUGUE_VAULT_KEY` 将 `provider-credentials.json` 加密为带完整性校验的 AES-256-GCM 信封（`{ version: 2, algorithm: 'aes-256-gcm', iv, tag, ciphertext }`，原子 `0o600` 写入），并在首次升级启动时将旧版明文 v1 凭证无损自动迁移至 v2 密文。
     3. Sidecar 就绪后向 `stdout` 输出单行启动信标：`{"port": 54321, "status": "ready"}`。
     4. 渲染进程运行在特权协议源 `fugue://app` 下（规避 `file://` 导致的 `Origin: null` 安全隐患），通过严格上下文隔离的 preload IPC（`window.fugueDesktop`）获取 `{ port, daemonToken }`，所有 `POST /rpc`（JSON-RPC 2.0）指令与单连接多路复用 SSE 事件流（`GET /events?scope=all&clientId=<id>`，彻底替代传统多连接 WebSocket）均携带 `Authorization: Bearer <daemonToken>` 请求头，并在网关层强制校验 `Origin` 白名单与回环 `Host` 头（非法来源直接返回 `HTTP 403 Forbidden`）。
2. **跨端共享内核（`@fugue/client-core`）、统一 `MessagePart[]`、嵌入式工作台与 60fps 虚拟化交互**：
   * **跨端共享内核（`packages/client-core`）与统一 `MessagePart[]`**：桌面端（`apps/desktop`）与移动端（`mobile/`，Expo React Native `Fugue Go`）共享同一套纯 TypeScript 逻辑，覆盖 Markdown AST 缓存与语法高亮、统一 Diff 解析与 `DiffHunkStateMachine`、端到端加密信封、SSE/RPC 传输、事件向 `MessagePart[]`（`TextPart` / `ReasoningPart` / `ToolPart` / `DiffPatchPart` / `PlanPart` / `ApprovalPart` / `ChoicePart` / `CitationPart`）的投影及 ACP 健康态派生。
   * **常驻 4 主标签右侧工作台（`变更 · 文件 · 终端 · 浏览器`）**：`画布预览`、`蜂群`、`运行详情` 仅在产出对应内容或开启「设置 → 高级与实验室」后动态呈现：
     * **块级 Diff（`变更`）**：基于 `parseUnifiedDiff` + `DiffHunkStateMachine`，支持单块 `保留 / 回滚`（`workspace.revertDiffHunk` + `4s` 可撤销轻提示）及悬停 `+` 行内批注直发 Agent。
     * **零黑屏多标签浏览器（`WebContentsView`）**：隔离 `persist:fugue-browser` 分区，通过预热 `browser:capture-preview` 冻结帧（`object-contain object-top`）彻底消除弹窗遮挡与拖拽改宽时的黑屏闪烁，并支持矩形框选裁剪高清 PNG + URL + 批注直插底部输入框。
     * **持久化多标签终端**：基于 `@lydell/node-pty` + 按需异步加载的 `@xterm/xterm`，切页与收起抽屉不断连保活，支持一键清屏及 `Cmd/Ctrl+Click` 点击报错 `path:line` 直跳 `文件` 高亮行。
   * **左下角静默后台更新（`electron-updater`）**：对接 GitHub Releases（`latest.yml` / `latest-mac.yml`），后台静默检查与下载，绝不弹中断模态框或抢切设置页；仅在下载就绪后于扁平 2 项侧栏底栏上方展示可忽略的单行轻提示。
   * **60fps 虚拟滚动与高可靠单连接复用 SSE**：`StreamDeltaBatcher`（前景 24ms / 背景 96ms 合批）结合按 Agent 引用稳定的 `messagesByAgentId` 与 `useWorkbenchSelector`/`useAgentMessages` 细粒度订阅，保障 `200+` 轮长对话 60fps 流畅滚动；单一全局复用 SSE（`GET /events?scope=all&clientId=<id>`）配合 `clientId` 旧连接驱逐、15 秒 `: ping` 心跳、35 秒死流看门狗与 `X-Fugue-Project-Cursors` + `session.getHistory` 补齐确保零丢消息。
3. **按需运行详情、原生 `Plan → Build` 与可选端到端加密云中继（`services/cloud`）**：
   * **运行详情（`HarnessInspectorDrawer`，默认收纳于「设置 → 高级与实验室」）**直接消费内核 `turn.llm_request` / `turn.llm_response` / `context.compacted` 事件，零前端猜测。
   * **原生 `Plan → Build` 与目录级会话授权**：`executionMode: 'plan' | 'build'` 强制只读规划并在显式 `PlanActionBar` 确认后再切换写入执行；三键审批卡（`允许一次` / `本次会话放行该目录` / `拒绝`）持久化目录白名单（`allowDirectoryScope`），且全程保持底部输入框解锁可随时插话纠偏。
   * **可选端到端加密云同步与宿主中继（`services/cloud`）**：工作区/会话同步数据在客户端完成端到端加密后再经云端中继，并支持移动端远程调用在线桌面宿主节点。
     * **`StateCard` 整卡单粒度 LWW 同步**：`conversation_state` 仅允许整卡 key `card:<convId>`（客户端与云端同步路由一律拒收旧分段格式 `card:<convId>:<section>`，并在加载 `cloud-state.json` 时自动清理残留分段键）。远端整卡在 LWW 胜出时经 public 级密级脱敏后直接原子覆盖本地卡片——由于 `AnchoredStateCard` 可由 `deterministic-state-card` 从规范消息账本零 LLM 确定性重算，整卡 LWW 并发覆盖绝不会丢失真实对话数据。
     * **会话删除不可复活（显式持久化 Tombstone 表 `deletedConversationIds`）**：独立会话 ID 为不可复用 UUID，删除即永久。客户端在 `PersistedCloudMetadata` 中显式持久化带上限的 FIFO 墓碑表（`deletedConversationIds`，上限 `5,000` 条，随账号切换/重置清空）；入站侧凡命中的 `conversation_meta` / `conversation_state` / `conversation_plan` 条目及 `message.*` / `conversation.created` 事件一律静默丢弃（不写磁盘、不重建 Agent、不改元数据且正常推进游标），出站侧亦严禁为已删会话入队或推送除 tombstone 与 `conversation.deleted` 外的任何 live 数据。

---

## 3. Layer 2：工作区隔离与意图驱动的动态多 Agent 协同层（Workspace & Intent-Driven Collaboration Layer）

> **核心设计理念——“默认独立，按需结组，靠原生智能听懂任意组织意图”**：  
> 在一个项目（`Project Workspace`）下，用户可能随手创建了 10 个甚至更多 Agent 会话——它们**默认全部是彼此独立、互不打扰的个体**，绝不会一创建就强制拉进同一个“大锅饭团队”。  
> 真正的团队协同完全由**用户的自然语言意图按需驱动**：例如用户在 10 个 Agent 中任选 1 个，用任意口语化的方式交代*“你来做项目负责人，拉上 A 和 B 做前端、C 做设计、D/E/F/G 四个做后端，你们八个组个开发组把这个系统做出来”*（而剩下的 2 个 Agent 用户只是用来随便聊聊天或问别的事）。被点将的 Agent 能够依靠自身推理能力完全听懂这套组织架构，仅将这 8 个指定成员拉入一个**局部动态协作组（`CollabGroup`）**高效配合，而未入组的 2 个独立 Agent 全程零感知、零上下文污染；同时不设死板的角色枚举或僵化的禁写硬锁，确保模型面对用户千变万化的调遣与中途变阵时始终保持最高灵性与智商。

### 3.1 多项目硬隔离与项目内“按需局部结组 + 独立会话并存”拓扑

```mermaid
flowchart TB
    GW["本地守护网关 (JSON-RPC 2.0 Method Router + Scoped Event Broadcaster)"]

    GW --> P_A["Project Workspace A (独立隔离域: /repo-a · 独立沙箱、存储与知识库权限)"]
    GW --> P_B["Project Workspace B (独立隔离域: /repo-b · 与 Project A 物理及逻辑完全隔离)"]

    subgraph Space_A["Project A 内部空间 (示例: 共 10 个 Agent — 8 个按用户口头指令动态结组，2 个保持独立闲聊)"]
        subgraph Group1["动态协作组 CollabGroup #1 (仅包含被用户点名的 8 个成员)"]
            BoardG1["组内专属共享空间: 成员角色约定 + 接口契约 + 任务 DAG + 组内 @mention 唤醒总线"]
            Lead["负责人 Agent (听懂指令自觉统筹需求、拆解与派单)"]
            Design["设计 Agent (UI/交互规范产出)"]
            FEs["前端组: 前端 Agent x2 (按页面/组件域并行)"]
            BEs["后端组: 后端 Agent x4 (按服务/模块域并行)"]

            Lead <--> BoardG1
            BoardG1 <--> Design
            BoardG1 <--> FEs
            BoardG1 <--> BEs
        end

        subgraph Standalone["未入组的独立 Agent (与协作组完全隔离，零看板噪音注入)"]
            Solo9["独立 Agent #9 (用户日常闲聊 / 独立问答)"]
            Solo10["独立 Agent #10 (临时技术调研 / 其他杂项)"]
        end

        SafetyNet["项目级底层物理安全网: 路径沙箱 + 文件乐观锁 (File Lease) + 按需 Git Worktree"]
    end

    P_A --> Group1
    P_A --> Standalone
    Group1 --> SafetyNet
    Standalone --> SafetyNet
```

### 3.2 核心数据库表结构设计（SQLite WAL 模式）

Layer 2 采用嵌入式 SQLite（开启 `WAL` 并发读写模式）。数据模型明确将**“独立 Agent 实例”**与**“按需动态组建的协作组（`CollabGroup`）”**解耦——一个项目下可以有任意多个完全独立的闲聊 Agent（不在任何组内），也可以同时存在一个或多个互不干扰的协作项目组：

```sql
-- 1. 项目隔离域注册表
CREATE TABLE projects (
  project_id          TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  workspace_root      TEXT NOT NULL UNIQUE,   -- 规范化后的真实绝对路径 (realpath)
  created_at          INTEGER NOT NULL
);

-- 2. 项目内 Agent 实例表 (默认均为干净独立的个体，不预设任何死板角色枚举)
CREATE TABLE agents (
  agent_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  display_name        TEXT NOT NULL,          -- 用户界面可见名称/别名 (如 'Agent-1', '订单重构主控', '闲聊助手')，方便用户口头点名或 @ 引用
  engine_type         TEXT NOT NULL,          -- 'native' | 'acp:claude-code' | 'acp:codex' | 'acp:gemini' | 'acp:dsh' | 'acp:opencode' | 'acp:custom:*'
  model_id            TEXT NOT NULL,
  isolation_mode      TEXT NOT NULL DEFAULT 'shared_tree', -- 'shared_tree' | 'git_worktree'
  worktree_path       TEXT,
  worktree_branch     TEXT,
  lifecycle_state     TEXT NOT NULL,          -- 'WAITING' (零开销待命) | 'WORKING' | 'AWAITING_APPROVAL' | 'PAUSED'
  created_at          INTEGER NOT NULL
);

-- 3. 按需动态建立的局部协作组 (仅当用户交代组队协作时才创建，支持同项目内多组并存)
CREATE TABLE collab_groups (
  group_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name                TEXT NOT NULL,          -- 如 '电商改版 8 人项目组'
  shared_goal         TEXT NOT NULL,          -- 本协作组的共同目标说明
  lead_agent_id       TEXT REFERENCES agents(agent_id), -- 当前由用户指定的统筹负责人 (可随时按用户指令更换或无中心对等协作)
  status              TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'archived'
  created_at          INTEGER NOT NULL
);

-- 4. 协作组成员与弹性角色职责表 (不设死板枚举，完整保留自然语言赋予的灵活角色定位)
CREATE TABLE collab_group_members (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  member_alias        TEXT NOT NULL,          -- 组内通信短呼号，如 'lead', 'designer', 'fe-1', 'fe-2', 'be-auth', 'be-order'
  role_directive      TEXT NOT NULL,          -- 自然语言角色职责约定 (如 '担任项目负责人，只负责跟用户对齐需求、拆解任务与验收，不亲自写业务代码')
  focus_scope         TEXT,                   -- 建议负责的模块或目录说明 (软性分工指引，非死板硬锁，随时可按指令调整)
  joined_at           INTEGER NOT NULL,
  PRIMARY KEY (group_id, agent_id),
  UNIQUE (group_id, member_alias)
);

-- 5. 组级共享任务依赖图 (仅对所属 group_id 内部可见)
CREATE TABLE blackboard_tasks (
  task_id             TEXT PRIMARY KEY,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  brief_context       TEXT NOT NULL,          -- 自包含任务背景与目标说明
  contract_refs_json  TEXT NOT NULL DEFAULT '[]', -- 关联的共享设计稿/接口契约文档路径
  acceptance_criteria TEXT NOT NULL,          -- 交付验收标准
  status              TEXT NOT NULL,          -- 'pending' | 'ready' | 'in_progress' | 'completed' | 'blocked'
  assignee_agent_id   TEXT REFERENCES agents(agent_id),
  depends_on_json     TEXT NOT NULL DEFAULT '[]', -- 前置 task_id 列表，全部完成后自动解锁并通知下游
  deliverable_summary TEXT,
  updated_at          INTEGER NOT NULL
);

-- 6. 组级协作看板与 @mention 定向消息流 (绝不泄露或打扰组外的独立闲聊 Agent)
CREATE TABLE board_messages (
  msg_seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  author_agent_id     TEXT,                   -- NULL 表示来自人类用户直接插话
  mentions_json       TEXT NOT NULL DEFAULT '[]', -- 定向唤醒目标 agent_id / member_alias 列表
  related_task_id     TEXT REFERENCES blackboard_tasks(task_id),
  content             TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

-- 7. 组员看板已读游标 & 8. 项目有序事件日志
CREATE TABLE agent_board_cursors (
  group_id            TEXT NOT NULL,
  agent_id            TEXT NOT NULL,
  last_read_msg_seq   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, agent_id)
);

CREATE TABLE event_log (
  project_id          TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  agent_id            TEXT NOT NULL,
  run_id              TEXT NOT NULL,
  event_type          TEXT NOT NULL,
  payload_json        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, seq)
);
```

### 3.3 意图驱动动态组队与高智商协同的四大核心机制

1. **零预设的“自然语言点将成团”（Intent-Driven Ad-Hoc Team Formation）**：
   * **极简协作原语替代死板表单**：系统不在 UI 上强迫用户填复杂的“团队编制配置表”，而是为每个 Agent 提供一套**按需激活的轻量协作原语工具**（`workspace_list_agents`、`collab_form_or_update_group`、`collab_assign_task`、`collab_post_board`）。
   * **真实运转链路还原**（以“项目内有 10 个 Agent，挑 8 个组队、留 2 个闲聊”为例）：
     1. 用户点开任意一个 Agent（如 `Agent-3`），用完全自由的自然语言交代（或配合客户端输入框 `@` 点选引用其他 Agent）：*“你当这个项目的负责人，别自己写代码；让 1 号和 2 号做前端，4 号做设计，5、6、7、8 这四个做后端，你们八个配合把新系统做出来。”*
     2. `Agent-3` 理解意图后，调用 `workspace_list_agents()` 查阅当前项目下的实例清单（核对名称/ID，倘若存在重名歧义则直接向用户追问确认一句），随即调用 `collab_form_or_update_group` 创建仅包含这 **8 个成员**的 `CollabGroup`，并将用户交代给每个人的角色定位写入 `collab_group_members.role_directive`。
     3. **独立会话完全零打扰**：未被点名的 `Agent-9` 和 `Agent-10` 不属于任何 `CollabGroup`，它们的上下文里**不会注入任何花名册或看板信息**，继续纯粹作为用户的私人闲聊或独立问答窗口。
2. **用 `Tier-0` 认知角色锚定取代“死板硬锁”（释放而非限制模型原生智商）**：
   * 为什么绝不能在代码层用死板的枚举（如固定只能有“前端/后端”或硬编码封死负责人的一切写文件权限）来管理角色？因为用户的表达与实战场景是无限丰富的——可能有 1 个设计 + 3 个前端 + 4 个按微服务拆分的后端 + 1 个架构师；用户也可能中途随口说一句：*“负责人你顺手把根目录那个配置文件改一下”*，或者 *“把后端 7 号抽调去帮前端写接口联调层”*。
   * **本系统的弹性方案**：一旦某个 Agent 加入 `CollabGroup`，它在该组内的**动态成员列表与自身 `role_directive`（角色职责约定）**即被挂载进该 Agent 的 `Tier-0` 锚点层：
     * 只要职责约定是“担任项目负责人，负责与用户对齐需求、拆解架构与统筹派单，不亲自下场写业务代码”，强大的大模型在每轮推理（哪怕跨越数百轮与多次压缩）都会**高度自觉地坚守负责人边界**，主动把编码活派给手下的前端与后端；
     * 而当用户临时下达例外指令或要求调整阵型时，它又能听懂人话、灵活变通或调用 `collab_form_or_update_group` 实时改组，**绝不会因为愚蠢的硬编码权限拦截而卡壳变笨**。
3. **大规模多角色并行配合：设计/多前端/多后端的契约对齐与精准 `@mention` 唤醒**：
   * 当组内同时存在多个前端（`fe-1`, `fe-2`）、多个后端（`be-1`..`be-4`）与设计（`designer`）时：
     * **设计/契约先行**：负责人与用户敲定需求后，可先唤醒 `@designer` 产出设计规范并组织后端负责人敲定共享接口契约文档（落盘至项目共享契约区），随后在 `blackboard_tasks` 中按模块或微服务域并行派发多张自包含任务单（例如 `be-1` 负责鉴权服务、`be-2` 负责支付服务、`fe-1` 负责结账流视图），并设置精准的前置依赖 `depends_on`。
     * **定向 `@mention` 反应式唤醒（零轮询、零群发噪音）**：组内成员通过 `collab_post_board` 在组看板沟通。只有被显式 `@mention` 的成员（如 `@be-2` 改完接口直接 `@fe-1` 对接，或任务完成后 `@lead` 报验）才会被事件总线从零开销的 `WAITING` 态精准唤醒；同组其他未点名成员及组外独立 Agent 均不消耗一分钱额外 Token，且用户可随时在组内直接插话指挥任意成员。
4. **组级零 Token 停滞看门狗（Group-Scoped Stall Watchdog）**：
   * 针对每个 `status = 'active'` 的 `CollabGroup`，后台纯代码巡检器若检测到**该组全体成员均已进入 `WAITING` 态、无待决人工审批、但该组 `blackboard_tasks` 仍有未完成事项**，自动向该组的 `lead_agent_id` 发送一条轻量唤醒脉冲（附未完任务快照），确保庞大团队在复杂依赖交接中绝不静默断链。

### 3.4 跨项目硬隔离与全项目底层物理防冲突安全网（Transparent Safety Net）

无论同项目下的多个 Agent 是在同一个协作组内并行、分属两个不同的协作组，还是独立会话碰巧操作代码库，底层都透明提供三道物理安全兜底（无需用户操心配置）：
1. **跨项目软链接安全沙箱校验（Symlink-Safe Canonical Sandbox）**：拼接路径后强制调用系统级 `fs.realpath` 解析所有软链接，严格锁定在当前 `projectId` 的 `workspace_root` 之内，并硬拦截 `.git/hooks`、`.git/config` 等执行逃逸路径，确保不同项目间 100% 物理隔离。
2. **同目录共享乐观锁（`File Lease + OCC`）**：每次 `read_file` 自动记录 `(agentId, path) -> lastReadSha256`；执行 `edit_file` 时获取毫秒级互斥租约并核对当前磁盘哈希。若两个后端 Agent 恰巧同时改到了同一个公共工具文件，后写入者不会静默覆盖前者的代码，而是收到 `STALE_FILE_STATE` 与最新行上下文，自动基于最新代码安全合入。
3. **按需 `Git Worktree` 物理分支隔离与脏检查保护**：针对大型重度并行开发任务，负责人或用户可为指定成员开启 `git_worktree` 隔离模式，自动挂载独立工作树分支并行编译测试，完成后经 `git merge-tree` 内存冲突预检汇总合入；切回 `shared_tree` 前自动检查未提交变更与未合并提交，未显式强制时拒绝误删工作区。
4. **持久化原生 Swarm 蜂巢会话与 O(1) SQLite 增量落盘**：将活跃 Swarm 拓扑、成员统计与 `#seq` 公告板记录持久化至 SQLite（`swarm_sessions`），守护进程重启后自动安全收敛中断会话。单 Agent 消息落盘采用 O(1) 增量 Upsert（零 `MAX(seq)` 全表扫描），`workspace.revertDiffHunk` 提供确定性单块 Diff 回滚与短时撤销令牌。

---

## 4. Layer 3：Agent 核心运行时内核（Runtime Kernel）

### 4.1 单轮与跨轮流式执行状态机

```mermaid
stateDiagram-v2
    [*] --> WAITING
    WAITING --> PREPARING_CONTEXT: 收到用户输入 或 同项目伙伴信箱消息
    PREPARING_CONTEXT --> ARCHIVING_TIER1: 挂载 Tier-0 锚点与知识目录地图
    ARCHIVING_TIER1 --> CHECKING_SWEET_SPOT: 静默归档早期大体积工具输出
    CHECKING_SWEET_SPOT --> COMPACTING_TIER2: 预估 Token >= TriggerThreshold
    CHECKING_SWEET_SPOT --> STREAMING_LLM: 预估 Token < TriggerThreshold
    COMPACTING_TIER2 --> STREAMING_LLM: 七段式状态卡增量合并完成

    STREAMING_LLM --> REACTIVE_HEALING_TIER3: 捕获 HTTP 413 / context_length_exceeded
    REACTIVE_HEALING_TIER3 --> STREAMING_LLM: 紧急强制归档压缩并透明重发

    STREAMING_LLM --> WAITING: 流式输出结束且无 tool_calls (本阶段交付完成)
    STREAMING_LLM --> DOOM_LOOP_CHECK: 解析并校验出结构化 tool_calls

    DOOM_LOOP_CHECK --> PAUSED: 连续重复报错越过阈值，挂起请求方向介入
    DOOM_LOOP_CHECK --> PERMISSION_GATE: 未命中死循环

    PERMISSION_GATE --> AWAITING_APPROVAL: 包含 ask_user 级别操作
    PERMISSION_GATE --> EXECUTING_TOOLS: 全部为 auto_allow (或对 deny 项直接生成拒绝回执)

    AWAITING_APPROVAL --> EXECUTING_TOOLS: 用户批准执行
    AWAITING_APPROVAL --> PREPARING_CONTEXT: 用户拒绝 (携带用户修正意见回流模型)

    EXECUTING_TOOLS --> POST_VERIFY_HOOKS: 工具执行与输出截断完毕
    POST_VERIFY_HOOKS --> PREPARING_CONTEXT: 附加 Lint/Typecheck 诊断并拉取最新信箱消息进入下一轮
```

### 4.2 流式分片解析、并行工具调度与 `Doom Loop` 算法细节

1. **流式 Tool Call JSON 增量拼装与容错自愈**：
   * 各厂商流式 SSE 接口并不是一次性返回完整工具参数，而是按几十字节一帧推送 `arguments_delta` 字符串碎片（如 `'{"path":'`、`'"src/in'`、`'dex.ts"}'`）。
   * 内核为每个 `tool_call_index` 维护独立字节累加器，在收到 `finish_reason = tool_calls` 后执行 JSON 解析与 Schema 校验。
   * **关键容错细节**：若模型在长参数输出时因引号未转义生成了非法 JSON，**绝不能抛出未捕获异常导致本轮崩溃**！内核会自动构造一条 `isError: true` 的标准 `tool_result` 返回给模型：`TOOL_ARG_SCHEMA_ERROR: 你生成的 JSON 参数在第 142 字符处语法错误（Unexpected token），请修正转义后重新调用`，大模型在下一轮即可 100% 自我修复。
2. **只读并发、写操作串行的工具调度器**：
   * 当模型在单轮同时发出多个工具调用（例如同时调用 4 次 `read_file` 和 1 次 `kb_search`）时，若工具元数据标记 `readOnly: true`，执行器通过 `Promise.all` 并行拉取以成倍缩短等待时间；一旦批次内包含 `mutating: true`（如 `edit_file`、`run_shell`），则严格按模型声明顺序串行审批与执行，保证文件系统因果一致性。
3. **死循环检测器（`Doom Loop Detector`）指纹算法**：
   * 维护长度 $K = 8$ 的最近工具调用滑动队列，每次调用计算规范化指纹：$F_i = \text{SHA256}(\text{toolName} \parallel \text{canonicalSortJson}(\text{args}))$。
   * 当同一指纹 $F$ 在窗口内出现第 **3** 次且均伴随错误回执（或工作区文件状态零变化）时，内核自动在当轮 `tool_result` 尾部追加高优系统纠偏指令；若第 **4** 次仍重复同一指纹，状态机平滑切入 `PAUSED` 并发出 `run.paused` 事件交由用户或主控 Agent 指引，绝不耗干用户配额。

### 4.3 四层防漂移上下文引擎：Token 校准、缓存对齐与增量合并算法

#### 1. 跨厂商动态自适应 Token 预估与甜品区触发计算
* **工程痛点**：OpenAI、Claude、Gemini、DeepSeek、千问各自使用不同的私有分词器（Tokenizer），在桌面客户端打包十几套重型分词词表会让体积暴增上百 MB；但纯按字符估算又会有 15%~25% 的误差。
* **自研动态校准估算器（Dynamic Calibrated Estimator）**：
  1. 本地采用极快（微秒级、零词表体积）的字节分类启发式初算函数 $\hat{T}_{\text{raw}}(text)$（区分 ASCII 代码符号、英文单词与 CJK 多字节汉字权重）。
  2. 为每个会话维护动态校准系数 $\alpha$（初始值 `1.05`）：每当第 $n$ 轮收到厂商 API 返回的精确真实输入用量 $T_{\text{actual}}^{(n)}$ 时，使用指数移动平均实时修正：
     $$\alpha^{(n)} = 0.7 \cdot \frac{T_{\text{actual}}^{(n)}}{\hat{T}_{\text{raw}}^{(n)}} + 0.3 \cdot \alpha^{(n-1)}$$
  3. 下一轮准备上下文时，校准预估值 $\hat{T} = \alpha \cdot \hat{T}_{\text{raw}}$ 误差可稳定收敛在 **3% 以内**！
  4. **精确压缩触发线**：读取用户在 `Model Registry` 为当前模型配置的甜品区上限 `effectiveContextLimit`，扣除单轮输出预留 `outputReserve = min(model.maxOutputTokens, 16384)`：
     $$\text{TriggerThreshold} = \text{effectiveContextLimit} - \text{outputReserve}$$
     仅当 Tier 1 归档后的 $\hat{T} \ge \text{TriggerThreshold}$ 时，才激活 Tier 2 增量合并。

#### 2. 四层机制底层数据结构与工作流程

* **Tier 0：三锚点磁盘状态库（永不参与压缩改写）**  
  存储于 `<projectData>/anchors/` 下，每次组包与每次压缩重建时直接从磁盘读取最新原文：
  1. `project-rules.md`：自动扫描工作区根目录及子目录规则文件（如 `AGENTS.md`）。
  2. `session-goal-anchor.json`：会话创建时的**初始需求原文**，以及对话中用户显式确认的**硬约束条款列表**（只增不减，逐字保留，绝不交给摘要模型二次改写）。
  3. `collab-group-snapshot.md`（仅当该 Agent 已加入某个 `CollabGroup` 时按需挂载；独立闲聊 Agent 不挂载此文件）：同步所属协作组的成员名册（`member_alias` 与各自 `role_directive`）、用户赋予本实例的角色职责锚点，以及组内关联的任务简报与接口契约引用——置于非缓存 **段 4（`dynamic_tail`）**，避免多 Agent 任务与看板动态更新导致段 1–3 前缀缓存雪崩。

* **Tier 1：滑动窗口负载归档器（零推理调用开销）**  
  * **保留热区**：最近 `R = 6` 个完整交互轮次内的所有工具输出保持原样不动（既保证当前排障细节 100% 完整，又避免修改近期消息破坏前缀缓存）。
  * **冷区置换**：对早于 `currentTurn - 6` 的历史 `tool_result`，若正文超过 `3,000` 字符（典型如读取了 600 行源码、大段 `grep` 列表或编译日志），系统检查其是否已落盘至 `.trace/artifacts/<callId>.log`，随后将内存消息中的正文置换为紧凑引用桩：
    ```text
    [Archived Tool Output | tool=read_file | path=src/core/engine.ts | lines=1-480 (18,420 chars)]
    Head Preview: 1: import { EventEnvelope } from '@fugue/protocol'; ...
    Tail Preview: 480: export default RuntimeKernel;
    -> Full output preserved at .trace/artifacts/call_9f82a.log. Re-invoke read_file with exact line range if needed.
    ```

* **Tier 2：七段式结构化状态卡增量合并算法（解决跨数十次压缩失真）**  
  * **传统方案为什么会漂移**：传统压缩是把 `[上次的摘要 + 新增的 30 轮对话]` 一起喂给模型说“请重新总结全文”。每总结一次就像复印机复印一次复印件，5~10 次压缩后早期的文件路径、排错结论和边界条件全部模糊丢失。
  * **本系统增量合并流程**：
    1. 确定切分点 `cutIndex`：保留末尾占甜品区约 `25%` 预算的最近完整对话轮次（`Recent Verbatim Tail`）不压缩，保证切分点绝不劈开配对的 `assistant(tool_call)` 与 `tool_result`。
    2. 将切分点之前、上次切分点之后的**新增溢出区间 `DeltaTurns`** 与**上一版结构化状态卡 `PrevStateCard`（JSON）** 输入专门的增量合并提示词。
    3. 强制输出严格遵循 Schema 的 **7 槽位状态卡 `NextStateCard`**：
       ```typescript
       export interface AnchoredStateCard {
         compactionGeneration: number;            // 第几次增量合并 (如 Gen 12)
         slot1_goalAndHardConstraintsRef: string[]; // 与 Tier-0 锚点对齐的核心子目标完成度映射
         slot2_architecturalConsensus: string[];  // 已敲定的技术选型、数据结构与模块边界契约
         slot3_modifiedFilesLedger: Array<{       // 精确文件账本（禁止模糊概括，必须保留真实路径与符号）
           path: string;
           symbolsChanged: string[];
           changeSummary: string;
         }>;
         slot4_ruledOutHypothesesAndFixes: Array<{ // 已踩过的坑与已证伪路径（防重蹈覆辙的核心槽位！）
           issue: string;
           failedAttempt: string;
           rootCauseOrResolution: string;
         }>;
         slot5_keyUserDirectivesVerbatim: string[]; // 过程中用户关键转向指令的原话短摘录
         slot6_currentActiveFocus: string;        // 压缩触发瞬间正在推进的具体步骤
         slot7_pendingNextSteps: string[];        // 有序待办队列
       }
       ```
    4. **活跃工作上下文重水合（Workspace Re-Hydration）**：合并完成后，系统自动扫描 `slot3_modifiedFilesLedger` 中最近活跃的最多 3 个文件，若它们不在保留的 `Recent Verbatim Tail` 中，自动读取其最新头部签名/最近变更片段附加在状态卡之后，使 Agent 压缩后无需重新盲搜即可无缝接续编码。

* **Tier 3：分词偏差异常自愈器**  
  当某厂商接口因特殊多模态 Token 或思考块计数差异返回 HTTP `400/413 context_length_exceeded` 时，适配器抛出标准类型异常 `ContextOverflowError`；内核立即将当前保留热区轮次减半执行一次紧急 `Tier 1 + Tier 2` 收缩，并在同一调用栈内透明重发请求，前端仅在 Inspector 记录一次 `context.healed` 事件，对话零中断。

#### 3. 前缀缓存（Prompt Caching）严格字节对齐布局
为确保 Anthropic（节省 90% 缓存读取开销）、OpenAI、DeepSeek、千问与 Gemini 的前缀缓存高命中，发往适配器的 `CanonicalRequest` 严格固定如下 4 段顺序，严禁在前 3 段插入动态时间戳或随机数：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 段 1 [全局静态前缀]: 核心 System 指令 + 确定性排序的 Tools JSON Schema   │ <-- Cache Breakpoint 1
├─────────────────────────────────────────────────────────────────────────┤
│ 段 2 [项目与会话锚点]: Tier-0 项目规范 + 目标硬约束锚点 + 知识库目录地图 │ <-- Cache Breakpoint 2
├─────────────────────────────────────────────────────────────────────────┤
│ 段 3 [压缩状态卡]: Tier-2 七段式增量状态卡 (仅在触发压缩的那一轮变更一次) │ <-- Cache Breakpoint 3
├─────────────────────────────────────────────────────────────────────────┤
│ 段 4 [动态活跃尾部]: 未压缩的近期完整交互轮次 + 最新同伴协同消息与状态   │ (每轮仅尾部追加，前缀 100% 命中缓存)
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Layer 3 四大从属能力子系统深度技术方案

### 5.1 从属子系统 3A：模型注册表与异构协议深度适配（`packages/providers`）

接入国内外数十家模型绝不只是换个 `baseURL`——真正的工程难点在于**多轮工具调用时的推理思考块（Reasoning/Thinking）回传协议差异**与 **Schema 方言清洗**：

1. **跨厂商推理块（Thinking / Reasoning）与签名回传兼容矩阵**：
   * **Anthropic Claude 系列**：开启 Extended Thinking 后，模型在调用工具前输出的 `thinking` 内容块带有一个加密的 `signature` 字段；下一轮将 `tool_result` 发回给 Claude 时，**必须原封不动将该 assistant 轮次的 `thinking` 块及 `signature` 原样带回**，否则 API 直接报 400 校验失败。我们的 `CanonicalMessage` 专门设有 `providerOpaqueMeta` 字段无损保存并在 `AnthropicAdapter` 中精确还原。
   * **Google Gemini 系列**：原生思考块带有 `thought: true` 标记及 `thoughtSignature`，同样在 `GeminiAdapter` 中无损往返透传，确保多步函数调用推理链不断裂。
   * **DeepSeek / 千问 Qwen / 智谱 GLM 等（OpenAI-Compatible 方言）**：流式增量通过非标字段 `delta.reasoning_content` 输出；在多步工具调用的同一子回合内需按各家规范回传或剥离历史轮次的 `reasoning_content`，适配器根据 `ModelProfile.dialect` 自动处理，同时强制注入 `stream_options: { include_usage: true }` 以拿到流式末尾的精确 Token 与缓存命中统计。
2. **Tool JSON Schema 自动降级清洗器（Schema Sanitizer）**：
   * 部分模型接口不支持 JSON Schema 中的联合类型 `anyOf`、`additionalProperties: false` 或深层递归 `$ref`。`providers` 层内置针对目标模型能力的 Schema 规范化编译器，在发包前自动展平与清洗，同时保持字段顺序完全确定性排序（防止 `JSON.stringify` 键序抖动导致整个工具列表的前缀缓存全部失效！）。

---

### 5.2 从属子系统 3B：核心工具集、进程组沙箱与 MCP（`packages/tools`）

1. **`edit_file` 三级容错匹配与写前快照（Copy-on-Write Snapshot）**：
   * 模型生成局部替换块 `{ target, replacement }` 时，常出现缩进多/少空格或行尾 CRLF/LF 差异。执行器按三步匹配：
     1. **Level 1 精确字节匹配**：检查 `target` 在文件中是否唯一出现（若出现 `> 1` 次，报错提示补充上下各 3 行上下文以唯一锁定位置）。
     2. **Level 2 行尾与缩进归一化匹配**：忽略 `\r\n` vs `\n` 差异及公共缩进偏移进行唯一性匹配，成功后自动按原文件缩进风格对齐写入。
     3. **Level 3 失败辅助诊断**：若仍未匹配，基于行级相似度定位最接近的目标行，在错误回执中直接附带该区域**最新带行号的 20 行真实源码**，使模型下一轮一次修正成功。
   * **原子写入与一键回滚**：写入前先将原文件备份至 `.trace/snapshots/<runId>/<seq>_<hash>`，随后写入同目录临时文件并调用 `fs.rename` 原子替换（避免写一半断电损坏源码），支持用户在界面一键回滚任意单步或整轮修改。
2. **`run_shell` 进程组隔离与防交互挂死机制**：
   * 使用独立进程组（POSIX `detached: true` + `kill(-pid, 'SIGKILL')`，Windows Job Object）启动命令：当命令超时或用户点击“中止”时，**连同其派生的所有孙子进程（如后台编译子进程、测试服务器）一并干净清理**，绝不留僵尸进程占端口。
   * 默认注入非交互环境变量（`CI=true`, `GIT_TERMINAL_PROMPT=0`, `npm_config_yes=true`, `FORCE_COLOR=0`），防止命令弹出交互式询问密码或 `[Y/n]` 导致后台永久卡死。
   * 输出流采用**双端环形缓冲区（头部保留 30% + 尾部保留 70%）**：超长构建输出完整流式落盘至 `.trace/artifacts/`，返回给模型的正文控制在预算上限内且保留最关键的尾部报错栈。

---

### 5.3 从属子系统 3C：全链路 JSONL Trace 引擎（`packages/trace`）

* 按 `<projectData>/traces/<agentId>/<runId>.jsonl` 以 Append-Only 方式逐行写入。每一行均为自描述 JSON 对象，记录：① 实际发往 HTTP 接口的脱敏请求体（自动掩码 `Authorization` 等敏感头）与缓存断点；② 模型原始流式合并响应、TTFT 首字延迟、总耗时与 Token 明细；③ 工具入参、退出码、耗时与快照路径；④ 每次 Tier 1 归档与 Tier 2 状态卡合并的前后完整快照。

---

### 5.4 从属子系统 3D：企业与项目级时态混合知识库（RAG 完整底层技术方案，`packages/knowledge`）

> 本节彻底拆解知识库子系统的全部工程细节：**用什么存储引擎、建哪几张表、怎么切分文档才不丢语境、怎么算向量、为什么能识别新旧制度版本、怎么融合关键词与向量检索分数，以及为什么几万篇文档下客户端打开依然零卡顿**。

#### 1. 知识库双链路全景架构（后台异步摄入链路 vs. 在线毫秒级检索链路）

```mermaid
flowchart TB
    subgraph Ingest["链路一：后台低优先级异步摄入流水线 (Background Ingestion Worker — 零 UI 阻塞)"]
        RawDoc["原始知识源 (纯 Node 解析 .pdf / .docx / .html / .md / .txt · kb.ingestFile)"]
        HashChk["1. SHA-256 增量指纹比对 & 版本族谱状态流转 (旧版自动置为 superseded)"]
        Parser["2. 结构树解析与语义切块 (保留章节路径树 · 表格/代码块原子保护 · 头部语境注入)"]
        EmbedAPI["3. 可热切换 Embedding 向量化管线 (OpenAI 兼容 / Google Gemini / 本地哈希 · kb.updateEmbeddingConfig)"]
        AtomicWrite["4. SQLite WAL 单事务双索引原子写入 (元数据表 + FTS5 倒排表 + BLOB 向量表)"]

        RawDoc --> HashChk --> Parser --> EmbedAPI --> AtomicWrite
    end

    subgraph Query["链路二：在线高精度时态混合检索流水线 (Online Hybrid Retrieval — < 30ms 本地召回)"]
        QIn["Agent 发起检索 (kb_search / kb_history / kb_read_section)"]
        ACL["1. 前置硬过滤 (作用域 Global+Project · Agent 密级白名单 · 时态版本 status='active' 或 asOfDate)"]
        Lex["2A. 词法精确召回: SQLite FTS5 (BM25 算法 · 精准命中条款号/专有名词/错误码 -> Top-30)"]
        Vec["2B. 语义向量召回: InProcessBlobVectorIndex (单副本 Int8 LRU 缓存 + >=2,048 向量自动卸载 KnnWorkerPool 线程隔离 -> Top-30)"]
        Fusion["3. RRF 倒数秩融合算法 (+ 可选企业内网 Cross-Encoder Reranker 精排 -> Top-6)"]
        CiteOut["4. 章节树上下文拼装与强制溯源封装 (附文档名 / 版本号 / 生效期 / 章节路径 / 行号)"]

        QIn --> ACL
        ACL --> Lex
        ACL --> Vec
        Lex --> Fusion
        Vec --> Fusion
        Fusion --> CiteOut
    end

    AtomicWrite -.->|"共享单文件嵌入式知识库 (.sqlite WAL)"| ACL
```

#### 2. 为什么绝不捆绑独立向量数据库？嵌入式单文件双索引存储模型与内存账本

很多桌面 AI 软件卡顿的根源是在后台启动了 Chroma、Qdrant、Milvus Lite、原生 C++ 向量扩展（如旧版 `sqlite-vec`）或 Python `sentence-transformers` 进程，空载就要吃掉 `1.5 GB ~ 3 GB` 内存。本系统直接采用 **嵌入式 SQLite（WAL 模式）+ 内置 `FTS5` 全文检索引擎 + 零原生 C 依赖的 `InProcessBlobVectorIndex`**——在可插拔 `VectorIndexBackend` 接口下将 Int8 量化或 Float32 向量持久化为 SQLite `BLOB`，查询侧配备**单副本 Int8 量化 LRU 缓存（默认 `64 MiB` 上限）**与 **`SharedArrayBuffer` 零拷贝 `node:worker_threads` 线程隔离池（`KnnWorkerPool`，当候选向量 `≥ 2,048` 时自动异步卸载至工作线程扫描）**，确保大规模知识库检索完全不阻塞守护进程 HTTP/SSE 事件循环。同时内置纯 Node 文档解析器（`packages/knowledge/src/extractors/`），支持通过 `kb.ingestFile` 直接解析 `.pdf`（原生与 `FlateDecode` 流、`ToUnicode` CMap、UTF-16BE）、`.docx`（内置 `node:zlib` ZIP 与 OOXML 表格/标题转 Markdown）及 `.html`（最大 20 MiB），并通过 `kb.getEmbeddingConfig` / `kb.updateEmbeddingConfig` 实时热切换 `auto`、`openai-compat`、`gemini` 或 `hash` 向量模式（复用系统钥匙串凭证）：

* **真实资源占用测算（硬数据说话）**：
  * 假设一家企业或大型项目导入了 **5,000 篇制度与技术文档**，切分为 **100,000 个知识切片（Chunks）**，采用主流 `1024` 维 Embedding 模型：
  * 若使用 `int8` 标量量化向量（精度保留 > 99%），10 万条向量索引体积仅为 $100,000 \times 1024 \times 1\text{ Byte} \approx \mathbf{102\text{ MB}}$ 磁盘文件！
  * 客户端启动时，**只打开一个轻量文件描述符（耗时 `< 5 ms`，常驻内存 `< 15 MB`）**，绝不把 100 MB 索引全量读入内存；检索时依靠操作系统页缓存（`mmap` Page Cache）在 `10 ~ 25 ms` 内即可完成暴力/量化扫描召回！

* **核心 SQLite DDL 表结构设计**：

```sql
-- 1. 知识库集合表（严格记录绑定的 Embedding 模型与维度，防止混用不同维度向量报错）
CREATE TABLE kb_collections (
  collection_id    TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  scope            TEXT NOT NULL,          -- 'global' (企业全局库) | 'project' (项目专属库)
  project_id       TEXT,                   -- global 时为 NULL，project 时绑定具体隔离域
  default_tier     TEXT NOT NULL,          -- 'public' | 'internal' | 'confidential'
  embedding_model  TEXT NOT NULL,          -- 如 'text-embedding-3-small' 或 'bge-m3'
  embedding_dim    INTEGER NOT NULL,       -- 如 1024 或 1536
  created_at       INTEGER NOT NULL
);

-- 2. 文档与时态版本族谱表（解决新旧规章制度演变溯源的核心表）
CREATE TABLE kb_documents (
  doc_id             TEXT PRIMARY KEY,
  collection_id      TEXT NOT NULL REFERENCES kb_collections(collection_id) ON DELETE CASCADE,
  lineage_id         TEXT NOT NULL,        -- 【关键】同一项制度跨历史修订的恒定族谱 ID (如 'POL-DATA-SEC')
  title              TEXT NOT NULL,        -- 如 '企业数据跨境合规管理办法'
  version            TEXT NOT NULL,        -- 如 'v1.0', 'v2.0', 'v3.1'
  status             TEXT NOT NULL,        -- 'active' (当前现行) | 'superseded' (已被新版替代) | 'archived'
  effective_from     TEXT NOT NULL,        -- ISO 生效起始日 (如 '2026-03-01')
  effective_until    TEXT,                 -- ISO 失效日 (现行有效版为 NULL，被替代时自动填入新版生效日)
  supersedes_doc_id  TEXT REFERENCES kb_documents(doc_id), -- 指向上一版旧文档，构成完整单向版本链表
  change_summary     TEXT,                 -- 版本修订摘要（导入新版时自动对比生成或人工填写）
  access_tier        TEXT NOT NULL,        -- 'public' | 'internal' | 'confidential'
  source_uri         TEXT NOT NULL,
  file_sha256        TEXT NOT NULL,        -- 内容哈希，用于秒级跳过未变更文件的增量同步
  indexed_at         INTEGER NOT NULL
);
CREATE INDEX idx_kb_docs_temporal ON kb_documents(collection_id, status, access_tier, lineage_id);

-- 3. 结构化章节切片主表
CREATE TABLE kb_chunks (
  chunk_rowid      INTEGER PRIMARY KEY AUTOINCREMENT, -- 与 FTS5 及 kb_chunks_vec 的 rowid 严格一一映射
  chunk_id         TEXT NOT NULL UNIQUE,
  doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
  section_id       TEXT NOT NULL,          -- 所属完整章节节点 ID（供 kb_read_section 展开整节原文）
  section_path     TEXT NOT NULL,          -- 层级标题面包屑，如 '第三章 审批管理 > 3.2 跨境传输豁免条件'
  start_line       INTEGER NOT NULL,
  end_line         INTEGER NOT NULL,
  raw_content      TEXT NOT NULL,          -- 切片纯净原文
  contextual_text  TEXT NOT NULL,          -- 注入了文档名+版本号+面包屑前缀的增强文本（用于建 FTS 与算向量）
  token_count      INTEGER NOT NULL
);

-- 4A. FTS5 词法倒排索引虚拟表（采用 trigram / CJK 混合分词，专攻精确术语、编号、缩写匹配）
CREATE VIRTUAL TABLE kb_chunks_fts USING fts5(
  contextual_text,
  content='kb_chunks',
  content_rowid='chunk_rowid',
  tokenize='trigram'
);

-- 4B. 嵌入式 BLOB 向量索引表（InProcessBlobVectorIndex：支持 int8 标量量化或 float32 归一化向量）
CREATE TABLE IF NOT EXISTS kb_chunks_vec (
  chunk_rowid      INTEGER PRIMARY KEY REFERENCES kb_chunks(chunk_rowid) ON DELETE CASCADE,
  quant_type       TEXT NOT NULL CHECK (quant_type IN ('int8', 'float32')),
  dim              INTEGER NOT NULL,
  scale            REAL NOT NULL,
  embedding        BLOB NOT NULL
);
```

#### 3. 结构感知切块与“语境头注入”（彻底解决传统切片“断章取义”问题）

普通 RAG 按固定 500 字一刀切，经常把表格劈成两半，或者切出一段：*“必须在 24 小时内向合规委员会报备，逾期处罚标准见下表”*——既丢了主语（什么事要报备？），又把下表切到了下一块，检索准确率极低。本系统摄入流水线的切块规则如下：

1. **AST 结构优先切分**：将 Markdown / HTML / PDF（通过轻量版面标题识别）解析为章节树（`H1 -> H2 -> H3`）。优先在标题边界、段落边界切分，单块目标大小 **`400 ~ 750 Tokens`**，同章节相邻块保留 **`64 Tokens` 滑动重叠**。
2. **表格与代码块原子性保护**：Markdown 表格与围栏代码块视为不可破坏原子；若超大表格必须跨块切分，解析器会**在每一个子切片顶部自动复制表头行（Header Row）**，保证大模型读任何一片都不会看错列含义。
3. **语境头注入（Contextual Header Prepending）**：计算 Embedding 向量和写入 FTS5 前，系统自动为每个 `raw_content` 拼装结构化语境头生成 `contextual_text`：
   ```text
   [知识源: 企业数据跨境合规管理办法 | 版本: v3.1 (status=active, 2026-03-01起生效) | 章节: 第三章 审批管理 > 3.2 豁免条件]
   满足以下任一情形的研发测试脱敏数据，可走备案绿色通道免予前置安全评估：...
   ```
   这样无论用户搜文档名、版本号还是具体条款语义，命中精度都大幅跃升。

#### 4. 在线双路混合召回、RRF 倒数秩融合与时态版本路由算法

当 Agent 调用检索工具时，子系统 3D 按以下确定性步骤在 **30ms 量级**（纯本地召回）内完成高精度提取：

1. **第一步：构建安全与时态候选集（SQL 硬过滤，绝不靠大模型自己分辨权限和新旧）**  
   * **权限与作用域硬约束**：由 Layer 2 根据当前项目 `projectId` 与当前 Agent 所用模型的安全信任级别注入 `allowedTiers`（例如内网私有模型允许 `['public','internal','confidential']`，外部公有云/桥接模型仅允许 `['public','internal']`），SQL 层锁定 `doc_id` 白名单，越权切片在物理上零暴露。
   * **确定性时态路由**：
     * **默认模式（查现行制度）**：强制限定 `kb_documents.status = 'active'`。所有已被修订替代的旧版本（`superseded`）被彻底排除在召回池之外，**从物理上根绝“把去年废止的老规定当现行制度回答”**。
     * **历史时间截面模式（指定 `asOfDate = "2025-05-15"`）**：当用户问“去年 5 月那笔业务按当时的规定合不合规”时，SQL 过滤条件自动切换为 `effective_from <= '2025-05-15' AND (effective_until IS NULL OR effective_until > '2025-05-15')`，精准定位当时正在生效的那一版制度！
     * **版本演变对比模式（调用 `kb_history(lineageId)`）**：直接沿 `lineage_id` 拉取从 `v1.0 -> v2.0 -> v3.1` 的完整版本元数据链及变更章节做结构化 Diff。
2. **第二步：词法 BM25 + 语义向量双路并行 Top-K 召回**  
   * **词法路（FTS5 BM25）**：取满足过滤条件的 `Top-30` 切片及排名 $\text{rank}_{\text{lex}}(c) \in \{1..30\}$（确保专有编码如 `ISO-27701`、内部系统代号、精确条款号 100% 召回）。
   * **语义路（`InProcessBlobVectorIndex` + `KnnWorkerPool` 线程隔离 KNN）**：使用当前活跃 Embedding 提供商（`auto` / `openai-compat` / `gemini` / `hash`，带本地 LRU 查询向量缓存）编码查询；小规模作用域（`< 2,048` 向量）在单副本 Int8 量化缓存切片上直接完成微秒级扫描，大规模作用域（`≥ 2,048` 向量）自动通过 `SharedArrayBuffer` 零拷贝移交 `KnnWorkerPool`（`node:worker_threads`）并发计算，在不阻塞守护进程主线程的前提下召回 `Top-30` 切片及排名 $\text{rank}_{\text{vec}}(c) \in \{1..30\}$。
3. **第三步：倒数秩融合（Reciprocal Rank Fusion, RRF）与可选精排**  
   * BM25 的无界对数得分与向量余弦距离 `[0, 2]` 量纲完全不同，直接线性相加极不稳定。采用工业界最稳健的 **RRF 秩融合公式**（平滑常数 $k = 60$，默认词法权重 $w_{\text{lex}} = 1.0$、语义权重 $w_{\text{vec}} = 1.0$）：
     $$\text{Score}_{\text{RRF}}(c) = \frac{w_{\text{lex}}}{60 + \text{rank}_{\text{lex}}(c)} + \frac{w_{\text{vec}}}{60 + \text{rank}_{\text{vec}}(c)}$$
     （若某切片仅在其中一路召回，则另一路项记为 0；双路同时靠前命中的切片得分自然显著置顶。）
   * **可选 Cross-Encoder 重排（Rerank）**：若用户在设置中配置了 Reranker 端点（如企业内网 `bge-reranker-v2-m3` 或云端 Rerank API），系统取 RRF 融合后的 `Top-20` 送入 Reranker 做交叉注意力精排，截取最终最高置信度的 `Top-6`；若未配置 Reranker，则直接截取 RRF `Top-6`，零额外网络延迟。
4. **第四步：面向 Agent 的三把正交知识工具与强制溯源契约**  
   * 新建 Agent 时，`Tier 0` 仅挂载约 250 Tokens 的**可用知识库目录地图**（告知当前已挂载哪些全局企业库与项目库、涵盖哪些主题域），并开放以下 3 个正交工具：
     1. `kb_search({ query, scope?, lineageId?, asOfDate?, topK? })`：返回命中切片及完整溯源元数据（`docId`, `lineageId`, `title`, `version`, `status`, `effectiveFrom`, `sectionId`, `sectionPath`, `startLine`, `endLine`, `content`）。
     2. `kb_read_section({ docId, sectionId })`：当命中切片涉及复杂上下文或附注例外条款时，Agent 调用此工具无损读取该小节的**完整未切分原文**，避免断章取义。
     3. `kb_history({ lineageId })`：返回该项制度历次版本演进时间轴及任意两版之间的具体条款差异。
   * **引用输出约束**：当回答依赖知识库工具返回结果时，System Prompt 约定输出标准内联引用标记（如 `[[cite:docId#L45-L62]]`），Layer 1 前端自动将其渲染为可点击展开原文与版本状态的交互式溯源徽章。

---

## 6. 同层并列运行时：通用本地 ACP CLI 引擎适配器（`packages/bridges`）

* 基于公开 Agent Client Protocol (ACP) 与非交互 JSONL 流协议，内置 **5 款本地 CLI 引擎预设**（**`Claude Code`**、**`Codex`**、**`Gemini CLI`**、**`DSH CLI`**、**`OpenCode`**）及自定义 ACP 配置，统一封装为与 `Native Runtime Kernel` 接口一致的 `AgentRuntime` 实例：
  * **按需启用与结构化健康探测**：冷启动零静默扫描，按需输出明确健康态（`available` / `missing_binary` / `auth_required` / `timeout` / `disabled`）。
  * **输入/输出归一化**：绑定项目 `workspaceRoot` / `worktree_path`，将外部流事件归一化为标准 `EventEnvelope` 与 `MessagePart[]` 写入 Layer 2 `event_log` 与 Layer 3C Trace。
  * **安全与合规边界**：严格受制于 Layer 2 路径沙箱与知识库密级白名单，严禁读取第三方私密凭证文件或伪造外部身份。

---

## 7. 独立外围模块：自动化离线评测基准套件（`packages/evals`）

`packages/evals`（可通过 `pnpm evals` 运行）作为无需付费在线大模型的离线确定性基准套件，覆盖 4 组已落地测试集：
1. **上下文投影与压缩保真（`eval-context-projection.ts`）**：校验 Token 动态校准、Tier-1 负载归档、Tier-2 七段式增量合并与受限上下文预算下的硬约束保留。
2. **三阶段精准代码编辑（`eval-edit-file.ts`）**：校验精确子串匹配、缩进/换行归一化匹配与失败自愈诊断上下文。
3. **沙箱与安全边界（`eval-security-boundaries.ts`）**：校验规范路径沙箱、`.git/hooks` 写入拦截、符号链接越狱防护与知识库密级隔离。
4. **SQLite 读写延迟基准（`eval-sqlite-latency.ts`）**：压测 WAL 并发下 O(1) 增量消息写入与索引查询延迟。

*（注：接入外部在线大模型的端到端多轮打分评测作为可选外围能力，不强绑定于离线 CI。）*

---

## 8. 运行时故障诊断与调优矩阵（Diagnostics & Tuning Matrix）

| 运行时异常表象 | Inspector / Trace 精确排查字段 | 归属模块 | 底层根因分析与具体调优旋钮 |
| :--- | :--- | :--- | :--- |
| **超长会话经历十余次压缩后遗忘早期细节** | 检查 `context.compacted` 中 `AnchoredStateCard` 的 7 个槽位快照 | Layer 3 Kernel · Tier-2 合并器 | 若核心约束未进 `Tier 0` 则补充锚定；若早期排错被覆盖则调高 `slot4_ruledOutHypotheses` 最大条目保留上限 |
| **未达物理窗口上限但模型开始漏看指令或幻觉增加** | 观察出现质量劣化轮次的 `turn.llm_request.estimatedTokens` | Layer 3A · `Model Registry` | 已跨过该模型的有效注意力拐点，下调该模型配置的 `effectiveContextLimit` 甜品区阈值 |
| **首字响应慢（TTFT 高）、前缀缓存命中率低于 70%** | 比对相邻两轮 `turn.llm_request` 前 3 段字符串的字节级 Diff | Layer 3 Kernel · 前缀拼装 & 3A Schema | 检查静态系统提示是否混入动态时间或 `tools` JSON 键序是否发生非确定性抖动；缩短 Tier-1 归档热区轮数 `R` |
| **多步工具调用在推理模型上报 400 协议校验错误** | 查看 `turn.llm_request` 中上一轮 assistant 消息的 `providerOpaqueMeta` | Layer 3A · 协议适配器 | 核查 Claude `thinking.signature`、Gemini `thoughtSignature` 或 DeepSeek `reasoning_content` 是否在工具回传轮被遗漏 |
| **动态协作组配合脱节（负责人忘了分工定位、多前端/多后端接口不一致或互相干等）** | 检查 `collab_group_members.role_directive`、`blackboard_tasks.contract_refs` 与组内 `board_messages` 唤醒记录 | Layer 2 · 动态协作组编排层 | 核查用户口头赋予的职责是否已同步锚定至组员 `Tier-0`；强化跨端并行任务挂载共享契约文档；检查组级 `Stall Watchdog` 唤醒日志 |
| **同项目并发 Agent 改坏彼此代码** | 检查 `event_log` 中的 `STALE_FILE_STATE` 计数与模块边界重叠度 | Layer 2 · 物理防冲突安全网 | 引导负责人在派单 `focus_scope` 中划清模块边界；必须高频交叉修改公共代码时为对应成员启用 `git_worktree` 分支隔离 |
| **知识库问答漏掉精确制度编号或命中非预期章节** | 查看 `tool.finished (kb_search)` Trace 中的 `rank_lex`、`rank_vec` 与 RRF 得分 | Layer 3D · 时态混合知识引擎 | 专有名词漏检时调高 RRF 词法权重 $w_{\text{lex}}$（如从 `1.0` 提至 `1.4`）；上下文残缺时引导模型追加调用 `kb_read_section`；新旧混淆时核查旧文档 `status='superseded'` 及 `lineage_id` 绑定 |

---

## 9. Monorepo 代码仓库目录映射与结构治理（`v0.8.0` · 零结构债务）

* **全仓零结构债务（`scripts/check-structure.mjs`）**：`packages/**`、`apps/desktop/**`、`mobile/**` 与 `services/cloud/**` 全部生产源码严格执行 `≤ 450L` 硬门禁（目标 `≤ 400L`），**豁免债务台账已清零至 `0` 条**（`scripts/structure-debt-allowlist.json`），强制执行单向三层依赖边界（`apps/desktop` 与 `mobile` 仅允许引用 `@fugue/protocol` 和 `@fugue/client-core`），且清零所有旧占位域名。
* **开源防泄密与协作纪律（`AGENTS.zh-CN.md`、`scripts/check-hygiene.sh`）**：每次同步/验证前自动扫描密钥、内网 IP 与个人宿主路径；本地工作区保持纯源码（构建与单测通过 `scripts/remote-dev.sh` 与 `scripts/pve-release.sh` 卸载至构建机）；团队协作 AI 代理永久禁止调用 Antigravity `swarm` 工具（区别于 Fugue 产品内置 `/swarm` 协同功能）。
* **双端打包与签名状态（`0.8.0`）**：Electron 45.7.0 安装包已通过 Windows x64（`Fugue-0.8.0-x64-setup.exe` + `.blockmap`，ASAR 内实测 `node:sqlite` 与 `@lydell/node-pty` 通过；未配置 `CSC_LINK` 时默认产出未签名包）与 macOS arm64（`Fugue-0.8.0-arm64.dmg`/`.zip` + `.blockmap`；已接入 Apple Developer ID 签名与 `notarytool` 公证流水线，非交互 SSH 钥匙串锁定态下自动产出未签名预览包）真实构建验货。

```text
Fugue/
├── README.md / README.zh-CN.md             # 项目总览 (默认英文 / 可切换简体中文)
├── ARCHITECTURE.md / ARCHITECTURE.zh-CN.md # 系统技术架构与底层工程规范 (中英双语)
├── ROADMAP.md / ROADMAP.zh-CN.md           # 分阶段研发演进路线图 (中英双语)
├── AGENTS.md / AGENTS.zh-CN.md             # 全局工程边界、防泄密与协作规范 (中英双语)
├── docs/DESIGN.md (.zh-CN.md)              # 桌面端 v1.0 扁平温润中性设计系统 (中英双语)
├── docs/design/desktop-v1-spec*.md         # 桌面端冻结交互视觉红线与终审门禁 (中英双语)
├── docs/CONTRIBUTING.md (.zh-CN.md)        # 远程构建、开源脱敏与签名公证细则 (中英双语)
├── scripts/                                # check-structure.mjs、check-hygiene.sh、remote-dev.sh、pve-release.sh
├── apps/
│   └── desktop/                            # [Layer 1] Electron 45 + React 19 桌面端 (内置 Node 24 Sidecar、60fps 虚拟列表、4 主标签工作台、5 项设置)
├── mobile/                                 # [Layer 1] Fugue Go Expo React Native 移动端 (局域网渐进 SSE + 云端加密中继、共享 @fugue/client-core)
├── services/
│   └── cloud/                              # [可选云同步] 端到端加密同步库、OAuth/邮箱认证与宿主节点中继服务
└── packages/
    ├── protocol/                           # [公共契约] JSON-RPC 帧 / EventEnvelope / MessagePart[] / ExecutionMode / KB 类型定义
    ├── client-core/                        # [跨端共享内核] Markdown AST 与高亮 / 统一 Diff + HunkStateMachine / E2EE 加密 / 传输 / 投影 / ACP 健康态
    ├── orchestrator/                       # [Layer 2] 鉴权守护网关 (POST /rpc + 复用 SSE) / O(1) SQLite WAL / 邮箱 / 租约与 Worktree / 单块 Diff 回滚
    ├── core/                               # [Layer 3 Kernel] 流式状态机 / Plan->Build / Doom Loop / 动态校准四层上下文引擎
    ├── providers/                          # [Layer 3 子系统 3A] Model Registry / 思考签名无损往返适配器 / Schema 确定性清洗器
    ├── tools/                              # [Layer 3 子系统 3B] 三级匹配 edit_file + 快照回滚 / 目录级会话放行 / 进程组隔离 run_shell / MCP Client
    ├── trace/                              # [Layer 3 子系统 3C] Tier-0 三锚点磁盘库 & 全链路脱敏 JSONL Trace 引擎
    ├── knowledge/                          # [Layer 3 子系统 3D] 结构化切块 / SQLite FTS5 + InProcessBlobVectorIndex + KnnWorkerPool (worker_threads) + RRF 时态知识库
    ├── bridges/                            # [Layer 3 并列运行时] 5 预设通用本地 ACP CLI 引擎适配器与健康探针
    ├── cli/                                # [Layer 1] 无头终端交互与自动化脚本客户端
    └── evals/                              # [独立外围模块] 离线确定性基准套件 (上下文投影、edit_file、安全边界、SQLite 延迟)
```
