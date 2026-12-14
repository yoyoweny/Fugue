**English** | [简体中文](./ROADMAP.zh-CN.md)

# ConsumAgent Engineering Roadmap (v5.0)

> **Architectural Baseline**: Milestones follow the 3-Layer Core + Subordinate Subsystems architecture defined in [ARCHITECTURE.md](./ARCHITECTURE.md).  
> **Engineering & Security Rules**: All implementation, secret hygiene, and remote build workflows strictly follow [AGENTS.md](./AGENTS.md).

---

## Stage 0: Monorepo Scaffold, Open-Source Hygiene & Remote CI Pipeline

### Objective
Initialize package boundaries aligned with the 3-layer architecture, enforce secret/privacy safeguards, and verify remote Linux execution plus GitHub Actions CI.

### Deliverables
- [x] Initialize `pnpm workspaces` Monorepo layout (matching Section 9 of `ARCHITECTURE.md`) with strict TypeScript configs and `.env.example` templates.
- [x] Implement `packages/protocol` shared contracts (multi-dimensional `EventEnvelope` with `{ projectId, agentId, runId }`, canonical messages, tool schemas, and collaboration events).
- [x] Set up sanitized remote sync scripts (driven via untracked `.env.local`) and `.github/workflows/ci.yml` (typecheck, unit tests, and automated secret scanning).

---

## Stage 1: Layer 3 Runtime Kernel MVP & Subordinate Subsystems

### Objective
Build a zero-black-box single-agent execution loop wiring the **Layer 3 Runtime Kernel** to its three subordinate subsystems (`3A Providers`, `3B Tools`, `3C Trace`).

### Deliverables
- [x] **Subordinate 3A (`packages/providers`)**: Implement `Model Registry` (with user-configurable `effectiveContextLimit` sweet spots) and `OpenAICompatAdapter` (streaming text, reasoning blocks, native tool calling, and token usage accounting).
- [x] **Runtime Kernel (`packages/core`)**: Implement the uncapped infinite-turn state machine and `Doom Loop Detector` recovery logic.
- [x] **Subordinate 3B (`packages/tools`)**: Implement `read_file`, surgical search-and-replace `edit_file`, `search_files`, `run_shell`, and workspace root boundary enforcement.
- [x] **Subordinate 3C & Headless CLI (`packages/trace`, `packages/cli`)**: Record full raw LLM request/response payloads to `.jsonl` traces and complete end-to-end coding tasks via CLI.

---

## Stage 2: 4-Tier Anti-Drift Context Engine & Permission Guardrails

### Objective
Elevate the Layer 3 Runtime Kernel to sustain hundreds of turns and dozens of compactions with high attention SNR and zero goal drift.

### Deliverables
- [x] **`Tier 0` Triple-Anchor Disk Store**: Persist and auto-remount repository rules, verbatim session goal/constraint anchors, and structured progress plans.
- [x] **`Tier 1` Sliding-Window Payload Archiver**: Offload stale large tool outputs to `.trace/artifacts/` and substitute compact line-indexed stubs at zero inference cost.
- [x] **`Tier 2` 7-Slot Incremental State-Card Merger**: Trigger precisely at `effectiveContextLimit - outputReserve`, incrementally merging newly overflowed turns without nested summary decay, plus manual `/compact`.
- [x] **`Tier 3` Tokenizer-Drift Self-Healing**: Automatically catch `413 / context_length_exceeded`, archive/merge, and transparently retry.
- [x] **Prefix-Cache Aligned Context Assembly** + **`AnthropicAdapter`** & **`GeminiAdapter`**.
- [x] **3-Tier Permission Guardrails** (`auto_allow` / `ask_user` / `deny`), pre-edit file snapshots for instant rollback, and deterministic post-tool verification hooks.

---

## Stage 3: Layer 2 Multi-Project Isolation & Intra-Project Multi-Agent Orchestration

