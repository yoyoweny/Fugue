**English** | [简体中文](./README.zh-CN.md)

# Fugue

**A transparent, zero-black-box AI Agent Harness & multi-project, multi-agent orchestration workbench.**

Fugue is built from first principles—without black-box agent frameworks—to unify heterogeneous LLM providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Qwen, MiniMax, GLM, and local endpoints) alongside sanctioned external agent runtimes into a single, deeply inspectable cross-platform desktop and CLI environment.

---

## Core Highlights

* **Zero-Prerequisite Electron 45 Desktop Shell & Workbench**: Ships Chromium 156 alongside built-in Node.js 24 (`ELECTRON_RUN_AS_NODE=1` sidecar — zero external Node.js installation required), featuring a permission-hardened multi-tab `WebContentsView` browser with DevTools & zero-flash popover occlusion snapshots, persistent `@lydell/node-pty` + `xterm.js` terminal sessions that survive tab switches & drawer collapses, a fail-closed OS Keychain (`safeStorage`) AES-256-GCM credential vault (`provider-credentials.json`), and unified multi-arch `electron-updater` GitHub Releases auto-updates.
* **Zero Black-Box Harness + Live Runtime Inspector**: Native TypeScript state-machine execution with multimodal image attachments, syntax-highlighted code blocks, native in-page conversation search, and a built-in **Harness Inspector** exposing lazy-serialized raw LLM JSON requests, prefix-cache hit ratios, read-only USD cost estimates, tool execution traces, and context compaction diffs in real time.
* **Multi-Project Isolation, Ad-Hoc Collaboration & Native Swarm Hive**: Hard sandbox, storage, and memory isolation across concurrent `Project Workspaces`, paired with an **Intra-Project Agent Message Bus**, **Shared Blackboard (Task DAG & Artifacts)**, `File Lease` locks, dirty-checked `Git Worktree` isolation with safe-deletion prompts, and a persistent **Native Swarm Engine** featuring a 4-tab cockpit (`Overview · Board · Members · Graph`) with a hexagonal SVG Hive Graph and timeline replay scrubber.
* **Uncapped Long-Horizon Sessions & 4-Tier Anti-Drift Context Engine**: No artificial turn caps or disruptive quota cutoffs. Configure per-model context "sweet spots" (`effectiveContextLimit`) backed by **Tier-0 Disk Anchors**, **Tier-1 Zero-Inference Sliding Payload Archiving**, **Tier-2 7-Slot Incremental State-Card Merging**, and **Tier-3 Overflow Self-Healing**.
* **Unified Native & Bridged Runtimes**: Run native multi-provider agents side-by-side with bridged external runtimes (such as OpenCode Server / ACP and Codex CLI via public protocols with explicit capability flags) inside the same project workspace.
* **Enterprise & Project Temporal Knowledge Bases**: Mount Global (organization-wide) or Project-scoped knowledge bases with tiered clearance ACLs, pure-Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` ingestion (`kb.ingestFile`), live hot-swappable Embedding providers (`OpenAI-compatible` / `Google Gemini` / `local hash`), deterministic temporal version lineage (including UI revision workflows distinguishing `active` current rules from `superseded` historical versions), and embedded `SQLite FTS5 + Cached Contiguous Float32Array Vector` hybrid retrieval.
* **Quantitative Evaluation Driven**: Ships with a standalone `packages/evals` benchmark harness (`pnpm evals`) testing multi-file engineering, multi-compaction constraint retention, temporal KB anti-hallucination, and multi-agent coordination.

---

## Documentation

| Document | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **System Architecture** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **Engineering Roadmap** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **Collaboration & Security Guidelines** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **Remote Build & Release Details** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |
