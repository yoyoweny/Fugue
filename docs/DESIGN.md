**English** | [简体中文](./DESIGN.zh-CN.md)

# Fugue Desktop Design System (v0.2.6 — Studio Standard)

Fugue（赋格）is a transparent, zero-black-box multi-project, multi-agent desktop workbench. Its visual architecture adopts **Studio Standard (Operate Mode)**—sitting naturally alongside Antigravity, Codex, Grok Build, Claude Desktop, and Linear with zero learning curve, honest state representation, and borderless tonal craft.

## 1. Core Design Principles

1. **Trust Before Convenience**: Zero unsolicited scanning of local CLIs or apps on cold start. Local bridges (`Codex CLI`, `OpenCode`) stay disabled until explicitly enabled and probed by the user in Settings → Model Providers.
2. **State Honesty (Strict 3-State Main Canvas)**:
   - **Unconfigured (`!hasAnyActiveModel && !activeAgent`)**: Borderless typographic arrival with a single CTA (`Configure Model Providers`) landing directly on Settings → Model Providers. **No chat composer.**
   - **Ready & Idle (`hasAnyActiveModel && !activeAgent && !newChatDraft`)**: Quiet open canvas with understated inline triggers (`New Chat`, `Add Local Project`). **No disembodied composer.**
   - **New-Chat Draft (`Boolean(newChatDraft)`)**: Lightweight borderless context strip directly above the floating composer (`Project: No project ▾`, dynamically revealing local `Branch ▾` + `Worktree` toggle only when the chosen project directory is a verified Git repository via on-demand `project.inspectGit`). No empty conversation is persisted until the first message is sent.
   - **Active Agent (`Boolean(activeAgent)`)**: Full conversation or team topology stage with borderless elevated bottom composer, locked project/branch badge in the `40px` header, and contextual `⌘I` Harness Inspector drawer.
3. **Universal Multi-Provider Reasoning Discovery (Zero Ambiguity)**: Never display an ambiguous `Auto` effort mode or fake sliders. Across all current and future providers (Anthropic `capabilities.effort`, DeepSeek `effort`, OpenRouter `reasoning` & `supported_parameters`, Google Gemini `thinking`, xAI/Ollama `capabilities`, and OpenAI-compatible gateways), Fugue parses live `/models` capability & context-window metadata directly (automatically backfilling already-saved models on refresh), falls back to curated family profiles when omitted, and wires native modern protocols (`output_config.effort` on Claude 4.7+/5.x, `thinkingConfig.thinkingLevel` on Gemini 3+/4+, `reasoning_effort` on OpenAI/DeepSeek/Grok/GLM/Kimi, and Codex CLI).
4. **Silent-When-Healthy Status**: Never show a green "Engine ready" badge for local daemon IPC. The sidebar footer displays only `Settings` when healthy and ready; subtle inline status appears exclusively when zero models are configured (`No model configured`, clickable to Model Providers) or when local service connectivity degrades.
5. **Borderless Tonal Hierarchy**: Eliminate nested rounded-border card cages. Separate regions via calibrated luminance steps (`--surface-canvas`, `--surface-rail`, `--surface-elevated`, `--surface-field`), generous whitespace, optical alignment, and crisp typography.
6. **Native macOS Overlay Fusion**: Full-height seamless sidebar extending directly underneath native macOS traffic lights (`titleBarStyle: "Overlay"`, `hiddenTitle: true`, `core:window:allow-start-dragging`) with a unified `40px` top chrome band centered on the traffic lights and a fixed, non-teleporting top-left toolbar (`SidebarSimple` toggle + collapsed `NotePencil` quick chat).

## 2. Three-Layer Token Architecture

Defined in [apps/desktop/src/styles/workbench.css](../apps/desktop/src/styles/workbench.css) using Tailwind CSS v4 (`@tailwindcss/vite`) and native `light-dark()` with explicit `data-theme` override (`system` default):

