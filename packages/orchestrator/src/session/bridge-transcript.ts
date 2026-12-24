import path from 'node:path';
import type {
  CanonicalMessage,
  ContentBlock,
  EventEnvelope,
  PersistedHandoffSummary,
  ToolCallContentBlock,
  ToolResultContentBlock
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  buildBridgeToolResultBlock,
  type BridgeTerminalStatus,
  type RecordedBridgeFileDiff,
  type RecordedBridgeToolCall,
  type RecordedBridgeToolResult
} from './bridge-tool-result.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import {
  flushPendingRemoteSyncMessagesIntoSession,
  persistMessagesPreservingPendingRemoteSync
} from './message-merge.js';
import type { BridgedAgentEngineType, RunContext } from './types.js';

export type {
  BridgeTerminalStatus,
  RecordedBridgeFileDiff,
  RecordedBridgeToolCall,
  RecordedBridgeToolResult
};

export interface BridgeTranscriptRound {
  thinking: string;
  text: string;
  readonly toolOrder: string[];
  readonly toolCalls: Map<string, RecordedBridgeToolCall>;
  readonly toolResults: Map<string, RecordedBridgeToolResult>;
  completedToolCount: number;
}

/**
 * Multi-round chronological accumulator for ACP/bridge streaming output (thinking, text,
 * tool calls, tool results, and multi-file diffs). Separates interleaved rounds cleanly so
 * canonical `session_messages` preserve exact causal order and strict Direct-API pairing.
 */
export interface BridgeTranscriptAccumulator {
  readonly rounds: BridgeTranscriptRound[];
  readonly callIdToRoundIndex: Map<string, number>;
  totalToolCalls: number;
}

function createEmptyRound(): BridgeTranscriptRound {
  return {
    thinking: '',
    text: '',
    toolOrder: [],
    toolCalls: new Map(),
    toolResults: new Map(),
    completedToolCount: 0
  };
}

export function createBridgeTranscriptAccumulator(): BridgeTranscriptAccumulator {
  return {
    rounds: [createEmptyRound()],
    callIdToRoundIndex: new Map(),
    totalToolCalls: 0
  };
}

export function recordBridgeTranscriptEvent(
  acc: BridgeTranscriptAccumulator,
  payload: EventEnvelope['payload']
): void {
  let current = acc.rounds[acc.rounds.length - 1]!;

  if (payload.type === 'message.delta') {
    if (current.toolOrder.length > 0) {
      current = createEmptyRound();
      acc.rounds.push(current);
    }
    if (payload.channel === 'thinking') {
      current.thinking += payload.delta;
    } else if (payload.channel === 'text') {
      current.text += payload.delta;
    }
    return;
  }

  if (payload.type === 'tool.started') {
    const existingIdx = acc.callIdToRoundIndex.get(payload.callId);
    if (existingIdx !== undefined) {
      acc.rounds[existingIdx]!.toolCalls.set(payload.callId, {
        callId: payload.callId,
        toolName: payload.toolName,
        args: { ...payload.args }
      });
      return;
    }
    if (
      current.toolOrder.length > 0 &&
      current.completedToolCount >= current.toolOrder.length
    ) {
      current = createEmptyRound();
      acc.rounds.push(current);
    }
    const targetIdx = acc.rounds.length - 1;
    current.toolOrder.push(payload.callId);
    current.toolCalls.set(payload.callId, {
      callId: payload.callId,
      toolName: payload.toolName,
      args: { ...payload.args }
    });
    acc.callIdToRoundIndex.set(payload.callId, targetIdx);
    acc.totalToolCalls += 1;
    return;
  }

  if (payload.type === 'tool.finished') {
    let roundIdx = acc.callIdToRoundIndex.get(payload.callId);
    if (roundIdx === undefined) {
      roundIdx = acc.rounds.length - 1;
      current.toolOrder.push(payload.callId);
      current.toolCalls.set(payload.callId, {
        callId: payload.callId,
        toolName: payload.toolName,
        args: {}
      });
      acc.callIdToRoundIndex.set(payload.callId, roundIdx);
      acc.totalToolCalls += 1;
    }
    const targetRound = acc.rounds[roundIdx]!;
    const alreadyHadResult = targetRound.toolResults.has(payload.callId);
    targetRound.toolResults.set(payload.callId, {
      callId: payload.callId,
      toolName: payload.toolName,
      ok: payload.ok,
      outputPreview: payload.outputPreview,
      ...(payload.fullOutput !== undefined ? { fullOutput: payload.fullOutput } : {}),
      ...(payload.archivedArtifactPath !== undefined
        ? { archivedArtifactPath: payload.archivedArtifactPath }
        : {}),
      ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
      ...(payload.diffPreview !== undefined ? { diffPreview: payload.diffPreview } : {}),
      ...(payload.fileDiffs !== undefined && payload.fileDiffs.length > 0
        ? { fileDiffs: payload.fileDiffs.map((d) => ({ ...d })) }
        : {})
    });
    if (!alreadyHadResult) {
      targetRound.completedToolCount += 1;
    }
  }
}

