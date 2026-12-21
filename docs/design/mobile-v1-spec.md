**English** | [简体中文](./mobile-v1-spec.zh-CN.md)

# Fugue Go Mobile v1.1 Interaction & Visual Spec (Phase 4 / U5 Frozen Baseline)

> **2026 Visual Authority Override**: Color tokens (upgrading default `graphite` to Warm Atelier velvet roast / fine warm paper + terracotta), optical craft, the 6 custom brand SVG marks, centered quiet handoff capsules, and zero-`CLI` naming (strictly `Gemini`) are governed by [warm-atelier-2026.md](./warm-atelier-2026.md).
>
> **Authority**: Single UX/UI gate for Mobile (iOS / Android) Phase 4 and **Phase U5 (Unified Cross-Device Threads & ACP-First Remote)**, locked by `@ux-chief` and aligned with **C13–C16 / C20** in [BENCHMARK-SPEC.md](../BENCHMARK-SPEC.md). No IPA/APK release ships without clearing every real-device veto check at the bottom.

---

## 1. Visual Charter & Native Platform Rules (Zero Nested Boxes)

- **Product Persona**: Minimal, restrained, high-craft pocket AI command center (Claude / ChatGPT / Apple Settings caliber); **zero** welcome walls, **zero** mascots/taverns, **zero** emoji as structural icons (unified thin vector strokes across all screens).
- **Four Studio Palettes × Light/Dark**: `Graphite` (default), `Mist`, `Paper`, and `OLED`. All body/secondary copy contrast `>= 4.5:1` (WCAG AA); dark swipe-to-delete/revoke actions use `#FFFFFF` on `#BE123C` (`>= 6.3:1`).
- **Settings Surface Inversion (Zero Box-in-Box)**: Page background uses soft neutral/dark `settingsBg`; grouped rows sit on borderless elevated `settingsCardBg` (`borderRadius: 14`, `borderWidth: 0`, row `minHeight: 50`, inset hairline `marginLeft: 52`). Never nest cards inside cards or bordered boxes inside bordered boxes.
- **Native OS Guardrails**:
  - **Android**: Full-screen Settings renders as an in-window overlay (`StyleSheet.absoluteFill` + LIFO `BackHandler`), and all modal sheets MUST use `AndroidSafeModal` syncing light status-bar icons so dark screens never show unreadable black status-bar text; never double-wrap `<SafeAreaView>` with manual `insets`.
  - **iOS**: Settings presents as native `pageSheet`; collapse `bottomInset` synchronously when the keyboard opens to eliminate the `34–50pt` Face ID dead gap. Per HIG 4.8, Apple Sign-In renders **strictly on `Platform.OS === 'ios'`** and NEVER appears on Android.
- **Touch Targets**: `>= 44×44pt` on iOS and `>= 48×48dp` on Android (including secondary pills, clear buttons, and toggles via `hitSlop`).

---

## 2. UI Subtraction, Zero Stubs, ACP-First Settings & Jargon Removal (C13 / v1.1)

- **Zero Welcome Wall**: Launch straight into the main chat stage—3-slot top bar (drawer / single unified `Engine · Model` pill / new chat), centered `32pt FugueMark`, *"What can I help with?"*, at most 2 airy `40pt` action pills (`Connect Computer` / `Add Model`) when unconfigured, and an always-present `50pt` composer pill. Sending while unconfigured opens a 3-row quick setup sheet while **preserving the typed draft**.
- **Strict "1 Card + 5 Rows" Settings Home**: 1 top `Account & Devices` card + exactly 5 level-1 entries:
  - **`Models`** (pins **`Computer Local CLI Agents (No API Key)`** in Group 1 ordered **`DSH → Claude Code → Codex → Gemini → OpenCode → Direct API models`**; `Direct API Models` in Group 2; includes `Skills & Memory` with one flat toggle **`Share conversation memory across engines (On by default)`**),
  - **`Computers`**, **`Appearance & Language`**, **`Voice & Notifications`**, and **`About Fugue`** (Android updates, diagnostic logs & redacted bundle export).
- **Mandatory Removals**: Zero home login banner; never expose `Custom Server`, `LAN IP`, or manual token tabs ([ConnectHostSheet.tsx](../../mobile/src/components/ConnectHostSheet.tsx) stays tab-free); disabled primary buttons use solid `field + inkMuted` (`opacity: 1`); keep [VoiceHapticsScreen.tsx](../../mobile/src/screens/settings/VoiceHapticsScreen.tsx) completely free of stubs.
- **Jargon Replacement Table (Left column banned from primary UI)**:

