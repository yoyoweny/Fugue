[English](./BACKLOG.md) | **简体中文**

# 工程待办清单（非阻断后续项）

以下为经止损评审确认的低优先级极端边界项，清晰归档留痕，**不阻塞 Phase U4 锁盘或 Phase U5 交付**。

## 云端 E2EE 增量同步（Post-U4）

- **跨分页 `conversation_plan` 早于 `conversation_meta` 到达的极端时序**：
  - 当新设备增量拉取跨越多个分页，且某个新会话的 `conversation_plan` 落在比其 `conversation_meta` 更早的分页时，因本地 SQLite 尚无该会话，`canApplyConversationPlanRecord` 会安全跳过（不推进 `itemVersions[plan:<id>]`），既不会阻塞游标也不会误删会话，待后续计划更新或下一次同步自动收敛。后续如需单轮分页强收敛，可在单次 `pullAndApplyDeltasInternal()` 循环内对未建 Agent 的计划项做跨页缓冲重放。
- **远端删除时 `deleteStateCard` 遇瞬时文件锁的重试清理**：
  - `deleteSyncedStandaloneAgent()` 在删除 Agent 并将会话 UUID 永久写入 `deletedConversationIds` 的同时，在 `withStateCardLock` 下尽力清理本地 `state-card.json`。若极端情况下被外部进程独占文件锁导致清理失败，残留文件绝不会被重新读取或复活；后续可按需增加低频孤儿 `state-card.json` 巡检清理任务。