/**
 * Returns true once the bridge has produced substantive assistant output OR executed at
 * least one tool call, preventing `bridge.fallback` from wiping executed side effects.
 */
export function hasSubstantiveBridgeAssistantOutput(acc: BridgeTranscriptAccumulator): boolean {
  if (acc.totalToolCalls > 0) {
    return true;
  }
  return acc.rounds.some((r) => r.text.trim().length > 0 || r.thinking.trim().length > 0);
}

export function finalizeBridgeSessionTranscript(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  context: RunContext;
  engineType: BridgedAgentEngineType;
  baseTurn: number;
  userMessage: CanonicalMessage;
  transcript: BridgeTranscriptAccumulator;
  artifactDir?: string;
  handoffSummary?: PersistedHandoffSummary;
  effectiveModelId?: string;
  terminalStatus: BridgeTerminalStatus;
  nativeCompleted: boolean;
  bridgeTokensDelta: number;
  nowFn: () => number;
}): { previousEngineType?: RunContext['session']['lastEngineType']; persisted: boolean } {
  const {
    orchestrator,
    context,
    engineType,
    baseTurn,
    userMessage,
    transcript,
    handoffSummary,
    effectiveModelId,
    terminalStatus,
    nativeCompleted,
    bridgeTokensDelta,
    nowFn
  } = params;
  const { project, agent, session, runId, effectiveWorkspaceRoot } = context;
  const priorLen = context.priorCanonicalMessages.length;
  const artifactDir = params.artifactDir ?? path.join(effectiveWorkspaceRoot, '.trace', 'artifacts');
  const previousEngineType = session.lastEngineType;
  const resolvedModelId = effectiveModelId?.trim() || agent.modelId || undefined;
  let attachedHandoffSummary = false;

  const nonEmptyRounds = transcript.rounds.filter(
    (r) => r.toolOrder.length > 0 || r.thinking.length > 0 || r.text.length > 0
  );
  const generatedMessages: CanonicalMessage[] = [];
  let timestampCursor = nowFn();

  const totalToolRounds = nonEmptyRounds.filter((r) => r.toolOrder.length > 0).length;
  for (let i = 0; i < nonEmptyRounds.length; i += 1) {
    const round = nonEmptyRounds[i]!;
    const isLastRound = i === nonEmptyRounds.length - 1;
    const assistantBlocks: ContentBlock[] = [];
    if (round.thinking.length > 0) {
      assistantBlocks.push({ type: 'thinking', thinking: round.thinking });
    }
    if (round.text.length > 0) {
      assistantBlocks.push({ type: 'text', text: round.text });
    }

    if (round.toolOrder.length > 0) {
      const toolResultBlocks: ToolResultContentBlock[] = [];
      for (const callId of round.toolOrder) {
        const call = round.toolCalls.get(callId);
        if (!call) continue;
        const toolCallBlock: ToolCallContentBlock = {
          type: 'tool_call',
          callId: call.callId,
          toolName: call.toolName,
          args: { ...call.args }
        };
        assistantBlocks.push(toolCallBlock);
        toolResultBlocks.push(
          buildBridgeToolResultBlock({
            call,
            result: round.toolResults.get(callId),
            engineType,
            terminalStatus,
            workspaceRoot: effectiveWorkspaceRoot,
            artifactDir
          })
        );
      }

      const includeHandoff = !attachedHandoffSummary && handoffSummary !== undefined;
      if (includeHandoff) attachedHandoffSummary = true;
      generatedMessages.push({
        id:
          isLastRound && nonEmptyRounds.length === 1
            ? `${runId}_msg_assistant_${baseTurn}`
            : `${runId}_msg_assistant_${baseTurn}_r${i}`,
        role: 'assistant',
        turnIndex: baseTurn,
        blocks: assistantBlocks,
        createdAt: timestampCursor++,
        originEngineType: engineType,
        ...(resolvedModelId ? { originModelId: resolvedModelId } : {}),
        ...(includeHandoff ? { handoffSummary } : {})
      });
      generatedMessages.push({
        id:
          totalToolRounds === 1
            ? `${runId}_msg_tool_${baseTurn}`
            : `${runId}_msg_tool_${baseTurn}_r${i}`,
        role: 'tool',
        turnIndex: baseTurn,
        blocks: toolResultBlocks,
        createdAt: timestampCursor++,
        originEngineType: engineType
      });
    } else if (assistantBlocks.length > 0) {
      const includeHandoff = !attachedHandoffSummary && handoffSummary !== undefined;
      if (includeHandoff) attachedHandoffSummary = true;
      generatedMessages.push({
        id: isLastRound ? `${runId}_msg_assistant_${baseTurn}` : `${runId}_msg_assistant_${baseTurn}_r${i}`,
        role: 'assistant',
        turnIndex: baseTurn,
        blocks: assistantBlocks,
        createdAt: timestampCursor++,
        originEngineType: engineType,
        ...(resolvedModelId ? { originModelId: resolvedModelId } : {}),
        ...(includeHandoff ? { handoffSummary } : {})
      });
    }
  }

  let persisted = false;
  if (generatedMessages.length > 0) {
    for (const msg of generatedMessages) {
      session.messages.push(msg);
    }
    const dirtySlice = cloneCanonicalMessages(session.messages.slice(priorLen));
    try {
      if (
        !persistMessagesPreservingPendingRemoteSync({
          orchestrator,
          projectId: project.projectId,
          agentId: agent.agentId,
          session,
          runId,
          ...(resolvedModelId ? { modelId: resolvedModelId } : {})
        })
      ) {
        orchestrator.store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: priorLen,
          messages: dirtySlice,
          runId,
          ...(resolvedModelId ? { modelId: resolvedModelId } : {})
        });
      }
      persisted = true;
    } catch {
      // Best-effort persistence
    }
  } else if (!nativeCompleted) {
    if (session.messages.at(-1) === userMessage) {
      session.messages.pop();
    }
    if (context.prePersistedUserMessageId || session.messages.length === priorLen) {
      try {
        if (
          !persistMessagesPreservingPendingRemoteSync({
            orchestrator,
            projectId: project.projectId,
            agentId: agent.agentId,
            session,
            runId,
            ...(resolvedModelId ? { modelId: resolvedModelId } : {})
          })
        ) {
          orchestrator.store.truncateAgentMessagesAfter({
            agentId: agent.agentId,
            keepCount: priorLen
          });
        }
      } catch {
        // Best-effort rollback of pre-persisted user slot
      }
    }
  }
  if (!nativeCompleted) {
    flushPendingRemoteSyncMessagesIntoSession({
      orchestrator,
      projectId: project.projectId,
      agentId: agent.agentId,
      session,
      runId,
      ...(resolvedModelId ? { modelId: resolvedModelId } : {})
    });
  }

  if (terminalStatus === 'completed') {
    session.lastEngineType = engineType;
  }
  if (session.activeRun && !nativeCompleted) {
    session.activeRun.swarmCompletion = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      status: terminalStatus,
      tokensDelta: bridgeTokensDelta,
      turnsDelta: terminalStatus === 'completed' ? 1 : 0
    };
  }

  return { previousEngineType, persisted };
}
