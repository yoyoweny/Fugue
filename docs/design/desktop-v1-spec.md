**English** | [简体中文](./desktop-v1-spec.zh-CN.md)

# Fugue Desktop v1.0 Interaction & Visual Spec (Phase 3 Frozen Baseline)

> **Authority**: Single UX/UI gate for the Desktop (macOS / Windows 11) Phase 3 rebuild, locked by `@ux-chief` and aligned with **C09–C12 / C20** in [BENCHMARK-SPEC.md](../BENCHMARK-SPEC.md). No desktop release ships without clearing every veto check at the bottom.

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
| Unsupported platform auth rows (e.g. Apple Sign-In on Windows) & exposed `Custom Server / LAN` | **Align per-OS / move to Advanced** | Match mobile v0.8.2 parity without confusing users |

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
| Git Worktree | Isolated Branch / 独立分支工作区 |
| ACP Native Agent / Bridge | Local CLI Engine / 本地 CLI 引擎 |
| MCP Server | Extensions (MCP) / 扩展工具 |
| Zero-Knowledge Crypto / PBKDF2 | End-to-End Encrypted Sync / 端到端加密同步 |
| Fallback | Switched Model / 已自动切换模型 |

---

## 3. Information Architecture & Three-State Stage

### 3.1 Left Sidebar (`248px`, `Cmd/Ctrl+B` damped collapse)
- **Top**: Only "New Chat" and "Search (`Cmd/Ctrl+K` trigger)" lightweight buttons—no heavy search input box.
- **Body**: `Pinned` → `Projects` (collapsible folder tree `<= 2` levels, hover `+` & settings) → `Standalone Threads`; archived items stay collapsed in one subtle bottom row.
- **Footer**: Two flat single-line items only—**Account & Sync** (avatar + status dot, zero card border) and **Settings**. Never stack update boxes or status banners in the footer.

### 3.2 Strict Three-State Main Stage (Zero Welcome Wall)
1. **State 1 · No Model Configured (Cold Empty)**: Centered `40px FugueMark` + "Connect a model to begin" + only 2 actions (Primary: "Configure Model or Local Engine", Secondary: "Sign in to Sync Config"); no fullscreen blocking wizard or multi-card showcase.
2. **State 2 · Ready Draft**: Centered `32px FugueMark` + "How can I help?" + up to 3 borderless prompt starter pills + auto-focused Composer. When bound to a project, header shows one compact `Project · Branch` chip.
3. **State 3 · Active Thread**: `740px` max-width reading column; `200+` turn threads use true virtualization locked at `60fps`; floating circular "Scroll to bottom" button appears when scrolled `> 120px` above bottom.

### 3.3 Streamlined Settings (`192px` nav + content pane, strictly 5 tabs)
`General & Appearance` · `Models & Engines` (API vendors + local ACP CLIs in one list) · `Permissions & Safety` (default policy + directory allowlist) · `Skills & Knowledge` (Memory/Skills/KB/Embedding) · `Advanced & Labs` (MCP/Labs/Update channel/Diagnostics).

---

## 4. Turn Folding Cadence & Unified `MessagePart[]` Rendering

Every channel (Native Kernel / ACP CLI / Mobile relay) renders identically from `Message + Part[]`:

- **User Message (`TextPart` + attachments)**: Right-aligned soft neutral bubble (`--surface-user`, `16px` radius, borderless); attachment chips sit cleanly above bubble; image clicks open fullscreen lightbox.
- **Assistant Reply (`TextPart`)**: Borderless editorial typography (`14.5px / 1.65`); code blocks use single-layer `--surface-code` with subtle language label and ghost `Copy / Preview` buttons.
- **Reasoning (`ReasoningPart`)**: Streams live 2-line preview; **auto-collapses immediately on completion** to one `Thought for X s` line (configurable default-expand in settings).
- **Explicit Plan (`PlanPart`)**: Flat numbered step list in Plan mode (no nested cards), offering crisp `Approve Plan & Build` / `Request Revisions` controls upon completion.
- **Tool Timeline (`ToolPart`)**: `>= 2` consecutive tool calls in one turn **group-collapse by default** into one summary line (e.g. `4 steps · Read 3 files, ran tests`), expanding into a single thin indented list; failed tools auto-expand with root cause highlighted; terminal outputs `> 12` lines truncate with one-click expand.
- **Approval / Choice Dock (`Approval / ChoicePart`)**: Docks `8px` directly above the Composer (never buried mid-scroll) in a `1px` single-layer surface; approvals offer **Allow Once**, **Allow Directory This Session** (per C07), and **Deny**. Composer stays unlocked during streaming and approvals for live mid-run steering.

