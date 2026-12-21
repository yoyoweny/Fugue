**English** | [简体中文](./desktop-v1-spec.zh-CN.md)

# Fugue Desktop v1.1 Interaction & Visual Spec (Phase 3 / U4 Frozen Baseline)

> **2026 Visual Authority Override**: Color tokens, optical materials (top `1px` specular rim & diffused shadows), editorial typography, the 6 custom brand SVG marks, and zero-`CLI` naming (strictly `Gemini`) are governed by [warm-atelier-2026.md](./warm-atelier-2026.md), superseding legacy cold-gray hex values (`#12/#18/#1e`) and `CLI` labels below.
>
> **Authority**: Single UX/UI gate for Desktop (macOS / Windows 11) Phase 3 and **Phase U4 (ACP-First & Unified Cross-Agent Memory)**, locked by `@ux-chief` and aligned with **C09–C12 / C20** in [BENCHMARK-SPEC.md](../BENCHMARK-SPEC.md). No desktop release ships without clearing every veto check at the bottom.

---

## 1. Visual Charter & Flat Discipline (Zero Nested Boxes)

- **Product Persona**: Restrained, high-craft modern AI command center (Codex / Claude / Linear caliber); **zero** mascots/taverns/gaudy gradients/decorative badges. Icons use Phosphor thin strokes uniformly; never use emoji as structural UI icons.
- **Three-Step Neutral Surface Rule**: Separate regions strictly with subtle surface shifts and `1px` hairlines—never cards inside cards or bordered boxes inside bordered boxes (bordered container nesting depth `<= 1`):
  - **Canvas**: Light `#FFFFFF` / Dark `#121212` (primary chat stage)
  - **Rail**: Light `#F5F5F4` / Dark `#181818` (left sidebar, separated from Canvas by `1px --edge-whisper`)
  - **Workbench**: Light `#FAFAFA` / Dark `#171717` (right drawer)
- **Color & Contrast**: Primary CTAs use matte high-contrast neutrals (Light `#141414` / Dark `#F2F2F2`); `--accent-ink` is reserved strictly for focus rings, active selection, and text links. Body/secondary copy contrast `>= 4.5:1` (WCAG AA); icons/borders `>= 3:1`.
- **Desktop Window Chrome**: Unified `40px` draggable top bar. macOS reserves `76px` left traffic-light clearance; Windows 11 draws crisp frameless native-style Min/Max/Close controls (`46x32` hit targets, red close hover) supporting OS Snap Layouts; cold start `<= 1.5s` first paint with zero white flash.
- **Motion Discipline**: Drawers and overlays use `180–220ms cubic-bezier(0.2, 0.8, 0.2, 1)` light damping with zero sluggish bounce; globally respect `prefers-reduced-motion`.

---

## 2. UI Subtraction List (Trimmed Against Current Source)

### 2.1 Production Kill List
| Existing Entry / Module | Action | Rationale |
| :--- | :--- | :--- |
| "OAuth Coming Soon" placeholder tab in `ProvidersSettingsPanel` | **Delete** | Never ship dead placeholder tabs |
| `demo-data` / `demo-simulator` demo mode & mock toggles | **Strip from prod builds** | Production builds show live state or honest empty states only |
| Topbar `Chat / Collab` segmented toggle when no collab group exists | **Show on-demand only** | Pure visual noise in 95% single-agent threads |
| Raw `agentId` hash badge + copy pill in stage header | **Move to thread context menu** | Keep internal IDs off the primary stage |
| Unsupported platform auth rows (e.g. Apple Sign-In on Windows) & exposed `Custom Server / LAN` | **Align per-OS / move to Advanced** | Match mobile parity without confusing users |

### 2.2 Demote to "Settings → Advanced & Labs" (Zero Default Exposure)
- **`HarnessInspectorDrawer` (telemetry / sweet-spot gauge / raw JSON)**: hidden from default workbench tabs unless "Developer Diagnostics" is enabled.
- **`SwarmCockpit` / `SwarmHiveGraph` / `CollabTopologyView` & bottom `Swarm` pill**: removed from default Composer; surfaces on `/swarm` command or Lab toggle.
- **Git Worktree `Branch Isolation` switch**: tucked into project branch menu secondary options; zero cognitive load for general/non-coding tasks.
- **`TurnMinimap`**: fades in only on threads `>= 8` turns when hovering the right edge.
- **MCP extensions, manual model tuning (thresholds/effort overrides), update channel (Stable/Beta), and data directory**: consolidated under Advanced Settings.

### 2.3 Debug Jargon Replacement Table
| Banned Engineering Term | Unified Natural Copy (en / zh-CN) |
| :--- | :--- |
| Daemon / 守护进程 | Local Engine / 本地引擎 |
| Harness Inspector / 遥测 | Run Details / 运行详情 |
| Sweet Spot / 投影压缩 | Smart Context / 智能上下文 |
| `session/load` / `context window` / `projection` | Conversation Handoff / 接续对话 · 上下文整理 |
| Git Worktree | Isolated Branch / 独立分支工作区 |
| ACP Native Agent / Bridge | Local CLI Agents / 本机智能体 |
| MCP Server | Extensions (MCP) / 扩展工具 |
| Zero-Knowledge Crypto / PBKDF2 | End-to-End Encrypted Sync / 端到端加密同步 |
| Fallback | Switched Model / 已自动切换模型 |

---

## 3. Information Architecture, ACP-First Cold Boot & Continuity (v1.1)

### 3.1 Left Sidebar (`248px`, `Cmd/Ctrl+B` damped collapse)
- **Top**: Only "New Chat" and "Search (`Cmd/Ctrl+K` trigger)" lightweight buttons—no heavy search input box.
- **Body**: `Pinned` → `Projects` (collapsible folder tree `<= 2` levels, hover `+` & settings) → `Standalone Threads`; archived items stay collapsed in one subtle bottom row.
- **Footer**: Two flat single-line items only—**Account & Sync** (avatar + status dot, zero card border) and **Settings**. Never stack update boxes or status banners in the footer.

### 3.2 Strict Three-State Stage & Cold-Boot Probe Rules (Zero Welcome Wall)
1. **State 1 · Cold Empty (Option A Default)**: **NEVER run unauthorized background CLI scans on first launch.** Centered `40px FugueMark` + "Connect a local CLI agent or model" + strictly 2 CTAs:
   - **Primary**: **`Scan Local CLI Agents`** (on user consent, scans `DSH / Claude Code / Codex / Gemini / OpenCode` and persists `autoProbeLocalAcpOnBoot: true`);
   - **Secondary**: `Add API Key or Sign In`.
   - **Default Ready Engine Priority**: When multiple ready ACP CLIs are discovered, auto-select in priority order **`DSH → Claude Code → Codex → Gemini → OpenCode → Direct API models`** and advance to State 2; users switch freely anytime.
2. **State 2 · Ready Draft**: Centered `32px FugueMark` + "How can I help?" + up to 3 borderless prompt starter pills + auto-focused Composer. When bound to a project, header shows one compact `Project · Branch` chip.
3. **State 3 · Active Thread**: `740px` max-width reading column; `200+` turn threads use true virtualization locked at `60fps`; floating circular "Scroll to bottom" button appears when scrolled `> 120px` above bottom.
4. **Exit/Reopen Continuity & Remote Convergence**: Persist last active conversation, selected engine/model, and drafts across restarts, and immediately converge with newer Cloud Sync remote progress on reopen (timestamp/seq merge—never clobbering newer remote turns with stale local state).

### 3.3 Streamlined Settings (`192px` nav + content pane, strictly 5 tabs)
- **`General & Appearance`**: theme, language, send key, instructions, diagnostics & privacy (Open-Core spec).
- **`Models & Engines`**: promote **`Local CLI Agents (No API Key)`** to Group 1 (live health dots, one-click sign-in guidance, plus **Option B toggle `Auto-refresh local CLI agents on launch`** mapped to `autoProbeLocalAcpOnBoot`); `API Providers` follows in Group 2.
- **`Permissions & Safety`**: default policy + directory allowlist.
- **`Skills & Knowledge`**: Memory / Skills / KB / Embedding, adding one flat toggle **`Share conversation memory across engines (On by default)`** (caption: *"Syncs context and key takeaways automatically when switching agents or models"*).
- **`Advanced & Labs`**: MCP / Labs / Update channel / Diagnostics.

---

## 4. Turn Folding, Quiet Cross-Engine Handoff & Unified `MessagePart[]` (v1.1)

Every channel (Native Kernel / Local ACP CLI / Mobile relay) renders identically from `Message + Part[]`:

- **User Message (`TextPart` + attachments)**: Right-aligned soft neutral bubble (`--surface-user`, `16px` radius, **strictly borderless `border-0`**); attachment chips sit cleanly above bubble; image clicks open fullscreen lightbox.
- **Assistant Reply (`TextPart`) & Diff-Only Attribution**: Borderless editorial typography (`14.5px / 1.65`); show subtle source header (`Codex · GPT-5`, `11.5px --ink-muted`) **only on Turn 1 or when the engine changes**, omitting redundant headers on consecutive same-engine turns. Code blocks use single-layer `--surface-code` with subtle language label and ghost `Copy / Preview` buttons.
- **Quiet Inline Handoff Divider**: Switching mid-thread injects **zero fake chat bubbles and zero toast popups**—render one centered `1px --edge-whisper` inline divider before the next turn:
  - Cross-engine: `Switched to Codex · Synced 12 turns`; same-engine model swap: `Switched model to Opus 4.6`.