### Objective
Deliver the Layer 2 Daemon Gateway and orchestration backbone enabling strict inter-project isolation and concurrent intra-project multi-agent collaboration.

### Deliverables
- [x] **Daemon Gateway & Multi-Project Registry (`packages/orchestrator`)**: Manage multiple concurrent `Project Workspaces` with isolated sandbox roots, SQLite partitions, and anchor namespaces.
- [x] **Standalone-by-Default & Intent-Driven Ad-Hoc Collaboration Groups (`CollabGroups`)**: All project agents start as clean, independent peers; when instructed in free-form natural language (e.g., grouping 8 out of 10 agents into a squad with 1 lead, 1 designer, 2 frontends, and 4 backends while leaving 2 untouched for casual chat), agents use lightweight primitives (`workspace_list_agents`, `collab_form_or_update_group`) to form scoped collaboration groups and anchor natural-language role directives in `Tier 0` without rigid role enums or hardcoded write handcuffs.
- [x] **Group-Scoped Contracts & Auto-Unblocking Task DAG**: Share design/API contracts and self-contained task briefs strictly within the `CollabGroup`, automatically unblocking downstream tasks on dependency completion.
- [x] **Group Collaboration Board, Targeted `@mention` Wakeups & Stall Watchdog**: Deliver reactive `@mention` wakeups strictly within the group (zero noise or token overhead for standalone peers and unmentioned members) plus deterministic group stall recovery.
- [x] **Concurrency Coordinator**: Implement `File Lease` optimistic locking for shared-tree edits and automated `Git Worktree` branch provisioning for heavy parallel work.
- [x] **Scoped & Temporal Knowledge Base (`packages/knowledge` — Subsystem 3D & Layer 2 ACL)**:
  * Embedded `SQLite (WAL) + FTS5 + sqlite-vec` dual index with sub-10ms lazy startup and background low-priority `SHA-256` incremental ingestion worker.
  * Global (Enterprise) vs. Project-scoped mounting, classification clearance ACL (`public` / `internal` / `confidential`), and deterministic temporal version lineage (`active` vs. `superseded` history & `asOfDate` queries) with mandatory section citations.

---

## Stage 4: Layer 1 Cross-Platform Desktop Client, Inspector & External Bridges

### Objective
Ship the Tauri 2 desktop workbench with live runtime inspection, heterogeneous external engine bridging, and automated signed/notarized installers.

### Deliverables
- [ ] **Tauri 2 + React Desktop App (`apps/desktop`)**:
  * Multi-project workspace switcher and intra-project multi-agent collaboration topology view.
  * Streaming chat, unified multi-agent Diff review & human approval cards, model sweet-spot configuration UI, and Global/Project Knowledge Base management with clickable version-citation cards.
  * **Harness Runtime Inspector Drawer**: Live sweet-spot fill gauge, cache hit metrics, raw per-turn JSON payload viewer, and compaction diff inspector.
- [ ] **Peer External Bridges & MCP (`packages/bridges`, `packages/tools`)**:
  * `OpenCode Bridge` and `Codex Bridge` via public service/CLI protocols, enabling hybrid collaboration alongside Native Kernel agents within the same project.
  * Standard MCP Client integration.
- [ ] **Cloud Release Pipeline (`.github/workflows/release.yml`)**: Automated Apple `Developer ID` signing + notarization producing macOS `.dmg` and Windows `.msi`/`.exe` releases.

---

## Stage 5: External Automated Eval Suite & Open-Source Release Polish

### Objective
Quantitatively benchmark anti-drift fidelity and multi-agent coordination, delivering a high-signal open-source reference project.

### Deliverables
- [ ] **External Eval Suite (`packages/evals`)**: Multi-file engineering tasks, multi-compaction constraint-retention benchmarks, and intra-project multi-agent collaboration benchmarks with automated comparison reports.
- [ ] Bilingual architecture walkthroughs, interactive Inspector demos, and data-backed Harness tuning case studies.
