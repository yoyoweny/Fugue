**English** | [简体中文](./README.zh-CN.md)

# Fugue

**A transparent, zero-black-box AI Agent Harness & multi-project, multi-agent orchestration workbench.**

Fugue is built from first principles—without black-box agent frameworks—to unify heterogeneous LLM providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Qwen, MiniMax, GLM, and local endpoints) alongside sanctioned external agent runtimes into a single, deeply inspectable cross-platform desktop and CLI environment.

---

## Core Highlights

* **Zero-Prerequisite Electron 35+ Desktop Shell & Workbench**: Ships Chromium 134 alongside built-in Node.js 22 (`ELECTRON_RUN_AS_NODE=1` sidecar — zero external Node.js installation required), featuring a multi-tab `WebContentsView` browser with DevTools, an interactive `@lydell/node-pty` + `xterm.js` terminal, OS Keychain (`safeStorage`) AES-256-GCM encrypted `provider-credentials.json`, and in-place `electron-updater` GitHub Releases auto-updates.
* **Zero Black-Box Harness + Live Runtime Inspector**: Native TypeScript state-machine execution with a built-in **Harness Inspector** exposing every raw LLM JSON request, prefix-cache hit ratio, read-only USD cost estimates, tool execution trace, and context compaction diff in real time.
* **Multi-Project Isolation, Ad-Hoc Collaboration & Native Swarm Hive**: Hard sandbox, storage, and memory isolation across concurrent `Project Workspaces`, paired with an **Intra-Project Agent Message Bus**, **Shared Blackboard (Task DAG & Artifacts)**, `File Lease` locks, dirty-checked `Git Worktree` isolation, and a persistent **Native Swarm Engine** featuring a 4-tab cockpit (`Overview · Board · Members · Graph`) with a hexagonal SVG Hive Graph and timeline replay scrubber.
* **Uncapped Long-Horizon Sessions & 4-Tier Anti-Drift Context Engine**: No artificial turn caps or disruptive quota cutoffs. Configure per-model context "sweet spots" (`effectiveContextLimit`) backed by **Tier-0 Disk Anchors**, **Tier-1 Zero-Inference Sliding Payload Archiving**, **Tier-2 7-Slot Incremental State-Card Merging**, and **Tier-3 Overflow Self-Healing**.
* **Unified Native & Bridged Runtimes**: Run native multi-provider agents side-by-side with bridged external runtimes (such as OpenCode Server / ACP and Codex CLI via public protocols) inside the same project workspace.
* **Enterprise & Project Temporal Knowledge Bases**: Mount Global (organization-wide) or Project-scoped knowledge bases with tiered clearance ACLs, pure-Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` ingestion (`kb.ingestFile`), live hot-swappable Embedding providers (`OpenAI-compatible` / `Google Gemini` / `local hash`), deterministic temporal version lineage (`active` current rules vs. `superseded` historical versions), and embedded `SQLite FTS5 + Cached Contiguous Float32Array Vector` hybrid retrieval.
* **Quantitative Evaluation Driven**: Ships with a standalone `packages/evals` benchmark harness testing multi-file engineering, multi-compaction constraint retention, and multi-agent coordination.

---

## Documentation

| Document | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **System Architecture** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **Engineering Roadmap** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **Collaboration & Security Guidelines** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **Remote Build & Release Details** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |
