**English** | [简体中文](./BENCHMARK-SPEC.zh-CN.md)

# Fugue Benchmark Acceptance Specification (v0.8 Baseline → v1.0 Daily Driver)

This specification defines the objective **100-point product and engineering acceptance bar** (20 criteria × 0–5 points each) for evolving Fugue from an engineering prototype (~30/100) into a daily-driver multi-device AI workbench (90+/100). No phase advances until all automated gates, three-axis self-reflection, and real-device checks for that phase are satisfied.

## Reference Benchmarks & Core Takeaways

- **DSHGo (Open Source)**: Clean separation between client, remote host bridge, and shared UI; host-owned session durability with reconnect replay; unified discovery and hot-switching across ACP engines (`claude`, `codex`, `gemini`, `opencode`, `dsh`); **block-level Keep / Revert Diff review**; **directory-scoped session grants** to eliminate approval fatigue; compact pocket composer and haptic polish.
- **OpenCode (Open Source)**: Strict headless daemon (`server`) + thin multi-surface clients; unified `Message + atomic Part[]` streaming contract (`TextPart`, `ReasoningPart`, `ToolPart`, `PatchPart`, `PlanPart`, etc.); explicit **Plan → Build** separation; provider agnosticism.
- **Zed ACP / Codex / Claude Remote Control**: Standardized `session/request_permission` and `session/update` notifications; embedded browser preview with **screenshot region annotation sent directly back to the agent**; seamless QR/account mobile takeover, push notifications for pending approvals, and resilient lock-screen reconnect.

## Scoring Scale (Per Criterion: 0–5 Points)

- **0–1 (Stub / Broken)**: Unimplemented, placeholder screen, mock-only, or fails in normal real usage.
- **2 (Fragile Prototype)**: Works in happy-path demos or single-test scripts, breaks on real networks, long sessions, or real ACP CLIs.
- **3 (Usable Baseline)**: Core workflow succeeds end-to-end on real hardware with minor visual or UX rough edges.
- **4 (Refined Production)**: Clean structure, smooth motion/latency, clear failure recovery, zero jargon leaks.
- **5 (Benchmark Leader)**: Matches or beats top peers (DSHGo / OpenCode / Codex / Claude) in daily-driver fluidity and polish.

---

## Domain A — Architecture & Code Structure (C01–C04, 20 pts)

| ID | Criterion | Target Bar (4–5 pts) | Phase 0 Baseline |
| :--- | :--- | :--- | :---: |
| **C01** | **Modular File Discipline** | Zero non-test production files > 450 lines; domain-sliced orchestrator, stores, and UI components enforced by `scripts/check-structure.mjs`. | **1 / 5** (121 oversized files up to 9,139 lines) |
| **C02** | **Single Client Core (`@fugue/client-core`)** | Zero duplicate Markdown AST, syntax highlighter, E2EE crypto, or transport logic between Desktop and Mobile; strict cross-layer import boundary. | **1 / 5** (duplicated across clients) |
| **C03** | **Unified `Message + Part[]` Stream** | Native Kernel, ACP bridges, and Mobile Direct emit and render the exact same typed `MessagePart[]` atoms (`reasoning`, `plan`, `tool_group`, `diff_patch`, `approval`, `choice`). | **2 / 5** (divergent UI projections) |
| **C04** | **Persistence & Runtime Performance** | O(1) incremental message upserts, zero redundant SQL `MAX(seq)` scans, worker-isolated KNN vector search, and true virtualized 60fps chat rendering across 200+ turns. | **2 / 5** (full re-renders & sync scans) |

## Domain B — Core Agent & Real ACP Depth (C05–C08, 20 pts)

| ID | Criterion | Target Bar (4–5 pts) | Phase 0 Baseline |
| :--- | :--- | :--- | :---: |
| **C05** | **Real ACP Engine Lifecycle** | Reliable binary discovery, login/auth health guidance, live `Plan`/`Diff` telemetry, and disconnect recovery verified with real `claude`, `codex`, `gemini`, `opencode`, and `dsh` binaries. | **1 / 5** (protocol mocks only; unverified in daily battle) |
| **C06** | **Explicit Plan → Build Workflow** | First-class Plan vs. Build mode toggle preventing premature destructive edits while letting users inspect, steer, and trigger execution smoothly. | **1 / 5** (no clean mode split) |
| **C07** | **Low-Fatigue Scoped Permissions** | Safe shell grammar inspection + DSHGo-style **directory-scoped and session-scoped grants** + non-blocking mid-run steering without constant popup fatigue. | **2 / 5** (frequent stalls / prompts in practice) |
| **C08** | **General Non-Coding Utility** | Dependable web search & article extraction, native PDF/Word/Excel/image ingestion with real RAG settings (no silent hash fallback), and safe user-confirmed browser/system intent actions. | **1 / 5** (weak PDF/web/RAG UX) |

## Domain C — Desktop Command Center (C09–C12, 20 pts)

