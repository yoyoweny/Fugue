**English** | [简体中文](./ARCHITECTURE.zh-CN.md)

# Fugue System Architecture & Low-Level Engineering Specification (v5.1 · `0.8.0`)

> **Scope of This Document**: Rather than a high-level feature summary, this document serves as a **complete low-level systems engineering specification**. It details exact IPC handshakes, SQLite schemas, streaming state-machine transitions, cross-vendor LLM protocol normalizations, token calibration and incremental state-card compaction algorithms, multi-project concurrency locks, and the full end-to-end RAG pipeline (structure-aware chunking, embedding queuing, embedded dual indexing, temporal version lineage routing, and Reciprocal Rank Fusion).  
> **Originality & Conceptual Lineage**: Fugue draws high-level conceptual inspiration from **Claude Code** and **Google Antigravity** for long-horizon context governance and multi-agent workspace ergonomics, while **never copying or porting any existing implementation**. Every protocol, database schema, compaction merger, and temporal hybrid retrieval engine is **engineered independently from first principles** for heterogeneous multi-vendor models.

---

## 1. Macro System Architecture (Top-Level View)

The runtime comprises **3 unidirectional core layers**—where model inference adapters, sandboxed tools, disk anchor/trace writers, and the temporal knowledge engine operate as **four passive subordinate subsystems of the Layer 3 Runtime Kernel**—paired with a standalone **External Evaluation Suite**:

```mermaid
flowchart TB
    subgraph L1["Layer 1: Client & Presentation Layer"]
        direction LR
        UI_WS["Multi-Project & Agent Topology UI"] ~~~ UI_Chat["Streaming Chat, Diff Approval & Citations"] ~~~ UI_KB["Scoped Knowledge Manager"] ~~~ UI_Insp["Harness Runtime Inspector"]
    end

    subgraph L2["Layer 2: Workspace Isolation & Multi-Agent Orchestration Layer"]
        direction LR
        OR_GW["Authenticated Daemon Gateway (HTTP JSON-RPC / SSE)"] ~~~ OR_Proj["Multi-Project Sandbox, SQLite Store & KB Clearance ACL"] ~~~ OR_Bus["Intra-Project Agent Mailbox, Blackboard & Concurrency Locks"]
    end

    subgraph L3["Layer 3: Agent Runtime & Four Subordinate Subsystems"]
        direction TB
        Kernel["Runtime Kernel: Uncapped Streaming State Machine · 4-Tier Anti-Drift Context Engine · 3-Tier Permission & Verification Guardrails (plus peer External Runtime Bridges)"]

        subgraph Subs["Four Subordinate Capability Subsystems (Stateless/Passive — Driven Directly as Ports & Adapters by Runtime Kernel)"]
            direction LR
            SubA["3A. Model Registry & Protocol Adapters"] ~~~ SubB["3B. Core Tools, MCP & Worktree Sandbox"] ~~~ SubC["3C. Triple-Anchor Store & JSONL Trace"] ~~~ SubD["3D. Temporal Hybrid Knowledge Engine"]
        end

        Kernel --> Subs
    end

    Eval["Standalone External Module: Automated Eval Suite (packages/evals) — Drives Layer 2/3 externally & audits Traces"]

    L1 ==>|"JSON-RPC Commands & Multi-Dimensional EventEnvelope (projectId / agentId / seq)"| L2
    L2 ==>|"Project Sandbox Binding, KB Clearance Filter & Concurrent Agent Scheduling"| L3
    Eval -.->|"Injects Benchmark Scenarios & Audits Trace Outputs"| L2
```

### Four Global Design Mandates
1. **Hard Inter-Project Isolation, Concurrent Intra-Project Collaboration**: `Project Workspace` enforces strict filesystem, database, and memory isolation; inside a single project, multiple agents run in isolated conversation windows while collaborating concurrently via an event-driven mailbox, shared blackboard, file leases, and `Git Worktree` branches.
2. **Uncapped Continuous Session Lifecycle**: Zero artificial turn limits or disruptive hard quota cutoffs across hundreds or thousands of turns; high attention signal-to-noise ratio (SNR) and token efficiency are achieved structurally through byte-aligned prefix caching, zero-inference sliding payload archiving, and subagent context isolation.
3. **Model-Aware Dynamic "Sweet-Spot" Context Governance**: Allows per-model configuration of `effectiveContextLimit` within each model's physical `maxContextWindow` (128K to multi-M tokens), triggering incremental state merging strictly when that budget is reached.
4. **Zero-Heavy-Middleware Performance Guarantee**: Never bundles Docker, Python runtimes, or standalone vector database daemons inside the desktop app; all persistence and hybrid retrieval run on single-file embedded engines and low-priority background workers for sub-10ms cold startup and 60fps UI responsiveness.

---

## 2. Layer 1: Client & Presentation Layer

### 2.1 Process & Rendering Pipeline

```mermaid
flowchart TB
    Host["Cross-Platform Layer 1 Clients: Electron 45 Desktop (Chromium 156 + Built-in Node.js 24) · Fugue Go Mobile (Expo React Native) · Headless CLI · Shared @fugue/client-core"]

    Host --> Boot["Sidecar Daemon Supervisor (ELECTRON_RUN_AS_NODE=1 · Ephemeral Port + 256-bit Bearer Token + safeStorage AES-256-GCM Vault Key)"]
    Host --> NativeWB["Embedded Native Workbench (4-Tab Changes/Files/Terminal/Browser · Zero-Blackout Freeze-Frame + Region Annotation · @lydell/node-pty + Lazy xterm.js · electron-updater)"]
    Host --> StoreUI["Frontend State Sync Engine (POST /rpc + Multiplexed SSE GET /events?scope=all · MessagePart[] Projector · 60fps Virtualized Chat · Optional Cloud E2EE Relay)"]
    StoreUI --> Views["Core Workviews: 3-State Main Canvas · Block Diff Keep/Revert · 5-Tab Settings · Scoped KB Manager · Opt-In Run Details & Native Swarm"]
```

### 2.2 Low-Level Implementation Details

1. **Electron Sidecar Daemon Bootstrap, OS-Keychain Vault & Local HTTP/SSE Security (Anti-CSRF / Anti-DNS-Rebinding)**:
   * Listening on a static unauthenticated localhost port exposes local coding agents to cross-origin request forgery or DNS rebinding attacks from malicious browser tabs.
   * **Zero-Prerequisite Handshake & Transport Protocol**:
     1. On launch, the Electron 45 main process generates a cryptographic 32-byte (256-bit) `daemonToken`, provisions/loads a persistent 256-bit master key via Electron `safeStorage` (macOS Keychain / Windows DPAPI / Linux libsecret) as `FUGUE_VAULT_KEY`, and spawns the bundled `daemon.mjs` sidecar using Electron's built-in Node.js 24 runtime (`process.execPath` with `ELECTRON_RUN_AS_NODE=1` — zero external Node.js installation required) bound strictly to `127.0.0.1:0` (OS-assigned ephemeral port).
     2. `LocalProviderVault` encrypts `provider-credentials.json` at rest as an authenticated AES-256-GCM envelope (`{ version: 2, algorithm: 'aes-256-gcm', iv, tag, ciphertext }`, atomic `0o600` writes) and seamlessly migrates existing v1 plain-text vaults on startup.
     3. The sidecar prints a single readiness beacon `{ "port": 54321, "status": "ready" }` to `stdout`.
     4. The renderer loads from the privileged `fugue://app` origin (avoiding `file://` opaque origin pitfalls), retrieves `{ port, daemonToken }` through context-isolated preload IPC (`window.fugueDesktop`), and authenticates every `POST /rpc` (JSON-RPC 2.0) command and single-connection multiplexed SSE stream (`GET /events?scope=all&clientId=<id>` — replacing legacy per-project WebSockets) using `Authorization: Bearer <daemonToken>` plus strict `Origin` and loopback `Host` allowlist validation (`403 Forbidden` on mismatch).
