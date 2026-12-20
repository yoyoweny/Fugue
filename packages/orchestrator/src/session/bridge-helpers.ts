import { classifyBridgeFailureReason, type BridgeDispatchParams } from '@fugue/bridges';
import type { EventEnvelope } from '@fugue/protocol';
import {
  BRIDGE_PLAN_MODE_PREFIX,
  persistBridgeTurnHandleState,
  planBridgeHandoffAndSessionHint,
  resolveBridgeHandoffSummary,
  type ObservedAcpTurnState,
  type PlannedBridgeDispatch
} from './bridge-handoff-planner.js';
import type {
  BridgeFailure,
  ExtendedBridgeDispatchParams,
  SessionBridge
} from './types.js';

export {
  BRIDGE_PLAN_MODE_PREFIX,
  persistBridgeTurnHandleState,
  planBridgeHandoffAndSessionHint,
  resolveBridgeHandoffSummary,
  type ObservedAcpTurnState,
  type PlannedBridgeDispatch
};

export {
  BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD,
  buildBridgeToolResultBlock
} from './bridge-tool-result.js';

export {
  createBridgeTranscriptAccumulator,
  finalizeBridgeSessionTranscript,
  hasSubstantiveBridgeAssistantOutput,
  recordBridgeTranscriptEvent,
  type BridgeTerminalStatus,
  type BridgeTranscriptAccumulator,
  type BridgeTranscriptRound,
  type RecordedBridgeFileDiff,
  type RecordedBridgeToolCall,
  type RecordedBridgeToolResult
} from './bridge-transcript.js';

export function classifyBridgeFailure(detail: string): BridgeFailure {
  for (const reason of ['quota_exhausted', 'rate_limited', 'unavailable'] as const) {
    const prefix = `[BRIDGE_FALLBACK:${reason}]`;
    if (detail.startsWith(prefix)) {
      const cleanDetail = detail.slice(prefix.length).trim() || detail;
      return { reason, detail: cleanDetail };
    }
  }
  return { reason: classifyBridgeFailureReason(detail), detail };
}

export async function* streamBridgePrompt(
  bridge: SessionBridge,
  params: BridgeDispatchParams
): AsyncIterable<EventEnvelope | { error: unknown }> {
  try {
    yield* bridge.dispatchPrompt(params);
  } catch (error) {
    yield { error };
  }
}

export async function buildBridgeDispatchRequest(
  params: Parameters<typeof planBridgeHandoffAndSessionHint>[0]
): Promise<ExtendedBridgeDispatchParams> {
  return (await planBridgeHandoffAndSessionHint(params)).dispatchParams;
}
