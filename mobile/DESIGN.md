# Fugue Go Mobile Design System

Architectural visual and ergonomic specification for `mobile/` (`Fugue Go`, React Native / Expo).

---

## 1. Visual Tone & Surface Tokens

`mobile/src/theme/monochrome-studio.ts` defaults to the Graphite Studio palette tuned as **Warm Alabaster Light** paired with **Obsidian Dark**:

| Role | Light (`Warm Alabaster`) | Dark (`Obsidian`) | Usage |
| :--- | :--- | :--- | :--- |
| `canvas` | `#FAF9F5` | `#121210` | Main chat stage, signed-out auth background, modal sheets (`ConnectHostSheet`) |
| `rail` | `#F3F1EB` | `#181715` | Left workspace drawer, composer context pill |
| `elevated` | `#FFFFFF` | `#21201D` | Composer capsule, floating pills, brand hero emblem tile, active drawer item |
| `field` | `#ECEAE2` | `#292824` | Input wells, subtle status chips, inactive vendor monograms |
| `settingsBg` | `#F4F2EC` | `#121210` | Grouped settings backdrop behind `#FFFFFF` / `#1C1B18` cards |
| `inkPrimary` | `#171614` | `#F3F1EC` | Headings, user copy, active pill CTA text/fills |
| `inkSecondary` | `#57544D` | `#ABA69D` | Subtitles, secondary actions, drawer metadata |
| `inkMuted` | `#6E6A61` | `#969188` | Micro labels, placeholders, legal/privacy footers |
| `accentTint` | `#C2572C` | `#E07A4F` | Active OTP ring, inline action links, model sparkles, active vendor tint |
| `accentSoft` | `rgba(194,87,44,0.11)` | `rgba(224,122,79,0.15)` | Tonal badges, active OTP wash, one-tap test OTP pill |

- **Elevation & Flat Discipline**: Light mode lifts floating controls (`cardShadowLight`, `composerShadowLight`) without nesting cards inside cards; `SettingsGroupSurface` separates outer shadow wrapper from inner `overflow: 'hidden'` surface (`borderRadius: 16`) so iOS drop shadows never clip.
- **Border Radius Scale**: Full pills use `ctaPillRadius: 26` (OAuth pills, primary CTAs, single-line composer), bottom sheets use `sheetRadius: 28`, OTP digit boxes use `14`, grouped surfaces use `16`, and hero squircle emblem tiles use `20–22`.

---

## 2. Thumb-Zone Ergonomics Contract

Mobile layouts anchor interactive controls in the lower third (`bottom 40%`) for one-handed reachability while leaving upper zones calm:

1. **Login (`AccountSyncScreen.tsx`)**:
   - **Step 1 (Entry)**: `ScrollView` with `flexGrow: 1` and `space-between` separates the centered **Brand Sanctuary** (`72x72` squircle tile, `28pt` title, `Mac · Win · iOS · Android` strip) from the bottom-anchored **Thumb Action Dock** (`52dp` full-pill OAuth buttons, hairline `OR`, `54dp` single-pill email field with an embedded `40x40` circular `ArrowRightIcon` orb, 1-line privacy footer). No dead full-width "Continue" button blocks thumb reach.
   - **Step 2 (OTP)**: Displays `52x52` tonal shield icon, inline terracotta `Change email` action, `6 x (46x56)` discrete numeric tiles (`tabular-nums`, `2px` `accentTint` focus border + active cursor bar), optional one-tap `devCodeHint` pill, and bottom resend action.
   - **Signed-In Sync**: Profile card shows an emerald/amber status badge; an unentered E2EE sync passphrase collapses cleanly behind a `Set Passphrase` pill (progressive disclosure).
2. **Main Stage (`MobileChatScreen.tsx` + `MobileComposer.tsx`)**:
   - Empty stage centers the emblem tile and warm headline calmly in the upper pane, keeping the Home view free of Sign-In chrome (sign-in lives in Drawer footer, Settings, and Connect Computer). Above the composer sit symmetric setup pills (`Connect computer`, `Add model`) when unconfigured, or online PC host pills (`● Host`) when paired.
   - `TopBar.tsx` uses borderless `36x36` triggers with generous hit-slop and subtle pressed states.
   - `MobileComposer.tsx` places a compact `30dp` host/model switcher pill (`hitSlop: 8`) directly above the `50dp+` floating composer capsule, and implements hands-free **Tap-to-Dictate**: tapping `MicIcon` streams real-time speech into the editable input (`SFSpeechRecognizer` / `RecognitionService`) with automatic OpenAI Whisper / Gemini Audio fallback when system speech services are unavailable — never inserting synthetic placeholder text.

---

## 3. Motion & Platform Parity Rules

- **Transitions**: Auth step switches animate over `stepTransitionMs: 220` (`opacity` + `8px` vertical settle) and bypass animation immediately when `AccessibilityInfo.isReduceMotionEnabled()` is enabled.
- **Platform Fidelity**:
  - Apple Sign-In renders strictly on `Platform.OS === 'ios'`.
  - Android Settings render as a same-window `StyleSheet.absoluteFill` overlay (`SettingsNavigator.tsx`) instead of a native translucent `<Modal>` so Android light/dark status-bar icons never fail to update.
  - All modals specify `statusBarTranslucent={true}`.
  - Legacy Architecture stays pinned (`"newArchEnabled": false` in `mobile/app.json`) until all dependencies and OTP box Yoga geometry are validated on Fabric.
  - OS camera/microphone/media permissions trigger strictly on explicit user tap — never on component mount.
