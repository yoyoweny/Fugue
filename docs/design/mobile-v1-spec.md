**English** | [简体中文](./mobile-v1-spec.zh-CN.md)

# Fugue Go Mobile v1.0 Interaction & Visual Spec (Phase 4 Frozen Baseline)

> **Authority**: Single UX/UI gate for the Mobile (iOS / Android) Phase 4 rebuild and on-device release, locked by `@ux-chief` and aligned with **C13–C16 / C20** in [BENCHMARK-SPEC.md](../BENCHMARK-SPEC.md). No IPA/APK release ships without clearing every real-device veto check at the bottom.

---

## 1. Visual Charter & Native Platform Rules (Zero Nested Boxes)

- **Product Persona**: Minimal, restrained, high-craft pocket AI command center (Claude / ChatGPT / Apple Settings caliber); **zero** welcome walls, **zero** mascots/taverns, **zero** emoji as structural icons (unified thin vector strokes across all screens).
- **Four Studio Palettes × Light/Dark**: `Graphite` (default), `Mist`, `Paper`, and `OLED`. All body/secondary copy contrast `>= 4.5:1` (WCAG AA); dark swipe-to-delete/revoke actions use `#FFFFFF` on `#BE123C` (`>= 6.3:1`).
- **Settings Surface Inversion (Zero Box-in-Box)**: Page background uses soft neutral/dark `settingsBg`; grouped rows sit on borderless elevated `settingsCardBg` (`borderRadius: 14`, `borderWidth: 0`, row `minHeight: 50`, inset hairline `marginLeft: 52`). Never nest cards inside cards or bordered boxes inside bordered boxes.
- **Native OS Guardrails**:
  - **Android**: Full-screen Settings MUST render as an in-window overlay (`StyleSheet.absoluteFill` + LIFO `BackHandler`) rather than a separate `<Modal>` Dialog window, preventing invisible black status-bar icons on dark surfaces. All remaining sheet `<Modal>` views MUST set `statusBarTranslucent={true}`; fullscreen previews MUST NOT double-wrap `<SafeAreaView>` with manual `insets`.
  - **iOS**: Settings presents as native `pageSheet`; collapse `bottomInset` synchronously when the keyboard opens to eliminate the `34–50pt` Face ID dead gap. Per HIG 4.8, Apple Sign-In renders **strictly on `Platform.OS === 'ios'`** and NEVER appears on Android.
- **Touch Targets**: `>= 44×44pt` on iOS and `>= 48×48dp` on Android (including secondary pills, clear buttons, and toggles via `hitSlop`).

---

## 2. UI Subtraction, Zero Stub Screens & Jargon Removal (C13)

- **Zero Welcome Wall**: Launch straight into the main chat stage—3-slot top bar (drawer / host & model pill / new chat), centered `32pt FugueMark`, *"What can I help with?"*, at most 2 airy `40pt` action pills (`Connect Computer` / `Add Model`) when unconfigured, and an always-present `50pt` composer pill. Sending while unconfigured opens a 3-row quick setup sheet while **preserving the user's typed draft**.
- **Strict "1 Card + 5 Rows" Settings Home**: 1 top `Account & Devices` card + exactly 5 level-1 entries: `Models` (includes Skills & Memory), `Computers`, `Appearance & Language`, `Voice & Notifications`, and `About Fugue` (includes Android in-app update check & diagnostics).
- **Mandatory Removals**:
  - Never place a giant login banner on the home screen; never expose `Custom Server`, `LAN IP`, or manual token tabs in auth/pairing flows ([ConnectHostSheet.tsx](../../mobile/src/components/ConnectHostSheet.tsx) stays tab-free: `Scan QR Code` + `Sign in with Account` only).
  - Disabled primary buttons use solid `field + inkMuted` at `opacity: 1` (never muddy `opacity: 0.45`).
  - **Eliminate 7-Line Stub**: Fully rewrite [VoiceHapticsScreen.tsx](../../mobile/src/screens/settings/VoiceHapticsScreen.tsx) (absorbing the legacy forwarding shell in [NotificationsSettingsScreen.tsx](../../mobile/src/screens/settings/NotificationsSettingsScreen.tsx)) per Section 3.
