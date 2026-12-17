export {
  computeReconnectDelayMs,
  ReconnectBackoffController,
  type ReconnectPolicyOptions
} from './reconnect.js';
export {
  BoundedEventDeduplicator,
  type EventDeduplicatorOptions,
  type EventDedupResult
} from './event-dedup.js';
export {
  OfflineOutboxQueue,
  type OutboxEntry,
  type OutboxEnqueueInput,
  type OutboxQueueOptions,
  type OutboxFlushBatchResult,
  type OutboxFlushSummary
} from './outbox.js';
export {
  compareCodePointStrings,
  compareLwwStamps,
  compareOrderedMessages,
  mergeDeterministicMessages,
  ClockOffsetEstimator,
  type ClockOffsetSample,
  type LwwStamp,
  type MergeableMessageItem,
  type MergeMessagesOptions
} from './message-merge.js';
