# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Software developers, founders, and technical power users holding a 6.1–6.8" iPhone or Android smartphone one-handed away from their desk (commuting, stepping out, or checking ongoing work between sessions), while maintaining active Fugue desktop workbenches on macOS, Windows, or Linux.

## Product Purpose

Fugue Go is the palm-first mobile companion to Fugue desktop. It focuses cleanly on what belongs on a phone rather than forcing full local IDE imports onto mobile:

1. **Real-Time Desktop Perception & Remote Steering**: Instantly monitor online Mac/Windows/Linux host computers, inspect live running Agent and Swarm progress, review code diffs, and respond immediately to tool execution approvals or choice prompts away from the desk.
2. **Unified 4-Device Cloud Sync**: Automatically sync API provider keys, enabled models, standalone conversations, skills/memory, and appearance/voice preferences end-to-end across macOS, Windows, iOS, and Android via one Fugue account, plus one-hand direct AI chat on the phone.

## Positioning

Unlike browser wrappers or fragmented LAN-only remote shells, Fugue Go separates PC-exclusive capabilities (local project workspace import, git worktrees, local builds) from mobile-native supervision and seamless pocket chat—delivering zero-configuration multi-device state awareness through one unified cloud account and native platform ergonomics.

## Operating Context

- Frequent short one-handed thumb sessions in bright daylight, transit lighting, and dark low-light rooms, frequently interrupted and resumed.
- Quick account onboarding (OAuth or 6-digit email OTP) and one-tap desktop QR pairing without manual IP addresses, port numbers, or custom server configuration forms.
- On-demand voice dictation, photo/file attachment, and push notifications for agent approvals and completions.

## Capabilities and Constraints

- **React Native (Expo) Legacy Architecture**: `"newArchEnabled": false` in `mobile/app.json` must remain untouched for compatibility with pinned native dependencies.
- **Zero Unsolicited Permission Prompts**: Camera, microphone, photo library, and push notification permissions are requested strictly inside explicit user tap/hold handlers—never in mount `useEffect`s.
- **Cross-Platform Auth & Parity**: iOS supports Apple, Google, GitHub, and Email OTP; Android hides Apple Sign-In cleanly and offers Google, GitHub, and Email OTP. No custom server field or manual LAN IP/Token tab.
- **OS Guarantees**: Native safe-area insets, edge-swipe back (iOS) / predictive system back (Android), minimum 44pt (iOS) / 48dp (Android) touch targets, Dynamic Type / font scaling support, and high-contrast light and dark modes (Android overlays share window status bar luminance; all React Native `<Modal>`s set `statusBarTranslucent={true}`).
- **Clean Flat Hierarchy**: Zero nested bordered boxes inside cards; separate surfaces via calibrated luminance steps, subtle spacing, and hairlines.

## Brand Commitments

- **Name**: `Fugue` / `Fugue Go` (`赋格`)
- **Primary Mark**: Custom 3-voice `FugueMark` SVG glyph.
- **Localization**: Full Simplified Chinese (`zh-CN`) and English (`en`) support with zero untranslated engineering jargon.

## Evidence on Hand

- Live `services/cloud` sync backend, `@fugue/protocol` contracts, and `mobile/src/core/*` (E2EE vault, WS Relay client, NTP-calibrated delta sync, direct provider SSE streaming).
- Physical test hardware available for real-device capture: Android phone (`iQOO Neo5`, USB ADB) and iPhone (USB `ideviceinstaller`), paired with macOS and Windows desktop builds.

## Product Principles

1. **One-Hand Thumb Ergonomics First**: Primary actions, account entry, OTP actions, and target/model switching sit comfortably in the bottom thumb zone—never forcing corner stretches.
2. **State Honesty & Glanceable Status**: Show real online computers, running agents, and pending approvals honestly without fake status badges or dead interactive controls.
3. **Separate PC-Only Depth from Mobile Clarity**: Never clutter mobile with desktop-only project importing; elevate live PC supervision and pocket chat instead.
4. **Native Platform Fluency**: Respect iOS HIG and Android Material conventions per device rather than forcing awkward web-like overlays.
5. **Progressive Disclosure Over Walls of Controls**: Keep every initial viewport serene; reveal encryption unlocks, paste fallbacks, and advanced parameters only when invoked.