| ID | Criterion | Target Bar (4–5 pts) | Phase 0 Baseline |
| :--- | :--- | :--- | :---: |
| **C09** | **Zero-Dependency Unboxing (Mac + Win)** | Bundled Node runtime sidecar + OS-native Keychain credential storage; `<= 1.5s` cold start with zero white flash on fresh macOS (traffic-light clearance) & Windows 11 (native Snap frameless chrome). | **2 / 5** (relies on host setup & incomplete Win paths) |
| **C10** | **Flat Visual Hierarchy & Surface Discipline** | Bordered container nesting depth `<= 1`, text contrast `>= 4.5:1`; demo clutter and raw jargon (`Demo`, `Daemon`, `Harness`, `Worktree`, `Sweet Spot`, `Coming soon`) purged from main flows. | **2 / 5** (surface clutter & legacy modals) |
| **C11** | **Workbench Trio: Diff, Terminal, Browser** | Block-level **Keep / Revert** Diff (with undo toast & inline comments), persistent PTY (`Cmd/Ctrl+Click` file links), and native multi-tab browser using frozen-frame occlusion (zero black flash) + **region annotation to Agent**. | **2 / 5** (resize lag / black overlay / missing block revert) |
| **C12** | **Desktop Motion, Search & Silent Updates** | Natural damped transitions respecting `prefers-reduced-motion`, fluid live resize, instant `Cmd+K` / `Cmd+F`, unobtrusive single-line background update prompt (user chooses restart), and bilingual OS menu bar sync. | **2 / 5** (rough edges in transitions & workbench state) |

## Domain D — Mobile Pocket Experience (C13–C16, 20 pts)

| ID | Criterion | Target Bar (4–5 pts) | Phase 0 Baseline |
| :--- | :--- | :--- | :---: |
| **C13** | **Zero-Jargon Pocket UX & Zero Stubs** | Zero welcome wall straight to main stage, Settings home capped at `Account Card + 5 items`, no `Custom Server` / `LAN` leaks, no Apple Login / dark status bar on Android, complete [`VoiceHapticsScreen.tsx`](../mobile/src/screens/settings/VoiceHapticsScreen.tsx). | **1 / 5** (leaked terms & 7-line stub screen) |
| **C14** | **True Real-Time Streaming Voice STT** | Live waveform + swipe-up cancel + incremental words into composer (never blind-send, never fake `[voice · 5s]` stubs), with native OS speech + automatic Whisper/Gemini fallback on domestic Android ROMs. | **2 / 5** (recently patched; needs full settings + battle test) |
| **C15** | **On-Demand Non-Blocking Permissions** | Camera requested strictly on QR scan tap, mic strictly on voice tap; never place dual side-by-side CTA buttons before OS prompts; graceful settings deep-link recovery; zero modal freezes on iOS & Android. | **2 / 5** (needs thorough real-device stress pass) |
| **C16** | **Pocket Host Remote Control** | Live desktop task status, folded tool batches, syntax-highlighted Diff review, `>= 44pt/48dp` one-handed approval (`Once / Allow folder this session / Deny`) on 360dp screens, and millisecond reconnect after lock screen. | **1 / 5** (unproven on live relay across real tasks) |

## Domain E — 4-Device Sync & Production Readiness (C17–C20, 20 pts)

| ID | Criterion | Target Bar (4–5 pts) | Phase 0 Baseline |
| :--- | :--- | :--- | :---: |
| **C17** | **Live E2EE Relay, Auth & Push Cloud** | Deployed `services/cloud` with real TLS, Email OTP/OAuth, E2EE key exchange, APNs/FCM wakeups, and zero unguarded legacy `cloud.fugue.app` fallback bugs. | **1 / 5** (code exists; unverified on live always-on cloud) |
| **C18** | **Multi-Device Concurrency & Outbox** | Millisecond deterministic timestamp ordering, durable offline outbox flush, zero lost turns across Mac + Windows + iPhone + Android editing concurrently. | **1 / 5** (unproven in 4-device live tests) |
| **C19** | **Update/Crash Auto-Resume & Self-Healing** | Interrupted runs auto-resume cleanly across app restarts/updates; orphan `tool_call_id` frames heal transparently; `Prompt Cache` segment stability verified under multi-agent load. | **2 / 5** (multi-agent Segment 2 cache invalidation & swarm state loss remain) |
| **C20** | **7-Scenario Endurance & UX Final Sign-Off** | All 7 real-hardware scenarios pass consecutively on Mac + Windows + iPhone + Android; docs synced (`ARCHITECTURE*`, `ROADMAP*`, `DESIGN*`, `desktop-v1-spec*`); `@ux-chief` sign-off backed by Light + Dark real installer screenshots across all 4 platforms. | **1 / 5** (not yet attempted end-to-end) |

---

## Phase Target Trajectory (30 → 92+ / 100)

| Milestone | Scope Closed | Target Score | Exit Gate |
| :--- | :--- | :---: | :--- |
| **Phase 0 Baseline** | Baseline commit, `check-structure.mjs` ratchet gate, 20-pt spec | **30 / 100** | CI + remote test suite green; clean working tree |
| **Phase 1 Complete** | `MessagePart[]` protocol + shared `@fugue/client-core` | **40 / 100** | Zero duplicate parser/highlighter/crypto code; stream isomorphism verified |
| **Phase 2 Complete** | Core backend split (`<=450L`) + real ACP + directory grants + Plan/Build | **58 / 100** | 5-turn real Claude/Codex CLI + non-coding task battle test passed |
| **Phase 3 Complete** | `@ux-chief` spec + Desktop split & Mac/Win installer polish | **74 / 100** | 200-turn 60fps, block Diff, browser annotation, real Mac + Win installer sign-off |
| **Phase 4 Complete** | `@ux-chief` Mobile spec + Mobile split + real iPhone/Android field run | **85 / 100** | Dual-device APK + IPA live voice, QR pairing, remote approval & reconnect sign-off |
| **Phase 5 Complete** | Cloud split & live deployment + 7-scenario 4-device endurance + zero debt | **92+ / 100** | Allowlist debt cleared on core paths; 4-device endurance & final walkthrough approved |
