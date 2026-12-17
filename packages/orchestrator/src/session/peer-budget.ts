import { performance } from 'node:perf_hooks';
import type { CanonicalMessage, ContentBlock } from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';

export type ActiveWorkBudgetOutcome<T> =
  | { kind: 'done'; value: T; remainingMs: number }
  | { kind: 'timeout' | 'aborted'; remainingMs: number };

/**
 * Active-work countdown race: ticks down ONLY while `targetAgentId` is actively working
 * (pausing automatically whenever `targetAgentId` is in `AWAITING_APPROVAL` or has any
 * pending approval / `ask_user_choice` interaction), and NEVER aborts the target agent.
 */
export async function raceWithActiveWorkBudget<T>(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  interactions: InteractionRegistry;
  targetAgentId: string;
  signal?: AbortSignal;
  initialBudgetMs: number;
  work: () => Promise<T>;
}): Promise<ActiveWorkBudgetOutcome<T>> {
  const { orchestrator, interactions, targetAgentId, signal, initialBudgetMs, work } = params;

  if (signal?.aborted) {
    return { kind: 'aborted', remainingMs: Math.max(0, initialBudgetMs) };
  }
  if (initialBudgetMs <= 0) {
    return { kind: 'timeout', remainingMs: 0 };
  }

  const isTargetAwaitingHuman = (): boolean => {
    if (interactions.hasPendingHumanInteraction([targetAgentId])) {
      return true;
    }
    const current = orchestrator.store.getAgent(targetAgentId);
    return current?.lifecycleState === 'AWAITING_APPROVAL';
  };

  let remainingMs = initialBudgetMs;
  let lastSampleMs = performance.now();
  let pausedOnHuman = isTargetAwaitingHuman();
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let unsubTargetEvents: (() => void) | undefined;

  const clearWatchers = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (unsubTargetEvents) {
      unsubTargetEvents();
      unsubTargetEvents = undefined;
    }
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
      onAbort = undefined;
    }
  };

  const sampleElapsed = (): void => {
    const now = performance.now();
    const elapsed = Math.max(0, now - lastSampleMs);
    lastSampleMs = now;
    if (!pausedOnHuman) {
      remainingMs -= elapsed;
    }
    pausedOnHuman = isTargetAwaitingHuman();
  };

  const deadline = new Promise<{ kind: 'timeout' | 'aborted'; remainingMs: number }>(
    (resolve) => {
      const pollCapMs = initialBudgetMs < 1_000 ? 15 : 200;

      const syncAndArm = (): void => {
        if (settled) {
          return;
        }
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        sampleElapsed();
        if (!pausedOnHuman && remainingMs <= 0) {
          settled = true;
          clearWatchers();
          resolve({ kind: 'timeout', remainingMs: 0 });
          return;
        }
        const nextDelayMs = pausedOnHuman
          ? pollCapMs
          : Math.max(1, Math.min(Math.ceil(remainingMs), pollCapMs));
        timer = setTimeout(syncAndArm, nextDelayMs);
        timer.unref?.();
      };

      unsubTargetEvents = orchestrator.onEvent((env) => {
        if (env.agentId === targetAgentId) {
          syncAndArm();
        }
      });

      if (signal) {
        onAbort = () => {
          if (settled) {
            return;
          }
          sampleElapsed();
          settled = true;
          clearWatchers();
          resolve({ kind: 'aborted', remainingMs: Math.max(0, remainingMs) });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      syncAndArm();
    }
  );

  try {
    return await Promise.race([
      work().then((value) => {
        sampleElapsed();
        settled = true;
        return { kind: 'done' as const, value, remainingMs: Math.max(0, remainingMs) };
      }),
      deadline
    ]);
  } finally {
    settled = true;
    clearWatchers();
  }
}

/**
 * Extracts ONLY assistant replies belonging to the correlated `peerMsgId` turn
 * (stopping before any subsequent user turn).
 */
export function extractCorrelatedPeerReply(params: {
  runMessages: readonly CanonicalMessage[];
  peerMsgId: string;
  formattedPrompt: string;
  lastFinishError?: string;
}): string {
  const { runMessages, peerMsgId, formattedPrompt, lastFinishError } = params;
  let startIdx = runMessages.findIndex((m) => m.id === peerMsgId);
  if (startIdx < 0) {
    for (let i = runMessages.length - 1; i >= 0; i -= 1) {
      const msg = runMessages[i];
      if (
        msg?.role === 'user' &&
        msg.blocks.some((b) => b.type === 'text' && b.text === formattedPrompt)
      ) {
        startIdx = i;
        break;
      }
    }
  }

  const replyParts: string[] = [];
  if (startIdx >= 0) {
    for (let i = startIdx + 1; i < runMessages.length; i += 1) {
      const msg = runMessages[i];
      if (!msg) continue;
      if (msg.role === 'user') break;
      if (msg.role !== 'assistant') continue;
      const text = msg.blocks
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text.trim())
        .filter((t) => t.length > 0)
        .join('\n');
      if (text.length > 0) {
        replyParts.push(text);
      }
    }
  }

  const rawReply = replyParts.join('\n\n').trim();
  if (rawReply.length > 8_000) {
    return `${rawReply.slice(0, 7_999)}…`;
  }
  if (rawReply.length > 0) {
    return rawReply;
  }
  return lastFinishError ? `(Target agent error: ${lastFinishError})` : '';
}
