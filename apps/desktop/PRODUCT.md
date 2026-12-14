# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Heavy daily AI-assisted software engineers and technical founders on macOS (primary) who routinely work across Antigravity, Codex, Grok Build, Claude, Linear, and Raycast, managing multiple local codebases and multi-agent tasks over hundreds of turns.

## Product Purpose

Fugue（赋格）is a transparent, zero-black-box multi-project, multi-agent desktop workbench. Users connect their own API providers or explicitly opt-in local CLI bridges (Codex CLI / OpenCode), organize isolated local projects and Agents (plus optional standalone chats), inspect exact context-window usage, prefix cache hits, and drift-free 7-slot memory compaction, and query versioned global or project-scoped knowledge bases. Success means zero learning curve, immediate trust on first launch, and calm, distraction-free daily engineering ergonomics.

## Positioning

Unlike opaque black-box agent wrappers, Fugue exposes the full agent harness (sweet-spot context budget, dynamic token calibration, 7-slot incremental compaction diffs, prompt-cache breakpoints, and temporal versioned knowledge provenance) while keeping the default workspace serene and clutter-free until inspection is explicitly requested.

## Operating Context

- Native macOS Tauri 2 desktop application (`dev.fugue.workbench`, `1440x900` default, `1024x680` minimum) running a local Node 22 daemon sidecar over localhost HTTP/SSE.
- Used all day in both system Light and system Dark modes (default `system` appearance, default `system` language supporting `zh-CN` and `en`, default `Enter` to send with CJK IME composition guard).
- Side-by-side daily peers: Antigravity, Codex, Grok Build, Claude Desktop, Linear, Raycast.

## Capabilities and Constraints

- **Strict Trust-First Cold Start**: Zero unsolicited scanning or probing of local CLIs/apps on launch. Local bridges (`bridge:codex`, `bridge:opencode`) remain disabled until the user explicitly enables and probes them inside Settings -> Model Providers.
- **Explicit Stage State Machine**:
  - When zero models/bridges are enabled: main canvas shows a clean, borderless first-model setup arrival (NO chat composer).
  - When models are enabled but no chat/Agent is selected: main canvas stays quiet and open (NO disembodied composer); selecting or creating a chat/Agent enters the active conversation stage.
- **Silent-When-Healthy Status**: Never show an engineering-centric green "Engine ready" badge for local daemon IPC. Stay silent when healthy; surface lightweight status only when no model is configured (click to open Model Providers) or when local daemon connectivity actually degrades.
- **Muscle-Memory Information Architecture**:
  - Bottom-left `Settings` entry (`Cmd+,`) with left-nav dialog (`General`, `Model Providers`, `Global Knowledge`).
  - Unified `Model Providers` combining API keys (with live `/models` fetch, per-model enable switch, per-model context-window modal), opt-in local CLI bridges, and upcoming OAuth.
  - Project-scoped Knowledge Base lives in each project row's Settings action; Global Knowledge Base lives in Settings.
  - `+ New Chat` opens a standalone chat without triggering a folder picker; only `+` beside Projects invokes the native macOS folder picker.
  - Agent Inspector drawer and trigger exist strictly when an Agent is active (`Cmd+I`).
- **Open-Source & Workspace Guardrails**: Apache-2.0 hygiene (zero secrets, private IPs, or personal paths), pure-source local Mac workspace (offload builds/tests to remote Linux or GitHub Actions), bilingual `en` / `zh-CN` UI and docs.

## Brand Commitments

- **Name**: Fugue / 赋格
- **Mark**: Softened Swiss curved-shoulder diagonal-cut `F` monogram (`H2`, matte porcelain-white squircle + solid obsidian mark in `apps/desktop/src-tauri/icons/*` & `FugueMark.tsx`)
- **Voice**: Calm, transparent, direct, zero marketing hype or patronizing onboarding copy.
- **Standing Visual Benchmark (Canon)**: Sits alongside **Antigravity**, **Codex**, **Grok Build**, and **Claude Desktop** at **Linear / Raycast** macOS native craft level — borderless tonal surface hierarchy, macOS Overlay sidebar fusion, crisp sans typography, Phosphor iconography, Tailwind + Radix accessible primitives, zero smuggled quirk.
- **Anti-reference**: Explicitly rejects nested rounded-border card cages ("框框叠框框"), double titlebars on macOS, fake green daemon-liveness badges, and generic default-blue admin dashboards.

## Evidence on Hand

- Existing working desktop codebase (`apps/desktop/src/**`) with full live daemon RPCs, SSE streaming, native macOS folder picker, multi-agent orchestration, Harness Inspector telemetry, and temporal Knowledge Base APIs.
- Existing bilingual copy dictionaries (`apps/desktop/src/i18n/index.ts`).
- 180 passing unit/integration tests across the monorepo.

## Product Principles

1. **Trust before convenience**: Never probe the user's machine silently and never misrepresent backend daemon liveness as AI readiness.
2. **State honesty**: Every screen reflects true user state—never show a chat input when no model or Agent exists.
3. **Zero nested chrome**: Communicate hierarchy through surface luminance, whitespace, and typography instead of stacked 1px borders and card-in-card cages.
4. **Earned familiarity**: Standard desktop navigation and muscle-memory locations (`Cmd+,`, `Cmd+B`, `Cmd+I`, bottom-left Settings, macOS Overlay sidebar fusion) so power users never hunt for controls.
5. **Quiet by default, transparent on demand**: Hide harness telemetry until an Agent is active and the user inspects it.

## Accessibility & Inclusion

- Full keyboard navigation (`Cmd+B`, `Cmd+I`, `Cmd+,`, `Enter` / `Shift+Enter` with CJK IME guard, ESC to close dialogs).
- WCAG AA contrast (>=4.5:1 body text, >=3:1 UI controls) verified independently in both Light and Dark themes.
- Respects `prefers-reduced-motion` and `forced-colors`.
