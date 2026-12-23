import type {
  AcpContentBlock,
  AcpFsReadTextFileParams,
  AcpFsWriteTextFileParams,
  AcpPermissionRequestParams,
  AcpSessionPromptResult,
  AcpSessionUpdateNotification,
  EventEnvelope,
  TokenUsage
} from '@fugue/protocol';
import {
  addUsage,
  type BridgeEventSequencer,
  formatErrorMessage,
  isRecord,
  parseUsageObject
} from '../bridge-utils.js';
import type {
  AcpBridgeDiscoveredMetadata,
  BridgeApprovalHandler,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalBridgeEngineType
} from '../types.js';
import { handleAcpFsReadTextFile, handleAcpFsWriteTextFile } from './diff-tracker.js';
import { handleAcpPermissionRequest } from './permission-adapter.js';
import { applyCrossEngineHandoffToPrompt } from './presets-registry.js';
import type { AcpProcessPool, PooledAcpProcessEntry } from './process-pool.js';
import {
  applyAcpDynamicControls,
  notifyAcpSessionSnapshot,
  resolveOrCreateAcpSession
} from './session-controls.js';
import {
  AsyncEventQueue,
  extractAcpSessionMetaPatch,
  handleAcpSessionUpdate,
  type AcpSessionStreamMetrics
} from './update-mapper.js';

export { AsyncEventQueue, mapAcpPlanEntries } from './update-mapper.js';

