**English** | [简体中文](./DESIGN.zh-CN.md)

# Fugue UI/UE Design Specification (v1)

Fugue's desktop interface follows **Polyphonic Minimalism**: multiple independent agents run quietly in their own lanes and weave together only when the user calls them into a team. The presentation layer puts **conversation, code review, and creative flow** at the center while keeping engineering telemetry, team coordination, and runtime tuning one click away through progressive disclosure.

---

## 1. Spatial Architecture (2+1 Progressive Shell)

- **Compact Top Chrome (`40px`)**: Single-row header with sidebar toggle (`Cmd/Ctrl+B`), workspace switcher, and at most three quiet controls on the right: pending approval badge (visible only when an action awaits confirmation), **Inspector** toggle (`Cmd/Ctrl+I`, off by default), and **Settings** (`Cmd/Ctrl+,`).
- **Workspace & Thread Sidebar (`248px`, collapsible)**: Groups threads by project workspace. Active teams (`CollabGroup`) collapse into a clean group row with member switcher; standalone chats stay completely quiet. Each thread row displays only a compact status indicator, title (with inline rename/delete), and subtle hover affordances. The bottom footer holds a single **Knowledge Base** entry and a quiet engine readiness dot.
- **Focused Stage (`760px` reading column)**:
  - **Context Strip (`44px`)**: Shows active thread title, workspace name (plus worktree branch if isolated), and a `Chat | Team` view toggle **only** when the active agent belongs to a collaboration group.
  - **Conversation Stream**: Clean user messages and borderless Markdown assistant replies with syntax-tinted code blocks, copy buttons, inline `[cite]` badges opening provenance, single-line collapsible reasoning traces, inline human-readable tool approval cards, inline collapsible file diffs, and subtle system dividers for automatic model fallbacks.
  - **Pinned Floating Composer**: Always anchored at the bottom of the stage. Supports `/` quick commands, `Enter` to send / `Shift+Enter` for newline (with full IME `isComposing` protection and configurable `Cmd/Ctrl+Enter`), unified **Model & Reasoning Effort** picker, worktree isolation toggle, and a subtle context sweet-spot ring that opens the Harness Inspector on click.
- **On-Demand Harness Inspector (`380px`, hidden by default)**: Slides open from the right when requested, organized into three compact tabs: **Context & Memory** (sweet-spot gauge + 7-slot compaction diff), **Request & Cache** (prefix cache hit rate, TTFT, breakpoints, redacted payload), and **Trace** (turn timeline).

---

## 2. Visual System & Dual Theme

- **Adaptive Color Scheme (`system` default)**: Follows OS light/dark preference natively via `<meta name="color-scheme" content="light dark">` and CSS `light-dark()` tokens, with explicit override (`System` / `Light` / `Dark`) in Settings.
- **Restrained Neutral Surfaces**: Graphite dark (`#0d0f13` / `#13161b` / `#191d24`) and crisp warm-neutral light (`#f7f8fa` / `#ffffff` / `#eef1f6`), separated by hairline borders and generous whitespace rather than heavy card nesting.
- **Single Brand Accent**: One calm indigo-blue accent (`#3b6cf6` light / `#7aa2ff` dark) for primary actions, active selections, and citations. Semantic colors (amber for approval, emerald for ready, rose for error) appear only as tiny dots or inline action strips—never rainbow pill walls.

---

## 3. Zero-Friction Onboarding & Human-First Copy

- **10-Second First Run**: Opening `Fugue.app` with zero projects displays a centered launch stage showing detected readiness (e.g., local Codex CLI or configured API keys) and a primary **Open Local Project Folder** action powered by the native OS directory picker (`pickWorkspaceDirectory()`), creating the project and first chat in one click.
- **Bilingual i18n (`system` default)**: Auto-detects `zh-CN` vs `en` from `navigator.language` with manual switching in Settings. Internal runtime tokens (`WAITING`, `AWAITING_APPROVAL`, `127.0.0.1:port`, `ask_user Gate`, `EMA Calibration`) are translated into plain human language across both locales.