---

## 5. Right Workbench Trio (`360px`–`60%` fluid resize)

Topbar shows one compact Workbench toggle when a thread is active (showing subtle `+N -M` counts when changes exist, zero heavy borders). Drawer keeps **4 permanent tabs**: **`Changes`** · **`Files`** · **`Terminal`** · **`Browser`** (`Preview`, `Swarm`, `Run Details` appear dynamically only when relevant).

- **Block-Level Diff (`Changes`)**:
  - Top bar: file switcher + `+N -M` summary + `Keep All / Revert All`.
  - **Per-Hunk Keep / Revert**: inline `Keep` and `Revert` buttons on each hunk header; reverting restores only that hunk and triggers a `4s` undo toast.
  - **Inline Review Comments**: hover `+` gutter action on diff lines to annotate multiple spots and click `Send Annotations to Agent`.
- **Persistent PTY Terminal (`Terminal`)**: Real multi-tab PTY preserved across thread switches and drawer collapse; `Cmd/Ctrl+Click` on `path:line` error output jumps straight into `Files`.
- **Native Multi-Tab Browser + Region Annotation (`Browser`)**:
  - Single-row bar: Back / Forward / Reload / clean URL bar / **`Annotate` button** / Open Externally.
  - **Zero Black-Screen Flash**: Capture a frozen PNG snapshot before any modal occlusion or splitter drag updates native `WebContentsView` bounds—eliminating black flicker and z-order bleed.
  - **Region Annotation to Agent**: Click `Annotate` → snapshot overlay → drag rectangle + short note → `Attach to Chat` inserts `URL + cropped retina screenshot + note` chip directly into Composer.

---

## 6. Composer, Quick Search & Silent Updates

- **Single-Layer Floating Composer (`740px` max width)**: One `--surface-elevated` container (`18px` radius, `--shadow-composer`, zero inner boxes); attachment chips appear cleanly above the textarea only when non-empty; footer controls `<= 5` items left-to-right (`+ Attach` · **`Plan / Build` pill** · `Model / Local Engine` · `Thinking Effort` when supported) + Voice & Send/Stop on the right. Active runs keep input enabled for instant live steering.
- **Command Palette (`Cmd/Ctrl+K`) & Find (`Cmd/Ctrl+F`)**: `< 50ms` keyboard-first fuzzy search across chats/projects/actions; `284px` top-right non-disruptive find bar.
- **Silent Updates & Native Menu Sync**: Background check & download with **zero modal interruptions and never stealing focus to Settings**; ready state shows one subtle dismissible footer/corner link (`vX.Y.Z Ready · Restart`). Language changes refresh macOS/Windows OS menus within `200ms`.

---

## 7. Phase 3 Visual Sign-Off Veto Gates (`@ux-chief`)

Release requires real Light + Dark installer screenshots from **macOS + Windows 11**. Failure on any gate below vetoes release:
1. Any nested box/card-in-card or leaked debug jargon (`Coming soon`, `Demo`, `Daemon`, `Harness`, `Worktree`) in main views/settings.
2. Any blocking cold-start wizard or empty placeholder settings tab.
3. Reasoning blocks failing to auto-collapse on completion, or multi-tool runs flooding the thread ungrouped.
4. Approval dock lacking "Allow Directory This Session", or Composer locking up during generation/pending prompts.
5. Diff missing per-hunk `Keep / Revert`, native browser flashing black during resize/occlusion, or broken region annotation attachment.
6. Update check hijacking Settings or interrupting with modals, or OS menus failing to sync language switches.
7. Scroll dropping below `55fps` on 200-turn threads, text contrast `< 4.5:1`, or clipped window controls.
