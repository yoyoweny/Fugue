**English** | [简体中文](./quiet-power-interactions.zh-CN.md)

# Fugue `v0.9.0` "Quiet Power" Cross-Platform Micro-Interactions Spec (Phase 3 Frozen Contract)

> **Product Philosophy**: **One calm, natural gesture replaces five tedious engineering steps.**
> Frozen UX and visual contract for `v0.9.0` Phase 3 across Desktop, iPad, iPhone, and Android, owned by `@ux-chief` with Stage 3 pixel & motion veto authority. Colors, optical specular edges, the 6 custom brand SVGs, zero-`CLI` terminology, and flat anti-nesting rules inherit strictly from [warm-atelier-2026.md](./warm-atelier-2026.md) and [ipad-desktop-workbench.md](./ipad-desktop-workbench.md). Every implementation file must stay `≤ 450L`.

---

## 1. Drag Sidebar Agent Directly into Composer (Desktop Drag · Mobile 1-Tap Insert)

### 1.1 Desktop (`apps/desktop`) Drag-and-Drop Loop
- **Draggable Source**: Every non-active sidebar `ThreadRow` supports native drag (`application/x-fugue-peer-agent` payload: `agentId`, `displayName`, `engineType`, `projectId`, `projectName`, `peerCollabCapability`).
- **Restrained Drop Feedback (Zero Curtains, Zero Bounce)**:
  - Hovering a dragged peer near the Velvet Composer **never** dims the screen or opens a modal drop curtain; it simply transitions (`150ms cubic-bezier(0.22, 1, 0.36, 1)`) the composer border to `1px solid var(--accent-ink)` + `0 0 0 3px var(--accent-focus-ring)` and reveals a quiet `12px` inner hint: `Drop to connect @Name · Engine`.
- **Compact Entity Chip**:
  - Dropping inserts a single-line chip (`height: 26px`, `borderRadius: 999px`, `gap: 6px`) inside the composer chip strip: custom brand SVG (`14px`, zero `>_`) + `@displayName` + subtle `×` button.
  - **Editing & Deduplication**: Removable via `Backspace` at input index 0 or clicking `×`; re-dropping the same `agentId` is idempotent (brief `150ms` border highlight on the existing chip).
  - **Hover Status Preview**: Hovering for `200ms` (or keyboard focus) opens a flat lightweight card (`maxWidth: 260px`, `12px` radius, `1px --specular-top`) showing peer engine, status dot (`Idle / Working / Awaiting Approval`), and a 1-line summary from `AnchoredStateCard`.
- **Transparent Capability Distinction & Honest Fallback**:
  - **`bidirectional`**: Warm `var(--accent-soft)` fill + `1px var(--accent-border)`.
  - **`context_only`** (active engine lacks collaborative MCP write tools): Neutral `var(--surface-field)` fill + `1px var(--edge-subtle)` with a muted `10.5px` suffix `Read-only`; hover/tap states honestly: *"Current engine can only read peer progress; a summary is injected on send. Switch to a collaborative engine for two-way dialogue."*

### 1.2 Mobile & iPad (`mobile/`) Parity
- Typing `@` opens an anchored peer suggestion strip above the composer (`maxHeight: 180pt`, `14pt` radius, `1px specularTopEdge`); `+` menu also exposes **`Reference Peer Agent`**, inserting the identical compact entity chip (`height: 28pt`, retaining the `Read-only` label and `×` removal).

---

## 2. Transparent Cross-Agent Collaboration Round-Trip Cards (Zero Nesting)

- **Sender Thread (Single Flat Handoff Strip)**:
  - Single-layer flat container (`var(--surface-elevated)`, `1px solid var(--edge-whisper)`, `14px` radius—**never nest bordered cards inside**):
  - **Collapsed Single Row** (`minHeight: 40px`, `padding: 10px 14px`): target brand SVG + `→ Delegated to Name (Engine)` + subtle breathing status (`6px` dot: `Working / Replied / Read-only summary injected`) + expand chevron + **`↗ Open`** jump link (navigates directly to the peer thread with quick return).
  - **Expanded Accordion** (`200ms cubic-bezier(0.22, 1, 0.36, 1)`): separated internally by one `1px --edge-whisper` hairline into `Sent` (3-line clamp with expand) and `Reply` (standard Markdown/code rendering).
- **Recipient Thread (Origin Attribution)**:
  - Incoming peer requests use a calm `var(--surface-rail)` wash + `2px` left terracotta bar instead of a human user bubble, topped with an inline attribution line `← From Name (Engine)` (brand SVG + click-to-jump-back).
- **Cross-Project Approvals**: Reuse the canonical **3-button approval card** (`Allow Once` / `Allow These Projects for Session` / `Decline`) clearly naming `Source Project → Target Project`; composer remains unlocked during approval wait.

---

## 3. Selection Micro-Bubble (Quote Follow-Up & Fork with Engine Switch)

- **Desktop**: Selecting `≥ 8` non-whitespace characters inside an assistant message reveals a lightweight floating dual-action pill `8px` above the selection (`height: 32px`, `borderRadius: 999px`, `var(--surface-elevated)` + `1px --specular-top`, `150ms` fade + `2px` lift, never covering selected text):
  1. **`Quote`**: Inserts a collapsible quote chip (`"First 48 chars…" ×`) into the composer and focuses input without clearing any existing draft.
  2. **`Fork here`**: Clones turns `1..k` non-destructively into a sibling thread and focuses engine/input so users can compare another engine immediately.
- **Mobile & iPad**: Integrated into the assistant message long-press / action sheet (`Quote`, `Fork from here`), avoiding conflicts with native iOS/Android text selection handles.