| Token | Light Mode | Dark Mode | Role |
|---|---|---|---|
| `--surface-canvas` | `#FAFAFB` | `#0E0F12` | Primary workspace stage |
| `--surface-rail` | `#F1F2F5` | `#141519` | Full-height sidebar, Inspector drawer, Settings nav rail |
| `--surface-elevated` | `#FFFFFF` | `#191B22` | Floating composer, base dialogs, approval surfaces |
| `--surface-modal-nested` | `#FFFFFF` | `#20232D` | Nested dialogs (`ModelConfigModal`, `CitationDialog`) & popovers |
| `--surface-field` | `#EBEDF2` | `#20232C` | Recessed inputs, selects, inline chips on base surfaces |
| `--surface-field-nested` | `#F2F3F7` | `#171921` | Recessed inputs, segmented tracks, and menus inside nested modals |
| `--surface-code` | `#F3F4F7` | `#12141A` | Code blocks and unified diff views |
| `--ink-primary` | `#111318` | `#F2F3F6` | Primary text (>15:1 contrast) |
| `--ink-secondary` | `#4A5160` | `#9EA4B2` | Supporting text (>6.5:1 contrast) |
| `--ink-muted` | `#646B7B` | `#7D8496` | Metadata & labels (>=4.6:1 WCAG AA) |
| `--accent` | `#4F5BD5` | `#7281FF` | Primary CTA, active focus rings, context horizon |

Semantic tones (`--tone-emerald`, `--tone-amber`, `--tone-rose`) are reserved exclusively for real operational state (running agents, tool approval gates, compaction thresholds, errors).

## 3. Component & Iconography Standards

- **Icons**: `@phosphor-icons/react` across all UI chrome (consistent optical stroke weight, `aria-hidden="true"` on decorative glyphs); custom SVG reserved solely for the 3-voice `FugueMark` brand glyph.
- **Accessible Overlays & Bespoke Controls**: `@radix-ui/react-dialog` (`DialogShell` with `base` and `nested` z-index/backdrop elevation layers and calibrated rim+shadow separation), `@radix-ui/react-switch` (`Switch`), `@radix-ui/react-tabs` (Harness Inspector), bespoke `SegmentedControl` and `SelectMenu` popovers (replacing raw OS `<select>` chevrons), custom `.fg-range` sliders, and collapsible Advanced Limits in `ModelConfigModal`.
- **Typography**: System native sans stack (`SF Pro Text`, `Inter`, `PingFang SC`) paired with `SF Mono` / `JetBrains Mono` (`tabular-nums`) for token budgets, cache hit rates, and file paths.
- **Live Run Feedback, Isolated Provider Slots & Direct Error-to-Provider Routing**: From millisecond 0 after sending a prompt, `ChatStage` renders a live pulsing activity status row (`Connecting to model…` / `Thinking…` / `Running <tool>…` + elapsed timer), auto-expands streaming thinking traces, swaps the send button into a `Stop` abort control while active, and surfaces every pre-flight or runtime error as an inline error card with one-click `Configure API Key` and `Retry` actions. Each provider account slot (`OpenAI`, `DeepSeek`, `Anthropic Claude`, `Google Gemini`, `Custom`) maintains strictly isolated credentials, base URLs, and fetched model lists so OpenAI-compatible vendors never overwrite each other; clicking `Configure API Key` on an error card routes directly to the active model's provider tab (and opening Model Providers defaults to the active enabled model's preset). Successful remote `/models` fetches with a newly entered API key auto-save that verified credential to that provider's isolated vault slot.
- **Defaults & Shortcuts**: Theme `system`, Language `system` (`zh-CN` / `en`), Send `Enter` (with CJK IME composition guard, `Shift+Enter` newline); `⌘B` sidebar, `⌘N` new standalone chat, `⌘I` active-agent inspector, `⌘,` settings.
