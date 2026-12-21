**English** | [简体中文](./warm-atelier-2026.zh-CN.md)

# Fugue 2026 Cross-Platform Visual Language & Token Contract: Warm Atelier

> **Supreme Visual Authority**: Founder-approved **Option B · Warm Atelier (Claude × Things 3 × DSHGo 2026)** is the single visual language and token source of truth across all 4 platforms (macOS / Windows / Android / iOS), **superseding** the legacy cold-gray desktop palette (`#12/#18/#1e`) and prior desktop/mobile split. Never use `CLI` jargon anywhere in UI; standardize agent labels as **Local Agents** (`DSH`, `Claude Code`, `Codex`, **`Gemini`**, `OpenCode` — strictly **`Gemini`**, never `Gemini CLI`).

---

## 1. Unified 4-Platform Color & Optical Surface Tokens (WCAG AA ≥ 4.5:1 Verified)

Desktop updates [workbench.css](../../apps/desktop/src/styles/workbench.css); Mobile updates [tokens.ts](../../mobile/src/theme/tokens.ts), [palettes-dark.ts](../../mobile/src/theme/palettes-dark.ts), and [palettes-light.ts](../../mobile/src/theme/palettes-light.ts) (making Warm Atelier the default `graphite` baseline so Desktop and Mobile share one unified material universe).

| Semantic Role | Desktop CSS Var | Mobile `StudioPalette` Field | Dark (Velvet Roast) | Light (Fine Warm Paper) |
| :--- | :--- | :--- | :--- | :--- |
| Primary Canvas | `--surface-canvas` | `canvas` | `#131210` | `#FAF7F2` |
| Sidebar / Rail | `--surface-rail` | `rail` | `#191714` | `#F3EEE6` |
| Right Workbench | `--surface-workbench` | `settingsBg` | `#161412` | `#F4EFE7` |
| Elevated / Card / Island | `--surface-elevated` | `elevated` / `settingsCardBg` | `#1D1A17` | `#FFFFFF` |
| Controls / Input Field | `--surface-field` | `field` | `#24201C` | `#F4EFE7` |
| Nested Sub-Surface | `--surface-field-nested` | `settingsCard` | `#2C2722` | `#EAE3D8` |
| User Bubble (Borderless) | `--surface-user` | `userBubble` | `#25211C` | `#EFE9DF` |
| Code Block Surface | `--surface-code` | `codeSurface` | `#171512` | `#F5F1EA` |
| Soft Inline Code Fill | `--surface-inline-code` | `inlineCodeBg` *(new)* | `rgba(235, 198, 162, 0.10)` | `rgba(140, 88, 52, 0.08)` |
| Hover / Active Wash | `--surface-hover` / `--surface-active` | `pressed` / `accentSoft` | `rgba(255,244,230,0.048)` / `rgba(212,132,90,0.13)` | `rgba(42,32,20,0.042)` / `rgba(178,82,43,0.095)` |
| Whisper Hairline | `--edge-whisper` | `hairline` | `rgba(255, 240, 224, 0.075)` | `rgba(48, 36, 22, 0.08)` |
| Subtle Structural Border | `--edge-subtle` | `hairlineStrong` | `rgba(255, 240, 224, 0.13)` | `rgba(48, 36, 22, 0.13)` |
| **Top 1px Specular Rim** | `--specular-top` | `specularTopEdge` *(new)* | `rgba(255, 240, 224, 0.085)` | `rgba(255, 255, 255, 0.96)` |
| Primary Ink (16.1:1 / 16.4:1) | `--ink-primary` | `inkPrimary` | `#F3EDE4` | `#1C1915` |
| Secondary Ink (8.2:1 / 7.4:1) | `--ink-secondary` | `inkSecondary` | `#B4AA9D` | `#575046` |
| Muted Ink (≥4.77:1 / ≥5.23:1) | `--ink-muted` | `inkMuted` | `#948A7E` | `#6B6256` |
| Inline Code Ink | `--ink-code` | `synProp` | `#E7D5C0` | `#4C3322` |
| **Terracotta Primary CTA** | `--accent` | `ctaBg` | `#D98254` | `#B2522B` |
| Primary CTA Hover | `--accent-hover` | — | `#E4956B` | `#9E4622` |
| CTA Foreground (6.5:1 / 4.9:1) | `--accent-contrast` | `ctaFg` | `#16110E` | `#FFFCF8` |
| Terracotta Ink / Active Switch | `--accent-ink` | `accentTint` | `#DF8E62` | `#B2522B` |
| Soft Accent / Focus Ring | `--accent-soft` / `--accent-focus-ring` | `accentSoft` | `rgba(223,142,98,0.13)` / `rgba(212,132,90,0.48)` | `rgba(178,82,43,0.095)` / `rgba(178,82,43,0.40)` |
| Success / Ready (9.0:1 / 5.3:1) | `--tone-emerald` / `-soft` | `emerald` / `emeraldSoft` | `#59C892` / `rgba(89,200,146,0.12)` | `#1A7548` / `rgba(26,117,72,0.10)` |
| Caution / Sign-In (9.3:1 / 5.4:1) | `--tone-amber` / `-soft` | `amber` / `amberSoft` | `#E5AD5B` / `rgba(229,173,91,0.13)` | `#9A540E` / `rgba(154,84,14,0.10)` |
| Danger / Error (7.0:1 / 6.0:1) | `--tone-rose` / `-soft` | `rose` / `roseSoft` | `#F07B82` / `rgba(240,123,130,0.13)` | `#B91C3B` / `rgba(185,28,59,0.10)` |
| Mobile Swipe Destructive | — | Destructive Swipe | `#FFFFFF` on `#BE123C` (6.29:1) | `#FFFFFF` on `#B91C3B` |
| Modal Scrim | `--scrim-base` | `scrim` | `rgba(10, 9, 8, 0.62)` | `rgba(28, 25, 21, 0.30)` |

