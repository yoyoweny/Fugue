import type { CloudSyncItemKind } from '@fugue/protocol';
import { CloudHttpError } from './types.js';

const CONVERSATION_STATE_KEY_PREFIX = 'card:';
const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_CONVERSATION_ID_LENGTH = 160;

/**
 * Validates that a `conversation_state` delta itemKey strictly uses the
 * whole-card `card:<convId>` format without legacy section suffixes.
 */
export function isValidConversationStateItemKey(itemKey: string): boolean {
  if (!itemKey.startsWith(CONVERSATION_STATE_KEY_PREFIX)) {
    return false;
  }
  const convId = itemKey.slice(CONVERSATION_STATE_KEY_PREFIX.length);
  if (
    convId.length === 0 ||
    convId.length > MAX_CONVERSATION_ID_LENGTH ||
    convId === '.' ||
    convId === '..'
  ) {
    return false;
  }
  return SAFE_CONVERSATION_ID_RE.test(convId);
}

/**
 * Enforces itemKind-specific key invariants before delta persistence.
 */
export function assertValidSyncItemKey(itemKind: CloudSyncItemKind, itemKey: string): void {
  if (itemKind === 'conversation_state' && !isValidConversationStateItemKey(itemKey)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_item',
      `Invalid conversation_state itemKey "${itemKey}": expected whole-card format "card:<convId>" without section suffix`
    );
  }
}