| Banned Engineering Jargon / Stub Copy | Approved Human Copy (en / zh-CN) |
| :--- | :--- |
| Host Mothership / Compute Node | Computers / 电脑 |
| Zero-Knowledge Sync / PBKDF2 | End-to-End Encrypted Sync / 端到端加密同步 |
| Local Privacy Mode | Pocket Direct / 随身直连 |
| `session/load` / `context window` / `projection` | Conversation Handoff / 接续对话 · 上下文整理 |
| Connection Logs & About | About Fugue / 关于 Fugue |
| Custom Server / LAN Pairing | Removed (hidden under internal diagnostics) |
| Raw English enums (e.g. `worker.state`) | Fully localized human labels |

---

## 3. `VoiceHapticsScreen.tsx` & Live Streaming Dictation (C13 / C14)

### 3.1 Complete `VoiceHapticsScreen.tsx` Architecture (3 Flat Groups, Zero Stubs)
1. **Voice Dictation**: `Recognition Engine` (`Auto` / `System Speech` / `Cloud Whisper·Gemini`, auto-falling back seamlessly on GMS-free Android with an inline readiness dot), `Dictation Language`, `Trigger Gesture` (Hold / Tap), and `Microphone Permission` (single `Open Settings` action only when denied).
2. **Haptics**: Master `Haptic Feedback` switch + intensity selector (fires one crisp tap when enabled).
3. **Notifications**: `Approval Requests` (on by default), `Task Completed`, and `Host Offline Alerts`; request OS permission on demand when first toggled and silently register APNs / FCM tokens; keep `insets.bottom + 24` scroll clearance above system gesture bar.

### 3.2 Live Streaming Voice Dictation (In-Composer)
- Starting dictation shows dynamic amplitude-driven vertical waveform bars and live streaming text—**never fake duration placeholders**; sliding upward past threshold turns crimson with haptic tick (`Release to cancel`).
- Completed transcripts overwrite idempotently from `baseDraft` into the editable input (**never duplicate-appended, never blind-sent**); poor-network failures retain local audio with one-tap `Retry Transcription`.

---

## 4. On-Demand Permissions, 2-Step 6-Box Auth & Zero Freeze (C15)

- **100% On-Demand & Mutually Exclusive Single CTA**: Request camera only on QR scan, microphone only on dictation, notifications only on toggle. Permission views and mic-denied banners **strictly render 1 CTA**: `Enable` while askable, switching to **`Open Settings`** when denied—never two side-by-side buttons and never zero actions.
- **Native 2-Step 6-Box OTP Sign-In**: Step 1 renders OS-native OAuth (Apple on iOS only; Google/GitHub on both) + single email field + solid disabled submit CTA; Step 2 uses explicit `46×54pt` 6-cell OTP grid backed by one hidden `TextInput` (`oneTimeCode` / `sms-otp`) with auto-verify on the 6th digit.
- **Zero-Freeze Gesture Hygiene**: Guard drawer `withSpring` with refs; zero invisible left-edge intercept overlay when closed; clear timers on unmount; use `expo-clipboard` everywhere (never `Share.share()` for copy).

---

## 5. Pocket Unified Command Center: Single Picker, Handoff, Diff & Approvals (C16 / v1.1)

Consume `@fugue/client-core`'s unified `Message + Part[]` stream with 100% parity to desktop (reasoning auto-collapses; `>= 2` consecutive tools fold into one summary; failed tools auto-expand; ordered markers `minWidth: 22`):

- **Single Unified `Engine · Model` Pill + 360dp Inline-Accordion Sheet (Zero Dual Dropdowns, Zero Sub-Page Push)**:
  - Top-center pill displays `DSH` / `Claude Code · Sonnet 4.5` / `DeepSeek R1`.
  - Tapping opens one flat Bottom Sheet pinning **`Local CLI Agents`** (`DSH → Claude Code → Codex → Gemini → OpenCode`) above **`Direct API Models`**; selecting an agent smoothly expands its sub-models & reasoning effort **inline via accordion**; unauthenticated CLIs expose a single inline `Sign In` action.