### 1.1 Syntax Highlighting Palette (All ≥ 4.77:1)
| Token | Desktop CSS | Mobile `StudioPalette` | Dark (on `#171512`) | Light (on `#F5F1EA`) |
| :--- | :--- | :--- | :--- | :--- |
| Keyword | `--syn-keyword` | `synKeyword` | `#E7A480` | `#9F3E24` |
| Function | `--syn-fn` | `synFn` | `#D8C29A` | `#7A4B1C` |
| String | `--syn-string` | `synString` | `#96D1A4` | `#216A43` |
| Number | `--syn-number` | `synNumber` | `#F0BC72` | `#9A4A08` |
| Type | `--syn-type` | `synType` | `#82C8D5` | `#0F6B7A` |
| Comment | `--syn-comment` | `synComment` | `#8B8175` | `#6E6559` |
| Property | `--syn-prop` | `synProp` | `#E7D5C0` | `#3A332B` |
| Operator | `--syn-op` | `synOp` | `#A79D90` | `#635B50` |

### 1.2 Optical Depth, Concentric Radii & Editorial Typography
- **Top-Lit Specular Rim & Diffused Shadows**: Elevated surfaces (Desktop Composer, Popover, Mobile Floating Dock & Cards) apply `inset 0 1px 0 var(--specular-top)` (simulated via a subtle top highlight border on RN) plus dual diffused shadows:
  - Dark Composer: `inset 0 1px 0 rgba(255,240,224,0.085), 0 14px 36px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.30)`
  - Light Composer: `inset 0 1px 0 #FFFFFF, 0 10px 30px rgba(64,46,26,0.09), 0 1px 3px rgba(64,46,26,0.05)`
- **Strict Concentric Radii (`outer = inner + pad`)**: Desktop Composer `24px` (`10px` pad → `14px` inner pills / `999px` circular send button); Popover `18px` (`8px` pad → `10px` rows); Mobile grouped cards `16px`, composer capsule `999px`, asymmetric editorial user bubbles `20px 20px 6px 20px` (Desktop `22px 22px 6px 22px`).
- **Typography**:
  - Sans UI stack: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`
  - Editorial Serif stack (cold-start headline, thread title & restrained focal headers): `"New York", "Iowan Old Style", "Songti SC", "STSong", Georgia, serif`
  - Monospace stack: `"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`
  - Desktop reading measure `664px–700px` at `15px / 1.80`; Mobile prose `15px / 1.68`; inline code at `0.86em` with soft `--surface-inline-code` pill (`5px` radius — never jarring gray bricks cutting through CJK prose).

---

## 2. Six Custom Brand Vector Marks (Zero `>_` Placeholders)

All marks render with `currentColor`, sharing identical geometry across Desktop React SVG and Mobile `react-native-svg`. Standardize labels everywhere as **`Fugue`**, **`DSH`**, **`Claude Code`**, **`Codex`**, **`Gemini`**, and **`OpenCode`** (never `Gemini CLI` or `CLI`).

