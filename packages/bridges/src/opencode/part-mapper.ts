import type { EventEnvelope, TokenUsage } from '@fugue/protocol';
import {
  addUsage,
  type BridgeEventSequencer,
  createEmptyUsage,
  isRecord,
  parseUsageObject,
  truncatePreview
} from '../bridge-utils.js';
import { normalizeOpenCodeArgsObject, readOpenCodeStringField } from './types.js';

export interface OpenCodeStreamState {
  toolStartTimes: Map<string, number>;
  startedToolCalls: Set<string>;
  finishedToolCalls: Set<string>;
  currentTurn: number;
  turnStartMs: number;
  firstTokenMs: number | undefined;
  emittedTurnResponse: boolean;
  sawContentDelta: boolean;
  streamError: string | undefined;
}

export function createOpenCodeStreamState(runStartMs: number): OpenCodeStreamState {
  return {
    toolStartTimes: new Map<string, number>(),
    startedToolCalls: new Set<string>(),
    finishedToolCalls: new Set<string>(),
    currentTurn: 1,
    turnStartMs: runStartMs,
    firstTokenMs: undefined,
    emittedTurnResponse: false,
    sawContentDelta: false,
    streamError: undefined
  };
}

export function mapOpenCodeMessagePartUpdated(
  props: Record<string, unknown>,
  part: Record<string, unknown>,
  state: OpenCodeStreamState,
  sequencer: BridgeEventSequencer,
  totalUsage: TokenUsage
): EventEnvelope[] {
  const envelopes: EventEnvelope[] = [];
  const partType = readOpenCodeStringField(part, ['type']);

  if (partType === 'text' || partType === 'reasoning') {
    const delta =
      readOpenCodeStringField(props, ['delta']) ??
      readOpenCodeStringField(part, ['text', 'content']) ??
      '';
    if (delta.length > 0) {
      if (state.firstTokenMs === undefined) {
        state.firstTokenMs = Date.now();
      }
      state.sawContentDelta = true;
      envelopes.push(
        sequencer.next({
          type: 'message.delta',
          turn: state.currentTurn,
          channel: partType === 'reasoning' ? 'thinking' : 'text',
          delta
        })
      );
    }
    return envelopes;
  }

  if (partType === 'tool') {
    const callId =
      readOpenCodeStringField(part, ['callID', 'callId', 'id']) ??
      `opencode_tool_${state.startedToolCalls.size + 1}`;
    const toolName = readOpenCodeStringField(part, ['tool', 'name', 'toolName']) ?? 'unknown_tool';
    const toolState = isRecord(part.state) ? part.state : {};
    const status = readOpenCodeStringField(toolState, ['status']) ?? '';

    if (!state.startedToolCalls.has(callId)) {
      state.startedToolCalls.add(callId);
      state.toolStartTimes.set(callId, Date.now());
      envelopes.push(
        sequencer.next({
          type: 'tool.started',
          callId,
          toolName,
          args: normalizeOpenCodeArgsObject(toolState.input ?? part.input ?? part.args)
        })
      );
    }

    if ((status === 'completed' || status === 'error') && !state.finishedToolCalls.has(callId)) {
      state.finishedToolCalls.add(callId);
      const timeObj = isRecord(toolState.time) ? toolState.time : undefined;
      const startTs =
        timeObj && typeof timeObj.start === 'number'
          ? timeObj.start
          : (state.toolStartTimes.get(callId) ?? Date.now());
      const endTs = timeObj && typeof timeObj.end === 'number' ? timeObj.end : Date.now();
      const output =
        readOpenCodeStringField(toolState, ['output', 'error', 'content']) ??
        (status === 'error' ? 'Tool failed' : '');
      const filePath = readOpenCodeStringField(toolState, ['filePath', 'path']);
      const diffPreview = readOpenCodeStringField(toolState, ['diffPreview', 'diff']);

      envelopes.push(
        sequencer.next({
          type: 'tool.finished',
          callId,
          toolName,
          ok: status === 'completed',
          outputPreview: truncatePreview(output),
          durationMs: Math.max(0, endTs - startTs),
          ...(filePath !== undefined ? { filePath } : {}),
          ...(diffPreview !== undefined ? { diffPreview } : {})
        })
      );
    }
    return envelopes;
  }

  if (partType === 'step-finish' || partType === 'step_finish') {
    const usage = parseUsageObject(part.tokens ?? part.usage) ?? createEmptyUsage();
    addUsage(totalUsage, usage);
    const now = Date.now();
    const totalLatencyMs = Math.max(0, now - state.turnStartMs);
    const ttftMs =
      state.firstTokenMs !== undefined
        ? Math.max(0, state.firstTokenMs - state.turnStartMs)
        : totalLatencyMs;
    envelopes.push(
      sequencer.next({
        type: 'turn.llm_response',
        turn: state.currentTurn,
        usage,
        stopReason: readOpenCodeStringField(part, ['reason', 'stopReason']) ?? 'end_turn',
        ttftMs,
        totalLatencyMs
      })
    );
    state.emittedTurnResponse = true;
    state.currentTurn += 1;
    state.turnStartMs = now;
    state.firstTokenMs = undefined;
  }

  return envelopes;
}

export function mapOpenCodeJsonResponse(
  parsed: Record<string, unknown>,
  state: OpenCodeStreamState,
  sequencer: BridgeEventSequencer,
  totalUsage: TokenUsage,
  runStartMs: number
): EventEnvelope[] {
  const envelopes: EventEnvelope[] = [];
  const thinking = readOpenCodeStringField(parsed, ['thinking', 'reasoning']);
  if (thinking && thinking.length > 0) {
    state.firstTokenMs = Date.now();
    state.sawContentDelta = true;
    envelopes.push(
      sequencer.next({
        type: 'message.delta',
        turn: 1,
        channel: 'thinking',
        delta: thinking
      })
    );
  }

  const text = readOpenCodeStringField(parsed, ['text', 'content', 'output', 'response']);
  if (text && text.length > 0) {
    if (state.firstTokenMs === undefined) {
      state.firstTokenMs = Date.now();
    }
    state.sawContentDelta = true;
    envelopes.push(
      sequencer.next({
        type: 'message.delta',
        turn: 1,
        channel: 'text',
        delta: text
      })
    );
  }

  const usage = parseUsageObject(parsed.usage ?? parsed.tokens);
  if (usage) {
    addUsage(totalUsage, usage);
  }

  const errMsg = isRecord(parsed.error)
    ? readOpenCodeStringField(parsed.error, ['message'])
    : readOpenCodeStringField(parsed, ['error']);
  if (errMsg) {
    state.streamError = errMsg;
  } else if (usage || state.sawContentDelta) {
    const totalLatencyMs = Math.max(0, Date.now() - runStartMs);
    envelopes.push(
      sequencer.next({
        type: 'turn.llm_response',
        turn: 1,
        usage: usage ?? createEmptyUsage(),
        stopReason: readOpenCodeStringField(parsed, ['stopReason', 'stop_reason']) ?? 'end_turn',
        ttftMs:
          state.firstTokenMs !== undefined
            ? Math.max(0, state.firstTokenMs - runStartMs)
            : totalLatencyMs,
        totalLatencyMs
      })
    );
    state.emittedTurnResponse = true;
  }

  return envelopes;
}
