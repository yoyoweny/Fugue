**English** | [简体中文](./ROADMAP.zh-CN.md)

# Fugue Engineering Roadmap (v5.1 · `0.8.0`)

> **Architectural Baseline**: Milestones follow the 3-Layer Core + Subordinate Subsystems + Cross-Client Shared Core architecture defined in [ARCHITECTURE.md](./ARCHITECTURE.md).  
> **Engineering & Security Rules**: All implementation, secret hygiene, zero-debt structure gates, remote builds, and the contributor Swarm ban strictly follow [AGENTS.md](./AGENTS.md).

---

## Stage 0: Monorepo Scaffold, Open-Source Hygiene & Remote CI Pipeline

- [x] Initialize `pnpm workspaces` Monorepo layout with strict TypeScript configs and `.env.example` templates.
- [x] Implement `packages/protocol` shared contracts (`EventEnvelope`, canonical `MessagePart[]`, JSON-RPC schemas, `ExecutionMode`, and collaboration contracts).
- [x] Enforce sanitized remote sync (`scripts/remote-dev.sh`), secret/PII hygiene (`scripts/check-hygiene.sh`), and automated structural ratchet & layer boundary checks (`scripts/check-structure.mjs`).

---

## Stage 1: Layer 3 Runtime Kernel & Subordinate Subsystems

- [x] **Subordinate 3A (`packages/providers`)**: `Model Registry` (per-model `effectiveContextLimit`), `OpenAICompatAdapter`, `AnthropicAdapter`, and `GeminiAdapter` with lossless reasoning/thinking signature round-tripping and deterministic tool schema sanitization.
- [x] **Runtime Kernel (`packages/core`)**: Uncapped streaming state machine, `Doom Loop Detector`, read-parallel / write-serial tool dispatching, and native `Plan → Build` execution gating.
- [x] **Subordinate 3B (`packages/tools`)**: 3-stage fault-tolerant `edit_file` with rollback snapshots, process-group isolated `run_shell`, directory-scoped session grants, and standard MCP client integration.
- [x] **Subordinate 3C & Headless CLI (`packages/trace`, `packages/cli`)**: Redacted `.jsonl` trace writer, `Tier 0` disk anchors, and CLI entry.

---

## Stage 2: 4-Tier Anti-Drift Context Engine & Temporal Hybrid Knowledge Base

- [x] **4-Tier Context Governance**: `Tier 0` disk anchors, `Tier 1` zero-inference sliding payload archiving, `Tier 2` 7-slot incremental state-card merging (with Segment 2 / Segment 4 collaboration cache separation), and `Tier 3` HTTP `413`/overflow self-healing.
- [x] **Scoped & Temporal Knowledge Base (`packages/knowledge`)**: Embedded `SQLite (WAL) + FTS5 + InProcessBlobVectorIndex` with single-copy Int8 LRU cache (`64 MiB`) and `SharedArrayBuffer` `node:worker_threads` KNN offload (`KnnWorkerPool` at `>= 2,048` vectors), pure-Node `.pdf` / `.docx` / `.html` / `.md` / `.txt` ingestion (`kb.ingestFile`), live hot-swappable Embedding providers (`auto` / `openai-compat` / `gemini` / `hash`), clearance ACLs, and deterministic temporal lineage.

---

## Stage 3: Layer 2 Multi-Project Orchestration, ACP Bridges & Cloud E2EE Relay

- [x] **Authenticated Daemon Gateway (`packages/orchestrator`)**: `POST /rpc` (JSON-RPC 2.0) + single-connection multiplexed SSE (`GET /events?scope=all&clientId=<id>`) with O(1) SQLite message upserts, zero `MAX(seq)` scans, `File Lease` locks, dirty-checked `Git Worktree` isolation, `workspace.revertDiffHunk` single-hunk revert/undo, persistent Native Swarm recovery, and intent-driven `CollabGroups`.
- [x] **Universal Local ACP CLI Engines (`packages/bridges`)**: 5 structured presets (`Claude Code`, `Codex`, `Gemini CLI`, `DSH CLI`, `OpenCode`) with non-intrusive opt-in probing and deterministic health diagnostics.
- [x] **Optional E2EE Cloud Sync & Host-Node Relay (`services/cloud`)**: End-to-end encrypted cross-device sync, OAuth + email verification, device pairing, and Host-Node relay for remote mobile execution.

---

## Stage 4: Layer 1 Cross-Platform Clients (Desktop `v0.8.0` & Mobile `Fugue Go`)

- [x] **Shared Client Core (`packages/client-core`)**: Unified Markdown AST & syntax highlighting, unified Diff parser + `DiffHunkStateMachine`, E2EE envelope crypto, SSE/RPC transport, event projector, and ACP health derivation.
- [x] **Electron 45 + React 19 Desktop App (`apps/desktop`)**:
  * Zero-prerequisite Chromium 156 + built-in Node 24 (`ELECTRON_RUN_AS_NODE=1` sidecar, `daemon.mjs` bundle), `safeStorage` AES-256-GCM vault, quiet background `electron-updater` updates.
  * Clean Flat Neutral UI (`docs/design/desktop-v1-spec.md`): 3-state main canvas, 60fps virtualized chat over `MessagePart[]`, auto-collapsed `ThinkingBlock` & grouped `ToolTimelineBlock`, unlocked single-layer `Plan / Build` Composer, 3-button directory approval dock, strictly 5-tab Settings, and 4-primary-tab Right Workbench (`Changes · Files · Terminal · Browser`) with block-level Diff `Keep / Revert` + `4s` undo + inline comments, zero-blackout browser freeze-frame + drag-region annotation, and persistent multi-tab PTY terminal with `path:line` jump.
- [x] **Mobile Companion (`mobile/`, Expo React Native `Fugue Go`)**: Direct LAN progressive SSE + Cloud E2EE Relay client sharing `@fugue/client-core`, mobile approval/diff/voice composer UX, and zero structure debt.

---

## Stage 5: Zero-Debt Architecture Polish, High-Load Endurance & Release Readiness

- [x] **Monorepo Structural Refactoring (Phases 0–5)**: Eliminated 100% of tracked oversized monoliths across `packages/**`, `apps/desktop/**`, `mobile/**`, and `services/cloud/**` (**`0` entries** in `scripts/structure-debt-allowlist.json`, all production files strictly `≤ 450L`).
- [x] **Offline Deterministic Eval Suite (`packages/evals`, `pnpm evals`)**: Verifies 4 offline suites (context projection & compaction, 3-stage `edit_file` accuracy, sandbox/security boundaries, and SQLite write/query latency). *(Live external LLM benchmark grading remains optional/external.)*
- [x] **High-Load Endurance & Packaging Verification**: Automated 200+ turns / 4 concurrent agents / 20,000 knowledge chunks endurance verification, dual-theme visual verification, and Windows x64 (`.exe` + ASAR native verify) & macOS arm64 (`.dmg`/`.zip`) packaging verification.
- [ ] **Production Release Signing & Public Distribution**: Unlock macOS Apple Developer ID keychain / notarization credentials and Windows code-signing certificate for final public `v0.8.0` / `v1.0` GitHub Release publication, plus interactive architecture walkthroughs.
