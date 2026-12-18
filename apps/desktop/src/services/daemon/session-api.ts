import type {
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember,
  CollabListBoardMessagesRpcParams,
  ExecutionMode,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionCompactRpcParams,
  SessionCompactRpcResult,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult,
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SessionSideChatRpcParams,
  SessionSideChatRpcResult,
  SessionSubscribeRpcParams,
  SessionSubscribeRpcResult,
  SwarmGetSessionRpcParams,
  SwarmGetSessionRpcResult,
  SwarmGetWorkerMessagesRpcParams,
  SwarmGetWorkerMessagesRpcResult,
  SwarmStopAllRpcParams,
  SwarmStopAllRpcResult
} from '@fugue/protocol';
import { ABORT_RPC_TIMEOUT_MS, type DaemonRpcCaller } from './types';

export function createSessionApi(call: DaemonRpcCaller) {
  const sendSessionPrompt = (
    params: SessionSendRpcParams & { executionMode?: ExecutionMode },
    signal?: AbortSignal
  ): Promise<SessionSendRpcResult> => {
    const payload: SessionSendRpcParams =
      params.executionMode !== undefined
        ? { ...params, executionMode: params.executionMode }
        : params;
    return call('session.send', payload, signal);
  };

  return {
    listCollabGroups(
      projectId: string,
      status?: 'active' | 'archived',
      signal?: AbortSignal
    ): Promise<CollabGroup[]> {
      return call('collab.listGroups', { projectId, ...(status ? { status } : {}) }, signal);
    },

    listCollabMembers(groupId: string, signal?: AbortSignal): Promise<CollabGroupMember[]> {
      return call('collab.listMembers', { groupId }, signal);
    },

    listGroupTasks(groupId: string, signal?: AbortSignal): Promise<BlackboardTask[]> {
      return call('collab.listTasks', { groupId }, signal);
    },

    listBoardMessages(
      params: CollabListBoardMessagesRpcParams,
      signal?: AbortSignal
    ): Promise<BoardMessage[]> {
      return call('collab.listBoardMessages', params, signal);
    },

    postBoardMessage(
      params: {
        groupId: string;
        authorAgentId?: string;
        mentions?: string[];
        relatedTaskId?: string;
        content: string;
      },
      signal?: AbortSignal
    ): Promise<{ message: BoardMessage; mentionedAgentIds: string[] }> {
      return call('collab.postBoard', params, signal);
    },

    subscribeReplay(
      params: SessionSubscribeRpcParams,
      signal?: AbortSignal
    ): Promise<SessionSubscribeRpcResult> {
      return call('session.subscribe', params, signal);
    },

    getSessionHistory(
      params: SessionGetHistoryRpcParams,
      signal?: AbortSignal
    ): Promise<SessionGetHistoryRpcResult> {
      return call('session.getHistory', params, signal);
    },

    sendSessionPrompt,

    sendPrompt(
      params: SessionSendRpcParams & { executionMode?: ExecutionMode },
      signal?: AbortSignal
    ): Promise<SessionSendRpcResult> {
      return sendSessionPrompt(params, signal);
    },

    approveTool(
      params: SessionApproveToolRpcParams & { allowDirectoryScope?: string },
      signal?: AbortSignal
    ): Promise<SessionApproveToolRpcResult> {
      const payload: SessionApproveToolRpcParams =
        params.allowDirectoryScope !== undefined
          ? { ...params, allowDirectoryScope: params.allowDirectoryScope }
          : params;
      return call('session.approveTool', payload, signal);
    },

    abortSession(
      params: SessionAbortRpcParams,
      signal?: AbortSignal
    ): Promise<SessionAbortRpcResult> {
      return call('session.abort', params, signal, ABORT_RPC_TIMEOUT_MS);
    },

    rewindToMessage(
      params: SessionRewindToMessageRpcParams,
      signal?: AbortSignal
    ): Promise<SessionRewindToMessageRpcResult> {
      return call('session.rewindToMessage', params, signal);
    },

    runSideChat(
      params: SessionSideChatRpcParams,
      signal?: AbortSignal
    ): Promise<SessionSideChatRpcResult> {
      return call('session.sideChat', params, signal, 120_000);
    },

    answerUserChoice(
      params: SessionAnswerChoiceRpcParams,
      signal?: AbortSignal
    ): Promise<SessionAnswerChoiceRpcResult> {
      return call('session.answerChoice', params, signal);
    },

    getSwarmSession(
      params: SwarmGetSessionRpcParams,
      signal?: AbortSignal
    ): Promise<SwarmGetSessionRpcResult> {
      return call('swarm.getSession', params, signal);
    },

    stopSwarm(
      params: SwarmStopAllRpcParams,
      signal?: AbortSignal
    ): Promise<SwarmStopAllRpcResult> {
      return call('swarm.stopAll', params, signal);
    },

    getSwarmWorkerMessages(
      params: SwarmGetWorkerMessagesRpcParams,
      signal?: AbortSignal
    ): Promise<SwarmGetWorkerMessagesRpcResult> {
      return call('swarm.getWorkerMessages', params, signal);
    },

    compactSession(
      params: SessionCompactRpcParams,
      signal?: AbortSignal
    ): Promise<SessionCompactRpcResult> {
      return call('session.compact', params, signal, 90_000);
    },

    searchSessionMessages(
      params: SessionSearchMessagesRpcParams,
      signal?: AbortSignal
    ): Promise<SessionSearchMessagesRpcResult> {
      return call('session.searchMessages', params, signal);
    },

    extractFileAttachment(
      params: SessionExtractFileAttachmentRpcParams,
      signal?: AbortSignal
    ): Promise<SessionExtractFileAttachmentRpcResult> {
      return call('session.extractFileAttachment', params, signal, 60_000);
    }
  };
}

export type DaemonSessionApi = ReturnType<typeof createSessionApi>;