- **Honest Zero-Jargon Boundary Notice**: When summary handoff occurs (smaller context or CLI lacking native resume), show one dismissible soft bar above the Composer: **`Summarized previous N turns for Codex (full history preserved)`**. Note accurately that Desktop Direct API **retains local workspace file & terminal tools inside projects**; only non-project chat/read-only modes indicate no local file tools.
- **Reasoning (`ReasoningPart`)**: Streams live 2-line preview; **auto-collapses immediately on completion** to one `Thought for X s` line (configurable default-expand in settings).
- **Explicit Plan (`PlanPart`)**: Flat numbered step list in Plan mode (no nested cards), offering crisp `Approve Plan & Build` / `Request Revisions` controls upon completion.
- **Tool Timeline (`ToolPart`)**: `>= 2` consecutive tool calls **group-collapse by default** into one summary line, expanding into a single thin indented list; failed tools auto-expand with root cause highlighted; outputs `> 12` lines truncate with one-click expand.
- **Approval / Choice Dock (`Approval / ChoicePart`)**: Docks `8px` above Composer (`1px` single-layer surface); approvals offer **Allow Once**, **Allow Directory This Session**, and **Deny**. Composer stays unlocked during streaming and approvals for live steering.

---

## 5. Right Workbench Trio (`360px`–`60%` fluid resize)

Topbar shows one compact Workbench toggle when a thread is active (`+N -M` badge when changes exist). Drawer keeps **4 permanent tabs**: **`Changes`** · **`Files`** · **`Terminal`** · **`Browser`** (`Preview`, `Swarm`, `Run Details` appear dynamically only when relevant).
- **Block-Level Diff (`Changes`)**: file switcher + `+N -M` + `Keep All / Revert All`; inline per-hunk `Keep` / `Revert` (`4s` undo toast); hover `+` gutter for multi-line review comments sent straight to Agent.
- **Persistent PTY Terminal (`Terminal`)**: multi-tab PTY preserved across thread switches/collapse; `Cmd/Ctrl+Click` on `path:line` jumps straight into `Files`.
- **Native Multi-Tab Browser + Region Annotation (`Browser`)**: single-row bar with **`Annotate`**; capture frozen PNG snapshot before any occlusion/splitter drag (zero black flicker); drag rectangle + note attaches `URL + cropped screenshot + note` to Composer.

---

## 6. Composer, Unified Switcher & Silent Updates (v1.1)

- **Single-Layer Floating Composer (`740px` max width)**: One `--surface-elevated` container (`18px` radius, `--shadow-composer`, zero inner boxes); attachment chips appear only when non-empty; footer `<= 5` items left-to-right (`+ Attach` · **`Plan / Build` pill** · **single unified `Engine · Model` pill** · `Thinking Effort` when supported) + Voice & Send/Stop on the right.
- **Single Unified `Engine · Model` Switcher (NEVER dual side-by-side dropdowns)**:
  - Trigger displays `Claude Code · Sonnet 4.5` / `DSH` / `DeepSeek R1`.
  - **2-Column Flat Cascading Popover (zero nested boxes)**: Left column (`168px`) pins **`Local CLI Agents`** at top (`DSH / Claude Code / Codex / Gemini / OpenCode` + health dot / sign-in indicator) above **`Direct API Models`**; right column (`220px`) dynamically renders `discoveredModels` / `availableModels` + `configOptions` / reasoning effort (or vendor-grouped Direct API models). Left = switch Agent; Right = switch Model inside Agent.
- **Command Palette (`Cmd/Ctrl+K`) & Find (`Cmd/Ctrl+F`)**: `< 50ms` keyboard-first fuzzy search; `284px` top-right non-disruptive find bar.
- **Silent Updates & Native Menu Sync**: Background check & download with zero modal interruptions and never hijacking Settings; ready state shows one dismissible footer link (`↑ vX.Y.Z Ready · Restart`). Language changes refresh OS menus within `200ms`.

---

## 7. Phase 3 / Phase U4 Visual Sign-Off Veto Gates (`@ux-chief`)

Release/phase sign-off requires **Light + Dark screenshots** (final shipping requires native macOS + Windows 11 window captures). Any failure below vetoes release:
1. Any nested box/card-in-card (including inside the cascading picker) or leaked jargon (`Coming soon`, `Demo`, `Daemon`, `Harness`, `Worktree`, `session/load`, `context window`).
2. Unauthorized background CLI scan on first cold launch or blocking welcome wizard; Cold Empty CTAs diverging from `Scan Local CLI Agents` + `Add API Key or Sign In`.
3. Reasoning failing to auto-collapse, ungrouped multi-tool floods, missing "Allow Directory This Session", locked Composer during active runs, or missing `Plan → Build` confirmation bar.
4. Missing per-hunk `Keep / Revert`, black-screen browser flicker on drag/occlusion, broken region annotation, or disruptive update modals / Settings hijacks.
5. **Phase U4 Mandatory Checks (Light + Dark captures)**: ① Cold Empty consent-gated `Scan Local CLI Agents` & post-scan `DSH`-first default selection; ② 2-column flat cascading `Engine · Model` picker (zero dual dropdowns, live `availableModels` + `configOptions`); ③ quiet `1px` inline handoff divider + diff-only turn origin badge + summary handoff soft bar; ④ strict 5-tab Settings (`Local CLI Agents` Group 1 + Option B auto-refresh toggle; `Share conversation memory across engines` flat toggle under Skills & Knowledge).
6. Scroll `< 55fps` on 200-turn threads, text contrast `< 4.5:1`, dark user bubble border regression, or clipped window controls.
