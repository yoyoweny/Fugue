**English** | [简体中文](./README.zh-CN.md)

# ConsumAgent

**A transparent, zero-black-box AI Agent Harness & multi-project, multi-agent orchestration workbench.**

ConsumAgent is built from first principles—without black-box agent frameworks—to unify heterogeneous LLM providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Qwen, MiniMax, GLM, and local endpoints) alongside sanctioned external agent runtimes into a single, deeply inspectable cross-platform desktop and CLI environment.

---

## Core Highlights

* **Zero Black-Box Harness + Live Runtime Inspector**: Native TypeScript state-machine execution with a built-in **Harness Inspector** exposing every raw LLM JSON request, prefix-cache hit ratio, tool execution trace, and context compaction diff in real time.
* **Multi-Project Isolation & Intra-Project Multi-Agent Collaboration**: Hard sandbox, storage, and memory isolation across concurrent `Project Workspaces`, paired with an **Intra-Project Agent Message Bus**, **Shared Blackboard (Task DAG & Artifacts)**, `File Lease` locks, and `Git Worktree` branch isolation for concurrent agents collaborating inside the same codebase.
* **Uncapped Long-Horizon Sessions & 4-Tier Anti-Drift Context Engine**: No artificial turn caps or disruptive quota cutoffs. Configure per-model context "sweet spots" (`effectiveContextLimit`) backed by **Tier-0 Disk Anchors**, **Tier-1 Zero-Inference Sliding Payload Archiving**, **Tier-2 7-Slot Incremental State-Card Merging**, and **Tier-3 Overflow Self-Healing**.
* **Unified Native & Bridged Runtimes**: Run native multi-provider agents side-by-side with bridged external runtimes (such as OpenCode Server / ACP and Codex CLI via public protocols) inside the same project workspace.
* **Enterprise & Project Temporal Knowledge Bases**: Mount Global (organization-wide) or Project-scoped knowledge bases with tiered clearance ACLs, deterministic temporal version lineage (`active` current rules vs. `superseded` historical versions), and zero-UI-jank embedded `SQLite FTS5 + Vector` hybrid retrieval.
* **Quantitative Evaluation Driven**: Ships with a standalone `packages/evals` benchmark harness testing multi-file engineering, multi-compaction constraint retention, and multi-agent coordination.

---

## Documentation

| Document | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **System Architecture** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **Engineering Roadmap** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **Collaboration & Security Guidelines** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **Remote Build & Release Details** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |
