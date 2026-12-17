**English** | [简体中文](./AGENTS.zh-CN.md)

# AGENTS.md

Global project boundaries (keep engineering reasoning and implementation autonomous):

- **Open-Source Hygiene**: Never commit secrets, keys, certificates, private IPs/paths, databases, or `.trace/` logs. Use untracked `.env.local` or GitHub Secrets.
- **Zero Local Build Artifacts**: Keep local workspace source-only. Offload dependency installs, builds, tests, and dev servers to the remote Linux host (`.env.local`) or GitHub Actions.
- **Bilingual Docs**: Keep docs synchronized in English (`*.md`, default) and Simplified Chinese (`*.zh-CN.md`) with a line-1 language switcher.
- **Architecture Alignment**: Respect the 3-layer core boundary and native harness design (no black-box agent frameworks). Align cross-layer protocol changes first.
- **Team Ownership & Release Gate**: Lead aligns cross-layer contracts, delegates domain implementation to standing owners (see untracked `.local/team-roster.md` when present), and verifies the real end-to-end user flow before shipping installers.
- **Clean Flat UI Discipline**: Never nest boxes inside boxes or cards inside cards; separate areas with calm surface tone shifts, whitespace, and minimal hairlines so every view reads clean, airy, and contemporary.
- **Compute & Swarm Economy**: Keep at most one active Swarm (2–4 workers on-demand), kill workers immediately on milestone completion, and never run high-tier polling monitors. Match model tier to task complexity (`flash`/`flash_lite` for verification, logs, and device checks), `/compact` at ~150K context or milestone end, offload screenshot review to disposable subagents, and lock UX specs before UI coding.

## On-Demand References (Read Only When Needed)
- System architecture & layer specs: [ARCHITECTURE.md](./ARCHITECTURE.md)
- Phased milestones: [ROADMAP.md](./ROADMAP.md)
- Remote build, signing/notarization & dev workflow details: [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md)
