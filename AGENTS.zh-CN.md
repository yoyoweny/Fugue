[English](./AGENTS.md) | **简体中文**

# AGENTS.zh-CN.md

全局工程边界（具体技术推理与实现方式保持自主发挥）：

- **开源安全红线**：严禁提交密钥、证书、私有 IP/路径、本地数据库及 `.trace/` 日志；敏感配置仅通过未追踪的 `.env.local` 或 GitHub Secrets 注入。
- **本地零编译产物**：本地仅保留纯源码；依赖安装、编译测试与开发服务统一在远程 Linux 主机（由 `.env.local` 配置）或 GitHub Actions 执行。
- **双语文档同步**：面向用户与开发者的文档保持默认英文（`*.md`）与简体中文（`*.zh-CN.md`）同步，并在首行保留语言切换链接。
- **架构一致性**：遵循三层核心边界与原生 Harness 原则（不引入重度黑盒 Agent 框架）；跨层协议重大变更先对齐再编码。
- **团队分工与发包底线**：负责人统筹跨层契约，业务实现派发给常驻模块负责人（存在时查阅未追踪的 `.local/team-roster.md`），发包前必须走通真实端到端主流程。
- **清爽扁平界面红线**：严禁框框叠框框、卡片叠卡片；通过克制的明暗层次、留白与极细分割线自然划分区域，始终保持整洁、通透、现代的整体视觉。

## 按需查阅索引（仅在相关任务时按需读取）
- 系统技术架构与分层契约：[ARCHITECTURE.zh-CN.md](./ARCHITECTURE.zh-CN.md)
- 分阶段研发路线图：[ROADMAP.zh-CN.md](./ROADMAP.zh-CN.md)
- 远程构建、签名公证与开发流程细则：[docs/CONTRIBUTING.zh-CN.md](./docs/CONTRIBUTING.zh-CN.md)
