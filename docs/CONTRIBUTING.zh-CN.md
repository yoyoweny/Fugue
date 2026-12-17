[English](./CONTRIBUTING.md) | **简体中文**

# 开发环境、远程构建与发布细则

本文档存放由根目录 [AGENTS.zh-CN.md](../AGENTS.zh-CN.md) 按需引用的工程环境、开源脱敏与跨平台构建发布细则。

---

## 1. 开源脱敏与隐私检查清单

1. **凭证与签名证书**：严禁将任何 API Key、OAuth Token 或苹果开发者证书（`.p12`、`.pem`、专用密码）写入受追踪文件。开发测试变量一律放入未追踪的 `.env.local`，发布凭证存入 GitHub Actions 加密 Secrets；仓库内仅保留脱敏的 `.env.example` 模板。
2. **基础设施与运行轨迹隐私**：严禁在脚本、测试或文档中硬编码私人内网 IP、主机名、SSH 用户名或个人绝对路径，远程主机参数统一从 `.env.local`（如 `REMOTE_DEV_HOST`、`REMOTE_DEV_USER`、`REMOTE_DEV_DIR`）读取。严禁提交 `.db`、`.sqlite*` 及 `.trace/*.jsonl` 轨迹文件。

---

## 2. 远程开发与构建卸载机制

为避免本地设备产生数 GB 的 `node_modules/` 与 Rust `target/` 编译目录：

1. **本地开发机**：仅保存纯源码与文档。
2. **远程 Linux 构建主机**：承担 `pnpm install`、TypeScript 类型检查、单元测试、无头引擎与 Eval 运行以及前端 Vite 开发服务器（通过端口转发或局域网在浏览器实时联调）。
3. **GitHub Actions 云端发布流水线（`.github/workflows/`）**：
   * `macos-latest`：编译 Tauri 2 macOS 客户端，使用 Apple `Developer ID Application` 证书完成签名与 `xcrun notarytool` 官方公证，发布 `.dmg` 安装镜像至 GitHub Releases。
   * `windows-latest`：编译发布 Windows 原生安装包（`.msi` / `.exe`）。

---

## 3. 分层依赖与安全边界

* **单向分层依赖**：严格保持 `Layer 1（表现层）` → `Layer 2（工作区隔离与多 Agent 编排层）` → `Layer 3（运行时内核及 3A/3B/3C 从属子系统）` 单向调用，`packages/evals` 仅作为外部评测驱动器运行。
* **多项目作用域校验**：所有文件读写、命令执行、数据库查询、锚点挂载与协同消息路由必须校验 `projectId` 隔离域及规范化工作区根路径边界。
* **外部桥接合规底线**：`packages/bridges` 仅通过外部工具公开的服务或 CLI 协议委托任务，绝不读取第三方私密凭证文件或伪造客户端标识。

---

## 4. 全局 Agent Skills 同步指引

Antigravity 环境中全局安装的设计与图表类 Skill 的上游 GitHub 地址、本地安装目录及同步更新命令，统一记录在 [AGENT-SKILLS.zh-CN.md](./AGENT-SKILLS.zh-CN.md)。
