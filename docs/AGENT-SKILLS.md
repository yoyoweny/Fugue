**English** | [简体中文](./AGENT-SKILLS.zh-CN.md)

# Global Agent Skills Registry (Antigravity)

This document records the upstream GitHub repositories, local install targets, and update/verification commands for the global Antigravity design and diagramming skills used across this workspace.

> **Open-Source Hygiene Note**: All skills below are installed locally in user scope (`~/.gemini/config/skills/`) rather than committed to this repository. Keep personal machine paths out of Git.

---

## 1. Installed Global Skills

| Skill Set | Upstream GitHub | Recorded Version / Date | Local Target (`~/.gemini/config/`) | Role & Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Impeccable** | https://github.com/pbakaus/impeccable | `4.13.14` (2026-12-15) | `skills/impeccable/`, `hooks.json`, `~/.impeccable/` | UI/UX design craft, anti-slop refinement, `critique` & `audit` across web, desktop, and native mobile |
| **UI UX Pro Max** | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | `SKILL.md` (79 styles / 192 palettes / 22 stacks; sub-skills `1.0.0`–`2.1.0`, 2026-12-15) | `skills/ui-ux-pro-max/`, `banner-design/`, `brand/`, `design/`, `design-system/`, `slides/`, `ui-styling/` | Cross-stack design intelligence (web, Windows/Mac desktop, iOS/Android) & Python 3 local search |
| **Archify & Archify PR** | https://github.com/tt-a1i/archify (`https://archify.si`) | `archify` `3.3.5`, `archify-pr` `3.3` (2026-12-15) | `skills/archify/`, `skills/archify-pr/` | Interactive HTML diagrams, one-page explainers, architecture coupling analysis, and PR/diff walkthroughs |

---

## 2. Sync & Update Commands

### 2.1 Impeccable

```bash
# Update (or fresh install with `install` instead of `update`)
npx -y impeccable update -y --providers=antigravity --scope=global

# Verify
~/.gemini/config/skills/impeccable/scripts/impeccable --version
```

### 2.2 UI UX Pro Max

The upstream CLI (`ui-ux-pro-max-cli`) defaults `--ai antigravity --global` to `~/.agents/skills/` instead of Antigravity's global discovery directory (`~/.gemini/config/skills/`). Stage into a temporary `HOME` and rewrite the script path in `ui-ux-pro-max/SKILL.md`:

```bash
rm -rf /tmp/uupm-stage && mkdir -p /tmp/uupm-stage
(cd /tmp/uupm-stage && HOME=/tmp/uupm-stage npx -y ui-ux-pro-max-cli init --ai antigravity --global)
cp -R /tmp/uupm-stage/.agents/skills/* ~/.gemini/config/skills/
python3 -c 'from pathlib import Path; p = Path.home() / ".gemini/config/skills/ui-ux-pro-max/SKILL.md"; p.write_text(p.read_text().replace("~/.agents/skills/ui-ux-pro-max/", "~/.gemini/config/skills/ui-ux-pro-max/"))'
rm -rf /tmp/uupm-stage

# Verify
python3 ~/.gemini/config/skills/ui-ux-pro-max/scripts/search.py "saas dashboard" --design-system -p "Test"
```

### 2.3 Archify & Archify PR

```bash
# Install / update
npx -y skills@latest add https://archify.si --skill archify --skill archify-pr --agent antigravity --global --copy --yes

# Verify
node ~/.gemini/config/skills/archify/bin/archify.mjs doctor
```

---

## 3. Evaluated & Excluded Repositories (Conflict Prevention)

To keep global auto-selection reliable and stay well within Antigravity's shared 20,000-token skill metadata budget, the following repositories were evaluated and intentionally **not** installed globally:

| Repository | Reason Excluded |
| :--- | :--- |
| https://github.com/Leonxlnx/taste-skill | Web landing-page-only anti-slop rules (`design-taste-frontend`) that compete and conflict with `impeccable` |
| https://github.com/Nutlope/hallmark | Static HTML/CSS website-only rules (`hallmark`) that compete and conflict with `impeccable` |
| https://github.com/nexu-io/open-design | Full workspace app + 160+ skill megarepo containing colliding names (`ui-ux-pro-max`, `slides`) and excessive metadata overhead; pick individual skills manually only if needed |