- **Quiet Cross-Engine Handoff & Honest Boundary Notices**:
  - Mid-thread switches render one centered `1px` inline divider before the next turn (`Switched to Codex · Synced 12 turns` / `Switched model to Opus 4.6`); show source headers only on Turn 1 or when the engine changes.
  - Summary handoff displays one dismissible soft bar above the composer: `Summarized previous N turns for Codex (full history preserved)`.
  - **When the computer is offline in Pocket Direct mode**, show one calm banner above the composer: **`Pocket Direct mode: no local file edits or terminal execution · Syncs back automatically when your computer reconnects`**.
- **Sticky Plan → Build Strip**: Single-line phase & step counter (`Building · 2/4`); pending plans surface thumb-reachable `Approve & Build` / `Revise Plan`.
- **360dp Block-Level Diff ([DiffViewerSheet.tsx](../../mobile/src/components/DiffViewerSheet.tsx))**: Collapse verbose headers by default; single-column syntax-highlighted diff with smooth horizontal scrolling keeping line numbers and `+/-` uncrushed; inline per-hunk `Keep` / `Revert` (`>= 44pt`, `4s` undo toast); long-press lines to send voice/text fix comments.
- **360dp Thumb-Zone Directory Approvals**: Single-hairline card docked above Composer; buttons `>= 48dp` tall—primary **`Allow Once`**, secondary **`Allow Directory This Session`**, ghost rose **`Deny`**; **never lock input or voice** during approvals or streaming.

---

## 6. Continuity, Silent Millisecond Reconnect & Multi-Device Convergence (C16 / C18 / v1.1)

- **Exit/Reopen Continuity & Remote Sync Convergence**: Persist last active thread, selected engine/model, and drafts across restarts, and **silently converge with newer Cloud Sync remote progress within `<= 1s`** (never clobbering newer PC turns with stale mobile local state).
- **Lock-Screen Millisecond Catch-Up & Offline Outbox**: Foreground resume recovers WSS and replays missed `seq` frames within `<= 1s` with only a subtle pulsing dot (`Reconnecting`)—never modal disconnect alerts or lost drafts; offline sends show `Pending` and flush idempotently in order.
- **7-Platform Multi-Device & Android In-App Updates**: Supports 10–30+ devices (online hosts pinned, offline collapsed); Android APK self-updates verify non-HTML (`> 64 KiB` + `PK\x03\x04` magic bytes), falling back to Release page if absent.

---

## 7. Phase 4 / Phase U5 Real-Device Visual Veto Checklist (`@ux-chief`, C20)

Sign-off requires **real mobile (including 360dp narrow width, Light + Dark) screenshots** (final C20 requires both iPhone + Android). Any single failure is an automatic veto:
1. Blocking welcome wall, Settings exceeding `1 card + 5 rows`, surviving stub screens, or exposed `Custom Server / LAN / Mothership / session/load / context window` jargon.
2. Apple Sign-In rendered on Android, unreadable black status-bar text on dark Settings or `AndroidSafeModal`, scrim cutoffs, or doubled safe-area insets.
3. Fake voice duration placeholders, static uniform dots instead of live waveform, missing `Slide up to cancel`, duplicated or blind-sent transcripts, or broken GMS-free cloud fallback.
4. Dual simultaneous permission buttons or missing single **`Open Settings`** CTA after denial; keyboard/drawer dead gaps or frozen gestures.
5. Crushed diff lines on 360dp screens, missing per-hunk `Keep / Revert`, missing `Allow Directory This Session`, or hit targets `< 44pt / 48dp`.
6. **Phase U5 Mandatory Checks (360dp Light + Dark captures)**: ① single-sheet inline-accordion `Engine · Model` picker (`DSH`-first, zero dual dropdowns/sub-pages, `Sign In` on unauthenticated CLIs); ② quiet `1px` inline handoff divider + diff-only turn attribution; ③ clear offline Pocket Direct soft banner (`no local file edits or terminal execution · Syncs back automatically when your computer reconnects`); ④ cold kill/reopen restores last thread AND converges with newer PC turns without rollback; ⑤ strict 1+5 Settings with `Local CLI Agents` Group 1 & `Share conversation memory across engines` flat toggle.
7. Nested boxes/cards, body contrast `< 4.5:1`, or missing dual-theme evidence across all 4 platforms (Mac / Win / iOS / Android).