1. **Fugue** (`viewBox="0 0 240 240"`, `fill="currentColor"`):
   - Path 1: `M 60 78 A 40 40 0 0 1 100 38 L 170 38 A 12 12 0 0 1 182 50 L 182 68 A 12 12 0 0 1 170 80 L 114.72 80 A 6.72 6.72 0 0 0 108 86.72 L 108 91.51 A 6 6 0 0 1 106.24 95.76 L 70.24 131.76 A 6 6 0 0 1 60 127.51 Z`
   - Path 2: `M 116.24 105.76 A 6 6 0 0 1 120.49 104 L 156 104 A 12 12 0 0 1 168 116 L 168 132 A 12 12 0 0 1 156 144 L 118 144 A 10 10 0 0 0 108 154 L 108 190 A 12 12 0 0 1 96 202 L 72 202 A 12 12 0 0 1 60 190 L 60 164.49 A 6 6 0 0 1 61.76 160.24 Z`
2. **DSH** (`viewBox="0 0 24 24"`, hexagonal prism core):
   - `<path d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" fill="none"/>`
   - `<path d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z" fill="currentColor" opacity="0.22"/>`
   - `<path d="M12 7.2L16.2 12L12 16.8L7.8 12L12 7.2Z" fill="currentColor"/>`
3. **Claude Code** (`viewBox="0 0 24 24"`, 8-ray starburst):
   - 8 rounded rays (`stroke="currentColor" stroke-width="1.8" stroke-linecap="round"`): `(12,3→12,8.2)`, `(12,15.8→12,21)`, `(3,12→8.2,12)`, `(15.8,12→21,12)`, `(5.6,5.6→9.3,9.3)`, `(14.7,14.7→18.4,18.4)`, `(18.4,5.6→14.7,9.3)`, `(9.3,14.7→5.6,18.4)` + `<circle cx="12" cy="12" r="2" fill="currentColor"/>`
4. **Codex** (`viewBox="0 0 24 24"`, braided hexagonal ring):
   - `<path d="M12 3.2C15.2 3.2 17.8 5.2 18.6 8.1C20.4 9.5 21 12.1 19.8 14.3C19.5 17.4 16.9 19.9 13.7 20.1C11.9 21.3 9.3 21.1 7.6 19.5C4.7 18.9 2.9 16.1 3.4 13.1C2.6 10.9 3.6 8.4 5.7 7.3C6.8 4.8 9.3 3.2 12 3.2Z" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" fill="none"/>`
   - `<path d="M12 7.5L15.9 9.75V14.25L12 16.5L8.1 14.25V9.75L12 7.5Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" fill="none"/>`
5. **Gemini** (`viewBox="0 0 24 24"`, four-point curved star):
   - `<path d="M12 2.5C13.1 8.1 15.9 10.9 21.5 12C15.9 13.1 13.1 15.9 12 21.5C10.9 15.9 8.1 13.1 2.5 12C8.1 10.9 10.9 8.1 12 2.5Z" fill="currentColor"/>`
6. **OpenCode** (`viewBox="0 0 24 24"`, twin brackets + core dot):
   - `<path d="M8.5 6.5L3.8 12L8.5 17.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
   - `<path d="M15.5 6.5L20.2 12L15.5 17.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
   - `<circle cx="12" cy="12" r="2.3" fill="currentColor"/>`
7. **Direct API Mark** (`viewBox="0 0 24 24"`):
   - `<circle cx="12" cy="12" r="7.5" stroke="currentColor" stroke-width="1.55" fill="none"/>` + `<path d="M8.5 12C8.5 10.1 10.1 8.5 12 8.5C13.9 8.5 15.5 10.1 15.5 12C15.5 13.9 13.9 15.5 12 15.5" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" fill="none"/>` + `<circle cx="12" cy="12" r="1.4" fill="currentColor"/>`

---

## 3. Desktop Upgrade Checklist (`@pc-lead` Screen-by-Screen Gate)

