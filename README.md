**English** | [简体中文](./README.zh-CN.md)

# Fugue

**A transparent, zero-black-box AI Agent Harness, cross-platform workbench (`Desktop · Mobile · Cloud E2EE Relay`), and multi-project, multi-agent orchestration runtime (`v0.8.0`).**

Fugue is engineered from first principles—without black-box agent frameworks—to unify heterogeneous LLM providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Qwen, MiniMax, GLM, and custom OpenAI-compatible endpoints) alongside local ACP CLI engines (`Claude Code`, `Codex`, `Gemini CLI`, `DSH CLI`, `OpenCode`) across desktop, mobile (`Fugue Go`), and optional end-to-end encrypted cloud sync.

---

## Core Highlights

* **Zero-Prerequisite Electron 45 Desktop Workbench (`apps/desktop`)**: Ships Chromium 156 with built-in Node.js 24 (`ELECTRON_RUN_AS_NODE=1` sidecar — zero external Node.js install required), 60fps virtualized chat rendering over canonical `MessagePart[]`, a 4-primary-tab Right Workbench (`Changes · Files · Terminal · Browser`) with block-level Diff `Keep / Revert` (`4s` undo) + inline review comments, zero-blackout multi-tab `WebContentsView` browser with drag-region UI annotation, persistent `@lydell/node-pty` + `xterm.js` terminals with `Cmd/Ctrl+Click` `path:line` jump, OS Keychain (`safeStorage`) AES-256-GCM credential vault, and quiet background `electron-updater` updates.
* **Shared Client Core & Mobile Companion (`packages/client-core`, `mobile/`, `services/cloud/`)**: Markdown AST/syntax highlighting, unified Diff state machine, E2EE envelope crypto, SSE/RPC transport, and ACP health derivation live once in `@fugue/client-core` and power both Desktop and `Fugue Go` (iOS/Android), backed by an optional zero-knowledge E2EE Cloud Sync & Host-Node Relay (`services/cloud`).
* **Native `Plan → Build` & Directory-Scoped Permissions**: Switch cleanly between read-only `Plan` mode (explicit numbered plan confirmation before file writes) and `Build` execution; 3-button approval cards (`Allow Once` / `Allow Directory for Session` / `Decline`) eliminate approval fatigue while keeping the composer unlocked for live mid-run steering.
* **Uncapped Long-Horizon Sessions & 4-Tier Anti-Drift Context Engine**: Configure per-model `effectiveContextLimit` sweet spots backed by **Tier-0 Disk Anchors**, **Tier-1 Zero-Inference Sliding Payload Archiving**, **Tier-2 7-Slot Incremental State-Card Merging**, and **Tier-3 Overflow Self-Healing**, with byte-aligned prefix caching and an opt-in **Run Details** inspector (`Settings → Advanced & Labs`).
* **Multi-Project Isolation, Ad-Hoc Collaboration & Native Swarm**: Hard filesystem, SQLite (`WAL`), and memory isolation across `Project Workspaces`, paired with `POST /rpc` + single-connection multiplexed SSE (`GET /events?scope=all`), `File Lease` locks, dirty-checked `Git Worktree` isolation, and opt-in **Native Swarm** (`/swarm`).
* **Temporal Hybrid Knowledge Engine (`packages/knowledge`)**: Global and project-scoped knowledge bases with clearance ACLs, pure-Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` ingestion (`kb.ingestFile`), live hot-swappable Embedding providers (`auto` / `openai-compat` / `gemini` / `hash`), deterministic temporal version lineage, and embedded `SQLite FTS5 + InProcessBlobVectorIndex` with `SharedArrayBuffer` `node:worker_threads` KNN isolation (`KnnWorkerPool`).
* **Zero Structure Debt & Quantitative Verification**: Every production file adheres to the `≤ 450L` structural ratchet (`0` allowlisted debt entries via `scripts/check-structure.mjs`), strict layer boundaries, automated secret/hygiene scanning (`scripts/check-hygiene.sh`), and offline deterministic benchmarks in `packages/evals` (`pnpm evals`).

---

## Documentation

| Document | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **System Architecture** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **Engineering Roadmap** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **Desktop Design System** | [docs/DESIGN.md](./docs/DESIGN.md) | [docs/DESIGN.zh-CN.md](./docs/DESIGN.zh-CN.md) |
| **Desktop v1.0 UX Spec** | [docs/design/desktop-v1-spec.md](./docs/design/desktop-v1-spec.md) | [docs/design/desktop-v1-spec.zh-CN.md](./docs/design/desktop-v1-spec.zh-CN.md) |
| **Collaboration & Security Guidelines** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **Remote Build & Release Details** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |
