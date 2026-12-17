import type { EventEnvelope, TokenUsage } from '@fugue/protocol';
import {
  addUsage,
  type BridgeEventSequencer,
  createEmptyUsage,
  isRecord,
  parseUsageObject,
  truncatePreview
} from '../bridge-utils.js';
import {
  mapOpenCodeMessagePartUpdated,
  type OpenCodeStreamState
} from './part-mapper.js';
import { normalizeOpenCodeArgsObject, readOpenCodeStringField } from './types.js';

export {
  createOpenCodeStreamState,
  mapOpenCodeJsonResponse,
  type OpenCodeStreamState
} from './part-mapper.js';

export function mapOpenCodeEventObject(
  rawObj: Record<string, unknown>,
  state: OpenCodeStreamState,
  sequencer: BridgeEventSequencer,
  totalUsage: TokenUsage,
  sseEventName?: string
): { envelopes: EventEnvelope[]; stopStream: boolean } {
  const envelopes: EventEnvelope[] = [];
  const eventType = readOpenCodeStringField(rawObj, ['type', 'event']) ?? sseEventName ?? '';
  const props = isRecord(rawObj.properties) ? rawObj.properties : rawObj;

  // 1. OpenCode Server `message.part.updated` envelope shape
  if (eventType === 'message.part.updated' && isRecord(props.part)) {
    return {
      envelopes: mapOpenCodeMessagePartUpdated(props, props.part, state, sequencer, totalUsage),
      stopStream: false
    };
  }

  // 2. Canonical / ACP text & thinking delta events
  if (
    eventType === 'message.delta' ||
    eventType === 'text_delta' ||
    eventType === 'text' ||
    eventType === 'agent_message_chunk' ||
    eventType === 'thinking_delta' ||
    eventType === 'reasoning_delta' ||
    eventType === 'agent_thought_chunk'
  ) {
    const explicitChannel = readOpenCodeStringField(props, ['channel']);
    const channel: 'text' | 'thinking' =
      explicitChannel === 'thinking' ||
      eventType === 'thinking_delta' ||
      eventType === 'reasoning_delta' ||
      eventType === 'agent_thought_chunk'
        ? 'thinking'
        : 'text';
    const delta = readOpenCodeStringField(props, ['delta', 'text', 'thinking', 'content']) ?? '';
    if (delta.length > 0) {
      if (state.firstTokenMs === undefined) {
        state.firstTokenMs = Date.now();
      }
      state.sawContentDelta = true;
      const turnNum =
        typeof props.turn === 'number' && Number.isFinite(props.turn)
          ? props.turn
          : state.currentTurn;
      envelopes.push(
        sequencer.next({
          type: 'message.delta',
          turn: turnNum,
          channel,
          delta
        })
      );
    }
    return { envelopes, stopStream: false };
  }

  // 3. Tool started events
  if (
    eventType === 'tool.started' ||
    eventType === 'tool_call' ||
    eventType === 'tool.call' ||
    eventType === 'tool_use'
  ) {
    const callId =
      readOpenCodeStringField(props, ['callId', 'callID', 'id']) ??
      `opencode_tool_${state.startedToolCalls.size + 1}`;
    const toolName = readOpenCodeStringField(props, ['toolName', 'tool', 'name']) ?? 'unknown_tool';
    if (!state.startedToolCalls.has(callId)) {
      state.startedToolCalls.add(callId);
      state.toolStartTimes.set(callId, Date.now());
      envelopes.push(
        sequencer.next({
          type: 'tool.started',
          callId,
          toolName,
          args: normalizeOpenCodeArgsObject(props.args ?? props.input ?? props.arguments)
        })
      );
    }
    return { envelopes, stopStream: false };
  }

  // 4. Tool finished events
  if (
    eventType === 'tool.finished' ||
    eventType === 'tool_result' ||
    eventType === 'tool.result'
  ) {
    const callId =
      readOpenCodeStringField(props, ['callId', 'callID', 'id']) ??
      `opencode_tool_${state.finishedToolCalls.size + 1}`;
    const toolName = readOpenCodeStringField(props, ['toolName', 'tool', 'name']) ?? 'unknown_tool';
    if (!state.finishedToolCalls.has(callId)) {
      state.finishedToolCalls.add(callId);
      const startedAt = state.toolStartTimes.get(callId) ?? Date.now();
      const durationMs =
        typeof props.durationMs === 'number' && Number.isFinite(props.durationMs)
          ? Math.max(0, props.durationMs)
          : Math.max(0, Date.now() - startedAt);
      const ok =
        typeof props.ok === 'boolean'
          ? props.ok
          : typeof props.isError === 'boolean'
            ? !props.isError
            : props.error === undefined;
      const rawOutput =
        readOpenCodeStringField(props, ['outputPreview', 'output', 'content', 'result', 'error']) ??
        '';
      const filePath = readOpenCodeStringField(props, ['filePath', 'path']);
      const diffPreview = readOpenCodeStringField(props, ['diffPreview', 'diff']);

      envelopes.push(
        sequencer.next({
          type: 'tool.finished',
          callId,
          toolName,
          ok,
          outputPreview: truncatePreview(rawOutput),
          durationMs,
          ...(filePath !== undefined ? { filePath } : {}),
          ...(diffPreview !== undefined ? { diffPreview } : {})
        })
      );
    }
    return { envelopes, stopStream: false };
  }

  // 5. Turn LLM response / usage events
  if (
    eventType === 'turn.llm_response' ||
    eventType === 'step.finish' ||
    eventType === 'step_finish' ||
    eventType === 'usage'
  ) {
    const usage = parseUsageObject(props.usage ?? props.tokens ?? props) ?? createEmptyUsage();
    addUsage(totalUsage, usage);
    const now = Date.now();
    const totalLatencyMs =
      typeof props.totalLatencyMs === 'number' && Number.isFinite(props.totalLatencyMs)
        ? Math.max(0, props.totalLatencyMs)
        : Math.max(0, now - state.turnStartMs);
    const ttftMs =
      typeof props.ttftMs === 'number' && Number.isFinite(props.ttftMs)
        ? Math.max(0, props.ttftMs)
        : state.firstTokenMs !== undefined
          ? Math.max(0, state.firstTokenMs - state.turnStartMs)
          : totalLatencyMs;
    const turnNum =
      typeof props.turn === 'number' && Number.isFinite(props.turn)
        ? props.turn
        : state.currentTurn;
    const stopReason =
      readOpenCodeStringField(props, ['stopReason', 'stop_reason', 'finish_reason', 'reason']) ??
      'end_turn';

    envelopes.push(
      sequencer.next({
        type: 'turn.llm_response',
        turn: turnNum,
        usage,
        stopReason,
        ttftMs,
        totalLatencyMs
      })
    );
    state.emittedTurnResponse = true;
    state.currentTurn = turnNum + 1;
    state.turnStartMs = now;
    state.firstTokenMs = undefined;
    return { envelopes, stopStream: false };
  }

  // 6. Error events
  if (eventType === 'error' || eventType === 'session.error' || eventType === 'run.error') {
    const errField = props.error;
    if (isRecord(errField) && typeof errField.message === 'string') {
      state.streamError = errField.message;
    } else if (typeof errField === 'string' && errField.length > 0) {
      state.streamError = errField;
    } else {
      state.streamError =
        readOpenCodeStringField(props, ['message']) ?? 'OpenCode server reported an error';
    }
    return { envelopes, stopStream: true };
  }

  // 7. Explicit completion events
  if (
    eventType === 'run.finished' ||
    eventType === 'session.idle' ||
    eventType === 'done' ||
    eventType === 'completed'
  ) {
    const maybeUsage = parseUsageObject(props.usage ?? props.totalUsage ?? props.tokens);
    if (maybeUsage && !state.emittedTurnResponse) {
      addUsage(totalUsage, maybeUsage);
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
          usage: maybeUsage,
          stopReason: readOpenCodeStringField(props, ['stopReason', 'reason']) ?? 'end_turn',
          ttftMs,
          totalLatencyMs
        })
      );
      state.emittedTurnResponse = true;
    }
    const statusStr = readOpenCodeStringField(props, ['status']);
    if (statusStr === 'failed') {
      state.streamError =
        readOpenCodeStringField(props, ['error', 'message']) ?? 'OpenCode run failed';
    }
    return { envelopes, stopStream: true };
  }

  return { envelopes, stopStream: false };
}
