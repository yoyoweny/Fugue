**English** | [简体中文](./CONTRIBUTING.zh-CN.md)

# Development, Remote Build & Release Guide

This document holds detailed engineering environment, security, and release pipeline instructions referenced by [AGENTS.md](../AGENTS.md).

---

## 1. Open-Source Secret & Privacy Checklist

1. **Credentials & Signing Keys**: Never place API keys, OAuth tokens, or Apple signing certificates (`.p12`, `.pem`, App-Specific Passwords) in tracked files. Store local test variables in `.env.local` (gitignored) and CI release credentials in encrypted GitHub Actions Secrets. Only sanitized templates (`.env.example`) belong in Git.
2. **Infrastructure & Trace Privacy**: Never hardcode private hostnames, internal IPs, SSH usernames, or personal machine paths. Read remote host targets from `.env.local` (`REMOTE_DEV_HOST`, `REMOTE_DEV_USER`, `REMOTE_DEV_DIR`). Never commit `.db`, `.sqlite*`, or `.trace/*.jsonl` files.

---

## 2. Remote Development & Build Offloading

To keep local development machines lightweight and free of multi-gigabyte `node_modules/` and Rust `target/` directories:

1. **Local Machine**: Stores pure Git-tracked source code and Markdown documentation only.
2. **Remote Linux Build Host**: Handles `pnpm install`, TypeScript typechecking, unit tests, headless runtime/eval runs, and the Vite frontend dev server (accessible remotely via SSH port forwarding or LAN preview).
3. **GitHub Actions Release Pipelines (`.github/workflows/`)**:
   * `macos-latest`: Compiles the Tauri 2 macOS bundle, signs with Apple `Developer ID Application`, runs `xcrun notarytool` notarization, and publishes `.dmg` installers to GitHub Releases.
   * `windows-latest`: Compiles and publishes native Windows installers (`.msi` / `.exe`).

---

## 3. Collaboration & Dependency Guardrails

* **Unidirectional Layering**: `Layer 1 (Presentation)` → `Layer 2 (Workspace & Multi-Agent Orchestration)` → `Layer 3 (Runtime Kernel & Subordinate Subsystems 3A/3B/3C)`, with `packages/evals` operating strictly as an external benchmark driver.
* **Multi-Project Scope Validation**: Every filesystem, shell, database, anchor, and message-bus operation must enforce `projectId` isolation and canonical workspace root checks.
* **External Bridges Compliance**: Integrate external tools (`packages/bridges`) solely through public service/CLI protocols without reading third-party private credential files or spoofing client IDs.

---

## 4. Global Agent Skills

Upstream GitHub sources, local global install paths (`~/.gemini/config/skills/`), and sync/update commands for Antigravity design and diagramming skills are documented in [AGENT-SKILLS.md](./AGENT-SKILLS.md).