2. **Shared Cross-Client Core (`@fugue/client-core`), Canonical `MessagePart[]`, Embedded Workbench & 60fps Virtualized UI**:
   * **Cross-Client Shared Core (`packages/client-core`) & Canonical `MessagePart[]`**: Desktop (`apps/desktop`) and Mobile (`mobile/`, Expo React Native `Fugue Go`) share a single pure-TypeScript core for Markdown AST caching & syntax highlighting, unified Diff parsing & `DiffHunkStateMachine`, E2EE envelope crypto, SSE/RPC transport, event projection into `MessagePart[]` (`TextPart`, `ReasoningPart`, `ToolPart`, `DiffPatchPart`, `PlanPart`, `ApprovalPart`, `ChoicePart`, `CitationPart`), and ACP health derivation.
   * **4-Primary-Tab Right Workbench (`Changes · Files · Terminal · Browser`)**: `Artifact`, `Swarm`, and `Run Details` render dynamically only when produced or enabled in `Settings → Advanced & Labs`.
     * **Block-Level Diff (`Changes`)**: Powered by `parseUnifiedDiff` + `DiffHunkStateMachine` with per-hunk `Keep / Revert` (`workspace.revertDiffHunk` + `4s` undo toast) and hover `+` inline comments sent directly to the Agent.
     * **Zero-Blackout Multi-Tab Browser (`WebContentsView`)**: Isolated `persist:fugue-browser` partition with proactive `browser:capture-preview` freeze-frame (`object-contain object-top`) preventing blackout flashes during modal occlusion or splitter drags, plus drag-region UI annotation cropping HD PNG + URL + note directly into the Composer.
     * **Persistent Multi-Tab Terminal**: Backed by `@lydell/node-pty` + lazy-loaded `@xterm/xterm` keeping sessions alive across tab switches and drawer collapses, with one-click Clear and `Cmd/Ctrl+Click` `path:line` navigation into `Files`.
   * **Quiet Background Auto-Update (`electron-updater`)**: Native GitHub Releases pipeline (`latest.yml` / `latest-mac.yml`) checks and downloads silently in the background without interrupting modals or forcing navigation to Settings—surfacing ready updates only as a quiet single-line bottom-left chip inside the flat 2-item sidebar footer.
   * **60fps Virtualized Streaming & Resilient Multiplexed SSE**: `StreamDeltaBatcher` (24ms foreground / 96ms background flush) paired with per-agent `messagesByAgentId` referential isolation and `useWorkbenchSelector`/`useAgentMessages` keeps long `200+`-turn threads at 60fps; single multiplexed SSE (`GET /events?scope=all&clientId=<id>`) enforces `clientId` socket eviction, 15s `: ping` heartbeats, 35s stale-stream watchdog, and `X-Fugue-Project-Cursors` + `session.getHistory` catch-up replay.
3. **Opt-In Run Details Inspector, Native `Plan → Build` & Optional Cloud E2EE Sync (`services/cloud`)**:
   * **Run Details (`HarnessInspectorDrawer`, opt-in under `Settings → Advanced & Labs`)** consumes exact kernel telemetry (`turn.llm_request`, `turn.llm_response`, `context.compacted`) without client-side guesswork.
   * **Native `Plan → Build` & Directory Grants**: `executionMode: 'plan' | 'build'` enforces read-only planning with explicit `PlanActionBar` confirmation before write execution; 3-button approval cards (`Allow Once` / `Allow Directory for Session` / `Decline`) persist directory-scoped grants (`allowDirectoryScope`) while keeping the bottom Composer unlocked for live steering.
   * **Optional Cloud E2EE Sync & Host-Node Relay (`services/cloud`)**: Encrypts synced workspaces/threads client-side before transit (`@fugue/client-core/crypto`) and relays remote RPC/SSE traffic between mobile clients and online desktop Host Nodes.
     * **Whole-Card Single-Granularity `StateCard` LWW**: Synced `conversation_state` items use strictly the whole-card key `card:<convId>` (legacy sectioned `card:<convId>:<section>` keys are rejected on both client and server and pruned from legacy state files on load). Winning remote whole cards atomically overwrite the local card after public-only clearance sanitization—because `AnchoredStateCard` is deterministically rebuildable from the canonical message ledger (`deterministic-state-card`), concurrent whole-card LWW overwrites never lose real user data.
     * **Permanent Conversation Deletion Tombstone Table (`deletedConversationIds`)**: Conversation IDs are immutable UUIDs, so deletion is permanent and non-resurrectable. Each client persists a bounded FIFO tombstone table (`deletedConversationIds`, capped at `5,000` entries, cleared on account switch / reset). Any inbound item (`conversation_meta` / `conversation_state` / `conversation_plan`) or event (`message.*` / `conversation.created`) referencing a tombstoned UUID is dropped without disk writes, agent creation, or metadata mutation while advancing the sync cursor normally; outbound staging likewise blocks all non-tombstone items and non-`conversation.deleted` events for deleted UUIDs.

---

## 3. Layer 2: Workspace Isolation & Intent-Driven Multi-Agent Collaboration Layer

> **Core Philosophy — "Standalone by Default, Ad-Hoc Team Formation by Natural-Language Intent"**:  
> Within a single `Project Workspace`, a user might create 10 or more agents for completely different reasons—**every agent starts as an independent, isolated conversational peer, never auto-bundled into a forced project-wide team**.  
> Team collaboration is **100% intent-driven and scoped**: for instance, the user can pick 1 of those 10 agents and explain in plain, free-form language: *"Act as the project lead for this overhaul—don't write the code yourself; pull in Agents 1 & 2 for frontend, Agent 4 for UI design, and Agents 5, 6, 7, 8 for backend services, and coordinate the eight of you to ship it"*—while keeping Agents 9 and 10 completely separate for casual Q&A or unrelated chats. Using lightweight collaboration primitives rather than rigid role enums or hardcoded write handcuffs, the chosen lead understands the user's arbitrary organizational intent, forms a scoped **Ad-Hoc Collaboration Group (`CollabGroup`)** containing only those 8 agents (leaving the other 2 untouched with zero roster noise), and orchestrates multi-role teamwork while preserving full native LLM intelligence and adaptability.

### 3.1 Multi-Project Isolation & Intra-Project "Ad-Hoc Groups + Standalone Peers" Topology