---

## 4. Single-Turn "Retry with Another Engine"

- **Trigger**: Restrained **`Retry with engine`** icon in the assistant footer bar (`28×28px` Desktop / `32×32pt` + `hitSlop` Mobile).
- **In-Place Re-Run & Version Toggle**: Opens a compact engine popover (5 Local Agents with custom SVGs + Direct Models). Selecting an engine re-runs that turn in place against the preceding user prompt + `AnchoredStateCard` without duplicating user bubbles, surfacing a quiet inline switcher (`‹ 2 / 2 · Codex ›`) to compare prior versions (`1 / 2 · Claude Code`).

---

## 5. Local File / Folder Drop-to-Context & Smart Large-Paste Collapsing

- **File / Folder Drop (Desktop)**:
  - Drag files/folders from Finder, Explorer, or the Right Workbench `Files` tree into the composer (or right-click `Send to Current Chat`), reusing the quiet `1px` terracotta focus rim + `Drop to reference N items` hint.
  - Inserts compact `@relative/path` chips (`height: 26px`, truncated monospace basename, full relative path on hover, `×` / `Backspace` removable). Image drops route to the multimodal image strip.
- **Smart Large-Paste Collapsing (Desktop + iPad / Mobile)**:
  - Pasting text exceeding **`30 lines` or `2,400 chars`** collapses automatically into a single **`Pasted snippet · N lines`** chip instead of flooding the composer height.
  - Tapping/clicking opens a lightweight preview with **`Expand inline`** (converts back to editable plain text) and `×` remove.

---

## 6. Global Centered Command Palette (`⌘K` · Desktop + iPad)

- **Shared Geometry**: Centered dialog (`width: min(580px, W - 48)`, `maxHeight: min(480px, H - 96)`, **`20px`** radius, `var(--surface-elevated)` / `palette.rail`, `1px --specular-top`, `scrim`, `160ms` fade, **zero drag grabber**).
- **Keyboard Flow**: **`⌘K`** on macOS / iPadOS (wired through `FugueKeyCommands` `UIKeyCommand`), **`Ctrl+K`** on Windows / Linux; `↑`/`↓` navigate, `Enter` activates, `Esc` dismisses and restores focus.
- **5 Flat Fuzzy Groups** (empty query shows `Recent` + 4 core actions):
  1. **Threads & Peers** (`Enter` opens; `⇧⏎` or secondary icon inserts `@peer` into current composer);
  2. **Projects**;
  3. **Switch Engine / Model** (6 custom brand SVGs);
  4. **Workspace Files** (Desktop active project: open in Workbench or attach `@path`);
  5. **Quick Actions & Settings** (`⌘N`, `⌘\`, `⌘⇧B`, `⌘,`, Theme toggle).

---

## 7. Seamless Mid-Run Steering & Queue Control (Cross-Platform Parity)

- **Never Lock the Composer**: Editable and sendable during streaming, tool calls, and approval waits across all platforms.
- **Clear Intent & Compact Queue**:
  - Submitting while active adds a compact queue pill above the composer (`Queued · Sends next`) with strictly two micro-actions: **`Steer now`** (inject before next tool step) and **`Edit`** (returns text intact to draft).
  - Desktop & iPad hardware keyboards support **`⌥⏎`** (Option+Enter) for direct mid-run steering.
  - Show at most 2 single-line pills (collapse overflow into `+N queued`) so the bottom stack never crowds the thread.

---

## 8. Quiet Cross-Device Live Relay Bar (Zero Popups, Zero Focus Theft)

- **Visibility Condition**: Rendered **ONLY** when another paired device on the same account is actively running or awaiting approval on a different thread.
- **Placement & Style**: Pinned gently at the top of the Left Sidebar (above `Computers` / `Projects`, `height: 36px`, `10px` radius, `var(--surface-field)` / `palette.field` + `1px --edge-whisper`—**never a loud solid accent banner or modal dialog**).
- **Content & Action**: `6px` breathing dot (emerald/terracotta running; amber awaiting approval) + single-line copy `MacBook Pro running: Task · Take over`; one tap switches into the live stream & diff view. Auto-fades (`180ms`) upon completion or entry, with a quiet `×` dismiss.

---

## 9. Stage 3 Visual & Motion Veto Redlines (`@ux-chief` Gate)

Submit Light + Dark verification frames across Desktop, iPad Pro 13", and iPhone covering dragged peer chips (`bidirectional` + `context_only`), expanded collaboration cards, `⌘K` palette, large-paste chips, and cross-device relay bars. Any single hit triggers **`[REJECT]`**:

1. **KTV / Loud Motion**: Neon glow trails, overshoot bounce animations, particle/shimmer gimmicks, or full-screen drop-zone curtains.
2. **Motion / A11y Violation**: Transitions outside `150–220ms`, easing outside `cubic-bezier(0.22, 1, 0.36, 1)`, or ignoring `prefers-reduced-motion` / OS Reduce Motion.
3. **Nested Box Soup**: Cards inside cards, double hard borders, or loud saturated pills inside collaboration cards, quote previews, or `⌘K`.
4. **Dishonest Fallback or Fake Controls**: Pretending a `context_only` engine supports two-way messaging, silently dropping peer chips, or shipping non-functional placeholder buttons.
5. **Terminology / Contrast Regression**: Any `CLI` / `Gemini CLI` string, `>_` fallback icon, or `< 4.5:1` WCAG AA contrast failure.
6. **Structure Debt**: Any new or refactored UI file exceeding `450L`.
