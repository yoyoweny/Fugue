**English** | [简体中文](./BACKLOG.zh-CN.md)

# Engineering Backlog (Non-Blocking Follow-Ups)

Tracked low-priority edge cases deferred intentionally so they do not block milestone delivery (Phase U4 / Phase U5).

## Cloud E2EE Delta Sync (Post-U4)

- **Cross-page `conversation_plan` vs `conversation_meta` arrival order**:
  - When a delta pull spans multiple pages and a `conversation_plan` item lands on an earlier page than its parent `conversation_meta` (for a brand-new conversation not yet in SQLite), `canApplyConversationPlanRecord` skips it cleanly without advancing `itemVersions[plan:<id>]`. The plan converges on the next plan update or full sync, and never blocks or deletes the thread. If strict single-pass convergence across split pages is needed later, buffer deferred plan items across pages within one `pullAndApplyDeltasInternal()` loop.
- **Transient lock / I/O retry on remote `deleteStateCard`**:
  - Inside `deleteSyncedStandaloneAgent()`, local disk `StateCard` removal runs best-effort under `withStateCardLock` while the agent itself is deleted and the conversation UUID is permanently tombstoned in `deletedConversationIds`. If an external process holds an exclusive file lock during remote deletion, an orphaned `state-card.json` is never read or resurrected; an optional periodic garbage sweep of unreferenced `state-card.json` files can clean up residual files later.
