**English** | [简体中文](./BACKLOG.zh-CN.md)

# Engineering Backlog (Non-Blocking Follow-Ups)

Tracked low-priority edge cases deferred intentionally so they do not block milestone delivery (Phase U4 / Phase U5).

## Cloud E2EE Delta Sync (Post-U4)

- **Cross-page `conversation_plan` vs `conversation_meta` arrival order**:
  - When a delta pull spans multiple pages and a `conversation_plan` item lands on an earlier page than its parent `conversation_meta` (for a brand-new conversation not yet in SQLite), `canApplyConversationPlanRecord` skips it cleanly without advancing `itemVersions[plan:<id>]`. The plan converges on the next plan update or full sync, and never blocks or deletes the thread. If strict single-pass convergence across split pages is needed later, buffer deferred plan items across pages within one `pullAndApplyDeltasInternal()` loop.
- **Transient lock / I/O retry on remote `deleteStateCard`**:
  - Inside `deleteSyncedStandaloneAgent()`, local disk `StateCard` removal runs best-effort under `withStateCardLock` while the agent itself is deleted and the conversation UUID is permanently tombstoned in `deletedConversationIds`. If an external process holds an exclusive file lock during remote deletion, an orphaned `state-card.json` is never read or resurrected; an optional periodic garbage sweep of unreferenced `state-card.json` files can clean up residual files later.

## Mobile (`Fugue Go`, Post-U5 Non-Blocking Follow-Ups)

- **Legacy `/v1/sync` fallback outbound pre-hydration for unloaded lazy threads**:
  - The legacy `/v1/sync` server fallback path (triggered strictly on HTTP `404` / `405` / `501` against older servers) can optionally pre-hydrate unloaded lazy conversations from `expo-file-system` before outbound snapshot upload; standard `/v1/sync/delta` servers are unaffected.
- **Cold-start initial-frame placeholder copy & `useComposerVoice.ts` opportunistic split**:
  - Polish rare cold-start initial-frame placeholder copy, and opportunistically split legacy `mobile/src/components/composer/useComposerVoice.ts` (`411L`, already compliant with the `450L` ratchet) into smaller focused hooks.
- **Pre-release iOS physical-device visual capture & Apple Sign-In verification (Pre-C20)**:
  - Capture physical iPhone `Light/Dark` screenshots across core screens and complete manual Apple Sign-In verification with an explicit `dev.fugue.go` provisioning profile prior to public C20 release packaging.
