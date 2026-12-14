**English** | [简体中文](./DESIGN.zh-CN.md)

# Fugue UI/UE Design Specification (v1)

Fugue's desktop interface follows **Polyphonic Minimalism**: zero unsolicited probing, zero onboarding clutter, and mainstream AI workspace muscle memory. Independent chats start in one click without picking a folder, projects attach on demand, and every provider, bridge, model budget, and knowledge scope lives where users naturally expect it.

---

## 1. Spatial Architecture

- **Ultra-Clean Top Bar (`40px`)**: Contains only the sidebar toggle (`Cmd/Ctrl+B`), brand mark, and—only when tool calls await confirmation—a quiet pending-approval pill. No settings icon, no inspector button, and no port numbers live in the top chrome.
- **Navigation Sidebar (`248px`, collapsible)**:
  - **Top Action**: `+ New Chat` creates a clean standalone chat immediately (`__general__`) without opening a directory picker.
  - **Standalone Chats**: Quiet thread list with status dot, inline rename, and inline delete confirmation.
  - **Projects**: Dedicated section with `+` to attach a local repository via OS folder picker. Hovering a project row reveals `+` (new Agent inside that project) and `⚙` (Project Settings & Project Knowledge Base). Active teams (`CollabGroup`) collapse neatly under their project.
  - **Bottom-Left Footer**: Standard `⚙ Settings` entry (`Cmd/Ctrl+,`) and a subtle engine readiness indicator.
- **Focused Main Canvas (`760px` reading column)**:
  - **Cold Start / Blank State**: Pure whitespace with a single pinned floating composer at the bottom. Zero marketing copy, zero onboarding cards, and zero unsolicited local-CLI detection banners. If no model is enabled yet, one quiet line under the composer links to Settings.
  - **Active Chat Header (`44px`)**: Shows the active chat title, workspace badge (and worktree branch if isolated), `Chat | Team` toggle (only when teammates form a group), and the **Inspector** toggle (`Cmd/Ctrl+I`)—strictly scoped to the active Agent and hidden whenever no Agent is active.
  - **Pinned Floating Composer**: Anchored to the bottom of the stage with `/` quick commands, `Enter` to send / `Shift+Enter` for newline (with CJK IME `isComposing` protection), unified enabled-model + reasoning-effort picker, worktree toggle, and a subtle context progress ring that opens the active Agent's Inspector.
- **Unified Settings Modal (`SettingsDialog`)**: Standard left-nav + right-pane layout with exactly **3 sections**:
  1. **General**: Appearance (`System` / `Light` / `Dark`), Language (`System` / `简体中文` / `English`), Send Shortcut (`Enter` / `Cmd/Ctrl+Enter`).
  2. **Model Providers**: Unified list of API providers (OpenAI, DeepSeek, Anthropic Claude, Google Gemini, Custom OpenAI-Compatible) and opt-in local CLI bridges (Codex CLI, OpenCode), plus a reserved OAuth slot. API providers support `Base URL` + `API Key`, **Fetch Models**, manual model ID entry, per-model enable switches, and a per-model `⚙` modal for max context window, sweet-spot threshold, max output tokens, and trust tier. Local CLI bridges start disabled by default and probe local binaries only when the user clicks **Detect & Enable**.
  3. **Global Knowledge Base**: Organization-wide (`scope: 'global'`) collections and version lineage inspection.

---

## 2. Visual System & Micro-Interactions

- **Adaptive Dual Theme (`system` default)**: Follows OS light/dark preference natively via `<meta name="color-scheme" content="light dark">` and CSS `light-dark()` tokens, with explicit override in General Settings.
- **Tactile Feedback**: Restrained `140ms cubic-bezier(0.2, 0, 0, 1)` hover, press (`scale(0.98)`), switch thumb, and hover-reveal micro-icon transitions, respecting `prefers-reduced-motion`.
