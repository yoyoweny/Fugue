import type { UserChoiceHandler } from '@fugue/core';
import type {
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  TraceRecorder,
  UserChoiceAnswer,
  UserChoiceRequest
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  makeInteractionKey,
  type InteractionRegistryDeps,
  type PendingChoiceEntry
} from './types.js';

export class ChoiceManager {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly trace: TraceRecorder;
  private readonly nowFn: () => number;
  private readonly pendingChoices = new Map<string, PendingChoiceEntry>();

  constructor(deps: InteractionRegistryDeps) {
    this.orchestrator = deps.orchestrator;
    this.trace = deps.trace;
    this.nowFn = deps.now;
  }

  closeAll(): void {
    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
    }
    this.pendingChoices.clear();
  }

  cancelForAgent(agentId: string): void {
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (entry.request.agentId !== agentId) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
      this.pendingChoices.delete(key);
    }
  }

  hasPendingForAgents(idSet: ReadonlySet<string>): boolean {
    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled && idSet.has(entry.request.agentId)) {
        return true;
      }
    }
    return false;
  }

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    const out: UserChoiceRequest[] = [];
    for (const entry of this.pendingChoices.values()) {
      if (entry.settled) {
        continue;
      }
      if (filter?.projectId !== undefined && entry.request.projectId !== filter.projectId) {
        continue;
      }
      if (filter?.agentId !== undefined && entry.request.agentId !== filter.agentId) {
        continue;
      }
      out.push({
        ...entry.request,
        options: entry.request.options.map((opt) => ({ ...opt }))
      });
    }
    return out;
  }

  ensurePendingChoiceEntry(req: UserChoiceRequest, runSignal: AbortSignal): PendingChoiceEntry {
    const key = makeInteractionKey(req.projectId, req.agentId, req.runId, req.callId);
    const existing = this.pendingChoices.get(key);
    if (existing) {
      return existing;
    }

    let resolveFn!: (answer: UserChoiceAnswer) => void;
    const promise = new Promise<UserChoiceAnswer>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingChoiceEntry = {
      key,
      request: req,
      promise,
      resolve: resolveFn,
      settled: false
    };

    const onAbort = (): void => {
      if (entry.settled) {
        return;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      this.pendingChoices.delete(key);
      entry.resolve({ selectedOptionIds: [], cancelled: true });
    };

    if (runSignal.aborted) {
      onAbort();
      return entry;
    }

    runSignal.addEventListener('abort', onAbort, { once: true });
    entry.cleanupAbort = () => {
      runSignal.removeEventListener('abort', onAbort);
    };

    this.pendingChoices.set(key, entry);
    return entry;
  }

  createUserChoiceHandler(runSignal: AbortSignal): UserChoiceHandler {
    return async (req: UserChoiceRequest): Promise<UserChoiceAnswer> => {
      const entry = this.ensurePendingChoiceEntry(req, runSignal);
      if (!entry.settled) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
      }
      return entry.promise;
    };
  }

  async answerUserChoice(
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    const key = makeInteractionKey(params.projectId, params.agentId, params.runId, params.callId);
    const entry = this.pendingChoices.get(key);
    if (!entry || entry.settled) {
      return {
        ok: false,
        callId: params.callId,
        ...(params.cancelled ? { cancelled: true } : {})
      };
    }

    entry.settled = true;
    entry.cleanupAbort?.();
    this.pendingChoices.delete(key);

    await this.orchestrator.updateAgentLifecycleState(params.agentId, 'WORKING');

    const answer: UserChoiceAnswer = {
      selectedOptionIds: [...params.selectedOptionIds],
      ...(params.customText !== undefined ? { customText: params.customText } : {}),
      ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
    };
    entry.resolve(answer);

    return {
      ok: true,
      callId: params.callId,
      ...(params.cancelled ? { cancelled: true } : {})
    };
  }

  /**
   * v0.6.3: Resolves and removes all unsettled in-memory pending user choices for
   * `(projectId, agentId)` with `{ selectedOptionIds: [], customText }` when the user
   * submits a direct prompt in the main composer (`session.send`), allowing the waiting
   * `ask_user_choice` call to continue immediately without deadlock.
   */
  async supersedePendingChoicesForAgent(
    projectId: string,
    agentId: string,
    customText: string
  ): Promise<UserChoiceRequest[]> {
    const superseded: UserChoiceRequest[] = [];
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (entry.request.projectId !== projectId || entry.request.agentId !== agentId) {
        continue;
      }
      this.pendingChoices.delete(key);
      if (entry.settled) {
        continue;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      superseded.push(entry.request);
      entry.resolve({
        selectedOptionIds: [],
        ...(customText.length > 0 ? { customText } : {})
      });
    }
    if (superseded.length > 0) {
      await this.orchestrator.updateAgentLifecycleState(agentId, 'WORKING').catch(() => {});
    }
    return superseded;
  }

  async cleanupPendingChoicesForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
        if (!alreadyEmittedCallIds?.has(entry.request.callId)) {
          try {
            const resolvedEvent = this.orchestrator.recordEvent({
              projectId,
              agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: this.nowFn(),
              payload: {
                type: 'interaction.choice_resolved',
                callId: entry.request.callId,
                selectedOptionIds: [],
                cancelled: true
              }
            });
            await this.trace.appendEvent(resolvedEvent).catch(() => {});
          } catch {
            // Best-effort broadcast if project/agent was concurrently deleted.
          }
        }
      }
      this.pendingChoices.delete(key);
    }
  }
}
