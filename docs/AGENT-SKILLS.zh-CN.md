[English](./AGENT-SKILLS.md) | **简体中文**

# 全局 Agent Skills 清单与同步指引（Antigravity）

本文档记录当前研发环境中全局安装的 Antigravity 设计与图表类 Skill 的上游 GitHub 仓库地址、本地安装位置以及后续更新和验证命令，便于版本演进时同步升级。

> **开源脱敏说明**：下列 Skill 均安装在本机用户目录（`~/.gemini/config/skills/`），不随代码库提交；文档中严禁写入个人绝对路径或私有环境信息。

---

## 1. 已安装的全局 Skill 清单

| Skill 套件 | 上游 GitHub 地址 | 记录时版本 / 日期 | 本地安装位置（`~/.gemini/config/`） | 定位与适用范围 |
| :--- | :--- | :--- | :--- | :--- |
| **Impeccable** | https://github.com/pbakaus/impeccable | `4.13.14` (2026-12-15) | `skills/impeccable/`、`hooks.json`、`~/.impeccable/` | 跨端 UI/UX 工艺打磨、去 AI 模板味、`critique` 评审与 `audit` 体检（覆盖 Web、桌面端及原生移动端） |
| **UI UX Pro Max** | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | `SKILL.md`（79 种风格 / 192 套配色 / 22 种技术栈；子 Skill `1.0.0`–`2.1.0`，2026-12-15） | `skills/ui-ux-pro-max/`、`banner-design/`、`brand/`、`design/`、`design-system/`、`slides/`、`ui-styling/` | 全端设计规范与选型检索（Web、Windows/Mac 桌面端、iOS/Android）及 Python 3 本地搜索引擎 |
| **Archify & Archify PR** | https://github.com/tt-a1i/archify（发布源 `https://archify.si`） | `archify` `3.3.5`、`archify-pr` `3.3` (2026-12-15) | `skills/archify/`、`skills/archify-pr/` | 交互式 HTML 架构图/流程图/时序图/ERD、一页式技术解读（Explainer）、代码耦合诊断与 PR 变更可视化 |

---

## 2. 同步更新与验证命令

### 2.1 Impeccable

```bash
# 更新（首次全新安装把 update 改为 install 即可）
npx -y impeccable update -y --providers=antigravity --scope=global

# 验证
~/.gemini/config/skills/impeccable/scripts/impeccable --version
```

### 2.2 UI UX Pro Max

上游 CLI（`ui-ux-pro-max-cli`）在 `--ai antigravity --global` 模式下默认写入 `~/.agents/skills/`，而非 Antigravity 全局扫描目录 `~/.gemini/config/skills/`。更新时需先在临时 `HOME` 中生成，再同步至全局目录并修正 `SKILL.md` 中的脚本路径：

```bash
rm -rf /tmp/uupm-stage && mkdir -p /tmp/uupm-stage
(cd /tmp/uupm-stage && HOME=/tmp/uupm-stage npx -y ui-ux-pro-max-cli init --ai antigravity --global)
cp -R /tmp/uupm-stage/.agents/skills/* ~/.gemini/config/skills/
python3 -c 'from pathlib import Path; p = Path.home() / ".gemini/config/skills/ui-ux-pro-max/SKILL.md"; p.write_text(p.read_text().replace("~/.agents/skills/ui-ux-pro-max/", "~/.gemini/config/skills/ui-ux-pro-max/"))'
rm -rf /tmp/uupm-stage

# 验证
python3 ~/.gemini/config/skills/ui-ux-pro-max/scripts/search.py "saas dashboard" --design-system -p "Test"
```

### 2.3 Archify & Archify PR

```bash
# 安装 / 覆盖更新
npx -y skills@latest add https://archify.si --skill archify --skill archify-pr --agent antigravity --global --copy --yes

# 验证
node ~/.gemini/config/skills/archify/bin/archify.mjs doctor
```

---

## 3. 已评估但未安装的仓库（防冲突记录）

为保证模型自动路由准确率，并避免触及 Antigravity 用户 Skill 共享的 20,000 token 描述预算上限，以下仓库经排查后**未**整包全局安装：

| 仓库地址 | 排除原因 |
| :--- | :--- |
| https://github.com/Leonxlnx/taste-skill | 仅面向 Web 商业落地页的强约束 Skill（`design-taste-frontend`），与 `impeccable` 高度重叠且门禁规则冲突 |
| https://github.com/Nutlope/hallmark | 仅面向静态 HTML/CSS 网站的设计 Skill（`hallmark`），同样与 `impeccable` 定位重叠且死规则互斥 |
| https://github.com/nexu-io/open-design | 为完整设计工作台应用 + 160 余个 Skill 的合集仓，内含同名冲突项（`ui-ux-pro-max`、`slides`）并会严重占用全局元数据预算；仅建议按需单挑个别 Skill 使用 |