```mermaid
flowchart TB
    GW["Local Daemon Gateway (JSON-RPC 2.0 Router + Scoped Event Broadcaster)"]

    GW --> P_A["Project Workspace A (Isolated Domain: /repo-a · Dedicated Sandbox, Store & KB ACL)"]
    GW --> P_B["Project Workspace B (Isolated Domain: /repo-b · Strictly Isolated from Project A)"]

    subgraph Space_A["Project A Internal Space (Example: 10 Agents — 8 Dynamically Grouped by User Intent, 2 Standalone Chats)"]
        subgraph Group1["Ad-Hoc CollabGroup #1 (Scoped Strictly to the 8 User-Selected Agents)"]
            BoardG1["Group-Scoped Space: Natural-Language Role Directives + Contracts + Task DAG + @mention Wakeup Bus"]
            Lead["Lead Agent (Understands directive to focus on requirements, contracts & delegation)"]
            Design["Design Agent (UI/UX Specs)"]
            FEs["Frontend Pool: 2x Frontend Agents (Parallel View Domains)"]
            BEs["Backend Pool: 4x Backend Agents (Parallel Service Domains)"]

            Lead <--> BoardG1
            BoardG1 <--> Design
            BoardG1 <--> FEs
            BoardG1 <--> BEs
        end

        subgraph Standalone["Ungrouped Standalone Agents (Zero Group Board Noise Injected)"]
            Solo9["Standalone Agent #9 (Casual Chat / Ad-Hoc Questions)"]
            Solo10["Standalone Agent #10 (Independent Side Research)"]
        end

        SafetyNet["Project-Wide Physical Safety Net: Canonical Sandbox + File Lease (OCC) + On-Demand Git Worktree"]
    end

    P_A --> Group1
    P_A --> Standalone
    Group1 --> SafetyNet
    Standalone --> SafetyNet
```

### 3.2 Core Relational Schema (SQLite WAL Mode)

Layer 2 decouples **independent `agents`** from **on-demand `collab_groups`**—allowing any mix of standalone conversational agents and one or multiple concurrent collaboration groups inside the same project:

```sql
-- 1. Isolated Project Workspace Registry
CREATE TABLE projects (
  project_id          TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  workspace_root      TEXT NOT NULL UNIQUE,   -- Canonicalized realpath on disk
  created_at          INTEGER NOT NULL
);

-- 2. Project Agent Instances (Clean, independent peers by default — no rigid role enums)
CREATE TABLE agents (
  agent_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  display_name        TEXT NOT NULL,          -- Human-friendly label/name (e.g. 'Agent-1', 'Auth Chat') for natural reference or @-picker
  engine_type         TEXT NOT NULL,          -- 'native' | 'acp:claude-code' | 'acp:codex' | 'acp:gemini' | 'acp:dsh' | 'acp:opencode' | 'acp:custom:*'
  model_id            TEXT NOT NULL,
  isolation_mode      TEXT NOT NULL DEFAULT 'shared_tree', -- 'shared_tree' | 'git_worktree'
  worktree_path       TEXT,
  worktree_branch     TEXT,
  lifecycle_state     TEXT NOT NULL,          -- 'WAITING' (zero-cost idle) | 'WORKING' | 'AWAITING_APPROVAL' | 'PAUSED'
  created_at          INTEGER NOT NULL
);

-- 3. On-Demand Ad-Hoc Collaboration Groups (Created dynamically only when instructed; multiple groups can coexist)
CREATE TABLE collab_groups (
  group_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name                TEXT NOT NULL,          -- e.g. 'Checkout Revamp 8-Agent Squad'
  shared_goal         TEXT NOT NULL,
  lead_agent_id       TEXT REFERENCES agents(agent_id), -- User-designated coordinator (mutable at any time, or NULL for peer-only groups)
  status              TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'archived'
  created_at          INTEGER NOT NULL
);

-- 4. Group Membership & Natural-Language Role Directives (Supports arbitrary topologies & multi-instance roles)
CREATE TABLE collab_group_members (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  member_alias        TEXT NOT NULL,          -- Group-local handle e.g. 'lead', 'designer', 'fe-1', 'fe-2', 'be-auth', 'be-pay'
  role_directive      TEXT NOT NULL,          -- Free-form role & workflow charter understood from user instructions
  focus_scope         TEXT,                   -- Suggested module/directory ownership guidance (flexible, non-handcuffing)
  joined_at           INTEGER NOT NULL,
  PRIMARY KEY (group_id, agent_id),
  UNIQUE (group_id, member_alias)
);

-- 5. Group-Scoped Task Dependency Graph (Visible only to members of group_id)
CREATE TABLE blackboard_tasks (
  task_id             TEXT PRIMARY KEY,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  brief_context       TEXT NOT NULL,          -- Self-contained context & goal brief
  contract_refs_json  TEXT NOT NULL DEFAULT '[]', -- Shared design/API contract artifact paths
  acceptance_criteria TEXT NOT NULL,
  status              TEXT NOT NULL,          -- 'pending' | 'ready' | 'in_progress' | 'completed' | 'blocked'
  assignee_agent_id   TEXT REFERENCES agents(agent_id),
  depends_on_json     TEXT NOT NULL DEFAULT '[]', -- Auto-unblocks downstream tasks on completion
  deliverable_summary TEXT,
  updated_at          INTEGER NOT NULL
);

-- 6. Group-Scoped Collaboration Board & @mention Stream (Zero leakage to ungrouped standalone agents)
CREATE TABLE board_messages (
  msg_seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  author_agent_id     TEXT,                   -- NULL when posted directly by the human user
  mentions_json       TEXT NOT NULL DEFAULT '[]', -- Target agent_ids / member_aliases for reactive wakeup
  related_task_id     TEXT REFERENCES blackboard_tasks(task_id),
  content             TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

-- 7. Per-Member Board Cursors & 8. Monotonic Project Event Log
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

### 3.3 Four Core Mechanisms of Intent-Driven Ad-Hoc Collaboration

1. **Form-Free, Natural-Language Ad-Hoc Team Formation**:
   * Instead of forcing users through rigid "Team Configuration Wizards", every agent is equipped with **on-demand collaboration primitives** (`workspace_list_agents`, `collab_form_or_update_group`, `collab_assign_task`, `collab_post_board`).
   * **End-to-End Walkthrough (10 Agents -> 8 Grouped, 2 Standalone)**:
     1. The user opens any agent (say `Agent-3`) and describes the desired structure in natural language (optionally using UI `@`-mentions to reference specific peers): *"Take the project lead role here—don't code it yourself; bring in 1 and 2 on frontend, 4 on design, and 5, 6, 7, 8 on backend to build this together."*
     2. `Agent-3` calls `workspace_list_agents()` to resolve the referenced peers in the project (asking a quick clarifying question if names are ambiguous), then invokes `collab_form_or_update_group` to form a `CollabGroup` containing **only those 8 agents**, persisting each member's natural-language `role_directive`.
     3. **Zero Noise for Standalone Agents**: `Agent-9` and `Agent-10` remain ungrouped (`group_id` absent)—zero team rosters, zero board messages, and zero background wakeups ever touch their context windows.
2. **`Tier-0` Cognitive Role Anchoring Instead of Rigid Hardcoded Handcuffs**:
   * Hardcoding fixed role enums or absolute file-write bans cripples model intelligence when real-world workflows shift (e.g., 1 designer + 2 frontends + 4 microservice backends, or the user casually telling the lead mid-flight: *"Go ahead and tweak that root config line yourself"* or *"Move backend #7 over to help frontend"*).
   * **Intelligence-Preserving Design**: For members of an active `CollabGroup`, their group roster and natural-language `role_directive` mount automatically into `Tier-0` anchors. When `role_directive` specifies acting as non-coding coordinator focused on stakeholder alignment, requirement decomposition, and task dispatching, the model adheres to that discipline reliably across hundreds of turns and compactions—yet retains full native intelligence to adapt fluidly whenever the user changes instructions or restructures the team.
3. **Arbitrary Multi-Instance Role Coordination (Design + N Frontends + M Backends) & Targeted `@mention` Wakeups**:
   * Supports any cardinality of roles (`designer`, `fe-1`, `fe-2`, `be-1`..`be-4`). The lead coordinates design specs and shared API contracts first, then dispatches parallel self-contained tasks in `blackboard_tasks` with explicit `depends_on` edges.
   * Group communication flows through `board_messages` with **targeted `@mention` wakeups**: only explicitly mentioned teammates wake from zero-cost `WAITING` state (or receive incremental unread posts via `agent_board_cursors` on their next tick), while unmentioned teammates and ungrouped standalone agents incur **0 token overhead**.
4. **Group-Scoped Zero-Token Stall Watchdog**:
   * Monitors each active `CollabGroup` deterministically (zero LLM calls): if all members of a group enter `WAITING` with no pending human approvals while incomplete group tasks remain, the watchdog pulses that group's `lead_agent_id` with the stalled task snapshot to keep execution moving.

### 3.4 Inter-Project Hard Isolation & Project-Wide Physical Safety Net

Underneath flexible collaboration (whether two agents belong to the same `CollabGroup`, separate groups, or standalone sessions), Layer 2 transparently enforces three physical safeguards across the workspace:
1. **Symlink-Safe Canonical Sandbox Validation**: Resolves `fs.realpath` on every target path, guaranteeing strict containment within `projectId`'s `workspace_root` and blocking `.git/hooks` / `.git/config` escape vectors.
2. **Same-Tree Optimistic Concurrency (`File Lease + OCC`)**: Tracks `(agentId, path) -> lastReadSha256` on `read_file` and validates current disk hashes inside an atomic in-process `Lease(projectId, path)` mutex on `edit_file`, returning `STALE_FILE_STATE` with fresh surrounding lines if two agents touch the same shared file concurrently.
3. **On-Demand `Git Worktree` Branch Isolation with Dirty-Check Safety**: Allows heavy parallel tasks to mount isolated `git worktree` branches (`ca/<proj>/<alias>`) with `git merge-tree` conflict dry-runs prior to unified Diff review, and inspects uncommitted changes and unmerged commits before switching back to `shared_tree` (refusing unsafe removal unless explicitly forced).
4. **Persistent Native Swarm Sessions & O(1) SQLite Persistence**: Persists active Swarm topologies, worker telemetry, and sequential `#seq` board histories in SQLite (`swarm_sessions`), cleanly reconciling interrupted sessions across daemon restarts. Per-agent message upserts run in O(1) incremental writes with zero `MAX(seq)` full-table scans, while `workspace.revertDiffHunk` provides deterministic single-hunk rollback with short-lived undo tokens.

