**English** | [简体中文](./README.zh-CN.md)

# Fugue

**A transparent, zero-black-box AI Agent Harness, cross-platform workbench (`Desktop · Mobile · Cloud E2EE Relay`), and multi-project, multi-agent orchestration runtime (`v0.8.4`).**

[Website & Downloads](https://fugue.ravokitor.com) · [Privacy Policy](https://fugue.ravokitor.com/privacy.html) · [Terms of Service](https://fugue.ravokitor.com/terms.html) · [Apache-2.0 License](./LICENSE)

Fugue is engineered from first principles—without black-box agent frameworks—to unify heterogeneous LLM providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Qwen, MiniMax, GLM, and custom OpenAI-compatible endpoints) alongside local ACP CLI engines (`Claude Code`, `Codex`, `Gemini CLI`, `DSH CLI`, `OpenCode`) across desktop, mobile (`Fugue Go`), and optional end-to-end encrypted cloud sync.

---

## Core Highlights

* **Cross-Agent Unified Memory & Read-Only `fugue-session-memory` MCP**: Switch seamlessly between `DSH`, `Claude Code`, `Codex`, `Gemini CLI`, `OpenCode`, and direct LLM providers inside the **same conversation** without losing memory—backed by deterministic `AnchoredStateCard` handoffs, memory-tiered warm `AcpProcessPool` reuse (`reuse_warm` / `delta_catchup` / `full_projection`), and a built-in least-privilege loopback `fugue-session-memory` MCP server (5 read-only tools, per-session SHA-256 tokens, host-pinned artifact allowlist).
* **Zero-Prerequisite Electron 45 Desktop Workbench (`apps/desktop`)**: Ships Chromium 156 with built-in Node.js 24 (`ELECTRON_RUN_AS_NODE=1` sidecar — zero external Node.js install required), 60fps virtualized chat rendering over canonical `MessagePart[]`, a 4-primary-tab Right Workbench (`Changes · Files · Terminal · Browser`) with block-level Diff `Keep / Revert` (`4s` undo) + inline review comments, zero-blackout multi-tab `WebContentsView` browser with drag-region UI annotation, persistent `@lydell/node-pty` + `xterm.js` terminals with `Cmd/Ctrl+Click` `path:line` jump, OS Keychain (`safeStorage`) AES-256-GCM credential vault, and quiet background `electron-updater` updates.
* **Shared Client Core, S1/S2 E2EE Sync & Mobile Companion (`packages/client-core`, `mobile/`, `services/cloud/`)**: Markdown AST/syntax highlighting, unified Diff state machine, handoff projection, E2EE envelope crypto, SSE/RPC transport, and ACP health derivation live once in `@fugue/client-core` and power both Desktop and `Fugue Go` (iOS/Android). Optional zero-knowledge E2EE Cloud Sync & Host-Node Relay (`services/cloud`) provides S1 whole-card (`card:<convId>`) LWW sync and S2 permanent `deletedConversationIds` non-resurrection tombstones, while `Fugue Go` pairs unified cross-device threads with seamless on-the-go direct-provider fallback when your desktop is offline and automatic delta reconciliation on reconnect.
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
| **Desktop v1.1 UX Spec** | [docs/design/desktop-v1-spec.md](./docs/design/desktop-v1-spec.md) | [docs/design/desktop-v1-spec.zh-CN.md](./docs/design/desktop-v1-spec.zh-CN.md) |
| **Mobile v1.1 UX Spec** | [docs/design/mobile-v1-spec.md](./docs/design/mobile-v1-spec.md) | [docs/design/mobile-v1-spec.zh-CN.md](./docs/design/mobile-v1-spec.zh-CN.md) |
| **Engineering Backlog** | [docs/BACKLOG.md](./docs/BACKLOG.md) | [docs/BACKLOG.zh-CN.md](./docs/BACKLOG.zh-CN.md) |
| **Collaboration & Security Guidelines** | [AGENTS.md](./AGENTS.md) | [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |
| **Remote Build & Release Details** | [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | [docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |

---

## Website, Downloads & License

* **Website & Downloads**: [https://fugue.ravokitor.com](https://fugue.ravokitor.com)
* **Privacy Policy & Terms**: [Privacy Policy](https://fugue.ravokitor.com/privacy.html) · [Terms of Service](https://fugue.ravokitor.com/terms.html)
* **License**: Licensed under the **Apache License, Version 2.0** — see [LICENSE](./LICENSE) for details.