- **Jargon Replacement Table (Left column banned from primary UI)**:

| Banned Engineering Jargon / Stub Copy | Approved Human Copy (en / zh-CN) |
| :--- | :--- |
| Host Mothership / Compute Node | Computers / 电脑 |
| Zero-Knowledge Sync / PBKDF2 | End-to-End Encrypted Sync / 端到端加密同步 |
| Local Privacy Mode | Direct Chat / 直接对话 |
| Connection Logs & About | About Fugue / 关于 Fugue |
| Custom Server / LAN Pairing | Removed (hidden under internal diagnostics) |
| Raw English enums (e.g. `worker.state`) | Fully localized human labels |

---

## 3. Rewriting `VoiceHapticsScreen.tsx` & Live Streaming Dictation (C13 / C14)

### 3.1 Complete `VoiceHapticsScreen.tsx` Architecture (3 Flat Groups, Zero Stubs)
1. **Voice Dictation**:
   - `Recognition Engine`: `Auto (Recommended)` / `System Speech` / `Cloud Transcription (Whisper / Gemini)`. On Chinese Android devices without GMS or unsupported OS speech engines, **automatically fall back to cloud transcription** with a clean inline readiness dot (`Ready` / `API Key Needed`).
   - `Dictation Language`: `Follow App` / `English` / `简体中文` / `Auto-Detect`.
   - `Trigger Gesture`: `Hold to Talk` / `Tap to Start & Stop`.
   - `Microphone Permission`: live status indicator; show a single `Open Settings` action only when OS permission was denied.
2. **Haptics**:
   - Master `Haptic Feedback` switch (fires one crisp confirmation tap when toggled on), covering approvals, send, dictation start/cancel, and swipe actions.
3. **Notifications**:
   - Granular switches: `Approval Requests` (on by default, high-priority wake), `Task Completed`, and `Host Offline Alerts`. Request OS notification permission on demand only when toggling any switch on, then silently register APNs / FCM tokens.

### 3.2 Live Streaming Voice Dictation (In-Composer)
- **Live Waveform & Streaming Text**: Starting dictation switches the composer into a real microphone-amplitude waveform bar and streams recognized text incrementally into the input field; **never insert fake duration placeholders (e.g. `"00:05 Voice Message"`)**.
- **Slide-Up to Cancel & Edit Before Sending**: While holding to talk, sliding upward past the threshold turns the waveform soft crimson with one haptic tick (`Release to cancel`) and discards cleanly. Completed transcripts **populate the input field for optional edits—never blind-send automatically**.
- **Poor-Network Resilience**: If cloud transcription times out or drops offline, keep the recorded audio clip locally and surface an inline `Retry Transcription` action with plain-language guidance.

---

## 4. On-Demand Permissions, 2-Step 6-Box Auth & Zero Freeze (C15)

- **100% On-Demand & Mutually Exclusive Single CTA**: Request camera only on QR scan, microphone only on dictation, notifications only on toggle. Permission views **strictly show 1 button**: `Enable Camera/Microphone` while askable, switching to `Open System Settings` only when `canAskAgain === false`—never two buttons side by side.
- **Native 2-Step 6-Box OTP Sign-In**:
  - Step 1: OS-native OAuth (Apple on iOS only; Google/GitHub on both) + single email field + solid disabled `Continue` CTA; zero duplicate nav headers or password fields.
  - Step 2: Explicit `46×54pt` 6-cell OTP grid (immune to Legacy Yoga collapse) backed by a single hidden `TextInput` (`oneTimeCode` / `sms-otp`) with auto-verify on the 6th digit and resend countdown.
- **Zero-Freeze Gesture Hygiene**: Guard drawer spring animations with refs so re-renders never cancel `withSpring`; never leave invisible left-edge intercept overlays blocking the TopBar menu or composer `+` button; clear all dictation/polling timers on unmount; use `expo-clipboard` everywhere (never `Share.share()` for copy).

---

