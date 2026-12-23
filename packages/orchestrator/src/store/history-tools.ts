import type { EventEnvelope, PersistedToolStep } from '@fugue/protocol';
import { inferRunIdFromMessageId } from './row-mappers.js';
import type { StoredSessionMessage } from './types.js';

/**
 * Reconstructs chronological tool execution steps from `tool.started`, `tool.finished`,
 * and `run.finished` events, reconciled with persisted `tool_result` blocks so healed
 * interrupted tool calls never stay stuck in `'running'` state on reload.
 */
export function reconstructToolSteps(
  agentEvents: readonly EventEnvelope[],
  storedMessages: readonly StoredSessionMessage[]
): {
  toolStepsByRunId: Map<string, PersistedToolStep[]>;
  toolStepByCallId: Map<string, PersistedToolStep>;
} {
  const toolStepsByRunId = new Map<string, PersistedToolStep[]>();
  const toolStepByCallId = new Map<string, PersistedToolStep>();

  for (const env of agentEvents) {
    const payload = env.payload;
    if (payload.type === 'tool.started') {
      const step: PersistedToolStep = {
        callId: payload.callId,
        toolName: payload.toolName,
        args: { ...payload.args },
        status: 'running',
        ...(payload.peerHandoff !== undefined ? { peerHandoff: { ...payload.peerHandoff } } : {}),
        startedAt: env.timestamp
      };
      let list = toolStepsByRunId.get(env.runId);
      if (!list) {
        list = [];
        toolStepsByRunId.set(env.runId, list);
      }
      list.push(step);
      toolStepByCallId.set(payload.callId, step);
    } else if (payload.type === 'tool.finished') {
      const existing = toolStepByCallId.get(payload.callId);
      if (existing) {
        existing.status = payload.ok ? 'completed' : 'failed';
        existing.ok = payload.ok;
        existing.outputPreview = payload.outputPreview;
        if (payload.diffPreview !== undefined) existing.diffPreview = payload.diffPreview;
        if (payload.filePath !== undefined) existing.filePath = payload.filePath;
        if (payload.peerHandoff !== undefined) existing.peerHandoff = { ...payload.peerHandoff };
        existing.durationMs = payload.durationMs;
        existing.finishedAt = env.timestamp;
      } else {
        const step: PersistedToolStep = {
          callId: payload.callId,
          toolName: payload.toolName,
          args: {},
          status: payload.ok ? 'completed' : 'failed',
          ok: payload.ok,
          outputPreview: payload.outputPreview,
          ...(payload.diffPreview !== undefined ? { diffPreview: payload.diffPreview } : {}),
          ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
          ...(payload.peerHandoff !== undefined ? { peerHandoff: { ...payload.peerHandoff } } : {}),
          durationMs: payload.durationMs,
          startedAt: Math.max(0, env.timestamp - payload.durationMs),
          finishedAt: env.timestamp
        };
        let list = toolStepsByRunId.get(env.runId);
        if (!list) {
          list = [];
          toolStepsByRunId.set(env.runId, list);
        }
        list.push(step);
        toolStepByCallId.set(payload.callId, step);
      }
    } else if (payload.type === 'run.finished') {
      const steps = toolStepsByRunId.get(env.runId);
      if (steps) {
        for (const step of steps) {
          if (step.status === 'running') {
            step.status = 'failed';
            step.ok = false;
            step.finishedAt = env.timestamp;
          }
        }
      }
    }
  }

  if (storedMessages.length > 0) {
    const toolCallMetaById = new Map<
      string,
      { runId: string; args: Record<string, unknown>; createdAt: number }
    >();
    for (const entry of storedMessages) {
      if (entry.message.role !== 'assistant') continue;
      const entryRunId = entry.runId ?? inferRunIdFromMessageId(entry.message.id) ?? 'persisted';
      for (const block of entry.message.blocks) {
        if (block.type === 'tool_call') {
          toolCallMetaById.set(block.callId, {
            runId: entryRunId,
            args: { ...block.args },
            createdAt: entry.message.createdAt
          });
        }
      }
    }
    for (const entry of storedMessages) {
      if (entry.message.role !== 'tool') continue;
      const fallbackRunId =
        entry.runId ?? inferRunIdFromMessageId(entry.message.id) ?? 'persisted';
      for (const block of entry.message.blocks) {
        if (block.type !== 'tool_result') continue;
        const existingStep = toolStepByCallId.get(block.callId);
        if (existingStep) {
          if (existingStep.status === 'running') {
            existingStep.status = block.isError ? 'failed' : 'completed';
            existingStep.ok = !block.isError;
            existingStep.outputPreview =
              existingStep.outputPreview ?? block.content.slice(0, 500);
            existingStep.finishedAt = existingStep.finishedAt ?? entry.message.createdAt;
          }
        } else if (
          block.content.startsWith('TOOL_INTERRUPTED_BY_APP_RESTART:') ||
          toolCallMetaById.has(block.callId)
        ) {
          const callMeta = toolCallMetaById.get(block.callId);
          const stepRunId = callMeta?.runId ?? fallbackRunId;
          const isInterrupted = block.content.startsWith('TOOL_INTERRUPTED_BY_APP_RESTART:');
          const isFailed = isInterrupted || block.isError;
          const synthStep: PersistedToolStep = {
            callId: block.callId,
            toolName: block.toolName,
            args: callMeta?.args ?? {},
            status: isFailed ? 'failed' : 'completed',
            ok: !isFailed,
            outputPreview: block.content.slice(0, 500),
            startedAt: callMeta?.createdAt ?? entry.message.createdAt,
            finishedAt: entry.message.createdAt
          };
          let list = toolStepsByRunId.get(stepRunId);
          if (!list) {
            list = [];
            toolStepsByRunId.set(stepRunId, list);
          }
          list.push(synthStep);
          toolStepByCallId.set(block.callId, synthStep);
        }
      }
    }
  }

  return { toolStepsByRunId, toolStepByCallId };
}
