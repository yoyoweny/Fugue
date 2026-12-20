import type { SwarmSessionSnapshot } from '@fugue/protocol';
import { persistedItemsToChatMessages } from '../helpers/message-hydration';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { ChatTurnMessage } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export function toggleSwarmMode(
  ctx: WorkbenchStoreContext,
  agentId?: string,
  enabled?: boolean
): void {
  const state = ctx.getState();
  if (!agentId && state.newChatDraft !== null) {
    ctx.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      const nextEnabled = enabled !== undefined ? enabled : !Boolean(prev.newChatDraft.swarmMode);
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          swarmMode: nextEnabled
        }
      };
    });
    return;
  }

  const targetAgentId = agentId ?? state.activeAgentId;
  if (!targetAgentId) {
    return;
  }
  const nextEnabled =
    enabled !== undefined ? enabled : !Boolean(ownRecordGet(state.swarmModeByAgent, targetAgentId));
  ctx.setState((prev) => ({
    ...prev,
    swarmModeByAgent: withOwnRecordValue(prev.swarmModeByAgent, targetAgentId, nextEnabled)
  }));
}

export async function refreshSwarmSession(
  ctx: WorkbenchStoreContext,
  agentId?: string
): Promise<SwarmSessionSnapshot | null> {
  const state = ctx.getState();
  const targetAgentId = agentId ?? state.activeAgentId;
  if (!targetAgentId) {
    return null;
  }
  const agent = state.agents.find((a) => a.agentId === targetAgentId);
  if (!agent) {
    return ownRecordGet(state.swarmSessionsByAgent, targetAgentId) ?? null;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.getSwarmSession({
        projectId: agent.projectId,
        agentId: agent.agentId
      });
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return res.swarm;
      }
      ctx.setState((prev) => ({
        ...prev,
        swarmSessionsByAgent: res.swarm
          ? withOwnRecordValue(prev.swarmSessionsByAgent, agent.agentId, res.swarm)
          : omitRecordKey(prev.swarmSessionsByAgent, agent.agentId)
      }));
      return res.swarm;
    } catch {
      return ownRecordGet(ctx.getState().swarmSessionsByAgent, targetAgentId) ?? null;
    }
  }

  return ownRecordGet(state.swarmSessionsByAgent, targetAgentId) ?? null;
}

export async function stopSwarm(ctx: WorkbenchStoreContext, agentId?: string): Promise<void> {
  const state = ctx.getState();
  const targetAgentId = agentId ?? state.activeAgentId;
  if (!targetAgentId) {
    return;
  }
  const existing = ownRecordGet(state.swarmSessionsByAgent, targetAgentId);
  const agent = state.agents.find((a) => a.agentId === targetAgentId);
  const projectId = existing?.projectId ?? agent?.projectId;
  if (!projectId) {
    return;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.stopSwarm({
      projectId,
      coordinatorAgentId: targetAgentId
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    ctx.setState((prev) => {
      const current = ownRecordGet(prev.swarmSessionsByAgent, targetAgentId);
      const nextSwarm =
        res.swarm ??
        (current
          ? {
              ...current,
              status: 'stopped' as const,
              workers: current.workers.map((w) =>
                w.state === 'working' || w.state === 'waiting'
                  ? { ...w, state: 'stopped' as const }
                  : w
              ),
              updatedAt: Date.now()
            }
          : undefined);
      return {
        ...prev,
        swarmSessionsByAgent: nextSwarm
          ? withOwnRecordValue(prev.swarmSessionsByAgent, targetAgentId, nextSwarm)
          : prev.swarmSessionsByAgent
      };
    });
    return;
  }

  if (existing) {
    ctx.setState((prev) => {
      const current = ownRecordGet(prev.swarmSessionsByAgent, targetAgentId);
      if (!current) {
        return prev;
      }
      return {
        ...prev,
        swarmSessionsByAgent: withOwnRecordValue(prev.swarmSessionsByAgent, targetAgentId, {
          ...current,
          status: 'stopped',
          workers: current.workers.map((w) =>
            w.state === 'working' || w.state === 'waiting'
              ? { ...w, state: 'stopped' as const }
              : w
          ),
          updatedAt: Date.now()
        })
      };
    });
  }
}

export async function loadSwarmWorkerMessages(
  ctx: WorkbenchStoreContext,
  workerAgentId: string,
  projectId?: string
): Promise<ChatTurnMessage[]> {
  const cleanWorkerId = workerAgentId.trim();
  if (!cleanWorkerId) {
    return [];
  }

  const state = ctx.getState();
  let resolvedProjectId = projectId?.trim();
  if (!resolvedProjectId) {
    const owningSwarm = Object.values(state.swarmSessionsByAgent).find((swarm) =>
      swarm.workers.some((w) => w.agentId === cleanWorkerId)
    );
    resolvedProjectId = owningSwarm?.projectId;
  }
  if (!resolvedProjectId) {
    const activeAgent = state.agents.find((a) => a.agentId === state.activeAgentId);
    resolvedProjectId = activeAgent?.projectId || state.activeProjectId || GENERAL_PROJECT_ID;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.getSwarmWorkerMessages({
      projectId: resolvedProjectId,
      workerAgentId: cleanWorkerId
    });
    const mapped = persistedItemsToChatMessages(res.messages);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return mapped;
    }
    ctx.setState((prev) => ({
      ...prev,
      swarmWorkerMessagesByAgent: withOwnRecordValue(
        prev.swarmWorkerMessagesByAgent,
        cleanWorkerId,
        mapped
      )
    }));
    return mapped;
  }

  return ownRecordGet(state.swarmWorkerMessagesByAgent, cleanWorkerId) ?? [];
}

export async function postHumanBoardMessage(
  ctx: WorkbenchStoreContext,
  groupId: string,
  content: string,
  mentions: string[]
): Promise<void> {
  const trimmed = content.trim();
  if (!trimmed) {
    return;
  }

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.postBoardMessage({
      groupId,
      mentions,
      content: trimmed
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    ctx.setState((prev) => ({
      ...prev,
      boardMessages: [
        ...prev.boardMessages.filter(
          (m) => !(m.groupId === res.message.groupId && m.msgSeq === res.message.msgSeq)
        ),
        res.message
      ].sort((a, b) => a.msgSeq - b.msgSeq)
    }));
    return;
  }

  const nextSeq =
    state.boardMessages.reduce((max, item) => Math.max(max, item.msgSeq), 0) + 1;
  const msg = {
    msgSeq: nextSeq,
    groupId,
    mentions,
    content: trimmed,
    createdAt: Date.now()
  };

  ctx.setState((prev) => ({
    ...prev,
    boardMessages: [...prev.boardMessages, msg]
  }));
}