1. **Borderless Warm Sidebar**: `236px–244px` width separated purely by surface warmth (`--surface-rail` vs `--surface-canvas`, no heavy dark divider or stacked gray blocks); active thread uses soft `--accent-soft` wash with a `6px` live pulse dot.
2. **Restrained Header & Editorial Reading Column**: Remove full-width hard header divider; render thread title in editorial serif (`16px`) beside subtle branch chip; constrain prose column to `664px–700px`; replace harsh gray inline code bricks with soft `--surface-inline-code` pills; keep single-layer `--surface-code` blocks.
3. **Velvet Floating Composer**: `24px–26px` radius, single-layer `--surface-elevated` with top `1px` specular rim, diffused warm shadow, subtle terracotta focus ring (`--accent-focus-ring`), circular terracotta primary send button, and `<= 4` left footer controls.
4. **2026 Cold-Start Empty State**: Eliminate the 2024 centered-title + 3-gray-pills cliché; ship refined `FugueMark` badge + editorial serif title + **5-column Local Agent Discovery Matrix** (using Section 2 custom SVGs for DSH / Claude Code / Codex / Gemini / OpenCode; preserving Option A consent primary `Scan Local Agents` + secondary `Add API Key or Sign In`).
5. **Cascading Engine Switcher (Preserve `37d3359` Behavior)**: Keep left-click ready engine without closing popover, real model selection in right column, and showing effort tiers only after selecting a concrete model; upgrade visuals to Warm Atelier (`18px` radius, specular top edge, 6 custom brand SVGs, zero nested boxes) and dim the composer handoff strip (`opacity: 0.2`) while open.
6. **Models & Engines Settings (Match Approved `option-b-settings-light.png` + Dark Pair)**: Stay strictly 5 tabs; left rail lists agents with custom brand SVGs and whisper-quiet `6px` status dots + plain text (`Ready` / `Sign in` — zero garish pill blocks); right pane presents borderless detail, tactile model chips, and terracotta switches for `Auto-refresh local agents on launch` and `Share conversation memory across engines` (zero 2022 native `<select>` form clutter).

---

## 4. Mobile Upgrade Checklist (`@mobile-lead` Screen-by-Screen Gate)

1. **Unified Palette & Typography**: Default `graphite` theme adopts Warm Atelier 1:1 (Dark `#131210` / `#1D1A17` / `#D98254`, Light `#FAF7F2` / `#FFFFFF` / `#B2522B`); borderless editorial top-center engine title + brand SVG + chevron; velvet floating capsule composer with circular terracotta send button.
2. **Resolve All 4 Real-Device Rough Edges (Zero Compromise)**:
   - **① Zero Overlap on Scroll-to-Bottom `↓` Button**: Mount in an isolated safe-area slot and reserve `+52dp` bottom scroll padding so it never overlaps user bubbles or assistant copy at any scroll offset.
   - **② Centered Quiet Handoff Capsule**: Replace bulky full-width banners stacked flush against the composer with one centered `28px`-tall capsule (`Synced 12 turns`) separated by `8px–10px` clean air; auto-dismiss upon remote convergence.
   - **③ Upgraded Bottom Engine Sheet**: Render all 6 custom brand SVGs inside a single continuous flat surface (zero duplicate effort bars, zero gray box inside white card, zero chunky white segmented bricks), with tactile model & effort pills.
   - **④ Settings Screen Matching Approved Mobile Comp**: `settingsBg` (`#F4EFE7` / `#131210`) + borderless `settingsCardBg` (`#FFFFFF` / `#1D1A17`, `borderRadius: 16`), 6 custom brand SVGs, whisper-quiet `● Ready` / `Sign In` indicators, unified terracotta switches (zero mismatched colors), and `AndroidSafeModal` preserving crisp white dark-mode status bars.

---

## 5. Micro-Motion Contract & Stage 3 Visual Veto Gate

- **Motion Tokens**: Spring enter `cubic-bezier(0.22, 1, 0.36, 1)` with faster exits; respect `prefers-reduced-motion` globally:
  - Button/hover/switch: `150ms`; Popover/Bottom Sheet: `220ms–260ms`; Reasoning/tool fold: `200ms`; live pulse dot: `1.8s ease-in-out` subtle breath (never harsh flash).
- **Stage 3 Mandatory Dual-Theme Screenshot Matrix (`@ux-chief` Pixel Veto)**:
  - **Desktop (8 PNGs, Light + Dark)**: ① Main chat (DSH → Codex handoff + folds + velvet composer); ② Cascading engine switcher open (custom SVGs + `37d3359` behavior); ③ 2026 Cold-Start empty matrix (zero 3 gray pills); ④ Models & Engines Settings (zero 2022 forms + terracotta switches).
  - **Mobile (8 real-device 360dp–390dp PNGs, Light + Dark)**: ① Main chat (centered handoff capsule + zero overlap on `↓`); ② Engine sheet open (custom SVGs + zero nested boxes/chunky bricks); ③ 2026 Cold-Start empty state; ④ Models & Engines Settings (warm cards + terracotta switches + white dark status bar).
  - **Automatic Veto Triggers**: Any surviving `>_` placeholder or `Gemini CLI` / `CLI` label; desktop/mobile color temperature split; nested cards/boxes; text contrast `< 4.5:1`; `↓` colliding with text; 3-layer bottom stacking; or mismatched switch colors.
