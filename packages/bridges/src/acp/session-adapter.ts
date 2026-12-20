import type {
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
    engineType,
    pool,
    entry,
    isWarmReuse,
    params,
    sequencer,
    totalUsage,
    timeoutMs,
    initializeTimeoutMs,
    cancelGraceMs,
    approvalHandler,
    classifyAndTrackFailure,
    onRunCompleted,
    onDiscoveredMetadata
  } = options;

  const session = entry.transport;
  const queue = new AsyncEventQueue<EventEnvelope>();
  const turnStartMs = Date.now();
  const metrics: AcpSessionStreamMetrics = {
    firstTokenMs: undefined,
    sawContentDelta: false,
    activeToolStartTimes: new Map()
  };

  let activeSessionId: string | undefined = isWarmReuse ? entry.sessionId : undefined;
  let aborted = false;
  let timedOut = false;
  let cancelEscalated = false;
  let keepWarm = false;
  let cancelGraceTimer: ReturnType<typeof setTimeout> | undefined;

  const clearCancelTimer = (): void => {
    if (cancelGraceTimer !== undefined) {
      clearTimeout(cancelGraceTimer);
      cancelGraceTimer = undefined;
    }
  };

  const handleAbort = (): void => {
    if (aborted) return;
    aborted = true;
    if (timedOut || activeSessionId === undefined) {
      keepWarm = false;
      session.terminateGracefully(true);
      return;
    }
    try {
      session.sendNotification('session/cancel', { sessionId: activeSessionId });
    } catch {
      keepWarm = false;
      session.terminateGracefully(true);
      return;
    }
    // Graceful cancel convergence: preserve warm session if child returns `cancelled` within `cancelGraceMs`.
    clearCancelTimer();
    cancelGraceTimer = setTimeout(() => {
      cancelEscalated = true;
      keepWarm = false;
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
    keepWarm = false;
    session.terminateGracefully(true);
  }, timeoutMs);

  session.setIncomingHandler(async (msg) => {
    const method = typeof msg['method'] === 'string' ? msg['method'] : undefined;
    const msgId =
      typeof msg['id'] === 'string' || typeof msg['id'] === 'number' ? msg['id'] : undefined;

    if (method === 'session/update' && isRecord(msg['params'])) {
      const notif = msg['params'] as unknown as AcpSessionUpdateNotification;
      if (isRecord(notif.update)) {
        handleAcpSessionUpdate(notif.update, params.agentId, metrics, sequencer, queue, (patch) => {
          if (patch.currentModeId !== undefined) entry.currentModeId = patch.currentModeId;
          if (patch.configOptions !== undefined) entry.configOptions = patch.configOptions;
          notifyAcpSessionSnapshot(entry, params, { warm: true }, onDiscoveredMetadata);
        });
      }
      return;
    }

    if (method === 'session/request_permission' && msgId !== undefined && isRecord(msg['params'])) {
      await handleAcpPermissionRequest({
        msgId,
        permParams: msg['params'] as unknown as AcpPermissionRequestParams,
        dispatchParams: params,
        ...(approvalHandler !== undefined ? { approvalHandler } : {}),
        sequencer,
        pushEvent: (env) => queue.push(env),
        sendResponse: session.sendResponse
      });
      return;
    }

    if (method === 'fs/read_text_file' && msgId !== undefined && isRecord(msg['params'])) {
      await handleAcpFsReadTextFile(
        params.workspaceRoot,
        msgId,
        msg['params'] as unknown as AcpFsReadTextFileParams,
        session.sendResponse
      );
      return;
    }

    if (method === 'fs/write_text_file' && msgId !== undefined && isRecord(msg['params'])) {
      await handleAcpFsWriteTextFile(
        params.workspaceRoot,
        msgId,
        msg['params'] as unknown as AcpFsWriteTextFileParams,
        session.sendResponse
      );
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
          warm: true
        },
        onDiscoveredMetadata
      );

      if (aborted || params.signal?.aborted) {
        keepWarm = !timedOut && !cancelEscalated && !session.isExited();
        notifyAcpSessionSnapshot(entry, params, { warm: keepWarm }, onDiscoveredMetadata);
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...totalUsage }
          })
        );
        return;
      }

      const controls = await applyAcpDynamicControls({
        entry,
        sessionId: activeSessionId,
        ...(params.model !== undefined ? { requestedModel: params.model } : {}),
        ...(params.executionMode !== undefined ? { executionMode: params.executionMode } : {}),
        ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
        ...(hint?.desiredConfigOptions !== undefined
          ? { desiredConfigOptions: hint.desiredConfigOptions }
          : {}),
        timeoutMs: initializeTimeoutMs
      });
      if (controls.changed) {
        notifyAcpSessionSnapshot(entry, params, { warm: true }, onDiscoveredMetadata);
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

      const promptRes = await session.sendRequest<AcpSessionPromptResult>(
        'session/prompt',
        {
          sessionId: activeSessionId,
          prompt: [{ type: 'text', text: effectivePrompt }]
        },
        timeoutMs
      );
      clearCancelTimer();

      const parsedUsage = parseUsageObject(promptRes?.usage);
      if (parsedUsage) addUsage(totalUsage, parsedUsage);

      if (timedOut) {
        keepWarm = false;
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'failed',
            totalUsage: { ...totalUsage },
            error: `ACP bridge (${engineType}) timed out after ${timeoutMs}ms`
          })
        );
        return;
      }

      if (aborted || params.signal?.aborted || promptRes?.stopReason === 'cancelled') {
        keepWarm = !timedOut && !cancelEscalated && !session.isExited();
        notifyAcpSessionSnapshot(entry, params, { warm: keepWarm }, onDiscoveredMetadata);
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...totalUsage }
          })
        );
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

      keepWarm = !session.isExited();
      onRunCompleted();
      queue.push(
        sequencer.next({
          type: 'run.finished',
          status: 'completed',
          totalUsage: { ...totalUsage }
        })
      );
    } catch (err) {
      clearCancelTimer();
      keepWarm = false;
      notifyAcpSessionSnapshot(entry, params, { warm: false }, onDiscoveredMetadata);
      if (timedOut) {
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'failed',
            totalUsage: { ...totalUsage },
            error: `ACP bridge (${engineType}) timed out after ${timeoutMs}ms`
          })
        );
        return;
      }
      if (aborted || params.signal?.aborted) {
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...totalUsage }
          })
        );
        return;
      }
      const { formattedError } = classifyAndTrackFailure(
        formatErrorMessage(err),
        session.getStderr()
      );
      queue.push(
        sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: formattedError
        })
      );
    } finally {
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
    await pool.release(entry, { keepAlive: keepWarm });
    if (!keepWarm) {
      params.acpSession?.onSessionStateChanged?.({ warm: false });
    }
  }
}
