import type {
  AcpPlanEntry,
  AgentPlanSnapshot,
  EventEnvelope,
  PlanStepStatus
} from '@fugue/protocol';
import { type BridgeEventSequencer, isRecord } from '../bridge-utils.js';
import { extractAcpTextFromBlock, extractToolOutputPreview } from './diff-tracker.js';

export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(res: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
      return;
    }
    this.buffer.push(item);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      }
    };
  }
}

export function mapAcpPlanEntries(
  agentId: string,
  entries: readonly AcpPlanEntry[]
): AgentPlanSnapshot {
  const mapStatus = (status: string): PlanStepStatus => {
    if (
      status === 'completed' ||
      status === 'in_progress' ||
      status === 'pending' ||
      status === 'skipped'
    ) {
      return status;
    }
    return 'pending';
  };
  return {
    agentId,
    steps: entries.map((entry, idx) => ({
      id: `acp_step_${idx + 1}`,
      title: entry.content,
      status: mapStatus(entry.status)
    })),
    updatedAt: Date.now()
  };
}

export interface AcpSessionStreamMetrics {
  firstTokenMs: number | undefined;
  sawContentDelta: boolean;
  activeToolStartTimes: Map<string, { startMs: number; toolName: string }>;
}

export function handleAcpSessionUpdate(
  update: Record<string, unknown>,
  agentId: string,
  metrics: AcpSessionStreamMetrics,
  sequencer: BridgeEventSequencer,
  queue: AsyncEventQueue<EventEnvelope>
): void {
  const updateKind = update['sessionUpdate'];
  if (typeof updateKind !== 'string') {
    return;
  }

  if (updateKind === 'agent_message_chunk') {
    const text = extractAcpTextFromBlock(update['content']);
    if (text.length > 0) {
      if (metrics.firstTokenMs === undefined) metrics.firstTokenMs = Date.now();
      metrics.sawContentDelta = true;
      queue.push(
        sequencer.next({
          type: 'message.delta',
          turn: 1,
          channel: 'text',
          delta: text
        })
      );
    }
    return;
  }

  if (updateKind === 'agent_thought_chunk') {
    const thinking = extractAcpTextFromBlock(update['content']);
    if (thinking.length > 0) {
      if (metrics.firstTokenMs === undefined) metrics.firstTokenMs = Date.now();
      metrics.sawContentDelta = true;
      queue.push(
        sequencer.next({
          type: 'message.delta',
          turn: 1,
          channel: 'thinking',
          delta: thinking
        })
      );
    }
    return;
  }

  if (updateKind === 'tool_call' || updateKind === 'tool_call_update') {
    const callId =
      typeof update['toolCallId'] === 'string' && update['toolCallId'].length > 0
        ? update['toolCallId']
        : `acp_tool_${Date.now()}`;
    const existing = metrics.activeToolStartTimes.get(callId);
    const toolName =
      (typeof update['title'] === 'string' && update['title'].trim().length > 0
        ? update['title'].trim()
        : existing?.toolName) ??
      (typeof update['kind'] === 'string' ? update['kind'] : 'acp_tool');

    if (!existing) {
      metrics.activeToolStartTimes.set(callId, { startMs: Date.now(), toolName });
      queue.push(
        sequencer.next({
          type: 'tool.started',
          callId,
          toolName,
          args: isRecord(update['rawInput']) ? update['rawInput'] : {}
        })
      );
    }

    if (update['status'] === 'completed' || update['status'] === 'failed') {
      const meta = metrics.activeToolStartTimes.get(callId);
      metrics.activeToolStartTimes.delete(callId);
      const extracted = extractToolOutputPreview(update);
      queue.push(
        sequencer.next({
          type: 'tool.finished',
          callId,
          toolName: meta?.toolName ?? toolName,
          ok: update['status'] === 'completed',
          outputPreview: extracted.preview,
          durationMs: meta ? Math.max(0, Date.now() - meta.startMs) : 0,
          ...(extracted.filePath !== undefined ? { filePath: extracted.filePath } : {}),
          ...(extracted.diffPreview !== undefined ? { diffPreview: extracted.diffPreview } : {}),
          ...(extracted.fullOutput.length > extracted.preview.length
            ? { fullOutput: extracted.fullOutput }
            : {}),
          ...(extracted.fileDiffs.length > 0 ? { fileDiffs: extracted.fileDiffs } : {})
        })
      );
    }
    return;
  }

  if (updateKind === 'plan' && Array.isArray(update['entries'])) {
    const entries = update['entries'].filter(
      (e): e is AcpPlanEntry => isRecord(e) && typeof e['content'] === 'string'
    );
    if (entries.length > 0) {
      queue.push(
        sequencer.next({
          type: 'plan.updated',
          plan: mapAcpPlanEntries(agentId, entries)
        })
      );
    }
  }
}