---

## 4. Layer 3: Agent Runtime Kernel

### 4.1 Per-Turn & Cross-Turn Streaming State Machine

```mermaid
stateDiagram-v2
    [*] --> WAITING
    WAITING --> PREPARING_CONTEXT: User Prompt or Peer Mailbox Wakeup
    PREPARING_CONTEXT --> ARCHIVING_TIER1: Mount Tier-0 Anchors & KB Catalog Map
    ARCHIVING_TIER1 --> CHECKING_SWEET_SPOT: Offload Stale Large Tool Payloads
    CHECKING_SWEET_SPOT --> COMPACTING_TIER2: Estimated Tokens >= TriggerThreshold
    CHECKING_SWEET_SPOT --> STREAMING_LLM: Estimated Tokens < TriggerThreshold
    COMPACTING_TIER2 --> STREAMING_LLM: 7-Slot Incremental State Card Merged

    STREAMING_LLM --> REACTIVE_HEALING_TIER3: HTTP 413 / context_length_exceeded Caught
    REACTIVE_HEALING_TIER3 --> STREAMING_LLM: Emergency Archive + Merge & Transparent Retry

    STREAMING_LLM --> WAITING: Stream End without tool_calls (Step Complete)
    STREAMING_LLM --> DOOM_LOOP_CHECK: Parsed & Validated Structured tool_calls

    DOOM_LOOP_CHECK --> PAUSED: Repeated Identical Failure Threshold Exceeded
    DOOM_LOOP_CHECK --> PERMISSION_GATE: No Loop Detected

    PERMISSION_GATE --> AWAITING_APPROVAL: Contains ask_user Operations
    PERMISSION_GATE --> EXECUTING_TOOLS: All auto_allow (or Immediate Denial Receipt for deny)

    AWAITING_APPROVAL --> EXECUTING_TOOLS: Approved by User
    AWAITING_APPROVAL --> PREPARING_CONTEXT: Rejected with User Steering Feedback

    EXECUTING_TOOLS --> POST_VERIFY_HOOKS: Execution & Output Ring-Buffering Complete
    POST_VERIFY_HOOKS --> PREPARING_CONTEXT: Append Lint/Typecheck Diagnostics & Drain Mailbox
```

### 4.2 Streaming Tool-Call Assembly, Hybrid Concurrency & `Doom Loop` Algorithm

1. **Fragmented Tool-Call JSON Assembly & Self-Healing Parse Recovery**:
   * Streaming SSE chunks emit partial JSON fragments (`arguments_delta`) indexed by `tool_call_index`. The kernel buffers fragments per index and validates against the tool's JSON Schema upon stream completion.
   * **Fault Recovery**: If an LLM emits malformed JSON (e.g., unescaped quote in a large code replacement), the kernel **never crashes the run**—it synthesizes an `isError: true` `tool_result` (`TOOL_ARG_SCHEMA_ERROR` with exact parse offset), enabling the model to self-correct on the immediate next turn.
2. **Read-Parallel, Write-Serial Tool Dispatcher**:
   * When a single turn emits multiple tool calls, tools marked `readOnly: true` (`read_file`, `search_files`, `kb_search`) execute concurrently via `Promise.all`; batches containing `mutating: true` (`edit_file`, `run_shell`) serialize strictly in declaration order behind approval checks.
3. **Doom Loop Fingerprinting**:
   * Maintains a sliding window of length $K = 8$ over normalized fingerprints $F_i = \text{SHA256}(\text{toolName} \parallel \text{canonicalSortJson}(\text{args}))$.
   * On the **3rd** identical failing fingerprint (or zero workspace diff), appends a system strategy-shift directive; on the **4th**, transitions cleanly to `PAUSED` requesting human or coordinator steering.

### 4.3 4-Tier Anti-Drift Context Engine: Dynamic Token Calibration, Cache Alignment & Incremental Merge

#### 1. Self-Calibrating Cross-Vendor Token Estimator & Trigger Formula
* Bundling dozens of vendor-specific tokenizer vocabularies bloats desktop binaries by >100 MB, whereas static character ratios drift by 15%–25%.
* **Dynamic Calibrated Estimator**:
  1. Computes a microsecond byte-class heuristic $\hat{T}_{\text{raw}}(text)$ weighting ASCII code tokens, English words, and multi-byte CJK glyphs.
  2. Updates a per-session calibration factor $\alpha$ (initialized to `1.05`) via exponential moving average against exact `usage.input_tokens` returned by the provider on turn $n$:
     $$\alpha^{(n)} = 0.7 \cdot \frac{T_{\text{actual}}^{(n)}}{\hat{T}_{\text{raw}}^{(n)}} + 0.3 \cdot \alpha^{(n-1)}$$
  3. Subsequent estimates $\hat{T} = \alpha \cdot \hat{T}_{\text{raw}}$ converge within **< 3% error** across any model.
  4. **Exact Trigger Threshold**: Given user-configured `effectiveContextLimit` and `outputReserve = min(model.maxOutputTokens, 16384)`:
     $$\text{TriggerThreshold} = \text{effectiveContextLimit} - \text{outputReserve}$$

