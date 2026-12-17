import type { EventEnvelope, TokenUsage } from '@fugue/protocol';
import {
  addUsage,
  type BridgeEventSequencer,
  createEmptyUsage,
  isRecord,
  parseUsageObject,
  truncatePreview
} from '../bridge-utils.js';

export interface CodexStreamParserState {
  toolStartTimes: Map<string, number>;
  startedTools: Set<string>;
  finishedTools: Set<string>;
  currentTurn: number;
  sawTurnStarted: boolean;
  turnStartMs: number;
  firstTokenMs: number | undefined;
  emittedTurnResponse: boolean;
  sawContentDelta: boolean;
  streamError: string | undefined;
}

export function createCodexStreamParserState(runStartMs: number): CodexStreamParserState {
  return {
    toolStartTimes: new Map<string, number>(),
    startedTools: new Set<string>(),
    finishedTools: new Set<string>(),
    currentTurn: 1,
    sawTurnStarted: false,
    turnStartMs: runStartMs,
    firstTokenMs: undefined,
    emittedTurnResponse: false,
    sawContentDelta: false,
    streamError: undefined
  };
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function normalizeArgsObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function describeToolItem(item: Record<string, unknown>): {
  toolName: string;
  args: Record<string, unknown>;
} {
  const itemType = readStringField(item, ['type']) ?? 'tool';
  if (itemType === 'command_execution') {
    const command = readStringField(item, ['command']);
    return {
      toolName: 'command_execution',
      args: command !== undefined ? { command } : {}
    };
  }
  if (itemType === 'file_change') {
    return {
      toolName: 'file_change',
      args: Array.isArray(item.changes) ? { changes: item.changes } : {}
    };
  }
  if (itemType === 'web_search') {
    const query = readStringField(item, ['query']);
    return {
      toolName: 'web_search',
      args: query !== undefined ? { query } : {}
    };
  }
  const toolName = readStringField(item, ['tool', 'name', 'toolName']) ?? itemType;
  return {
    toolName,
    args: normalizeArgsObject(item.arguments ?? item.args ?? item.input)
  };
}

function extractFileChangeMetadata(item: Record<string, unknown>): {
  filePath?: string;
  diffPreview?: string;
  summary: string;
} {
  const diffPreview = readStringField(item, ['diff', 'diffPreview']);
  if (Array.isArray(item.changes)) {
    const paths: string[] = [];
    for (const entry of item.changes) {
      if (isRecord(entry) && typeof entry.path === 'string') {
        const kind = typeof entry.kind === 'string' ? `${entry.kind}: ` : '';
        paths.push(`${kind}${entry.path}`);
      }
    }
    const firstEntry = item.changes[0];
    const firstPath =
      isRecord(firstEntry) && typeof firstEntry.path === 'string' ? firstEntry.path : undefined;
    return {
      ...(firstPath !== undefined ? { filePath: firstPath } : {}),
      ...(diffPreview !== undefined ? { diffPreview } : {}),
      summary: paths.length > 0 ? paths.join(', ') : 'File changes applied'
    };
  }
  const directPath = readStringField(item, ['filePath', 'path']);
  return {
    ...(directPath !== undefined ? { filePath: directPath } : {}),
    ...(diffPreview !== undefined ? { diffPreview } : {}),
    summary: directPath ? `Updated ${directPath}` : 'File changes applied'
  };
}

function isCodexToolItemType(itemType: string): boolean {
  return (
    itemType === 'command_execution' ||
    itemType === 'mcp_tool_call' ||
    itemType === 'tool_call' ||
    itemType === 'file_change' ||
    itemType === 'web_search'
  );
}

function mapCompletedToolItem(
  item: Record<string, unknown>,
  itemType: string,
  state: CodexStreamParserState,
  sequencer: BridgeEventSequencer
): EventEnvelope[] {
  const envelopes: EventEnvelope[] = [];
  const callId =
    readStringField(item, ['id', 'callId', 'call_id']) ??
    `codex_tool_${state.startedTools.size + 1}`;
  const { toolName, args } = describeToolItem(item);

  if (!state.startedTools.has(callId)) {
    state.startedTools.add(callId);
    state.toolStartTimes.set(callId, Date.now());
    envelopes.push(
      sequencer.next({
        type: 'tool.started',
        callId,
        toolName,
        args
      })
    );
  }

  if (state.finishedTools.has(callId)) {
    return envelopes;
  }

  state.finishedTools.add(callId);
  const startTs = state.toolStartTimes.get(callId) ?? Date.now();
  const durationMs =
    typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms)
      ? Math.max(0, item.duration_ms)
      : Math.max(0, Date.now() - startTs);

  if (itemType === 'command_execution') {
    const statusStr = readStringField(item, ['status']);
    const cmdExitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
    const ok = statusStr !== 'failed' && (cmdExitCode === undefined || cmdExitCode === 0);
    const rawOutput = readStringField(item, ['aggregated_output', 'output', 'error']) ?? '';
    envelopes.push(
      sequencer.next({
        type: 'tool.finished',
        callId,
        toolName,
        ok,
        outputPreview: truncatePreview(rawOutput),
        durationMs
      })
    );
  } else if (itemType === 'file_change') {
    const statusStr = readStringField(item, ['status']);
    const meta = extractFileChangeMetadata(item);
    envelopes.push(
      sequencer.next({
        type: 'tool.finished',
        callId,
        toolName,
        ok: statusStr !== 'failed',
        outputPreview: truncatePreview(meta.summary),
        durationMs,
        ...(meta.filePath !== undefined ? { filePath: meta.filePath } : {}),
        ...(meta.diffPreview !== undefined ? { diffPreview: meta.diffPreview } : {})
      })
    );
  } else {
    const statusStr = readStringField(item, ['status']);
    const errField = item.error;
    const errText = isRecord(errField)
      ? readStringField(errField, ['message'])
      : typeof errField === 'string'
        ? errField
        : undefined;
    const ok = statusStr !== 'failed' && errText === undefined;
    const resultText =
      errText ??
      readStringField(item, ['output', 'result', 'content', 'query']) ??
      (item.result !== undefined ? JSON.stringify(item.result) : '');
    envelopes.push(
      sequencer.next({
        type: 'tool.finished',
        callId,
        toolName,
        ok,
        outputPreview: truncatePreview(resultText),
        durationMs
      })
    );
  }

  return envelopes;
}

