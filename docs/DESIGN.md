**English** | [简体中文](./DESIGN.zh-CN.md)

# Fugue Desktop Design System (v1.0 — Clean Flat Neutral Standard)

Fugue Desktop (`apps/desktop`, `v0.8.0`) adopts a restrained, high-craft **Clean Flat Neutral** design system—aligned with [desktop-v1-spec.md](./design/desktop-v1-spec.md). Regions separate via calm warm-neutral luminance steps, generous whitespace, and minimal `1px` hairlines—never cards nested inside cards (bordered container nesting depth strictly `≤ 1`).

---

## 1. Core Design Principles

1. **Zero Box-in-Box Nesting & Plain Language**: All UI chrome uses `@phosphor-icons/react` linear glyphs (zero emoji structural icons) and natural user-facing copy (no raw internal terms such as `Daemon`, `Harness`, `Sweet Spot`, `Worktree`, or `Bridge` in primary flows).
2. **Strict 3-State Main Canvas (Zero Blocking Welcome Wall)**:
   - **Cold Empty (`!hasAnyActiveModel && !activeAgent`)**: Centered `40px` `FugueMark` + `Connect a model to start` + at most 2 CTAs (`Configure Model or Local Engine`, `Sign In to Sync`). No blocking onboarding wizard or multi-column feature cards.
   - **Ready Draft (`hasAnyActiveModel && !activeAgent`)**: Centered `32px` `FugueMark` + `How can I help?` + at most 3 soft borderless suggestion pills + focused single-layer bottom composer. When bound to a project, the `40px` header shows a single light `Project · Branch` chip.
   - **Active Thread (`Boolean(activeAgent)`)**: `740px` centered reading column with true variable-height virtualization (`60fps` at `200+` turns), borderless tonal User bubbles (matching Light and Dark with `border: 0; box-shadow: none`), full-width document-style AI responses, auto-collapsed `ThinkingBlock`, grouped `ToolTimelineBlock` (`≥ 2` steps collapsed; failures auto-expanded), and hover-revealed `TurnMinimap` (`≥ 8` turns only).
3. **Never-Locked Composer & Plan → Build Flow**:
   - Single-layer floating composer (`max-w-[740px]`, `rounded-[18px]`, `≤ 5` bottom controls: `+ Attach`, `Plan / Build` mode pill, Model/Local CLI selector, optional Thinking effort, Voice + Send/Stop). Standalone Swarm toggle is removed by default.
   - Explicit `PlanActionBar` docks above the composer when a plan awaits confirmation (`Confirm Plan & Start Building` / `Request Revisions`).
   - 3-button Approval Cards (`Allow Once` / `Allow Directory for Session` / `Decline`) dock `8px` above the composer; the textarea remains **editable during streaming and pending approvals** for live mid-run steering.
4. **4-Primary-Tab Right Workbench (`360px`–`60%` resizable)**:
   - Persistent top tabs strictly **`Changes · Files · Terminal · Browser`** (`Artifact`, `Swarm`, and `Run Details` appear dynamically only when produced or enabled in `Settings → Advanced & Labs`).
   - **Changes**: Powered by `@fugue/client-core` (`parseUnifiedDiff` + `DiffHunkStateMachine`), per-hunk `Keep / Revert` with `4s` undo toast, and hover `+` inline comments sent straight to the Agent.
   - **Terminal**: Persistent multi-tab `@lydell/node-pty` + lazy-loaded `@xterm/xterm`, one-click Clear, and `Cmd/Ctrl+Click` `path:line` navigation into `Files`.
   - **Browser**: Zero-blackout freeze-frame (`object-contain object-top`) during modal occlusion or splitter drag, plus `Annotate Region` overlay cropping HD PNGs + URL + notes directly into the bottom composer.
5. **Strictly 5-Tab Settings & Quiet Background Updates**:
   - `192px` left rail: **`General · Models & Engines · Permissions · Skills & Knowledge · Advanced & Labs`** (no placeholder "Coming soon" tabs; unified API providers + 5 Local ACP CLI engines with structured health status).
   - Background updates never pop interrupting modals or steal navigation; ready updates appear only as a quiet single-line bottom-left chip (`vX.Y.Z Ready · Restart to Update`) inside the flat 2-item sidebar footer.
6. **Native Dual-OS Window Chrome**: Electron 45 `40px` unified titlebar — macOS reserves a `76px` traffic-light safe area; Windows 11 renders frameless native-metric (`46×32`) minimize/maximize/close controls with Snap layout support. Motion uses `180–220ms cubic-bezier(0.2, 0.8, 0.2, 1)` and globally respects `prefers-reduced-motion`.

---

## 2. Calibrated Warm-Neutral Surface & Ink Tokens

Defined in [apps/desktop/src/styles/workbench.css](../apps/desktop/src/styles/workbench.css) (Tailwind CSS v4, `system` default with explicit `data-theme="light" | "dark"` override):

| Token | Light Mode | Dark Mode | Role |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#FFFFFF` | `#121212` | Primary conversation stage |
| `--surface-rail` | `#F5F5F4` | `#181818` | `248px` sidebar rail & `192px` Settings nav |
| `--surface-workbench` | `#FAFAFA` | `#171717` | Right Workbench drawer (`Changes / Files / Terminal / Browser`) |
| `--surface-elevated` | `#FFFFFF` | `#1E1E1E` | Single-layer floating composer, dialogs, approval dock |
| `--surface-user` | `#F0F0EE` | `#1F1F1F` | Borderless tonal user message bubbles (`border: 0`) |
| `--surface-code` | `#F7F7F7` | `#141414` | Soft-wrapped code blocks and unified Diff hunks |
| `--ink-primary` | `#141414` | `#EDEDED` | Primary headings & prose (`> 14:1` contrast) |
| `--ink-secondary` | `#525252` | `#A3A3A3` | Supporting copy (`> 6.5:1` contrast) |
| `--ink-muted` | `#6B6B6B` | `#8A8A8A` | Line numbers, metadata & labels (`≥ 4.5:1` WCAG AA) |
| `--accent` | `#141414` | `#F2F2F2` | Matte high-contrast neutral primary CTA |
| `--accent-ink` | `#3B49C8` | `#8EA2FF` | Focus rings, active indicators & text links |

Semantic tones (`--tone-emerald`, `--tone-amber`, `--tone-rose`) indicate real operational state only (additions/synced, pending approvals/warnings, deletions/errors).