#### 2. Low-Level Mechanics of Tiers 0–3

* **Tier 0: Triple-Anchor Disk Store (Exempt from Summarization)**  
  Persisted under `<projectData>/anchors/` and mounted verbatim on every turn:
  1. `project-rules.md`: Hierarchical repository rule files (`AGENTS.md`).
  2. `session-goal-anchor.json`: Verbatim initial prompt plus an append-only list of explicit user hard constraints—never paraphrased by summarization calls.
  3. `collab-group-snapshot.md` (mounted **only** if the agent belongs to an active `CollabGroup`; omitted for standalone agents): Live group roster (`member_alias` & natural-language `role_directive`), this member's agreed collaboration role, active group task briefs, and pinned contracts—placed inside uncached **Segment 4 (`dynamic_tail`)** so dynamic task/board updates never invalidate prompt-cached Segments 1–3.

* **Tier 1: Sliding-Window Payload Archiver (Zero Inference Cost)**  
  * Preserves all tool outputs verbatim inside the hot window of the most recent `R = 6` turns (protecting active debugging context and recent cache prefixes).
  * For turns older than `currentTurn - 6`, any `tool_result` exceeding `3,000` chars is persisted to `.trace/artifacts/<callId>.log` and replaced in memory with a deterministic stub containing byte/line counts, a 5-line head/tail preview, and the exact path for on-demand line-range re-reading.

* **Tier 2: 7-Slot Incremental State-Card Merger**  
  * **Eliminating Summary-of-Summaries Decay**: Instead of repeatedly summarizing an old summary alongside new turns, the engine retains the newest ~25% of the sweet-spot budget as verbatim turns (`Recent Verbatim Tail`, split cleanly on tool-pair boundaries) and passes only the newly evicted `DeltaTurns` + `PrevStateCard` into a structured JSON/Markdown merge pass producing `NextStateCard`:
    ```typescript
    export interface AnchoredStateCard {
      compactionGeneration: number;
      slot1_goalAndHardConstraintsRef: string[];
      slot2_architecturalConsensus: string[];
      slot3_modifiedFilesLedger: Array<{
        path: string;
        symbolsChanged: string[];
        changeSummary: string;
      }>;
      slot4_ruledOutHypothesesAndFixes: Array<{
        issue: string;
        failedAttempt: string;
        rootCauseOrResolution: string;
      }>;
      slot5_keyUserDirectivesVerbatim: string[];
      slot6_currentActiveFocus: string;
      slot7_pendingNextSteps: string[];
    }
    ```
  * **Workspace Re-Hydration**: Automatically attaches fresh signatures/excerpts of up to 3 most recently modified files from `slot3_modifiedFilesLedger` if absent from the verbatim tail, allowing seamless coding continuation post-compaction.

* **Tier 3: Tokenizer-Drift Reactive Self-Healing**  
  Intercepts HTTP `400/413 context_length_exceeded` (`ContextOverflowError`), halves the active hot-window retention `R`, executes an emergency `Tier 1 + Tier 2` pass, and transparently retries the request in-flight.

#### 3. Strict Byte-Aligned Prefix-Cache Layout
To achieve >80% Prompt Cache hit rates across Anthropic, OpenAI, DeepSeek, Qwen, and Gemini, every outbound `CanonicalRequest` enforces four deterministic prefix segments (zero volatile timestamps in Segments 1–3):

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Segment 1 [Global Static]: Core System Prompt + Canonical-Sorted Tools  │ <-- Cache Breakpoint 1
├─────────────────────────────────────────────────────────────────────────┤
│ Segment 2 [Project & Goal Anchors]: Tier-0 Rules + Goal + KB Catalog    │ <-- Cache Breakpoint 2
├─────────────────────────────────────────────────────────────────────────┤
│ Segment 3 [Compacted State]: Tier-2 7-Slot State Card (Mutates Rarely)  │ <-- Cache Breakpoint 3
├─────────────────────────────────────────────────────────────────────────┤
│ Segment 4 [Active Dynamic Tail]: Verbatim Recent Turns + Peer Updates   │ (Append-Only per Turn)
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Deep Dive into the Four Layer 3 Subordinate Subsystems

### 5.1 Subordinate 3A: Model Registry & Heterogeneous Protocol Normalization (`packages/providers`)

1. **Cross-Vendor Reasoning/Thinking Block & Cryptographic Signature Round-Tripping**:
   * **Anthropic Claude**: When Extended Thinking precedes a tool call, Claude emits a `thinking` block carrying a cryptographic `signature`. The next request returning `tool_result` **must echo the exact `thinking` block and `signature` verbatim**, or the API rejects with HTTP 400. `CanonicalMessage.providerOpaqueMeta` preserves and restores this losslessly.
   * **Google Gemini**: Preserves and echoes `thought: true` parts and `thoughtSignature` across multi-step function calls.
   * **DeepSeek / Qwen / MiniMax / GLM (`OpenAICompatAdapter`)**: Normalizes `delta.reasoning_content` streams, enforces provider-specific intra-turn echo vs. cross-turn stripping rules via `ModelProfile.dialect`, and injects `stream_options: { include_usage: true }` for exact token and cache-hit accounting.
2. **Deterministic Tool Schema Sanitizer**:
   * Compiles canonical tool schemas down to each provider's supported JSON Schema subset (flattening unsupported `anyOf` / `additionalProperties` dialects) with deterministic lexicographical key ordering so `JSON.stringify` never invalidates Segment 1 prefix caches.

---

### 5.2 Subordinate 3B: Sandboxed Tools, Process-Group Lifecycle & MCP (`packages/tools`)

1. **3-Stage Fault-Tolerant `edit_file` & Copy-on-Write Rollback Snapshots**:
   * **Stage 1**: Exact unique byte-substring match.
   * **Stage 2**: CRLF/LF line-ending and common-indentation normalized unique match (preserving original file indentation style on write).
   * **Stage 3**: On mismatch, locates the highest-similarity line region and returns the **latest 20 line-numbered source lines** around it so the LLM succeeds on retry.
   * **Atomic Write & Instant Undo**: Copies the pre-edit file into `.trace/snapshots/<runId>/<seq>_<hash>`, writes to a sibling temp file, and executes atomic `fs.rename`.
2. **Process-Group Isolated & Non-Interactive `run_shell`**:
   * Spawns commands inside a dedicated OS process group (POSIX `detached: true` killed via `kill(-pid, 'SIGKILL')`; Windows Job Object) so timeouts or user aborts terminate the entire descendant process tree without zombie port leaks.
   * Injects `CI=true`, `GIT_TERMINAL_PROMPT=0`, `npm_config_yes=true` to prevent stdin interactive hangs, capturing output into a 30%-Head / 70%-Tail ring buffer while streaming full logs to `.trace/artifacts/`.

---

### 5.3 Subordinate 3C: Append-Only Redacted JSONL Trace Engine (`packages/trace`)

* Streams self-describing JSON lines to `<projectData>/traces/<agentId>/<runId>.jsonl`, automatically redacting `Authorization` / API key headers while recording raw outbound payloads, cache breakpoints, TTFT, token breakdowns, tool durations, snapshot pointers, and compaction diffs.

---

