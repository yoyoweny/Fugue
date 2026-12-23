[English](./README.md) | **简体中文**

# Fugue（赋格）

**把你电脑上的所有 AI 引擎放进同一段连续记忆，跨厂商协同工作，代码留在本地，五端端到端加密同步。**

[官网与下载](https://fugue.ravokitor.com) · [最新版本](https://github.com/yoyoweny/Fugue/releases/latest) · [隐私政策](https://fugue.ravokitor.com/privacy.html) · [服务条款](https://fugue.ravokitor.com/terms.html) · [Apache-2.0 开源协议](./LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/desktop-stage-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/desktop-stage-light.png">
  <img alt="Fugue 桌面端 Warm Atelier 工作台实拍：同一会话内从 DSH 无损切换至 Codex" src="./docs/assets/desktop-stage-dark.png" width="100%">
</picture>

---

## 为什么选择 Fugue

市面上大多数 AI 编程工具会把对话锁死在单一厂商，或塞进不透明的云端黑盒代理。**Fugue（赋格）** 基于 **Apache-2.0** 协议从第一性原理正向构建，把你本机已有的智能体（**DSH**、**Claude Code**、**Codex**、**Gemini**、**OpenCode**）与直连大模型接口（OpenAI、Anthropic、Google、DeepSeek、千问 Qwen、MiniMax、智谱 GLM 及自定义 OpenAI 兼容端点）收束进同一座安静、透明的跨端工作台。

### 1. 同一会话，无缝切换多引擎 / 多模型，记忆零丢失
前半段用 **Claude Code** 梳理架构，中段直接切 **Codex** 写代码，最后交给 **DeepSeek** 或 **Gemini** 交叉审校——全部发生在**同一条对话流**中。Fugue 自动传递结构化会话记忆与只读历史检索，再也不用反复复制背景提示词。

### 2. 跨厂商 Agent 智能协作，拖拽即连、过程全透明
直接把侧边栏里的同伴 Agent 拖进聊天框（或输入 `@` 提及），让不同厂商的智能体分工协作。每一次交办与回复都在对话流中以平铺可展开的往返卡片透明呈现；跨项目通信受显式审批保护，对不支持双向工具的引擎也会自动降级为只读上下文注入并诚实提示。

### 3. 代码留本机 + 五端端到端加密同步与远程遥控
你的代码仓库、Git 工作区、本地终端与系统凭证始终保留在你的电脑上。开启可选的**端到端加密（E2EE）**云同步与远程中继后，出门在外打开 **iPad**、**iPhone** 或 **Android（Fugue Go）** 即可随时审阅块级 Diff、预览 HTML/SVG/Mermaid 画布、审批敏感操作或断网直连续聊，恢复联机后自动收敛同步。

---

## 一致的五端体验：桌面端 · iPad 三栏 · 手机随行

| iPad Pro 13" · 桌面级三栏工作台 | iPhone（Fugue Go）· 口袋随行 |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/ipad-workbench-dark.png"><source media="(prefers-color-scheme: light)" srcset="./docs/assets/ipad-workbench-light.png"><img alt="Fugue Go iPad 三栏工作台与实时 Diff 审阅" src="./docs/assets/ipad-workbench-dark.png" width="100%"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/iphone-chat-dark.png"><source media="(prefers-color-scheme: light)" srcset="./docs/assets/iphone-chat-light.png"><img alt="Fugue Go iPhone 对话界面" src="./docs/assets/iphone-chat-dark.png" width="230"></picture> |

<details>
<summary>展开预览：桌面端本机智能体与直连模型级联切换器</summary>
<br>
<img alt="Fugue 级联引擎切换器：DSH、Claude Code、Codex、Gemini、OpenCode 与直连模型" src="./docs/assets/desktop-switcher-dark.png" width="100%">
</details>

---

## 30 秒快速上手与下载

| 平台 | 安装形态 | 获取方式 |
| :--- | :--- | :--- |
| **macOS** | Apple Silicon & Intel（`.dmg`） | [前往官网下载](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest)（已签名公证，内置运行时免装 Node.js） |
| **Windows** | Windows 10 / 11 x64（`.exe`） | [前往官网下载](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest) |
| **Android** | `Fugue Go`（`.apk`） | [前往官网下载](https://fugue.ravokitor.com/#download) · [GitHub Releases](https://github.com/yoyoweny/Fugue/releases/latest) |
| **iPhone & iPad** | `Fugue Go`（含 Apple Silicon Mac 运行） | App Store 审核中 · [TestFlight 与发布动态](https://fugue.ravokitor.com/#download) |
| **Linux** | 源码构建与自托管同步服务 | 从源码编译或独立部署 `services/cloud`，详见 [CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) |

**首次使用**：打开 Fugue → 一键扫描本机智能体（`DSH`、`Claude Code`、`Codex`、`Gemini`、`OpenCode`）或填入自有 API 密钥即可开始对话。100% 纯本地运行无需登录账号。

---

## 架构与设计文档

Fugue 采用透明的三层原生架构（`桌面端 / 移动端 → 编排核心与本地回环 MCP → 跨端共享内核与可选 E2EE 云中继`），拒绝黑盒封装，全仓生产源码严守 `≤ 450L` 模块化门禁与自动化隐私扫描。

| 文档主题 | 简体中文 | English |
| :--- | :--- | :--- |
| **系统技术架构** | [ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| **分阶段演进路线图** | [ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md) | [ROADMAP.md](./ROADMAP.md) |
| **Warm Atelier 2026 视觉语言** | [docs/design/warm-atelier-2026.zh-CN.md](./docs/design/warm-atelier-2026.zh-CN.md) | [docs/design/warm-atelier-2026.md](./docs/design/warm-atelier-2026.md) |
| **iPad & Mac 桌面级工作台规范** | [docs/design/ipad-desktop-workbench.zh-CN.md](./docs/design/ipad-desktop-workbench.zh-CN.md) | [docs/design/ipad-desktop-workbench.md](./docs/design/ipad-desktop-workbench.md) |
| **Quiet Power 高杠杆微交互规范** | [docs/design/quiet-power-interactions.zh-CN.md](./docs/design/quiet-power-interactions.zh-CN.md) | [docs/design/quiet-power-interactions.md](./docs/design/quiet-power-interactions.md) |
| **桌面端与移动端 v1.1 基线** | [桌面端](./docs/design/desktop-v1-spec.zh-CN.md) · [移动端](./docs/design/mobile-v1-spec.zh-CN.md) | [Desktop](./docs/design/desktop-v1-spec.md) · [Mobile](./docs/design/mobile-v1-spec.md) |
| **开发构建与协作红线** | [CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md) · [AGENTS.zh-CN.md](./AGENTS.zh-CN.md) | [CONTRIBUTING.md](./docs/CONTRIBUTING.md) · [AGENTS.md](./AGENTS.md) |

---

## 开源协议

本项目依据 **Apache License, Version 2.0** 协议开源，详见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。
