**English** | [简体中文](./ipad-desktop-workbench.zh-CN.md)

# Fugue Go iPad & Apple Silicon Mac Desktop-Class Workbench Spec (v0.8.5)

> **Authority & Inheritance**: Frozen interaction and visual contract for the `v0.8.5` (iOS Build 13 / App Store 1.1) large-screen upgrade, owned by `@ux-chief` with Stage 3 pixel-level release veto authority. Palette tokens, optical material, the 6 custom brand SVGs, zero-`CLI` terminology, and flat anti-nesting rules inherit strictly from [warm-atelier-2026.md](./warm-atelier-2026.md); Phone (`< 768pt`) behavior inherits [mobile-v1-spec.md](./mobile-v1-spec.md) with **zero regressions**.

---

## 1. Three-Tier Responsive Breakpoints & Pane Geometry

Add `desktopWorkbenchBreakpoint: 1024` (retaining `splitBreakpoint: 768`) in [mobile/src/theme/tokens.ts](../../mobile/src/theme/tokens.ts) and export a single `resolveAdaptiveLayout(width, height)` helper driving [mobile/App.tsx](../../mobile/App.tsx):

| Tier | Window Width | Target Devices / Modes | Columns | Left Sidebar (`LeftDrawer`) | Center Chat Stage | Right Workbench (`RightWorkbenchPanel`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1 · Phone** | `< 768pt` | iPhone / Android phone / iPad Slide Over | **1 col** | Gesture overlay drawer (unchanged) | Full-width stage + 50pt single-row pill composer | Existing bottom modal sheets (`DiffViewerSheet`, `MobileArtifactModal`, `ToolDetailSheet`) |
| **Tier 2 · Medium Split** | `768–1023pt` | iPad 11" Portrait (`834pt`) / iPad Split View | **2 cols + right overlay** | Collapsible docked rail: **`256pt`** (`0pt` collapsed) | `flex: 1`, centered reading column `maxWidth: 688pt`, `24pt` horizontal padding | **Right slide-over sheet** (`clamp(340, width * 0.52, 420)pt` + subtle `scrim`); tap scrim or close button to dismiss—**never compresses center stage** |
| **Tier 3 · Wide Workbench** | `≥ 1024pt` | iPad 11"/13" Landscape (`1194pt` / `1376pt`), 13" Portrait (`1032pt`), Apple Silicon Mac (Designed for iPad) | **3 collapsible cols** | Collapsible docked rail: **`244pt`** (`1024–1179pt`), **`260pt`** (`≥ 1180pt`) | `flex: 1` (hard floor `minWidth ≥ 440pt`), messages & wide composer centered at **`maxWidth: 688pt`** (within `664–700pt` golden measure) | **Docked inline 3rd pane**: **`340pt`** (`1024–1179pt`), **`380pt`** (`1180–1319pt`), **`420pt`** (`≥ 1320pt`; e.g., 13" Landscape `1376 = 260 + 696 + 420`) |