### 5.4 Subordinate 3D: Enterprise & Project Temporal Hybrid Knowledge Engine (End-to-End RAG Specification, `packages/knowledge`)

> This section specifies the complete internal machinery of the knowledge subsystem: **storage engine selection, exact SQLite DDL tables, structure-aware chunking with contextual headers, asynchronous embedding pipelines, temporal version lineage routing, hybrid BM25 + Vector Reciprocal Rank Fusion (RRF), and concrete memory/latency budgets**.

#### 1. Dual-Pipeline Architecture (Async Background Ingestion vs. Sub-30ms Online Hybrid Retrieval)

```mermaid
flowchart TB
    subgraph Ingest["Pipeline 1: Low-Priority Background Ingestion Worker (Zero UI Blocking)"]
        RawDoc["Source Corpora (Pure-Node .pdf / .docx / .html / .md / .txt via kb.ingestFile)"]
        HashChk["1. SHA-256 Incremental Diff & Temporal Lineage Transition (Marks prior version superseded)"]
        Parser["2. AST Structure-Aware Chunking (Section Breadcrumbs · Atomic Tables/Code · Contextual Header Prepending)"]
        EmbedAPI["3. Live Configurable Embedding Pipeline (OpenAI-Compat / Google Gemini / Local Hash · Hot-Swappable via kb.updateEmbeddingConfig)"]
        AtomicWrite["4. Single-Transaction SQLite WAL Dual-Index Commit (Metadata + FTS5 Inverted Index + BLOB Vector Table)"]

        RawDoc --> HashChk --> Parser --> EmbedAPI --> AtomicWrite
    end

    subgraph Query["Pipeline 2: Online Temporal Hybrid Retrieval (< 30ms Local Recall)"]
        QIn["Agent Tool Invocation (kb_search / kb_history / kb_read_section)"]
        ACL["1. Hard SQL Pre-Filter (Global+Project Scope · Agent Clearance Tier · status='active' or asOfDate)"]
        Lex["2A. Lexical Recall: SQLite FTS5 (BM25 · Exact Policy IDs, Acronyms & Clauses -> Top-30)"]
        Vec["2B. Semantic Vector Recall: InProcessBlobVectorIndex (Int8 Quantized LRU Cache + KnnWorkerPool worker_threads Isolation at >= 2,048 Vectors -> Top-30)"]
        Fusion["3. Reciprocal Rank Fusion (RRF) (+ Optional Enterprise Cross-Encoder Reranker -> Top-6)"]
        CiteOut["4. Section Context Assembly & Mandatory Citation Envelope (Title / Version / Effective Date / Lines)"]

        QIn --> ACL
        ACL --> Lex
        ACL --> Vec
        Lex --> Fusion
        Vec --> Fusion
        Fusion --> CiteOut
    end

    AtomicWrite -.->|"Shared Single-File Embedded Knowledge Store (.sqlite WAL)"| ACL
```

#### 2. Storage Engine & Exact Memory Footprint Budget (Why App Launch Never Lags)

Desktop AI clients lag when they bundle standalone vector databases (Chroma, Qdrant, Milvus), native C++ vector extensions (`sqlite-vec`), or local Python PyTorch processes consuming `1.5 GB – 3 GB` RAM idle. Fugue unifies relational metadata, lexical inverted search, and vector KNN inside a **single embedded SQLite (WAL) file using built-in `FTS5` + `InProcessBlobVectorIndex`**—a zero-native-dependency vector backend persisting Int8/Float32 SQLite `BLOB` vectors with a **single-copy Int8 quantized LRU cache (`64 MiB` default)** and **`SharedArrayBuffer` zero-copy `node:worker_threads` KNN offload (`KnnWorkerPool`, triggered automatically at `>= 2,048` vectors)** so high-volume semantic scans never block the Daemon HTTP/SSE event loop. Pure-Node document extractors (`packages/knowledge/src/extractors/`) parse `.pdf` (raw & `FlateDecode` streams, `ToUnicode` CMaps, UTF-16BE), `.docx` (built-in `node:zlib` ZIP + OOXML tables/headings), and `.html` cleanly up to 20 MiB via `kb.ingestFile`, while `kb.getEmbeddingConfig` / `kb.updateEmbeddingConfig` hot-swap between `auto`, `openai-compat`, `gemini`, and `hash` embedding providers reusing OS-keychain vault credentials:

* **Concrete Resource Footprint Calculation**:
  * For a large enterprise corpus of **5,000 policy/spec documents** (~**100,000 chunks**) indexed at `1024` dimensions:
  * Using `int8` scalar-quantized vectors (>99% recall retention), 100K vectors occupy $100,000 \times 1024 \times 1\text{ Byte} \approx \mathbf{102\text{ MB}}$ on disk.
  * On app startup, opening the SQLite file descriptor takes **`< 5 ms` and `< 15 MB` resident RAM** (zero full-index preloading); online queries leverage OS `mmap` page caching to scan filtered candidates in **`10 – 25 ms`**.

* **Core Knowledge Base SQLite DDL**:

```sql
-- 1. Knowledge Collections (Locks embedding model & dimension to prevent vector-space mismatches)
CREATE TABLE kb_collections (
  collection_id    TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  scope            TEXT NOT NULL,          -- 'global' (Enterprise-wide) | 'project' (Workspace-only)
  project_id       TEXT,
  default_tier     TEXT NOT NULL,          -- 'public' | 'internal' | 'confidential'
  embedding_model  TEXT NOT NULL,
  embedding_dim    INTEGER NOT NULL,
  created_at       INTEGER NOT NULL
);

-- 2. Documents & Temporal Version Lineage Table
CREATE TABLE kb_documents (
  doc_id             TEXT PRIMARY KEY,
  collection_id      TEXT NOT NULL REFERENCES kb_collections(collection_id) ON DELETE CASCADE,
  lineage_id         TEXT NOT NULL,        -- Stable cross-version policy family ID (e.g. 'POL-DATA-SEC')
  title              TEXT NOT NULL,
  version            TEXT NOT NULL,        -- e.g. 'v1.0', 'v2.0', 'v3.1'
  status             TEXT NOT NULL,        -- 'active' | 'superseded' | 'archived'
  effective_from     TEXT NOT NULL,        -- ISO start date (e.g. '2026-03-01')
  effective_until    TEXT,                 -- NULL while active; auto-stamped when superseded
  supersedes_doc_id  TEXT REFERENCES kb_documents(doc_id), -- Linked list of historical versions
  change_summary     TEXT,
  access_tier        TEXT NOT NULL,        -- 'public' | 'internal' | 'confidential'
  source_uri         TEXT NOT NULL,
  file_sha256        TEXT NOT NULL,        -- Skips unchanged files instantaneously on sync
  indexed_at         INTEGER NOT NULL
);
CREATE INDEX idx_kb_docs_temporal ON kb_documents(collection_id, status, access_tier, lineage_id);

-- 3. Structure-Preserving Section Chunks
CREATE TABLE kb_chunks (
  chunk_rowid      INTEGER PRIMARY KEY AUTOINCREMENT, -- 1-to-1 rowid join key for FTS5 and kb_chunks_vec
  chunk_id         TEXT NOT NULL UNIQUE,
  doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
  section_id       TEXT NOT NULL,          -- Full section node ID for lossless kb_read_section expansion
  section_path     TEXT NOT NULL,          -- Breadcrumb e.g. 'Ch.3 Approvals > 3.2 Cross-Border Exemptions'
  start_line       INTEGER NOT NULL,
  end_line         INTEGER NOT NULL,
  raw_content      TEXT NOT NULL,
  contextual_text  TEXT NOT NULL,          -- Prepended with doc title + version + breadcrumb before indexing
  token_count      INTEGER NOT NULL
);

-- 4A. FTS5 Lexical Inverted Index (Trigram / CJK-aware tokenization for exact codes & terminology)
CREATE VIRTUAL TABLE kb_chunks_fts USING fts5(
  contextual_text,
  content='kb_chunks',
  content_rowid='chunk_rowid',
  tokenize='trigram'
);

-- 4B. Embedded Vector Index Table (InProcessBlobVectorIndex: Int8-quantized or Float32 BLOBs)
CREATE TABLE IF NOT EXISTS kb_chunks_vec (
  chunk_rowid      INTEGER PRIMARY KEY REFERENCES kb_chunks(chunk_rowid) ON DELETE CASCADE,
  quant_type       TEXT NOT NULL CHECK (quant_type IN ('int8', 'float32')),
  dim              INTEGER NOT NULL,
  scale            REAL NOT NULL,
  embedding        BLOB NOT NULL
);
```

