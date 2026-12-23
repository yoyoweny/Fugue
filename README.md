**English** | [简体中文](./README.zh-CN.md)

# Fugue

**Every AI agent on your machine, unified in one continuous memory—collaborate across vendors, keep your code local, and sync end-to-end encrypted across 5 platforms.**

[Website & Downloads](https://fugue.ravokitor.com) · [Latest Release](https://github.com/yoyoweny/Fugue/releases/latest) · [Privacy Policy](https://fugue.ravokitor.com/privacy.html) · [Terms](https://fugue.ravokitor.com/terms.html) · [Apache-2.0 License](./LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/desktop-stage-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/desktop-stage-light.png">
  <img alt="Fugue Desktop Warm Atelier workbench showing seamless DSH to Codex cross-engine handoff" src="./docs/assets/desktop-stage-dark.png" width="100%">
</picture>

---

## Why Fugue

Most AI coding tools trap each conversation inside a single vendor or a black-box cloud proxy. **Fugue** is a transparent, Apache-2.0 open-source workbench engineered from first principles that brings your local agents (**DSH**, **Claude Code**, **Codex**, **Gemini**, **OpenCode**) and direct model APIs (**OpenAI**, **Anthropic**, **Google**, **DeepSeek**, **Qwen**, **MiniMax**, **GLM**, and custom OpenAI-compatible endpoints) into one calm workspace.

### 1. Switch Agents & Models Mid-Thread — Zero Context Loss
Map architecture with **Claude Code**, hand off implementation to **Codex**, and run a second-opinion review with **DeepSeek** or **Gemini** inside the **exact same conversation**. Fugue carries structured session memory and read-only conversation recall across engines automatically—no copy-pasting background prompts ever again.

### 2. Cross-Vendor Agent Collaboration — Drag to Connect, Transparent by Default
Drag another agent directly from the sidebar into the composer (or mention `@`) to delegate sub-tasks across different vendors. Every handoff renders as a clean, expandable round-trip card in your thread, with explicit approval guardrails across project workspaces and honest read-only context fallback when an engine lacks bidirectional tools.

### 3. Local-First Residency + 5-Platform End-to-End Encrypted Sync
Your source code, Git worktrees, local terminals, and agent credentials remain strictly on your disk. Enable optional **end-to-end encrypted (E2EE)** cloud sync and host relay to continue any desktop session from **iPad**, **iPhone**, or **Android (`Fugue Go`)**—inspect block-level diffs, preview live HTML/SVG/Mermaid canvases, approve tool actions, or keep chatting offline with automatic reconciliation on reconnect.

---

## Built for Desktop, iPad & Phone

| iPad Pro 13" · 3-Column Desktop-Class Workbench | iPhone (`Fugue Go`) · Pocket Continuity |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/ipad-workbench-dark.png"><source media="(prefers-color-scheme: light)" srcset="./docs/assets/ipad-workbench-light.png"><img alt="Fugue Go iPad 3-column workbench with live diff review" src="./docs/assets/ipad-workbench-dark.png" width="100%"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/iphone-chat-dark.png"><source media="(prefers-color-scheme: light)" srcset="./docs/assets/iphone-chat-light.png"><img alt="Fugue Go iPhone chat stage" src="./docs/assets/iphone-chat-dark.png" width="230"></picture> |

<details>
<summary>Preview: Cascading Local Agent &amp; Direct Model Switcher</summary>
<br>
<img alt="Fugue cascading switcher showing DSH, Claude Code, Codex, Gemini, OpenCode, and Direct Models" src="./docs/assets/desktop-switcher-dark.png" width="100%">
</details>

---

## Get Started in 30 Seconds

| Platform | Package | Status & Download |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon & Intel (`.dmg`) | [Download on fugue.ravokitor.com](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest) (Signed & notarized, zero external Node.js needed) |
| **Windows** | Windows 10 / 11 x64 (`.exe`) | [Download Installer](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest) |
| **Android** | `Fugue Go` (`.apk`) | [Download APK](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest) |
| **iPhone & iPad** | `Fugue Go` (iOS / iPadOS & Apple Silicon Mac) | App Store review in progress · [TestFlight & Release Updates](https://fugue.ravokitor.com/#download) |
| **Linux** | Source & Self-Hosted Cloud Sync | Build from source or self-host `services/cloud` — see [CONTRIBUTING.md](./docs/CONTRIBUTING.md) |

**First launch:** Open Fugue → scan your local agents (`DSH`, `Claude Code`, `Codex`, `Gemini`, `OpenCode`) or add an API key → start chatting. No account required for 100% local use.

---

## Architecture & Documentation

Fugue runs on a transparent 3-layer native harness (`Desktop / Mobile Clients → Orchestrator & Local Loopback MCP → Shared Client Core & Optional E2EE Cloud Relay`) with zero black-box agent frameworks, strict `≤ 450L` file modularity, and automated secret hygiene checks.

| Topic | English (Default) | 简体中文 |
| :--- | :--- | :--- |
| **System Architecture** | [ARCHITECTURE.md](./ARCHITECTURE.md) | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) |
| **Engineering Roadmap** | [ROADMAP.md](./ROADMAP.md) | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) |
| **Warm Atelier 2026 Visual System** | [docs/design/warm-atelier-2026.md](./docs/design/warm-atelier-2026.md) | [docs/design/warm-atelier-2026.zh-CN.md](./docs/design/warm-atelier-2026.zh-CN.md) |
| **iPad & Mac Workbench Spec** | [docs/design/ipad-desktop-workbench.md](./docs/design/ipad-desktop-workbench.md) | [docs/design/ipad-desktop-workbench.zh-CN.md](./docs/design/ipad-desktop-workbench.zh-CN.md) |
| **Quiet Power Micro-Interactions** | [docs/design/quiet-power-interactions.md](./docs/design/quiet-power-interactions.md) | [docs/design/quiet-power-interactions.zh-CN.md](./docs/design/quiet-power-interactions.zh-CN.md) |
| **Desktop & Mobile v1.1 Baselines** | [Desktop](./docs/design/desktop-v1-spec.md) · [Mobile](./docs/design/mobile-v1-spec.md) | [桌面端](./docs/design/desktop-v1-spec.zh-CN.md) · [移动端](./docs/design/mobile-v1-spec.zh-CN.md) |
| **Contributing & Collaboration Rules** | [CONTRIBUTING.md](./docs/CONTRIBUTING.md) · [AGENTS.md](./AGENTS.md) | [CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) · [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) |

---

## License

Licensed under the **Apache License, Version 2.0**. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
