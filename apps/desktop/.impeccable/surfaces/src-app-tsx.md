---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/components/Sidebar.tsx","src/components/ChatStage.tsx","src/components/SettingsDialog.tsx","src/styles/workbench.css"]
---

# Fugue Desktop Workbench — Primary Surface Brief

- **Scope**: `apps/desktop` main shell, sidebar, stage state machine, chat composer, Settings dialog, Model Config modal, Project Settings dialog, Harness Inspector drawer, Collaboration view, Knowledge manager, Citation dialog, and macOS Overlay window integration.
- **Mode**: `operate`
- **Audience**: Daily heavy AI software engineers and technical founders on macOS working across Antigravity, Codex, Grok Build, Claude Desktop, and Linear.
- **Job**: Connect model providers or opt-in CLI bridges, manage local workspaces and Agents (or standalone chats), converse over hundreds of turns with transparent context compaction, and inspect harness telemetry only on demand.
- **Constraints**:
  - Zero unsolicited cold-start probing of local CLIs.
  - Strict 3-state main canvas: unconfigured arrival (no composer), idle ready canvas (no composer), active Agent conversation stage (composer present).
  - Silent-when-healthy sidebar footer (zero "Engine ready" green dot; surface only unconfigured-model prompt or real connection disruption).
  - Both system Light and system Dark modes verified independently (>=4.5:1 contrast), `zh-CN` / `en` full parity, macOS `Overlay` titlebar with zero double-header clutter.
  - Zero nested cards, zero 1px border cages; hierarchy through surface luminance, whitespace, typography, Phosphor icons, Tailwind v4, and Radix UI primitives.

## Direction contract

- **THESIS:** Replace boxed 2006 web-admin chrome with a borderless, state-honest 2026 macOS native AI workbench sitting seamlessly alongside Antigravity, Codex, Grok Build, and Linear — refusing nested border cages, double titlebars, fake daemon-ready badges, and disembodied chat inputs when no model or Agent exists.
- **OWN-WORLD:** Matte neutral continuum (`#0E0F12` canvas / `#141519` fused full-height sidebar / `#1B1D24` elevated surfaces in Dark; `#FAFAFB` canvas / `#F2F3F5` fused sidebar / `#FFFFFF` elevated surfaces in Light), crisp SF Pro / Inter / PingFang SC typography + SF Mono tabular metrics, restrained studio-indigo accent (`#5E6AD2` / `#6B7BFF`) reserved strictly for focus and primary actions, Phosphor vector icons, Radix accessible primitives, and Tailwind utility layout without 1px card cages.
- **STORY:** On first launch without models, the user immediately sees an honest, borderless prompt to connect a first provider (landing directly in Settings → Model Providers) with zero false "ready" noise; once configured, the workspace breathes calmly until they open or create a chat/Agent, then dissolves into focused conversation with context transparency one keystroke away.
- **FIRST VIEWPORT:** Full-height macOS Overlay sidebar (256px) flowing seamlessly beneath native traffic lights with ghost `+ New Chat`, `Chats`, `Projects`, and bottom-left `Settings`; right-hand open canvas rendering strictly one of three honest states (unconfigured setup arrival, quiet idle canvas, or active Agent conversation with borderless elevated bottom composer and optional `Cmd+I` Inspector drawer).
- **FORM:** Chosen form `canon` (Studio Standard — `.impeccable/mocks/decision/canon.html`, category standard executed at full Antigravity/Codex/Linear craft fidelity), standing exit card (position 3), `seed:64f914f1dbe89ca7`.
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