export async function* streamAcpInitializedSession(options: {
  engineType: ExternalBridgeEngineType;
  pool: AcpProcessPool;
  entry: PooledAcpProcessEntry;
  isWarmReuse: boolean;
  params: BridgeDispatchParams;
  sequencer: BridgeEventSequencer;
  totalUsage: TokenUsage;
  timeoutMs: number;
  initializeTimeoutMs: number;
  cancelGraceMs: number;
  approvalHandler?: BridgeApprovalHandler;
  classifyAndTrackFailure: (
    primaryDetail: string,
    stderrDetail?: string
  ) => { reason: BridgeFailureReason; formattedError: string };
  onRunCompleted: () => void;
  onDiscoveredMetadata?: (meta: AcpBridgeDiscoveredMetadata) => void;
}): AsyncIterable<EventEnvelope> {
  const {
    engineType, pool, entry, isWarmReuse, params, sequencer, totalUsage, timeoutMs,
    initializeTimeoutMs, cancelGraceMs, approvalHandler, classifyAndTrackFailure,
    onRunCompleted, onDiscoveredMetadata
  } = options;

  const session = entry.transport;
  const queue = new AsyncEventQueue<EventEnvelope>();
  const turnStartMs = Date.now();
  const metrics: AcpSessionStreamMetrics = {
    firstTokenMs: undefined,
    sawContentDelta: false,
    sawToolCall: false,
    activeToolStartTimes: new Map()
  };

  let activeSessionId: string | undefined = isWarmReuse ? entry.sessionId : undefined;
  let promptActive = false;
  let promptInFlight = false;
  let aborted = false;
  let divergedAfterAbort = false;
  let timedOut = false;
  let cancelEscalated = false;
  let releasePromise: Promise<boolean> | undefined;
  let cancelGraceTimer: ReturnType<typeof setTimeout> | undefined;

  const clearCancelTimer = (): void => {
    if (cancelGraceTimer !== undefined) {
      clearTimeout(cancelGraceTimer);
      cancelGraceTimer = undefined;
    }
  };

  const releaseOnce = (alive: boolean): Promise<boolean> => {
    if (!releasePromise) {
      releasePromise = pool.release(entry, { keepAlive: alive }).then((kept) => {
        if (!kept) params.acpSession?.onSessionStateChanged?.({ warm: false });
        return kept;
      });
    }
    return releasePromise;
  };

  const emitFinished = async (
    status: 'completed' | 'aborted' | 'failed',
    alive: boolean,
    error?: string
  ): Promise<void> => {
    const keptWarm = await releaseOnce(alive);
    notifyAcpSessionSnapshot(entry, params, { warm: keptWarm }, onDiscoveredMetadata);
    queue.push(
      sequencer.next({
        type: 'run.finished',
        status,
        totalUsage: { ...totalUsage },
        ...(error !== undefined ? { error } : {})
      })
    );
  };

  const handleAbort = (): void => {
    if (aborted) return;
    aborted = true;
    if (timedOut) {
      session.terminateGracefully(true);
      return;
    }
    if (!promptInFlight || activeSessionId === undefined) {
      if (activeSessionId === undefined) session.terminateGracefully(true);
      return;
    }
    try {
      session.sendNotification('session/cancel', { sessionId: activeSessionId });
    } catch {
      session.terminateGracefully(true);
      return;
    }
    clearCancelTimer();
    cancelGraceTimer = setTimeout(() => {
      cancelEscalated = true;
      session.terminateGracefully(true);
    }, cancelGraceMs);
    cancelGraceTimer.unref?.();
  };

  if (params.signal) {
    if (params.signal.aborted) handleAbort();
    else params.signal.addEventListener('abort', handleAbort, { once: true });
  }

  const runTimer = setTimeout(() => {
    timedOut = true;
    session.terminateGracefully(true);
  }, timeoutMs);

  const applyMetaPatch = (patch: { currentModeId?: string; configOptions?: typeof entry.configOptions }): void => {
    if (patch.currentModeId !== undefined) entry.currentModeId = patch.currentModeId;
    if (patch.configOptions !== undefined) entry.configOptions = patch.configOptions;
    notifyAcpSessionSnapshot(entry, params, { warm: true }, onDiscoveredMetadata);
  };

  session.setIncomingHandler(async (msg) => {
    const method = typeof msg['method'] === 'string' ? msg['method'] : undefined;
    const msgId =
      typeof msg['id'] === 'string' || typeof msg['id'] === 'number' ? msg['id'] : undefined;

    if (method === 'session/update' && isRecord(msg['params'])) {
      const notif = msg['params'] as unknown as AcpSessionUpdateNotification;
      if (
        typeof notif.sessionId === 'string' &&
        activeSessionId !== undefined &&
        notif.sessionId !== activeSessionId
      ) {
        return;
      }
      if (isRecord(notif.update)) {
        if (promptActive && aborted) {
          divergedAfterAbort = true;
          return;
        }
        if (!promptActive || aborted) {
          if (!aborted) {
            const metaPatch = extractAcpSessionMetaPatch(notif.update);
            if (metaPatch) applyMetaPatch(metaPatch);
          }
          return;
        }
        handleAcpSessionUpdate(notif.update, params.agentId, metrics, sequencer, queue, applyMetaPatch);
      }
      return;
    }

    if (method === 'session/request_permission' && msgId !== undefined && isRecord(msg['params'])) {
      if (!promptActive || aborted) {
        if (aborted) divergedAfterAbort = true;
        session.sendResponse(msgId, { outcome: { outcome: 'cancelled' } });
        return;
      }
      await handleAcpPermissionRequest({
        msgId, permParams: msg['params'] as unknown as AcpPermissionRequestParams, dispatchParams: params,
        ...(approvalHandler !== undefined ? { approvalHandler } : {}),
        sequencer, pushEvent: (env) => queue.push(env), sendResponse: session.sendResponse
      });
      return;
    }

    if (
      (method === 'fs/read_text_file' || method === 'fs/write_text_file') &&
      msgId !== undefined &&
      isRecord(msg['params'])
    ) {
      if (!promptActive || aborted) {
        if (aborted) divergedAfterAbort = true;
        session.sendResponse(msgId, undefined, {
          code: -32000,
          message: 'ACP prompt is not active or has been aborted.'
        });
        return;
      }
      if (method === 'fs/read_text_file') {
        await handleAcpFsReadTextFile(
          params.workspaceRoot, msgId, msg['params'] as unknown as AcpFsReadTextFileParams, session.sendResponse
        );
      } else {
        await handleAcpFsWriteTextFile(
          params.workspaceRoot, msgId, msg['params'] as unknown as AcpFsWriteTextFileParams, session.sendResponse
        );
      }
      return;
    }

    if (method !== undefined && msgId !== undefined) {
      session.sendResponse(msgId, undefined, {
        code: -32601,
        message: `Method not implemented by Fugue ACP host: ${method}`
      });
    }
  });

  const driverPromise = (async (): Promise<void> => {
    try {
      const hint = params.acpSession;
      const resolved = await resolveOrCreateAcpSession({
        entry,
        isWarmReuse,
        dispatchParams: params,
        initializeTimeoutMs
      });
      activeSessionId = resolved.sessionId;
      notifyAcpSessionSnapshot(
        entry,
        params,
        {
          effectiveHandoffMode: resolved.effectiveHandoffMode,
          ...(resolved.effectiveHandoff !== undefined
            ? { effectiveHandoff: resolved.effectiveHandoff }
            : {}),
          memoryMcpMounted: resolved.memoryMcpMounted,
          warm: true
        },
        onDiscoveredMetadata
      );

      const canPreservePrePromptWarm = (): boolean =>
        (isWarmReuse ||
          (hint?.persistedSessionId !== undefined && resolved.sessionId === hint.persistedSessionId)) &&
        !timedOut && !cancelEscalated && !session.isExited();

      if (aborted || params.signal?.aborted) {
        await emitFinished('aborted', canPreservePrePromptWarm());
        return;
      }

      const controls = await applyAcpDynamicControls({
        entry, sessionId: activeSessionId,
        ...(params.model !== undefined ? { requestedModel: params.model } : {}),
        ...(params.executionMode !== undefined ? { executionMode: params.executionMode } : {}),
        ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
        ...(hint?.desiredConfigOptions !== undefined ? { desiredConfigOptions: hint.desiredConfigOptions } : {}),
        ...(params.signal !== undefined ? { signal: params.signal } : {}),
        timeoutMs: initializeTimeoutMs
      });
      if (controls.changed) {
        notifyAcpSessionSnapshot(entry, params, { warm: true }, onDiscoveredMetadata);
      }

      if (aborted || params.signal?.aborted) {
        await emitFinished('aborted', canPreservePrePromptWarm());
        return;
      }

      const promptWithPlan =
        params.executionMode === 'plan' &&
        !controls.planModeAppliedNatively &&
        hint?.planModeFallbackPrefix
          ? `${hint.planModeFallbackPrefix}\n\n${params.prompt}`
          : params.prompt;
      const effectivePrompt = applyCrossEngineHandoffToPrompt(
        promptWithPlan,
        resolved.effectiveHandoff
      );

      const promptBlocks: AcpContentBlock[] = [{ type: 'text', text: effectivePrompt }];
      const supportsAcpImages =
        entry.transport.initializeResult.agentCapabilities?.promptCapabilities?.image === true;
      if (supportsAcpImages && params.attachments && params.attachments.length > 0) {
        for (const attachment of params.attachments) {
          if (attachment.mimeType && attachment.dataBase64) {
            promptBlocks.push({
              type: 'image',
              mimeType: attachment.mimeType,
              data: attachment.dataBase64
            });
          }
        }
      }

      notifyAcpSessionSnapshot(entry, params, { promptDispatched: true, warm: true }, onDiscoveredMetadata);
      promptActive = true;
      promptInFlight = true;
      const promptRes = await session.sendRequest<AcpSessionPromptResult>(
        'session/prompt',
        {
          sessionId: activeSessionId,
          prompt: promptBlocks
        },
        timeoutMs
      );
      promptInFlight = false;
      promptActive = false;
      clearCancelTimer();

      const parsedUsage = parseUsageObject(promptRes?.usage);
      if (parsedUsage) addUsage(totalUsage, parsedUsage);

      if (timedOut) {
        await emitFinished('failed', false, `Local CLI agent (${engineType}) timed out after ${timeoutMs}ms`);
        return;
      }

      if (aborted || params.signal?.aborted || promptRes?.stopReason === 'cancelled') {
        const alignedCancel =
          promptRes?.stopReason === 'cancelled' &&
          !divergedAfterAbort &&
          !timedOut &&
          !cancelEscalated &&
          !session.isExited() &&
          (metrics.sawContentDelta || metrics.sawToolCall);
        await emitFinished('aborted', alignedCancel);
        return;
      }

      const now = Date.now();
      const totalLatencyMs = Math.max(0, now - turnStartMs);
      const ttftMs =
        metrics.firstTokenMs !== undefined
          ? Math.max(0, metrics.firstTokenMs - turnStartMs)
          : totalLatencyMs;
      if (metrics.sawContentDelta || promptRes !== undefined) {
        queue.push(
          sequencer.next({
            type: 'turn.llm_response',
            turn: 1,
            usage: { ...totalUsage },
            stopReason: promptRes?.stopReason ?? 'end_turn',
            ttftMs,
            totalLatencyMs
          })
        );
      }

      onRunCompleted();
      await emitFinished('completed', !session.isExited());
    } catch (err) {
      promptInFlight = false;
      promptActive = false;
      clearCancelTimer();
      if (timedOut) {
        await emitFinished('failed', false, `Local CLI agent (${engineType}) timed out after ${timeoutMs}ms`);
        return;
      }
      if (aborted || params.signal?.aborted) {
        await emitFinished('aborted', false);
        return;
      }
      const { formattedError } = classifyAndTrackFailure(
        formatErrorMessage(err),
        session.getStderr()
      );
      await emitFinished('failed', false, formattedError);
    } finally {
      promptInFlight = false;
      promptActive = false;
      queue.close();
    }
  })();

  try {
    for await (const env of queue) {
      yield env;
    }
    await driverPromise;
  } finally {
    clearTimeout(runTimer);
    clearCancelTimer();
    if (params.signal) {
      params.signal.removeEventListener('abort', handleAbort);
    }
    await releaseOnce(false);
  }
}
