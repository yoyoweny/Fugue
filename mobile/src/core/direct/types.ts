import type {
  ChatFileAttachment,
  ChatImageAttachment,
  ReasoningEffortLevel,
  TokenUsage
} from '@fugue/protocol';
import type { MobileDirectCredential, MobileDirectModelSpec } from '../mobile-types';

export interface DirectTurnMessage {
  role: 'system' | 'user' | 'assistant';
  text: string;
  thinking?: string;
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
  /** Wire-only fallback peer context injected on this specific user turn without mutating stored messages or system prompt. */
  peerContextDirective?: string;
}

export type DirectStreamDeltaEvent =
  | { type: 'delta'; channel: 'text' | 'thinking'; delta: string }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; stopReason: string };

export interface DirectStreamRequest {
  model: MobileDirectModelSpec;
  credential: MobileDirectCredential;
  messages: readonly DirectTurnMessage[];
  systemInstruction?: string;
  reasoningEffort?: ReasoningEffortLevel;
  signal?: AbortSignal;
}