#### 3. Structure-Aware Chunking & Contextual Header Injection

Naive fixed-character splitting shatters tables and strips subject context (e.g., producing an orphan chunk *"Must be reported within 24 hours per the table below"* without stating *what* is being reported). Our ingestion parser enforces three rules:
1. **Heading-Tree AST Splitting**: Parses Markdown/HTML/PDF heading hierarchies (`H1 -> H2 -> H3`), splitting along heading and paragraph boundaries targeting **`400 – 750 Tokens`** per chunk with a **`64-Token` intra-section overlap**.
2. **Atomic Table & Code-Block Preservation**: Keeps tables and fenced code blocks intact; oversized tables split across chunks **automatically duplicate the Markdown table header row** onto every fragment so column semantics are never lost.
3. **Contextual Header Prepending**: Prepends `[Corpus: <Title> | Version: <vX.Y> (status=<status>, effective=<date>) | Section: <Breadcrumb>]` into `contextual_text` prior to FTS5 indexing and embedding generation, anchoring every chunk's provenance in vector and lexical space.

#### 4. Deterministic Temporal Routing, Hybrid Recall & RRF Fusion Formula

1. **Step 1 — Hard SQL Security & Temporal Pre-Filtering**:
   * **Clearance ACL**: Layer 2 injects the agent's `allowedTiers` based on its model trust domain (e.g., private on-prem models allow `confidential`; external cloud/bridged models restrict to `public/internal`).
   * **Temporal Mode Selection**:
     * *Default Current-Policy Mode*: Hard SQL filter `kb_documents.status = 'active'` physically excludes every superseded policy version from recall.
     * *Point-in-Time Historical Mode (`asOfDate = "2025-05-15"`)*: Evaluates `effective_from <= :asOfDate AND (effective_until IS NULL OR effective_until > :asOfDate)` to retrieve the exact rule version governing at that historical date.
     * *Lineage Evolution Mode (`kb_history(lineageId)`)*: Walks `supersedes_doc_id` links to return the complete version timeline (`v1.0 -> v2.0 -> v3.1`) and clause diffs.
2. **Step 2 — Dual-Path Top-K Recall**:
   * **Lexical Path (FTS5 BM25)**: Retrieves `Top-30` filtered chunks ranked $\text{rank}_{\text{lex}}(c) \in \{1..30\}$ (guaranteeing exact hits on policy numbers like `SEC-2026-04`, acronyms, and error codes).
   * **Vector Path (`InProcessBlobVectorIndex` + `KnnWorkerPool` Worker Isolation)**: Embeds the query using the active live Embedding provider (`auto`, `openai-compat`, `gemini`, or `hash`, backed by an LRU query-embedding cache). For small scopes (`< 2,048` vectors), runs a fast in-thread dot-product scan over cached Int8 quantized slices; for large scopes (`>= 2,048` vectors), offloads zero-copy `SharedArrayBuffer` slices to `KnnWorkerPool` (`node:worker_threads`) to keep the Daemon event loop non-blocking, returning `Top-30` chunks ranked $\text{rank}_{\text{vec}}(c) \in \{1..30\}$.
3. **Step 3 — Reciprocal Rank Fusion (RRF) & Optional Cross-Encoder Reranking**:
   * Because unbounded BM25 scores and `[0, 2]` cosine distances are incommensurable, results merge via scale-invariant **Reciprocal Rank Fusion** ($k = 60$, configurable weights $w_{\text{lex}} = 1.0, w_{\text{vec}} = 1.0$):
     $$\text{Score}_{\text{RRF}}(c) = \frac{w_{\text{lex}}}{60 + \text{rank}_{\text{lex}}(c)} + \frac{w_{\text{vec}}}{60 + \text{rank}_{\text{vec}}(c)}$$
   * If an optional Cross-Encoder Reranker endpoint (e.g., LAN `bge-reranker-v2-m3` or cloud rerank API) is configured, the fused `Top-20` are re-scored down to `Top-6`; otherwise RRF `Top-6` return immediately with zero network rerank latency.
4. **Step 4 — Three Orthogonal Agent Tools & Verifiable Citations**:
   * `Tier 0` mounts only a ~250-token **Knowledge Catalog Map** listing authorized collections and topics, exposing:
     1. `kb_search({ query, scope?, lineageId?, asOfDate?, topK? })`
     2. `kb_read_section({ docId, sectionId })` (losslessly expands an entire unchunked section when surrounding exception clauses are needed)
     3. `kb_history({ lineageId })` (returns full version evolution and clause diffs)
   * Responses cite `[[cite:docId#L45-L62]]`, rendered by Layer 1 as interactive provenance badges showing document title, version, active status, effective dates, and source lines.

---

## 6. Peer Layer 3 Runtime: Universal Local ACP CLI Engines (`packages/bridges`)

* Wraps user-authenticated local CLI coding engines behind the identical `AgentRuntime` contract via the public Agent Client Protocol (ACP) / JSONL streams with **5 built-in presets** (**`Claude Code`**, **`Codex`**, **`Gemini CLI`**, **`DSH CLI`**, **`OpenCode`**) plus custom ACP definitions.
* Strictly opt-in (zero unsolicited local scanning on cold start), exposes structured health diagnostics (`available` / `missing_binary` / `auth_required` / `timeout` / `disabled`), binds `workspaceRoot` / `worktree_path`, translates output into canonical `EventEnvelope` & `MessagePart[]` streams, and never reads third-party private credential files.

---

## 7. Standalone External Module: Automated Eval Suite (`packages/evals`)

`packages/evals` (`pnpm evals`) provides an offline deterministic benchmark harness grading Layer 2/3 components without requiring live paid LLM calls:
1. **Context Projection & Compaction (`eval-context-projection.ts`)**: Verifies token calibration, Tier-1 payload archiving, Tier-2 7-slot incremental merging, and constraint retention under constrained `effectiveContextLimit`.
2. **3-Stage Surgical Edit Accuracy (`eval-edit-file.ts`)**: Benchmarks exact match, whitespace/CRLF-normalized matching, and failure recovery diagnostics.
3. **Security & Sandbox Boundaries (`eval-security-boundaries.ts`)**: Validates canonical path containment, `.git/hooks` write blocking, symlink escapes, and clearance ACL isolation.
4. **SQLite Storage Latency (`eval-sqlite-latency.ts`)**: Measures O(1) incremental message upserts and indexed event query latencies under WAL concurrency.

