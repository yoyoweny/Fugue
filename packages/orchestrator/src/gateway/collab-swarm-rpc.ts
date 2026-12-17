import type {
  SwarmGetSessionRpcResult,
  SwarmGetWorkerMessagesRpcResult,
  SwarmStopAllRpcResult
} from '@fugue/protocol';
import type {
  CreateTaskParams,
  FormOrUpdateCollabGroupParams,
  LocalWorkspaceOrchestrator,
  PostBoardMessageParams,
  StallWatchdog,
  UpdateTaskStatusParams
} from '../orchestrator.js';
import { readRpcOptionalFiniteNumber, readRpcRequiredString } from '../rpc/rpc-utils.js';
import type { GatewaySwarmController, RpcMethodHandler } from './types.js';

export interface CollabSwarmRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  watchdog: StallWatchdog;
  swarmEngine?: GatewaySwarmController;
}

export function registerCollabAndSwarmRpcMethods(ctx: CollabSwarmRpcRegistrationContext): void {
  const { registerMethod, orchestrator, watchdog, swarmEngine } = ctx;

  registerMethod('collab.formOrUpdateGroup', async (params) =>
    orchestrator.formOrUpdateCollabGroup(params as unknown as FormOrUpdateCollabGroupParams)
  );

  registerMethod('collab.listGroups', async (params) => {
    const projectId = String(params.projectId ?? '');
    const status =
      params.status === 'active' || params.status === 'archived' ? params.status : undefined;
    return orchestrator.listProjectCollabGroups(projectId, status);
  });

  registerMethod('collab.listMembers', async (params) => {
    const groupId = String(params.groupId ?? '');
    return orchestrator.listCollabGroupMembers(groupId);
  });

  registerMethod('collab.createTask', async (params) =>
    orchestrator.createTask(params as unknown as CreateTaskParams)
  );

  registerMethod('collab.updateTaskStatus', async (params) =>
    orchestrator.updateTaskStatus(params as unknown as UpdateTaskStatusParams)
  );

  registerMethod('collab.listTasks', async (params) => {
    const groupId = String(params.groupId ?? '');
    return orchestrator.listGroupTasks(groupId);
  });

  registerMethod('collab.postBoard', async (params) =>
    orchestrator.postBoardMessage(params as unknown as PostBoardMessageParams)
  );

  registerMethod('collab.readUnreadBoard', async (params) => {
    const groupId = String(params.groupId ?? '');
    const agentId = String(params.agentId ?? '');
    const advanceCursor = params.advanceCursor !== false;
    return orchestrator.readUnreadBoardMessages(groupId, agentId, advanceCursor);
  });

  registerMethod('collab.listBoardMessages', (params) => {
    const groupId = readRpcRequiredString(params, 'groupId');
    const afterSeq = readRpcOptionalFiniteNumber(params, 'afterSeq');
    const limit = readRpcOptionalFiniteNumber(params, 'limit');
    return orchestrator.listGroupBoardMessages(groupId, {
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(limit !== undefined ? { limit } : {})
    });
  });

  registerMethod('collab.checkStalledGroups', async (params) => {
    const projectId = typeof params.projectId === 'string' ? params.projectId : undefined;
    return watchdog.checkStalledGroups(projectId);
  });

  registerMethod('swarm.getSession', (params): SwarmGetSessionRpcResult => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const agentId = readRpcRequiredString(params, 'agentId');
    const swarm = swarmEngine?.getSessionForAgent(projectId, agentId) ?? null;
    return { swarm };
  });

  registerMethod('swarm.stopAll', async (params): Promise<SwarmStopAllRpcResult> => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const coordinatorAgentId = readRpcRequiredString(params, 'coordinatorAgentId');
    if (!swarmEngine) {
      return { ok: false, swarm: null };
    }
    const swarm = await swarmEngine.stopAll(projectId, coordinatorAgentId);
    return {
      ok: swarm !== null,
      swarm
    };
  });

  registerMethod('swarm.getWorkerMessages', (params): SwarmGetWorkerMessagesRpcResult => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const workerAgentId = readRpcRequiredString(params, 'workerAgentId');
    const limit = readRpcOptionalFiniteNumber(params, 'limit');
    const history = orchestrator.getAgentHistory(projectId, workerAgentId, {
      ...(limit !== undefined ? { limit: Math.floor(limit) } : {})
    });
    return {
      workerAgentId,
      messages: history.messages
    };
  });
}