### 1.1 Surface Hierarchy, Hairlines & Default Open/Close Policy
- **Calm Surface Tone Shifts (Zero Nested Boxes)**: Left rail `palette.rail` (`#191714` / `#F3EEE6`) → Center stage `palette.canvas` (`#131210` / `#FAF7F2`) → Right workbench `palette.settingsBg` (`#161412` / `#F4EFE7`, 1:1 with Desktop `--surface-workbench`). Separate panes solely with `StyleSheet.hairlineWidth` (`palette.hairline`); never use thick borders or boxed-in frames.
- **Narrow 3-Column Guard (`1024–1079pt`, e.g., 13" Portrait `1032pt`)**: When both sidebars are open inside `1024 ≤ width < 1080`, clamp Left Sidebar to `236pt` and Right Workbench to `340pt`, preserving `≥ 456pt` for the center reading column.
- **Cold Empty vs. Active Content State Machine**:
  - **Left Sidebar**: Open by default at `width ≥ 768pt`; user toggle persists for the session.
  - **Right Workbench**: Track `workbenchPref: 'auto' | 'open' | 'closed'` (default `'auto'`):
    - **Cold empty / zero content**: **Collapsed by default** so first launch opens into a serene, uncluttered 2-column Warm Atelier canvas.
    - **Contextual reveal (`width ≥ 768pt`)**: Tapping an inline Diff card, Artifact/Canvas card, Plan card, or Tool step pill in `MobileChatScreen` **opens `RightWorkbenchPanel` directly to the corresponding Tab and item** instead of popping a phone bottom modal.
    - **Respect manual collapse**: Once the user manually closes the Right Workbench (`'closed'`), incoming stream updates **never force-reopen it**—instead, surface a quiet count or live pulse dot on the TopBar workbench toggle. Switching to an empty chat while in `'auto'` collapses the workbench automatically.
- **Motion**: Use `STUDIO_METRICS.drawerSpring` (or `220ms cubic-bezier(0.22, 1, 0.36, 1)`); degrade gracefully to `160ms` fade / instant toggle when Reduce Motion is enabled.

---

## 2. Deduplicated iPad TopBar (`width ≥ 768pt`)

Eliminate the duplicate `NewChatIcon` currently shown simultaneously in `TopBar` (top-right) and `LeftDrawer` (top-right of search bar). Keep `TopBar` height at `52pt` (plus `insets.top`), background `palette.canvas`, showing its bottom `palette.hairline` only when `chatScrolled === true`.

| Slot | Phone (`< 768pt`, unchanged) | iPad / Mac (`≥ 768pt`, Left Sidebar Open) | iPad / Mac (`≥ 768pt`, Left Sidebar Collapsed) |
| :--- | :--- | :--- | :--- |
| **Left** | Drawer menu button (with amber approval dot) | **Sidebar collapse button** (`PanelLeftIcon`, `36×36pt`, `hitSlop={6}`) | **Sidebar expand button** (`7pt` `palette.amber` dot at top-right if background approval pending) + adjacent **`NewChatIcon`** (`gap: 4pt`) |
| **Center** | Centered `Engine · Model` + host status trigger | Calm centered conversation title (`Fugue` when empty; single-line truncated title when active) + subtle host/mode subtitle (`● MacBook Pro` or `Pocket Direct`; tapping still opens `ModelEngineSheet` or setup sheet) | Same as open state |
| **Right** | `NewChatIcon` | **Never render `NewChatIcon` here.** Single **Right Workbench toggle** (`PanelRightIcon`, height `36pt`, `hitSlop={6}`): active state uses `palette.accentSoft` + `palette.accentTint`; inactive uses transparent + `palette.inkSecondary`. When content exists, show compact single-line count (diffs/artifacts) or `6pt` `palette.emerald` pulse dot when running; omit badge when empty. | Same as open state |

---

## 3. Desktop-Class Wide Velvet Composer (`width ≥ 768pt`)

Aligns with Desktop's Velvet Floating Composer ([ComposerToolbar.tsx](../../apps/desktop/src/components/chat/composer/ComposerToolbar.tsx)), replacing the 50pt phone pill on `width ≥ 768pt` (Phone `< 768pt` remains unchanged) using **100% real wired capabilities—strictly zero fake controls**.

### 3.1 Geometry & Optical Material
- **Alignment**: Centered inside the center stage at `maxWidth: 688pt`, `24pt` horizontal stage inset, bottom padding `Math.max(16, bottomInset + 8)` (`8pt` when soft keyboard is visible).
- **Single Flat Elevated Island**: `backgroundColor: palette.elevated`, outer **`borderRadius: 24`** (nested radius rule: `24pt − 10pt pad = 14pt` inner pills / `999pt` circular send seal), `borderWidth: 1`, `borderColor: isFocused ? accentFocus : palette.hairlineStrong`, **top edge `borderTopColor: palette.specularTopEdge`**, plus `composerShadowDark` / `composerShadowLight`.
- **No Redundant Floating Chip**: Hide the standalone `ComposerContextChip` above the composer on `width ≥ 768pt` (engine and host now live directly in the composer toolbar). Keep `QueuedPromptStrip`, `MobileActionSheet` (approvals/choices), centered `28pt` handoff notice pill, and `LiveActivityStrip` aligned to `maxWidth: 688pt`.

### 3.2 Two-Row Layout & Strictly `≤ 4` Real Toolbar Controls
1. **Top Row · Multiline Input**:
   - Inline `ComposerAttachmentStrip` at top when images/files are attached (`marginBottom: 6`).
   - Multiline `TextInput`: `minHeight: 44pt`, `maxHeight: 180pt`, `fontSize: 15.5`, `lineHeight: 23`, `paddingHorizontal: 14`, `paddingTop: 12`, `paddingBottom: 6`. Swaps cleanly in place to `ComposerVoiceWaveformRow` during voice capture/transcription.
2. **Bottom Row · Left & Right Toolbar (`height: 36pt`, `paddingHorizontal: 10`, `paddingBottom: 10`)**:
   - **Left Controls (Strictly `≤ 4` real controls)**:
     1. **`+` Attach & Slash Button** (`32×32pt` circle, `hitSlop={6}`): Photo, Camera, File, Slash commands.
     2. **Engine · Model Pill** (`height: 30pt`, `borderRadius: 14`, opens centered `ModelEngineSheet`): displays the 6 custom brand SVGs (`EngineBrandIcon` for `DSH` / `Claude Code` / `Codex` / `Gemini` / `OpenCode` / Direct API—zero `>_`, zero `CLI`) + compact model label + chevron.
     3. **Reasoning Effort Selector (Capability-Gated)**: Rendered **ONLY when active model has `supportsThinking === true`**; shows current level (`Low` / `Medium` / `High` / `Max`) and updates directly via `store.setActiveReasoningEffort(level)`. Hidden when unsupported.
     4. **Remote Host Status Chip (Conditional)**: Rendered when a paired computer exists or is active (`6pt` status dot + computer name; opens `ModelEngineSheet` on the `Computers` segment). Omitted cleanly when unconfigured/no paired hosts (leaving 2–3 calm controls).
     - **Hard Prohibition**: Mobile Relay RPC does not yet expose `executionMode (Plan/Build)` or `permissionMode` mutations; **fake buttons for these are strictly forbidden**.
   - **Right Controls**:
     - Subtle keyboard hint (`11pt`, `palette.inkMuted`, e.g., `⌘⏎ Send`, shown only on `width ≥ 1024pt` outside voice mode).
     - **Voice Dictation Button** (`32×32pt`, backed by `useComposerVoice`).
     - **Fired Terracotta Circular Action Seal** (`34×34pt`, `borderRadius: 17`, `palette.ctaBg` `#D98254` / `#B2522B` + `palette.ctaFg` `#16110E` / `#FFFCF8`): Send (`↑`) when idle with content; Stop (`■`) when running empty; paired Steer/Queue (`↑`) + Stop (`■`) when running with draft (matching Desktop `ComposerToolbar.tsx`).

---

## 4. Collapsible Right Workbench (`RightWorkbenchPanel`) — 3 Real Tabs

Mounted on `palette.settingsBg` (`#161412` / `#F4EFE7`) with a **`52pt` header bar** (plus `insets.top`, hairline-aligned to `TopBar`), left `1px` `palette.hairline`, and strictly zero nested card-in-card borders.

### 4.1 Header Tabs & Close Action
Strictly **3 real data-backed Tabs** (no fake PTY Terminal or WebContentsView Browser tabs):
1. **`Changes`** (source: `activeDiffs`): optional monospace `+add / -del` (`palette.emerald` / `palette.rose`) or file count badge.
2. **`Canvas`** (source: `artifacts`): optional artifact count badge.
3. **`Activity`** (source: `activePlan` + conversation `toolSteps` + conditional `activeSwarm`): `6pt` pulsing `palette.emerald` dot while running, or total step count.

Active tab uses `palette.accentSoft` + `palette.accentTint` (`borderRadius: 10`, `height: 30pt`); inactive uses transparent + `palette.inkSecondary`; far right hosts a single `CloseIcon` (`32×32pt`, `hitSlop={6}`).

### 4.2 Tab Reuse & Empty States
- **`Changes`**: Extract `DiffViewerContent` from [DiffViewerSheet.tsx](../../mobile/src/components/DiffViewerSheet.tsx) and embed inline (reusing `DiffFileSelector`, `DiffHunkBlock`, `DiffUndoToastBar`, 4s undo, hunk Keep/Revert/Copy, and line annotations; Phone `DiffViewerSheet` wraps the same content).
  - Empty state: Monochrome diff icon + `No file changes yet` / `暂无代码变更` + 1-line description (`File edits from this thread will appear here for block-level review.`).
- **`Canvas`**: Extract `ArtifactPreviewContent` from [MobileArtifactModal.tsx](../../mobile/src/components/MobileArtifactModal.tsx) and embed inline (reusing `buildStandaloneCanvasHtml` WebView rendering for HTML/SVG/Mermaid, Preview/Source toggle, Copy, and Share). Multi-artifact threads show a single-row pill switcher above a `flex: 1` flat WebView canvas.
  - Empty state: Canvas icon + `No canvas artifacts yet` / `暂无画布预览` + 1-line description (`Generated HTML, SVG, and Mermaid diagrams render live here.`).
- **`Activity`**: New `RightWorkbenchActivityTab.tsx` (`< 260L`), rendering flat hairline-separated sections (`16pt` vertical rhythm, zero boxed wrappers):
  1. **Plan** (when `activePlan` present): `Plan · done/total` header + clean status rows.
  2. **Swarm** (ONLY when `activeSwarm` active; hidden by default): reuses `swarm-sheet/SwarmLists.tsx`.
  3. **Tool Timeline** (flattened `toolSteps` across thread): localized verb (`translateToolActionVerb`), target summary, status dot, and duration (`ms`/`s`). Tapping a row expands its inline detail accordion (reusing `ToolDetailCodeSection` from `tool-detail/ToolCodeBlock.tsx` + copy action) without spawning a nested modal.
  - Empty state: Timeline icon + `No activity yet` / `暂无执行记录` + 1-line description (`Plans, tool calls, and live outputs appear here as agents work.`).

### 4.3 Modularity Budget (`< 400L` per file)
Split cleanly into `AdaptiveSheetModal.tsx` (~120L), `RightWorkbenchPanel.tsx` (~200L), `RightWorkbenchActivityTab.tsx` (~240L), `WideComposerBar.tsx` (~260L), `DiffViewerContent.tsx`, and `ArtifactPreviewContent.tsx`.

---

## 5. Centered Floating Dialogs & Keyboard / Pointer Ergonomics

### 5.1 Shared `AdaptiveSheetModal` (`width ≥ 768pt`)
Phone (`< 768pt`) retains full-width bottom sheets (`borderRadius: 28` top, drag grabber, `slide`). On `width ≥ 768pt`, morph into a **Centered Floating Dialog**:
- Dimmed `palette.scrim` backdrop (tap outside to close), `fade` entrance, **no drag grabber**, uniform **`20pt` border radius**, `backgroundColor: palette.rail` (`palette.settingsBg` for Settings), `borderWidth: 1`, `borderColor: palette.hairlineStrong`, **`borderTopColor: palette.specularTopEdge`**, elevated Warm Atelier shadow.
- **Target Dimensions (`width ≥ 768pt`)**:
  - `ModelEngineSheet`: `width: min(540, W - 64)`, `maxHeight: min(680, H - 80)`.
  - `SettingsNavigator`: Keep native centered iOS `pageSheet`; Android tablet / non-pageSheet hosts use centered `width: min(720, W - 64)`, `height: min(760, H - 80)`.
  - `ConnectHostSheet`: `width: min(520, W - 64)`, `maxHeight: min(640, H - 80)`.
  - `QuickProviderSheet` (and setup / `ComposerPlusSheet`): `width: min(480, W - 64)`, `maxHeight: min(580, H - 80)`.

### 5.2 Hardware Keyboard Shortcuts & React Native Implementation Boundary
- **Shortcuts**: `⌘N` (New Chat), `⌘\` (Toggle Left Sidebar), `⌘⇧B` (Toggle Right Workbench), `⌘,` (Open Settings), `Esc` (Dismiss topmost modal/overlay; never abort an active run), `⌘⏎` (Send message; `Enter` send / `Shift+Enter` newline ONLY when natively IME-safe).
- **RN 0.76 / Expo SDK 52 Technical Boundary**:
  - **Global `⌘` shortcuts**: RN 0.76 JS lacks global hardware key-command hooks; bridge via a minimal iOS native `UIKeyCommand` Expo plugin under `mobile/plugins/` so shortcuts work natively on iPadOS (including hold-`⌘` discoverability HUD) and Apple Silicon Mac ("Designed for iPad").
  - **CJK IME Safety (`Enter` vs `Shift+Enter`)**: Standard RN `TextInput` `onKeyPress` cannot reliably distinguish `shiftKey` or suppress CJK IME composition commit on iOS hardware keyboards. Unless a native `UITextView` subclass guards marked-text IME state, keep **`Enter` = newline and `⌘⏎` = send** so Pinyin/CJK composition confirmation **never** sends partial input prematurely.

### 5.3 Pointer / Trackpad Hover Feedback
Provide a lightweight `HoverablePressable` using RN 0.76 iOS `onHoverIn` / `onHoverOut` (`UIHoverGestureRecognizer`) applying subtle `150ms` `palette.pressed` tint shifts (zero scale jitter) across sidebar rows, TopBar buttons, Wide Composer pills, Right Workbench tabs, and Diff/Tool rows, preserving `≥ 44×44pt` touch hit areas.

---

## 6. Stage 3 Pixel Veto Matrix (`@ux-chief` Release Gate)

Submit **12** real Simulator / device Light + Dark PNGs for pixel-level sign-off:

| # | Device & Logical Resolution | Filenames (Dark / Light) | Verification Focus |
| :--- | :--- | :--- | :--- |
| 1–2 | iPad Pro 13" Landscape (`2752×2064` / `1376×1032pt`) | `ipad-land-01-empty-dark.png` / `02-light.png` | Cold empty: Left `260pt` open, Right **collapsed by default**, zero duplicate `NewChatIcon`, centered `FugueMark` + Wide Velvet Composer |
| 3–4 | iPad Pro 13" Landscape (`2752×2064`) | `ipad-land-03-workbench-dark.png` / `04-light.png` | **3-column active**: Left + Center golden reading column (Wide Composer + custom brand SVGs) + Right Workbench open on real `Changes` / `Canvas` / `Activity` |
| 5–6 | iPad Pro 13" Landscape (`2752×2064`) | `ipad-land-05-dialog-dark.png` / `06-light.png` | Centered Floating Dialog (`ModelEngineSheet` or `SettingsNavigator`): `20pt` radius, `1px` specular top edge, zero drag grabber |
| 7–8 | iPad Pro 13" Portrait (`2064×2752` / `1032×1376pt`) | `ipad-port-07-stage-dark.png` / `08-light.png` | Portrait sidebar collapse/expand + Wide Composer + deduplicated TopBar (`NewChatIcon` appears in left slot only when sidebar collapsed) |
| 9–10 | iPad 11" Portrait / Split View (`768–1023pt`, e.g., `1668×2388`) | `ipad-tier2-09-overlay-dark.png` / `10-light.png` | Tier 2 Right Workbench opening as slide-over sheet without squeezing center reading column |
| 11–12 | iPhone 17 Pro (`1206×2622` / `402×874pt`) | `iphone-reg-11-chat-dark.png` / `12-light.png` | **Zero Phone regression**: 1-column stage, 3-slot Phone TopBar, 50pt single-row pill composer |

### Hard `[REJECT]` Veto Rules
1. Duplicate `NewChatIcon` visible simultaneously in `LeftDrawer` and `TopBar`.
2. Any fake / unwired button in the Wide Composer (e.g., fake `Plan/Build`, fake permission toggle, or Reasoning Effort shown on a model with `supportsThinking === false`).
3. Full-width bottom sheet or visible drag grabber on `width ≥ 768pt` for `ModelEngineSheet`, `SettingsNavigator`, `ConnectHostSheet`, or `QuickProviderSheet`.
4. Nested boxes inside `RightWorkbenchPanel`, wrong surface tone (must use `palette.settingsBg`), or Right Workbench auto-opening on cold empty state.
5. Any `CLI` jargon, `>_` fallback icons, `< 4.5:1` WCAG AA contrast failure, or center reading column squeezed `< 440pt`.
6. Any iPhone (`< 768pt`) layout regression, or CJK IME `Enter` sending incomplete composed text.
