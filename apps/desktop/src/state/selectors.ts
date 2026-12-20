import { useRef, useSyncExternalStore } from 'react';
import type {
  AgentInstanceSummary,
  AgentPlanSnapshot,
  ExecutionMode,
  ReasoningEffortLevel
} from '@fugue/protocol';
import { ownRecordGet } from './helpers/preferences-storage';
import type { ChatTurnMessage } from './workbench-types';
import type { AgentRunActivity, WorkbenchState } from './slices/types';

export interface SubscribableWorkbenchStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => WorkbenchState;
}

const EMPTY_AGENT_MESSAGES: readonly ChatTurnMessage[] = Object.freeze([]);

/**
 * Fine-grained React 19 `useSyncExternalStore` selector hook.
 * Caches the previous selected value using `isEqual` (defaults to `Object.is`) so components
 * only re-render when their own selected slice changes — immune to background agent chatter.
 */
export function useWorkbenchSelector<T>(
  store: SubscribableWorkbenchStore,
  selector: (state: WorkbenchState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  const cacheRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T
  });

  const getSelectedSnapshot = (): T => {
    const next = selector(store.getSnapshot());
    if (cacheRef.current.initialized && isEqual(cacheRef.current.value, next)) {
      return cacheRef.current.value;
    }
    cacheRef.current.initialized = true;
    cacheRef.current.value = next;
    return next;
  };

  return useSyncExternalStore(store.subscribe, getSelectedSnapshot, getSelectedSnapshot);
}

/**
 * Selects only the isolated message array for a single agent (`messagesByAgentId[agentId]`).
 * Returns a frozen empty array when the agent has no messages, preserving strict `===`
 * referential stability while background agents stream tokens.
 */
export function useAgentMessages(
  store: SubscribableWorkbenchStore,
  agentId?: string
): readonly ChatTurnMessage[] {
  return useWorkbenchSelector(store, (state) => {
    const targetId = agentId ?? state.activeAgentId;
    if (!targetId) {
      return EMPTY_AGENT_MESSAGES;
    }
    return ownRecordGet(state.messagesByAgentId, targetId) ?? EMPTY_AGENT_MESSAGES;
  });
}

export interface ActiveAgentStateSlice {
  activeAgentId: string;
  activeProjectId: string;
  agent: AgentInstanceSummary | undefined;
  activity: AgentRunActivity | undefined;
  executionMode: ExecutionMode;
  swarmMode: boolean;
  reasoningEffort: ReasoningEffortLevel;
  activePlan: AgentPlanSnapshot | undefined;
}

function shallowEqualActiveAgentState(
  a: ActiveAgentStateSlice,
  b: ActiveAgentStateSlice
): boolean {
  return (
    a.activeAgentId === b.activeAgentId &&
    a.activeProjectId === b.activeProjectId &&
    a.agent === b.agent &&
    a.activity === b.activity &&
    a.executionMode === b.executionMode &&
    a.swarmMode === b.swarmMode &&
    a.reasoningEffort === b.reasoningEffort &&
    a.activePlan === b.activePlan
  );
}

/**
 * Selects the focused agent's metadata, activity, Plan -> Build execution mode, reasoning
 * effort, swarm toggle, and active plan without re-rendering on background agent updates.
 */
export function useActiveAgentState(store: SubscribableWorkbenchStore): ActiveAgentStateSlice {
  return useWorkbenchSelector(
    store,
    (state) => {
      const id = state.activeAgentId;
      const agent = id ? state.agents.find((a) => a.agentId === id) : undefined;
      return {
        activeAgentId: id,
        activeProjectId: state.activeProjectId,
        agent,
        activity: id ? ownRecordGet(state.agentActivityById, id) : undefined,
        executionMode: (id ? ownRecordGet(state.executionModeByAgent, id) : undefined) ?? 'build',
        swarmMode: Boolean(id ? ownRecordGet(state.swarmModeByAgent, id) : false),
        reasoningEffort:
          (id ? ownRecordGet(state.reasoningEffortByAgent, id) : undefined) ??
          agent?.reasoningEffort ??
          'default',
        activePlan: id ? ownRecordGet(state.activePlanByAgent, id) : undefined
      };
    },
    shallowEqualActiveAgentState
  );
}
