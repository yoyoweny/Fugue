import { DIAGNOSTIC_EVENTS, emitRuntimeEvent } from '@fugue/client-core';
import type {
  ExecutionMode,
  PersistedPendingApproval,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionCompactRpcResult,
  SessionExtractFileAttachmentRpcResult,
  SessionGetHistoryRpcResult,
  SessionRewindToMessageRpcResult,
  SessionSearchMessagesRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SessionSideChatRpcParams,
  SessionSideChatRpcResult,
  SessionSubscribeRpcResult,
  SideChatMessageItem
} from '@fugue/protocol';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  isRecord,
  readRpcOptionalBoolean,
  readRpcOptionalFiniteNumber,
  readRpcOptionalPermissionMode,
  readRpcOptionalReasoningEffort,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcRequiredString
} from '../rpc/rpc-utils.js';
import {
  extractSessionFileAttachment,
  parseRpcFileAttachments,
  parseRpcImageAttachments
} from './session-attachments.js';
import {
  RpcInvalidParamsError,
  type GatewaySessionController,
  type RpcMethodHandler
} from './types.js';

export interface SessionRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  sessionHost?: GatewaySessionController;
}

export function registerSessionRpcMethods(ctx: SessionRpcRegistrationContext): void {
  const { registerMethod, orchestrator, sessionHost } = ctx;

  registerMethod('session.subscribe', (params): SessionSubscribeRpcResult => {
    const projectId = String(params.projectId ?? '');
    const lastSeenSeq = typeof params.lastSeenSeq === 'number' ? params.lastSeenSeq : 0;
    const limit = typeof params.limit === 'number' ? params.limit : undefined;
    const events = orchestrator.listEventsSince(projectId, lastSeenSeq, limit);
    const latestSeq = orchestrator.getLatestEventSeq(projectId);
    return {
      projectId,
      lastSeenSeq,
      latestSeq,
      events
    };
  });

  registerMethod('session.getHistory', (params): SessionGetHistoryRpcResult => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const agentId = readRpcRequiredString(params, 'agentId');
    const limit = readRpcOptionalFiniteNumber(params, 'limit');
    const beforeMessageId = readRpcOptionalString(params, 'beforeMessageId');
    const isRunning = Boolean(sessionHost?.isAgentRunning?.(agentId));
    const rawPending = sessionHost?.listPendingApprovals?.({
      projectId,
      agentId
    });
    const livePendingApprovals: PersistedPendingApproval[] | undefined = rawPending?.map(
      (item) => ({
        callId: item.callId,
        projectId: item.projectId,
        agentId: item.agentId,
        runId: item.runId,
        toolName: item.toolName,
        args: { ...item.args },
        requestedAt: item.requestedAt ?? Date.now()
      })
    );
    const livePendingChoices = sessionHost?.listPendingChoices?.({
      projectId,
      agentId
    });
    const effectiveApprovals =
      isRunning || (livePendingApprovals && livePendingApprovals.length > 0)
        ? livePendingApprovals
        : undefined;
    const effectiveChoices =
      isRunning || (livePendingChoices && livePendingChoices.length > 0)
        ? livePendingChoices
        : undefined;
    const liveAcpHandle = sessionHost?.getLiveAcpHandleOverlay?.(agentId);
    const agentSummary = orchestrator.store.getAgent(agentId);
    const history = orchestrator.getAgentHistory(projectId, agentId, {
      ...(limit !== undefined ? { limit: Math.floor(limit) } : {}),
      ...(beforeMessageId !== undefined ? { beforeMessageId } : {}),
      ...(effectiveApprovals !== undefined ? { livePendingApprovals: effectiveApprovals } : {}),
      ...(effectiveChoices !== undefined ? { livePendingChoices: effectiveChoices } : {}),
      ...(liveAcpHandle !== undefined ? { liveAcpHandle } : {})
    });
    return {
      ...history,
      ...(agentSummary ? { agentLifecycleState: agentSummary.lifecycleState } : {}),
      isRunning
    };
  });

  registerMethod('session.searchMessages', (params): SessionSearchMessagesRpcResult => {
    const query = typeof params.query === 'string' ? params.query : '';
    const projectId = readRpcOptionalString(params, 'projectId');
    const includeArchived = readRpcOptionalBoolean(params, 'includeArchived');
    const limit = readRpcOptionalFiniteNumber(params, 'limit');
    return orchestrator.searchMessages({
      query,
      ...(projectId !== undefined ? { projectId } : {}),
      ...(includeArchived !== undefined ? { includeArchived } : {}),
      ...(limit !== undefined ? { limit } : {})
    });
  });

  registerMethod(
    'session.extractFileAttachment',
    async (params): Promise<SessionExtractFileAttachmentRpcResult> =>
      extractSessionFileAttachment(orchestrator, params)
  );

  if (!sessionHost) {
    return;
  }

  registerMethod('session.send', async (params): Promise<SessionSendRpcResult> => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const agentId = readRpcRequiredString(params, 'agentId');
    const attachments = parseRpcImageAttachments(params);
    const fileAttachments = parseRpcFileAttachments(params);
    const referencedPeerAgentIds = readRpcOptionalStringArray(params, 'referencedPeerAgentIds');
    let prompt: string;
    if (
      (attachments && attachments.length > 0) ||
      (fileAttachments && fileAttachments.length > 0) ||
      (referencedPeerAgentIds && referencedPeerAgentIds.length > 0)
    ) {
      if (params.prompt === undefined || params.prompt === null) {
        prompt = '';
      } else if (typeof params.prompt === 'string') {
        prompt = params.prompt;
      } else {
        throw new OrchestratorValidationError('RPC parameter "prompt" must be a string.');
      }
    } else {
      prompt = readRpcRequiredString(params, 'prompt');
    }
    const runId = readRpcOptionalString(params, 'runId');
    const clientMessageId = readRpcOptionalString(params, 'clientMessageId');
    const activeSubPath = readRpcOptionalString(params, 'activeSubPath');
    const compactFocus = readRpcOptionalString(params, 'compactFocus');
    const reasoningEffort = readRpcOptionalReasoningEffort(params);
    const permissionMode = readRpcOptionalPermissionMode(params);

    let executionMode: ExecutionMode | undefined;
    if (params.executionMode !== undefined && params.executionMode !== null) {
      if (params.executionMode !== 'plan' && params.executionMode !== 'build') {
        throw new RpcInvalidParamsError(
          `RPC parameter "executionMode" must be "plan" or "build", got "${String(params.executionMode)}".`
        );
      }
      executionMode = params.executionMode;
    }

    let swarmMode: boolean | undefined;
    if (params.swarmMode !== undefined && params.swarmMode !== null) {
      if (typeof params.swarmMode !== 'boolean') {
        throw new OrchestratorValidationError('RPC parameter "swarmMode" must be a boolean.');
      }
      swarmMode = params.swarmMode;
    }

    let hardConstraints: string[] | undefined;
    if (params.hardConstraints !== undefined && params.hardConstraints !== null) {
      if (
        !Array.isArray(params.hardConstraints) ||
        !params.hardConstraints.every((item): item is string => typeof item === 'string')
      ) {
        throw new OrchestratorValidationError(
          'RPC parameter "hardConstraints" must be an array of strings.'
        );
      }
      hardConstraints = params.hardConstraints;
    }

    const sendParams: SessionSendRpcParams = {
      projectId,
      agentId,
      prompt,
      ...(runId !== undefined ? { runId } : {}),
      ...(clientMessageId !== undefined ? { clientMessageId } : {}),
      ...(hardConstraints !== undefined ? { hardConstraints } : {}),
      ...(activeSubPath !== undefined ? { activeSubPath } : {}),
      ...(compactFocus !== undefined ? { compactFocus } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(executionMode !== undefined ? { executionMode } : {}),
      ...(swarmMode !== undefined ? { swarmMode } : {}),
      ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
      ...(fileAttachments !== undefined && fileAttachments.length > 0
        ? { fileAttachments }
        : {}),
      ...(referencedPeerAgentIds !== undefined && referencedPeerAgentIds.length > 0
        ? { referencedPeerAgentIds }
        : {})
    };
    return sessionHost.sendPrompt(sendParams);
  });

  if (sessionHost.rewindToMessage) {
    const rewindFn = sessionHost.rewindToMessage.bind(sessionHost);
    registerMethod(
      'session.rewindToMessage',
      async (params): Promise<SessionRewindToMessageRpcResult> => {
        const agentId = readRpcRequiredString(params, 'agentId');
        const messageId = readRpcRequiredString(params, 'messageId');
        const projectId = readRpcOptionalString(params, 'projectId');
        const restoreFiles = readRpcOptionalBoolean(params, 'restoreFiles');
        return rewindFn({
          agentId,
          messageId,
          ...(projectId !== undefined ? { projectId } : {}),
          ...(restoreFiles !== undefined ? { restoreFiles } : {})
        });
      }
    );
  }

  if (sessionHost.compactSession) {
    const compactFn = sessionHost.compactSession.bind(sessionHost);
    registerMethod(
      'session.compact',
      async (params): Promise<SessionCompactRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcRequiredString(params, 'agentId');
        const focus = readRpcOptionalString(params, 'focus');
        return compactFn({
          projectId,
          agentId,
          ...(focus !== undefined ? { focus } : {})
        });
      }
    );
  }

  if (sessionHost.answerUserChoice) {
    const answerUserChoice = sessionHost.answerUserChoice.bind(sessionHost);
    registerMethod(
      'session.answerChoice',
      async (params): Promise<SessionAnswerChoiceRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcRequiredString(params, 'agentId');
        const runId = readRpcRequiredString(params, 'runId');
        const callId = readRpcRequiredString(params, 'callId');
        const selectedOptionIds = readRpcOptionalStringArray(params, 'selectedOptionIds') ?? [];
        const customText = readRpcOptionalString(params, 'customText');
        let cancelled: boolean | undefined;
        if (params.cancelled !== undefined && params.cancelled !== null) {
          if (typeof params.cancelled !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "cancelled" must be a boolean.');
          }
          cancelled = params.cancelled;
        }
        const answerParams: SessionAnswerChoiceRpcParams = {
          projectId,
          agentId,
          runId,
          callId,
          selectedOptionIds,
          ...(customText !== undefined ? { customText } : {}),
          ...(cancelled !== undefined ? { cancelled } : {})
        };
        return answerUserChoice(answerParams);
      }
    );
  }

  registerMethod(
    'session.approveTool',
    async (params): Promise<SessionApproveToolRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcRequiredString(params, 'agentId');
      const runId = readRpcRequiredString(params, 'runId');
      const callId = readRpcRequiredString(params, 'callId');
      if (typeof params.approved !== 'boolean') {
        throw new OrchestratorValidationError('RPC parameter "approved" must be a boolean.');
      }
      const feedback = readRpcOptionalString(params, 'feedback');
      let rememberForSession: boolean | undefined;
      if (params.rememberForSession !== undefined && params.rememberForSession !== null) {
        if (typeof params.rememberForSession !== 'boolean') {
          throw new OrchestratorValidationError(
            'RPC parameter "rememberForSession" must be a boolean.'
          );
        }
        rememberForSession = params.rememberForSession;
      }
      const allowDirectoryScope = readRpcOptionalString(params, 'allowDirectoryScope');

      const approveParams: SessionApproveToolRpcParams = {
        projectId,
        agentId,
        runId,
        callId,
        approved: params.approved,
        ...(feedback !== undefined ? { feedback } : {}),
        ...(rememberForSession !== undefined ? { rememberForSession } : {}),
        ...(allowDirectoryScope !== undefined ? { allowDirectoryScope } : {})
      };
      const result = await sessionHost.resolveToolApproval(approveParams);
      emitRuntimeEvent(DIAGNOSTIC_EVENTS.APPROVAL_DECISION, {
        decision: params.approved ? 'approved' : 'denied',
        rememberForSession: Boolean(rememberForSession)
      });
      return result;
    }
  );

  registerMethod('session.abort', async (params): Promise<SessionAbortRpcResult> => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const agentId = readRpcRequiredString(params, 'agentId');
    const runId = readRpcOptionalString(params, 'runId');
    const abortParams: SessionAbortRpcParams = {
      projectId,
      agentId,
      ...(runId !== undefined ? { runId } : {})
    };
    return sessionHost.abortAgent(abortParams);
  });

  if (sessionHost.runSideChat) {
    const runSideChat = sessionHost.runSideChat.bind(sessionHost);
    registerMethod(
      'session.sideChat',
      async (params): Promise<SessionSideChatRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const parentAgentId = readRpcRequiredString(params, 'parentAgentId');
        const prompt = readRpcRequiredString(params, 'prompt');
        const modelId = readRpcOptionalString(params, 'modelId');
        const reasoningEffort = readRpcOptionalReasoningEffort(params);

        let history: SideChatMessageItem[] | undefined;
        if (params.history !== undefined && params.history !== null) {
          if (!Array.isArray(params.history)) {
            throw new OrchestratorValidationError(
              'RPC parameter "history" must be an array of { role, text } messages.'
            );
          }
          history = params.history.map((entry, idx) => {
            if (
              !isRecord(entry) ||
              (entry.role !== 'user' && entry.role !== 'assistant') ||
              typeof entry.text !== 'string'
            ) {
              throw new OrchestratorValidationError(
                `RPC parameter "history[${idx}]" must have role user|assistant and string text.`
              );
            }
            return {
              role: entry.role,
              text: entry.text
            };
          });
        }

        const sideChatParams: SessionSideChatRpcParams = {
          projectId,
          parentAgentId,
          prompt,
          ...(history !== undefined ? { history } : {}),
          ...(modelId !== undefined && modelId.trim().length > 0
            ? { modelId: modelId.trim() }
            : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
        };
        return runSideChat(sideChatParams);
      }
    );
  }
}
