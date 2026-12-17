import type {
  AcpFsReadTextFileParams,
  AcpFsWriteTextFileParams,
  AcpPermissionRequestParams,
  AcpSessionNewResult,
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
  BridgeApprovalHandler,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalBridgeEngineType
} from '../types.js';
import { handleAcpFsReadTextFile, handleAcpFsWriteTextFile } from './diff-tracker.js';
import type { AcpTransportSession } from './jsonrpc-transport.js';
import { handleAcpPermissionRequest } from './permission-adapter.js';
import { applyCrossEngineHandoffToPrompt } from './presets-registry.js';
import {
  AsyncEventQueue,
  handleAcpSessionUpdate,
  type AcpSessionStreamMetrics
} from './update-mapper.js';

export { AsyncEventQueue, mapAcpPlanEntries } from './update-mapper.js';

export async function* streamAcpInitializedSession(options: {
  engineType: ExternalBridgeEngineType;
  session: AcpTransportSession;
  params: BridgeDispatchParams;
  sequencer: BridgeEventSequencer;
  totalUsage: TokenUsage;
  timeoutMs: number;
  initializeTimeoutMs: number;
  approvalHandler?: BridgeApprovalHandler;
  classifyAndTrackFailure: (
    primaryDetail: string,
    stderrDetail?: string
  ) => { reason: BridgeFailureReason; formattedError: string };
  onRunCompleted: () => void;
}): AsyncIterable<EventEnvelope> {
  const {
    engineType,
    session,
    params,
    sequencer,
    totalUsage,
    timeoutMs,
    initializeTimeoutMs,
    approvalHandler,
    classifyAndTrackFailure,
    onRunCompleted
  } = options;

  const queue = new AsyncEventQueue<EventEnvelope>();
  const turnStartMs = Date.now();
  const metrics: AcpSessionStreamMetrics = {
    firstTokenMs: undefined,
    sawContentDelta: false,
    activeToolStartTimes: new Map()
  };

  let activeSessionId: string | undefined;
  let aborted = false;
  let timedOut = false;

  const handleAbort = (): void => {
    if (aborted) return;
    aborted = true;
    if (activeSessionId !== undefined) {
      try {
        session.sendNotification('session/cancel', { sessionId: activeSessionId });
      } catch {
        // Ignore write errors if child already closed stdin.
      }
    }
    session.terminateGracefully(false);
  };

  if (params.signal) {
    if (params.signal.aborted) {
      handleAbort();
    } else {
      params.signal.addEventListener('abort', handleAbort, { once: true });
    }
  }

  const runTimer = setTimeout(() => {
    timedOut = true;
    handleAbort();
  }, timeoutMs);

  session.setIncomingHandler(async (msg) => {
    const method = typeof msg['method'] === 'string' ? msg['method'] : undefined;
    const msgId =
      typeof msg['id'] === 'string' || typeof msg['id'] === 'number' ? msg['id'] : undefined;

    if (method === 'session/update' && isRecord(msg['params'])) {
      const notif = msg['params'] as unknown as AcpSessionUpdateNotification;
      if (isRecord(notif.update)) {
        handleAcpSessionUpdate(notif.update, params.agentId, metrics, sequencer, queue);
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
      const newSession = await session.sendRequest<AcpSessionNewResult>(
        'session/new',
        { cwd: params.workspaceRoot, mcpServers: [] },
        initializeTimeoutMs
      );
      if (
        !newSession ||
        typeof newSession.sessionId !== 'string' ||
        newSession.sessionId.length === 0
      ) {
        throw new Error('ACP session/new returned invalid sessionId.');
      }
      activeSessionId = newSession.sessionId;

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

      const effectivePrompt = applyCrossEngineHandoffToPrompt(params.prompt, params.contextHandoff);
      const promptRes = await session.sendRequest<AcpSessionPromptResult>(
        'session/prompt',
        {
          sessionId: activeSessionId,
          prompt: [{ type: 'text', text: effectivePrompt }]
        },
        timeoutMs
      );

      const parsedUsage = parseUsageObject(promptRes?.usage);
      if (parsedUsage) {
        addUsage(totalUsage, parsedUsage);
      }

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

      if (aborted || params.signal?.aborted || promptRes?.stopReason === 'cancelled') {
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

      onRunCompleted();
      queue.push(
        sequencer.next({
          type: 'run.finished',
          status: 'completed',
          totalUsage: { ...totalUsage }
        })
      );
    } catch (err) {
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
    if (params.signal) {
      params.signal.removeEventListener('abort', handleAbort);
    }
    session.terminateGracefully(true);
    await session.waitExit.catch(() => undefined);
  }
}