export function parseCodexJsonlLine(
  line: string,
  state: CodexStreamParserState,
  sequencer: BridgeEventSequencer,
  totalUsage: TokenUsage
): EventEnvelope[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // Malformed or non-JSON log line (e.g. codex-cli WARN noise): skip safely without crashing.
    return [];
  }

  if (!isRecord(parsed)) {
    return [];
  }

  const eventType = readStringField(parsed, ['type']) ?? '';

  if (eventType === 'turn.started') {
    if (state.sawTurnStarted) {
      state.currentTurn += 1;
    }
    state.sawTurnStarted = true;
    state.turnStartMs = Date.now();
    state.firstTokenMs = undefined;
    state.emittedTurnResponse = false;
    return [];
  }

  if (eventType === 'item.started' && isRecord(parsed.item)) {
    const item = parsed.item;
    const itemType = readStringField(item, ['type']) ?? '';
    if (isCodexToolItemType(itemType)) {
      const callId =
        readStringField(item, ['id', 'callId', 'call_id']) ??
        `codex_tool_${state.startedTools.size + 1}`;
      if (!state.startedTools.has(callId)) {
        const { toolName, args } = describeToolItem(item);
        state.startedTools.add(callId);
        state.toolStartTimes.set(callId, Date.now());
        return [
          sequencer.next({
            type: 'tool.started',
            callId,
            toolName,
            args
          })
        ];
      }
    }
    return [];
  }

  if (eventType === 'item.completed' && isRecord(parsed.item)) {
    const item = parsed.item;
    const itemType = readStringField(item, ['type']) ?? '';

    if (itemType === 'agent_message' || itemType === 'reasoning') {
      const text = readStringField(item, ['text', 'content']) ?? '';
      if (text.length > 0) {
        if (state.firstTokenMs === undefined) {
          state.firstTokenMs = Date.now();
        }
        state.sawContentDelta = true;
        return [
          sequencer.next({
            type: 'message.delta',
            turn: state.currentTurn,
            channel: itemType === 'reasoning' ? 'thinking' : 'text',
            delta: text
          })
        ];
      }
      return [];
    }

    if (isCodexToolItemType(itemType)) {
      return mapCompletedToolItem(item, itemType, state, sequencer);
    }
    return [];
  }

  if (
    eventType === 'message.delta' ||
    eventType === 'agent_message_delta' ||
    eventType === 'text_delta' ||
    eventType === 'reasoning_delta' ||
    eventType === 'thinking_delta'
  ) {
    const explicitChannel = readStringField(parsed, ['channel']);
    const channel: 'text' | 'thinking' =
      explicitChannel === 'thinking' ||
      eventType === 'reasoning_delta' ||
      eventType === 'thinking_delta'
        ? 'thinking'
        : 'text';
    const delta = readStringField(parsed, ['delta', 'text', 'content']) ?? '';
    if (delta.length > 0) {
      if (state.firstTokenMs === undefined) {
        state.firstTokenMs = Date.now();
      }
      state.sawContentDelta = true;
      return [
        sequencer.next({
          type: 'message.delta',
          turn: state.currentTurn,
          channel,
          delta
        })
      ];
    }
    return [];
  }

  if (eventType === 'turn.completed' || eventType === 'turn.llm_response') {
    const usage = parseUsageObject(parsed.usage) ?? createEmptyUsage();
    addUsage(totalUsage, usage);
    const now = Date.now();
    const totalLatencyMs = Math.max(0, now - state.turnStartMs);
    const ttftMs =
      state.firstTokenMs !== undefined
        ? Math.max(0, state.firstTokenMs - state.turnStartMs)
        : totalLatencyMs;
    state.emittedTurnResponse = true;
    return [
      sequencer.next({
        type: 'turn.llm_response',
        turn: state.currentTurn,
        usage,
        stopReason: readStringField(parsed, ['stopReason', 'stop_reason']) ?? 'end_turn',
        ttftMs,
        totalLatencyMs
      })
    ];
  }

  if (eventType === 'turn.failed' || eventType === 'error') {
    const errField = parsed.error;
    if (isRecord(errField) && typeof errField.message === 'string') {
      state.streamError = errField.message;
    } else if (typeof errField === 'string' && errField.length > 0) {
      state.streamError = errField;
    } else {
      state.streamError = readStringField(parsed, ['message']) ?? 'Codex CLI reported an error';
    }
    return [];
  }

  return [];
}
