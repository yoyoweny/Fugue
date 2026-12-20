import path from 'node:path';
import { normalizeRepoRelativePosixPath } from '@fugue/client-core';
import {
  buildInlineTruncatedToolFallback,
  buildStructuredToolClueStub
} from '@fugue/core';
import type {
  CanonicalMessage,
  ContentBlock,
  EventEnvelope,
  ToolCallContentBlock,
  ToolResultContentBlock
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import type { BridgedAgentEngineType, RunContext } from './types.js';

export const BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD = 4 * 1024;

export interface RecordedBridgeToolCall {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface RecordedBridgeToolResult {
  callId: string;
  toolName: string;
  ok: boolean;
  outputPreview: string;
  archivedArtifactPath?: string;
  filePath?: string;
  diffPreview?: string;
}

/**
 * Chronologically accumulates structured ACP/bridge streaming output (thinking, text,
 * tool calls, tool results, and file diffs) so turns persist losslessly into canonical
 * `session_messages` and stay 100% Direct-API compliant across engine switches.
 */
export interface BridgeTranscriptAccumulator {
  thinkingBeforeTools: string;
  textBeforeTools: string;
  thinkingAfterTools: string;
  textAfterTools: string;
  readonly toolOrder: string[];
  readonly toolCalls: Map<string, RecordedBridgeToolCall>;
  readonly toolResults: Map<string, RecordedBridgeToolResult>;
}

export function createBridgeTranscriptAccumulator(): BridgeTranscriptAccumulator {
  return {
    thinkingBeforeTools: '',
    textBeforeTools: '',
    thinkingAfterTools: '',
    textAfterTools: '',
    toolOrder: [],
    toolCalls: new Map(),
    toolResults: new Map()
  };
}

export function recordBridgeTranscriptEvent(
  acc: BridgeTranscriptAccumulator,
  payload: EventEnvelope['payload']
): void {
  if (payload.type === 'message.delta') {
    const hasTools = acc.toolOrder.length > 0;
    if (payload.channel === 'thinking') {
      if (hasTools) acc.thinkingAfterTools += payload.delta;
      else acc.thinkingBeforeTools += payload.delta;
    } else if (payload.channel === 'text') {
      if (hasTools) acc.textAfterTools += payload.delta;
      else acc.textBeforeTools += payload.delta;
    }
    return;
  }

  if (payload.type === 'tool.started') {
    if (!acc.toolCalls.has(payload.callId)) {
      acc.toolOrder.push(payload.callId);
    }
    acc.toolCalls.set(payload.callId, {
      callId: payload.callId,
      toolName: payload.toolName,
      args: { ...payload.args }
    });
    return;
  }

  if (payload.type === 'tool.finished') {
    if (!acc.toolCalls.has(payload.callId)) {
      acc.toolOrder.push(payload.callId);
      acc.toolCalls.set(payload.callId, {
        callId: payload.callId,
        toolName: payload.toolName,
        args: {}
      });
    }
    acc.toolResults.set(payload.callId, {
      callId: payload.callId,
      toolName: payload.toolName,
      ok: payload.ok,
      outputPreview: payload.outputPreview,
      ...(payload.archivedArtifactPath !== undefined
        ? { archivedArtifactPath: payload.archivedArtifactPath }
        : {}),
      ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
      ...(payload.diffPreview !== undefined ? { diffPreview: payload.diffPreview } : {})
    });
  }
}

export function hasSubstantiveBridgeAssistantOutput(acc: BridgeTranscriptAccumulator): boolean {
  return Boolean(
    acc.textBeforeTools.trim() ||
      acc.thinkingBeforeTools.trim() ||
      acc.textAfterTools.trim() ||
      acc.thinkingAfterTools.trim()
  );
}

function buildBridgeToolResultBlock(params: {
  call: RecordedBridgeToolCall;
  result?: RecordedBridgeToolResult;
  engineType: BridgedAgentEngineType;
  bridgeFinalStatus: 'completed' | 'aborted' | 'failed';
  workspaceRoot: string;
  artifactDir: string;
}): ToolResultContentBlock {
  const { call, result, engineType, bridgeFinalStatus, workspaceRoot, artifactDir } = params;
  if (!result) {
    // Orphan tool_call synthesis guard: guarantees valid assistant[tool_call] -> tool[tool_result]
    // pairing on abort/failure/timeout so switching to Direct API never triggers HTTP 400.
    return {
      type: 'tool_result',
      callId: call.callId,
      toolName: call.toolName,
      content: `[ACP tool call interrupted (${bridgeFinalStatus}): no completion result received from ${engineType}]`,
      isError: true
    };
  }

  const parts: string[] = [];
  if (result.outputPreview.length > 0) {
    parts.push(result.outputPreview);
  }
  if (result.filePath || result.diffPreview) {
    const normalizedPath = result.filePath
      ? normalizeRepoRelativePosixPath(result.filePath, workspaceRoot)
      : undefined;
    const header = normalizedPath ? `[file.diff | path=${normalizedPath}]` : '[file.diff]';
    parts.push(result.diffPreview ? `${header}\n${result.diffPreview}` : header);
  }
  const rawContent = parts.join('\n').trim() || (result.ok ? 'ok' : 'Tool failed');

  const baseBlock: ToolResultContentBlock = {
    type: 'tool_result',
    callId: call.callId,
    toolName: result.toolName || call.toolName,
    content: rawContent,
    isError: !result.ok,
    ...(result.archivedArtifactPath !== undefined
      ? { archivedArtifactPath: result.archivedArtifactPath }
      : {})
  };

  if (Buffer.byteLength(rawContent, 'utf8') > BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD) {
    const clue = buildStructuredToolClueStub({
      block: baseBlock,
      artifactDir,
      toolArgs: call.args
    });
    if (clue.persisted) {
      return {
        ...baseBlock,
        content: clue.stub,
        archivedArtifactPath: clue.artifactPath
      };
    }
    return {
      ...baseBlock,
      content: buildInlineTruncatedToolFallback(
        baseBlock,
        BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD,
        clue.warning ?? 'artifact_write_failed'
      )
    };
  }

  return baseBlock;
}

export function finalizeBridgeSessionTranscript(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  context: RunContext;
  engineType: BridgedAgentEngineType;
  baseTurn: number;
  userMessage: CanonicalMessage;
  transcript: BridgeTranscriptAccumulator;
  artifactDir?: string;
  finished: boolean;
  endedPaused: boolean;
  nativeCompleted: boolean;
  bridgeFinalStatus: 'completed' | 'aborted' | 'failed';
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
    finished,
    endedPaused,
    nativeCompleted,
    bridgeFinalStatus,
    bridgeTokensDelta,
    nowFn
  } = params;
  const { project, agent, session, runId, controller, effectiveWorkspaceRoot } = context;
  const priorLen = context.priorCanonicalMessages.length;
  const artifactDir = params.artifactDir ?? path.join(effectiveWorkspaceRoot, '.trace', 'artifacts');
  const previousEngineType = session.lastEngineType;

  const generatedMessages: CanonicalMessage[] = [];
  const createdAt = nowFn();

  if (transcript.toolOrder.length > 0) {
    const preToolBlocks: ContentBlock[] = [];
    if (transcript.thinkingBeforeTools.length > 0) {
      preToolBlocks.push({ type: 'thinking', thinking: transcript.thinkingBeforeTools });
    }
    if (transcript.textBeforeTools.length > 0) {
      preToolBlocks.push({ type: 'text', text: transcript.textBeforeTools });
    }
    const toolResultBlocks: ToolResultContentBlock[] = [];
    for (const callId of transcript.toolOrder) {
      const call = transcript.toolCalls.get(callId);
      if (!call) continue;
      const toolCallBlock: ToolCallContentBlock = {
        type: 'tool_call',
        callId: call.callId,
        toolName: call.toolName,
        args: { ...call.args }
      };
      preToolBlocks.push(toolCallBlock);
      toolResultBlocks.push(
        buildBridgeToolResultBlock({
          call,
          result: transcript.toolResults.get(callId),
          engineType,
          bridgeFinalStatus,
          workspaceRoot: effectiveWorkspaceRoot,
          artifactDir
        })
      );
    }

    const hasTrailing =
      transcript.thinkingAfterTools.length > 0 || transcript.textAfterTools.length > 0;
    generatedMessages.push({
      id: hasTrailing ? `${runId}_msg_assistant_${baseTurn}_tools` : `${runId}_msg_assistant_${baseTurn}`,
      role: 'assistant',
      turnIndex: baseTurn,
      blocks: preToolBlocks,
      createdAt,
      originEngineType: engineType,
      ...(agent.modelId ? { originModelId: agent.modelId } : {})
    });
    generatedMessages.push({
      id: `${runId}_msg_tool_${baseTurn}`,
      role: 'tool',
      turnIndex: baseTurn,
      blocks: toolResultBlocks,
      createdAt: createdAt + 1,
      originEngineType: engineType
    });

    if (hasTrailing) {
      const trailingBlocks: ContentBlock[] = [];
      if (transcript.thinkingAfterTools.length > 0) {
        trailingBlocks.push({ type: 'thinking', thinking: transcript.thinkingAfterTools });
      }
      if (transcript.textAfterTools.length > 0) {
        trailingBlocks.push({ type: 'text', text: transcript.textAfterTools });
      }
      generatedMessages.push({
        id: `${runId}_msg_assistant_${baseTurn}`,
        role: 'assistant',
        turnIndex: baseTurn,
        blocks: trailingBlocks,
        createdAt: createdAt + 2,
        originEngineType: engineType,
        ...(agent.modelId ? { originModelId: agent.modelId } : {})
      });
    }
  } else {
    const blocks: ContentBlock[] = [];
    if (transcript.thinkingBeforeTools.length > 0) {
      blocks.push({ type: 'thinking', thinking: transcript.thinkingBeforeTools });
    }
    if (transcript.textBeforeTools.length > 0) {
      blocks.push({ type: 'text', text: transcript.textBeforeTools });
    }
    if (blocks.length > 0) {
      generatedMessages.push({
        id: `${runId}_msg_assistant_${baseTurn}`,
        role: 'assistant',
        turnIndex: baseTurn,
        blocks,
        createdAt,
        originEngineType: engineType,
        ...(agent.modelId ? { originModelId: agent.modelId } : {})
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
      orchestrator.store.appendOrUpdateAgentMessages({
        projectId: project.projectId,
        agentId: agent.agentId,
        startIndex: priorLen,
        messages: dirtySlice,
        runId,
        modelId: agent.modelId
      });
      persisted = true;
    } catch {
      // Best-effort persistence
    }
  } else if (session.messages.at(-1) === userMessage) {
    session.messages.pop();
    try {
      orchestrator.store.truncateAgentMessagesAfter({
        agentId: agent.agentId,
        keepCount: session.messages.length
      });
    } catch {
      // Best-effort rollback of pre-persisted user slot
    }
  }

  if (finished && bridgeFinalStatus === 'completed') {
    session.lastEngineType = engineType;
  }
  if (session.activeRun && !nativeCompleted) {
    session.activeRun.swarmCompletion = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      status: endedPaused
        ? 'paused'
        : finished
          ? bridgeFinalStatus
          : controller.signal.aborted
            ? 'aborted'
            : 'failed',
      tokensDelta: bridgeTokensDelta,
      turnsDelta: finished && bridgeFinalStatus === 'completed' ? 1 : 0
    };
  }

  return { previousEngineType, persisted };
}
