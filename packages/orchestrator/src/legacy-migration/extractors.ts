import type { ChatFileAttachment, ChatImageAttachment, EventEnvelope } from '@fugue/protocol';

export type SqlRow = Record<string, unknown>;

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string for column "${field}", received ${typeof value}`);
  }
  return value;
}

export function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new Error(`Expected number for column "${field}", received ${typeof value}`);
}

export function extractTextFromRequestMessageContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (
        typeof part === 'object' &&
        part !== null &&
        'type' in part &&
        (part as { type?: unknown }).type === 'text' &&
        'text' in part &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

export function extractLastUserPromptFromRequestSnapshot(
  snapshot: { body?: Record<string, unknown> } | undefined
): string | undefined {
  const body = snapshot?.body;
  if (!body || typeof body !== 'object') {
    return undefined;
  }
  const rawMessages = body['messages'];
  if (Array.isArray(rawMessages)) {
    for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
      const entry = rawMessages[i];
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { role?: unknown }).role === 'user'
      ) {
        const text = extractTextFromRequestMessageContent(
          (entry as { content?: unknown }).content
        ).trim();
        if (text.length > 0) {
          return text;
        }
      }
    }
  }
  const rawContents = body['contents'];
  if (Array.isArray(rawContents)) {
    for (let i = rawContents.length - 1; i >= 0; i -= 1) {
      const entry = rawContents[i];
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { role?: unknown }).role === 'user'
      ) {
        const parts = (entry as { parts?: unknown }).parts;
        if (Array.isArray(parts)) {
          const texts = parts
            .map((p) =>
              typeof p === 'object' &&
              p !== null &&
              typeof (p as { text?: unknown }).text === 'string'
                ? (p as { text: string }).text
                : ''
            )
            .filter((t) => t.length > 0);
          if (texts.length > 0) {
            return texts.join('\n').trim();
          }
        }
      }
    }
  }
  return undefined;
}

export interface LegacyRunBucket {
  runId: string;
  modelId?: string;
  userMessage?: {
    id: string;
    text: string;
    createdAt: number;
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
  };
  assistantTurns: Map<number, { thinking: string; text: string; createdAt: number }>;
  assistantTurnOrder: number[];
  fallbackEvents: EventEnvelope[];
  finishEvent?: EventEnvelope;
}

export function groupLegacyRunsFromEvents(agentEvents: readonly EventEnvelope[]): {
  runOrder: string[];
  runsById: Map<string, LegacyRunBucket>;
} {
  const runOrder: string[] = [];
  const runsById = new Map<string, LegacyRunBucket>();

  const getBucket = (runId: string): LegacyRunBucket => {
    let bucket = runsById.get(runId);
    if (!bucket) {
      bucket = {
        runId,
        assistantTurns: new Map(),
        assistantTurnOrder: [],
        fallbackEvents: []
      };
      runsById.set(runId, bucket);
      runOrder.push(runId);
    }
    return bucket;
  };

  for (const env of agentEvents) {
    const bucket = getBucket(env.runId);
    const payload = env.payload;
    if (payload.type === 'run.started') {
      bucket.modelId = payload.modelId;
    } else if (payload.type === 'message.user') {
      bucket.userMessage = {
        id: payload.messageId,
        text: payload.text,
        createdAt: env.timestamp,
        ...(payload.attachments && payload.attachments.length > 0
          ? { attachments: payload.attachments.map((a) => ({ ...a })) }
          : {}),
        ...(payload.fileAttachments && payload.fileAttachments.length > 0
          ? { fileAttachments: payload.fileAttachments.map((f) => ({ ...f })) }
          : {})
      };
    } else if (payload.type === 'turn.llm_request') {
      if (payload.modelId) {
        bucket.modelId = payload.modelId;
      }
      if (!bucket.userMessage) {
        const recoveredPrompt = extractLastUserPromptFromRequestSnapshot(payload.requestSnapshot);
        if (recoveredPrompt) {
          bucket.userMessage = {
            id: `${env.runId}_recovered_user`,
            text: recoveredPrompt,
            createdAt: env.timestamp
          };
        }
      }
    } else if (payload.type === 'message.delta') {
      let turnAcc = bucket.assistantTurns.get(payload.turn);
      if (!turnAcc) {
        turnAcc = { thinking: '', text: '', createdAt: env.timestamp };
        bucket.assistantTurns.set(payload.turn, turnAcc);
        bucket.assistantTurnOrder.push(payload.turn);
      }
      if (payload.channel === 'thinking') {
        turnAcc.thinking += payload.delta;
      } else {
        turnAcc.text += payload.delta;
      }
    } else if (payload.type === 'bridge.fallback') {
      bucket.fallbackEvents.push(env);
    } else if (payload.type === 'run.finished') {
      bucket.finishEvent = env;
    }
  }

  return { runOrder, runsById };
}
