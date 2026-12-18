import type { SideChatMessageItem } from '@fugue/protocol';
import { generateClientId } from '../helpers/interaction-and-utils';
import { omitRecordKey } from '../helpers/preferences-storage';
import type { SideChatTurn } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';

export async function sendSideChatPrompt(
  ctx: WorkbenchStoreContext,
  agentId: string,
  prompt: string
): Promise<void> {
  const trimmed = prompt.trim();
  const state = ctx.getState();
  if (!trimmed || state.sideChatBusyByAgent[agentId]) {
    return;
  }
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent) {
    return;
  }

  const priorTurns = state.sideChatByAgent[agentId] ?? [];
  const history: SideChatMessageItem[] = priorTurns.map((turn) => ({
    role: turn.role,
    text: turn.text
  }));
  const userTurn: SideChatTurn = {
    id: generateClientId('side-u'),
    role: 'user',
    text: trimmed,
    createdAt: Date.now()
  };

  ctx.setState((prev) => ({
    ...prev,
    sideChatByAgent: {
      ...prev.sideChatByAgent,
      [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), userTurn]
    },
    sideChatBusyByAgent: {
      ...prev.sideChatBusyByAgent,
      [agentId]: true
    }
  }));

  try {
    const client = ctx.getClient();
    if (ctx.getState().connectionMode === 'live' && client) {
      const effort = ctx.getState().reasoningEffortByAgent[agentId] ?? agent.reasoningEffort;
      const res = await client.runSideChat({
        projectId: agent.projectId,
        parentAgentId: agent.agentId,
        prompt: trimmed,
        history,
        modelId: agent.modelId,
        ...(effort !== undefined ? { reasoningEffort: effort } : {})
      });
      const assistantTurn: SideChatTurn = {
        id: generateClientId('side-a'),
        role: 'assistant',
        text: res.text,
        ...(res.thinking ? { thinking: res.thinking } : {}),
        modelId: res.modelId,
        createdAt: Date.now()
      };
      ctx.setState((prev) => ({
        ...prev,
        sideChatByAgent: {
          ...prev.sideChatByAgent,
          [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), assistantTurn]
        }
      }));
    } else {
      const assistantTurn: SideChatTurn = {
        id: generateClientId('side-a'),
        role: 'assistant',
        text: `Side-chat summary for "${trimmed}": context stays isolated from the main thread. Click "Insert summary to main chat" whenever you want to bring findings back.`,
        modelId: agent.modelId,
        createdAt: Date.now()
      };
      ctx.setState((prev) => ({
        ...prev,
        sideChatByAgent: {
          ...prev.sideChatByAgent,
          [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), assistantTurn]
        }
      }));
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const errorTurn: SideChatTurn = {
      id: generateClientId('side-err'),
      role: 'assistant',
      text: `Side chat error: ${detail}`,
      createdAt: Date.now()
    };
    ctx.setState((prev) => ({
      ...prev,
      sideChatByAgent: {
        ...prev.sideChatByAgent,
        [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), errorTurn]
      }
    }));
  } finally {
    ctx.setState((prev) => ({
      ...prev,
      sideChatBusyByAgent: {
        ...prev.sideChatBusyByAgent,
        [agentId]: false
      }
    }));
  }
}

export function clearSideChat(ctx: WorkbenchStoreContext, agentId: string): void {
  ctx.setState((prev) => ({
    ...prev,
    sideChatByAgent: omitRecordKey(prev.sideChatByAgent, agentId)
  }));
}
