import type {
  AcpPlanEntry,
  AcpSessionConfigOption,
  AgentPlanSnapshot,
  EventEnvelope,
  PlanStepStatus
} from '@fugue/protocol';
import { type BridgeEventSequencer, isRecord } from '../bridge-utils.js';
import {
  appendAcpToolUpdatePayload,
  createAcpToolOutputAccumulator,
  extractAcpTextFromBlock,
  finalizeAcpToolOutput,
  type AcpToolOutputAccumulator
} from './diff-tracker.js';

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

export interface ActiveAcpToolState {
  startMs: number;
  toolName: string;
  output?: AcpToolOutputAccumulator;
}

export interface AcpSessionStreamMetrics {
  firstTokenMs: number | undefined;
  sawContentDelta: boolean;
  sawToolCall: boolean;
  activeToolStartTimes: Map<string, ActiveAcpToolState>;
}

export interface AcpSessionMetaUpdatePatch {
  currentModeId?: string;
  configOptions?: AcpSessionConfigOption[];
}

export function extractAcpSessionMetaPatch(
  update: Record<string, unknown>
): AcpSessionMetaUpdatePatch | undefined {
  const updateKind = update['sessionUpdate'];
  if (updateKind === 'current_mode_update' && typeof update['currentModeId'] === 'string') {
    const modeId = update['currentModeId'].trim();
    return modeId.length > 0 ? { currentModeId: modeId } : undefined;
  }
  if (updateKind === 'config_option_update' && Array.isArray(update['configOptions'])) {
    const configOptions = update['configOptions'].filter(
      (opt): opt is AcpSessionConfigOption =>
        isRecord(opt) &&
        typeof opt['id'] === 'string' &&
        typeof opt['name'] === 'string' &&
        typeof opt['currentValue'] === 'string' &&
        Array.isArray(opt['options'])
    );
    if (configOptions.length > 0) {
      return {
        configOptions: configOptions.map((opt) => ({
          ...opt,
          options: opt.options.map((choice) => ({ ...choice }))
        }))
      };
    }
  }
  return undefined;
}

export function handleAcpSessionUpdate(
  update: Record<string, unknown>,
  agentId: string,
  metrics: AcpSessionStreamMetrics,
  sequencer: BridgeEventSequencer,
  queue: AsyncEventQueue<EventEnvelope>,
  onSessionMetaUpdate?: (patch: AcpSessionMetaUpdatePatch) => void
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
    metrics.sawToolCall = true;
    const callId =
      typeof update['toolCallId'] === 'string' && update['toolCallId'].length > 0
        ? update['toolCallId']
        : `acp_tool_${Date.now()}`;
    let active = metrics.activeToolStartTimes.get(callId);
    const toolName =
      (typeof update['title'] === 'string' && update['title'].trim().length > 0
        ? update['title'].trim()
        : active?.toolName) ??
      (typeof update['kind'] === 'string' ? update['kind'] : 'acp_tool');

    if (!active) {
      active = {
        startMs: Date.now(),
        toolName,
        output: createAcpToolOutputAccumulator()
      };
      metrics.activeToolStartTimes.set(callId, active);
      queue.push(
        sequencer.next({
          type: 'tool.started',
          callId,
          toolName,
          args: isRecord(update['rawInput']) ? update['rawInput'] : {}
        })
      );
    } else if (typeof update['title'] === 'string' && update['title'].trim().length > 0) {
      active.toolName = update['title'].trim();
    }

    if (!active.output) {
      active.output = createAcpToolOutputAccumulator();
    }
    appendAcpToolUpdatePayload(active.output, update);

    if (update['status'] === 'completed' || update['status'] === 'failed') {
      metrics.activeToolStartTimes.delete(callId);
      const extracted = finalizeAcpToolOutput(active.output);
      queue.push(
        sequencer.next({
          type: 'tool.finished',
          callId,
          toolName: active.toolName,
          ok: update['status'] === 'completed',
          outputPreview: extracted.preview,
          durationMs: Math.max(0, Date.now() - active.startMs),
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
    return;
  }

  const metaPatch = extractAcpSessionMetaPatch(update);
  if (metaPatch) {
    onSessionMetaUpdate?.(metaPatch);
  }
}