## 5. Pocket Remote Command Center: Plan, Block Diff & 360dp Approvals (C16)

Consume `@fugue/client-core`'s unified `Message + Part[]` stream with 100% parity to desktop (reasoning auto-collapses when complete; `>= 2` consecutive tool calls fold into a single summary row; failed tools auto-expand with single-line root cause; ordered list markers use `minWidth: 22`):

- **Sticky Plan → Build Strip**: Single-line compact bar beneath the top bar showing phase & step count (`Plan · 3 steps` / `Building · 2/4`); tap to expand flat steps. Pending plans show thumb-reachable `Approve & Build` / `Revise Plan` actions.
- **Block-Level Diff Viewer (Upgrading [DiffViewerSheet.tsx](../../mobile/src/components/DiffViewerSheet.tsx))**:
  - **360dp Narrow-Screen Fit**: Collapse verbose `diff --git` metadata by default; single-column syntax-highlighted diff with smooth horizontal scrolling for long lines so line numbers and `+ / -` markers never crush.
  - **Per-Hunk Keep / Revert**: Each hunk header provides inline `Keep` and `Revert` pills (`>= 44pt` hit height); single-hunk revert applies immediately with a `4s` Undo toast. Long-press any changed line to send a brief voice/text fix instruction back to the host.
- **360dp Thumb-Zone Directory Approvals**:
  - Approval cards dock directly above the composer in the natural thumb zone with a single hairline rim (zero nested boxes).
  - Stack cleanly (button height `>= 48dp`, never 3 cramped micro-buttons): primary **`Allow Once`**, secondary **`Allow Directory This Session`** (C07 anti-fatigue), and ghost rose **`Deny`**.
  - **Never lock input or voice** while awaiting approval or streaming—users can steer mid-run at any time.

---

## 6. Silent Millisecond Reconnect, Offline Outbox & Multi-Device Sync (C16 / C18)

- **Lock-Screen & Resume Millisecond Catch-Up**: Returning to foreground recovers WSS and catches up missed frames by `seq` within `<= 1s`; reconnecting shows only a subtle pulsing dot beside the host pill (`Reconnecting`)—**never modal disconnect alerts, never wiped drafts or dropped approval cards**.
- **Offline Outbox**: Messages sent on flaky networks render immediately with a muted `Pending` indicator and flush idempotently in order upon reconnect, with per-message retry/cancel.
- **7-Platform Multi-Device & Android In-App Updates**: Supports 10–30+ concurrent devices (online hosts pinned, offline collapsed). `Logged-In Devices` marks `This Device` and online dots with single-tap revoke. Android APK self-updates validate non-HTML payloads (`> 64 KiB` + ZIP/APK magic bytes `PK\x03\x04`) and fall back to opening the Release page in browser if no APK asset exists.

---

## 7. Phase 4 Real-Device Visual Veto Checklist (`@ux-chief` Sign-Off, C20)

Before shipping, provide **real iPhone + Android (including 360dp narrow width) installer screenshots** across Light & Dark themes and core states. Any single failure is an automatic veto:
1. Blocking welcome wall on launch, Settings home exceeding `1 card + 5 rows`, surviving 7-line stub screens, or exposed `Custom Server / LAN / Mothership` jargon.
2. Apple Sign-In rendered on Android, unreadable black status-bar text on dark Android Settings, status-bar scrim cutoffs, or doubled safe-area insets.
3. Fake voice duration placeholders, missing live waveform, broken slide-up cancel, blind-sending without populating input, or broken cloud fallback on GMS-free Android.
4. Dual simultaneous permission buttons, missing System Settings deep link after denial, or keyboard/drawer dead gaps and frozen gestures.
5. Crushed diff lines on 360dp screens, missing per-hunk `Keep / Revert`, missing `Allow Directory This Session`, or hit targets `< 44pt / 48dp`.
6. Lost drafts or blocking disconnect dialogs after lock-screen resume, or catch-up stalling beyond `1s`.
7. Nested boxes/cards, body contrast `< 4.5:1`, or missing dual-theme real-device screenshot proof across all 4 platforms (Mac / Win / iOS / Android).