*(Note: Live online multi-turn LLM grading remains optional/external rather than hardcoded in CI.)*

---

## 8. Runtime Diagnostics & Tuning Matrix

| Observed Runtime Symptom | Exact Inspector / Trace Field | Owning Component | Root-Cause Analysis & Tuning Lever |
| :--- | :--- | :--- | :--- |
| **Forgets early decisions after 10+ compactions** | Inspect 7 slots of `AnchoredStateCard` in `context.compacted` | Layer 3 Kernel · Tier-2 Merger | Pin hard constraints in `Tier 0`; raise max entry retention on `slot4_ruledOutHypothesesAndFixes` |
| **Instruction drift below physical max window** | Check `turn.llm_request.estimatedTokens` at quality drop-off | Layer 3A · `Model Registry` | Model crossed its effective attention knee; lower `effectiveContextLimit` sweet spot for that model |
| **High TTFT or prefix-cache hit rate < 70%** | Byte-diff Segments 1–3 across adjacent `turn.llm_request` frames | Layer 3 Kernel & 3A Sanitizer | Eliminate volatile timestamps in static prefix or non-deterministic key order in tool schemas; reduce hot window `R` |
| **HTTP 400 validation error on reasoning tool turns** | Inspect `providerOpaqueMeta` on prior assistant message | Layer 3A · Protocol Adapter | Verify lossless round-tripping of Claude `thinking.signature`, Gemini `thoughtSignature`, or DeepSeek `reasoning_content` |
| **Ad-hoc group coordination drifts or stalls across FE/BE/Design roles** | Inspect `collab_group_members.role_directive`, `contract_refs` & group `board_messages` | Layer 2 · Ad-Hoc Group Orchestrator | Verify natural-language role directive is anchored in `Tier-0`; pin shared contract artifacts before parallel task fan-out; inspect group `Stall Watchdog` |
| **Concurrent agents hit frequent edit collisions** | Check `STALE_FILE_STATE` rate & `focus_scope` overlap in `event_log` | Layer 2 · Physical Conflict Safety Net | Guide lead to partition `focus_scope` cleanly; enable `git_worktree` branch isolation for cross-cutting parallel tasks |
| **KB misses exact policy IDs or mixes rule versions** | Inspect `rank_lex`, `rank_vec` & RRF score in `kb_search` trace | Layer 3D · Temporal Knowledge Engine | Boost lexical weight $w_{\text{lex}}$ (e.g. `1.0 -> 1.4`); prompt `kb_read_section` expansion; verify `status='superseded'` & `lineage_id` chain |

---

## 9. Monorepo Directory Mapping & Structural Governance (`v0.8.0` · Zero Debt)

* **Zero Structure Debt (`scripts/check-structure.mjs`)**: Every production file across `packages/**`, `apps/desktop/**`, `mobile/**`, and `services/cloud/**` enforces the `≤ 450L` hard limit (target `≤ 400L`) with **`0` allowlisted debt entries** (`scripts/structure-debt-allowlist.json`), strict unidirectional layer import rules (`apps/desktop` & `mobile` import only `@fugue/protocol` and `@fugue/client-core`), and zero legacy placeholder domains.
* **Hygiene & Contributor Discipline (`AGENTS.md`, `scripts/check-hygiene.sh`)**: Automated pre-sync scanning blocks secrets, private IPs, and personal host paths; local workspaces stay pure source (builds/tests run via `scripts/remote-dev.sh` and `scripts/pve-release.sh`); contributor AI agents are strictly forbidden from using Antigravity `swarm` workers (distinct from Fugue's in-product `/swarm` feature).
* **Packaging & Signing Status (`0.8.0`)**: Electron 45.7.0 installers build cleanly for Windows x64 (`Fugue-0.8.0-x64-setup.exe` + `.blockmap`, ASAR `node:sqlite` + `@lydell/node-pty` verified; unsigned unless `CSC_LINK` configured) and macOS arm64 (`Fugue-0.8.0-arm64.dmg`/`.zip` + `.blockmap`; Apple Developer ID signing & `notarytool` notarization wired, falling back to unsigned preview in locked SSH sessions).

```text
Fugue/
├── README.md / README.zh-CN.md             # Project Overview (English default / Switchable Chinese)
├── ARCHITECTURE.md / ARCHITECTURE.zh-CN.md # Deep-Dive System Architecture Spec (Bilingual)
├── ROADMAP.md / ROADMAP.zh-CN.md           # Phased Engineering Roadmap (Bilingual)
├── AGENTS.md / AGENTS.zh-CN.md             # Global Guardrails, Hygiene & Contributor Rules (Bilingual)
├── docs/DESIGN.md (.zh-CN.md)              # Desktop v1.0 Clean Flat Neutral Design System (Bilingual)
├── docs/design/desktop-v1-spec*.md         # Frozen Desktop UX Spec & Visual Veto Gates (Bilingual)
├── docs/CONTRIBUTING.md (.zh-CN.md)        # Remote Build, Secret Hygiene & Notarization Details (Bilingual)
├── scripts/                                # check-structure.mjs, check-hygiene.sh, remote-dev.sh, pve-release.sh
├── apps/
│   └── desktop/                            # [Layer 1] Electron 45 + React 19 Desktop Shell (Built-in Node 24 Sidecar, 60fps Virtual Chat, 4-Tab Workbench, 5-Tab Settings)
├── mobile/                                 # [Layer 1] Fugue Go Expo React Native App (LAN Progressive SSE + Cloud E2EE Relay, Shared @fugue/client-core)
├── services/
│   └── cloud/                              # [Optional Cloud Sync] E2EE Sync Vault, OAuth/Email Auth & Host-Node Relay Service
└── packages/
    ├── protocol/                           # [Shared Contract] JSON-RPC / EventEnvelope / MessagePart[] / ExecutionMode / KB Schemas
    ├── client-core/                        # [Shared Client Core] Markdown AST & Highlight, Unified Diff + HunkStateMachine, E2EE Crypto, Transport, Projector, ACP Health
    ├── orchestrator/                       # [Layer 2] Authenticated Gateway (POST /rpc + Multiplexed SSE) / O(1) SQLite WAL / Mailbox / File Lease & Worktree / Diff Hunk Revert
    ├── core/                               # [Layer 3 Kernel] Streaming State Machine / Plan->Build / Doom Loop / 4-Tier Context Engine
    ├── providers/                          # [Layer 3 Subsystem 3A] Model Registry / Thinking-Signature Round-Trip Adapters / Schema Sanitizer
    ├── tools/                              # [Layer 3 Subsystem 3B] 3-Stage edit_file + Snapshots / Directory Grants / Process-Group run_shell / MCP Client
    ├── trace/                              # [Layer 3 Subsystem 3C] Tier-0 Disk Anchor Store & Redacted Append-Only JSONL Trace Engine
    ├── knowledge/                          # [Layer 3 Subsystem 3D] AST Chunker / SQLite FTS5 + InProcessBlobVectorIndex + KnnWorkerPool (worker_threads) + RRF Temporal KB
    ├── bridges/                            # [Layer 3 Peer Runtime] 5-Preset Universal Local ACP CLI Engine Adapters & Health Probes
    ├── cli/                                # [Layer 1] Headless Terminal Client & Automation Entry
    └── evals/                              # [External Module] Offline Deterministic Benchmarks (Context Projection, edit_file, Security, SQLite Latency)
```
