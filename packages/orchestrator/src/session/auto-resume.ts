import type {
  AgentInstanceSummary,
  ChatImageAttachment,
  ContentBlock,
  ExecutionPermissionMode,
  ProjectWorkspace
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  AUTO_RESUME_PROMPT_PREFIX,
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  type InterruptedAgentClaim
} from '../store.js';
import { extractCanonicalMessageText } from './message-helpers.js';
import {
  AUTO_RESUME_CONTINUATION_PROMPT,
  MAX_AUTO_RESUME_AGE_MS,
  type ActiveRunState,
  type AgentSessionState,
  type AutoResumeInterruptedAgentsOptions,
  type AutoResumeInterruptedAgentsResult,
  type LaunchRunParams
} from './types.js';

export interface AutoResumeDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly nowFn: () => number;
  readonly isClosed: () => boolean;
  readonly isAgentRunning: (agentId: string) => boolean;
  readonly resolveCallerEffectivePermissionMode: (agentId: string) => ExecutionPermissionMode;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly launchRun: (
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    params: LaunchRunParams
  ) => ActiveRunState;
  readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
}

/**
 * v0.5.2: Automatically resumes eligible agents that were actively running (`WORKING`, or
 * `AWAITING_APPROVAL` under `auto`/`full_auto`) shortly before an in-app update or daemon
 * restart, healing any interrupted tool calls and continuing without creating fake user bubbles.
 */
export async function runAutoResumeInterruptedAgents(
  deps: AutoResumeDeps,
  claims: readonly InterruptedAgentClaim[],
  options?: AutoResumeInterruptedAgentsOptions
): Promise<AutoResumeInterruptedAgentsResult> {
  const resumedAgentIds: string[] = [];
  const skippedAgentIds: string[] = [];
  const runIdsByAgentId: Record<string, string> = {};
  const maxAgeMs = options?.maxAgeMs ?? MAX_AUTO_RESUME_AGE_MS;

  for (const claim of claims) {
    const agentId = claim.agent.agentId;
    if (deps.isClosed()) {
      skippedAgentIds.push(agentId);
      continue;
    }

    const latestAgent = deps.orchestrator.store.getAgent(agentId);
    const project = latestAgent
      ? deps.orchestrator.store.getProject(latestAgent.projectId)
      : undefined;
    if (!latestAgent || !project) {
      skippedAgentIds.push(agentId);
      continue;
    }

    if (latestAgent.lifecycleState !== 'WAITING' || deps.isAgentRunning(agentId)) {
      skippedAgentIds.push(agentId);
      continue;
    }

    const effectivePermMode = deps.resolveCallerEffectivePermissionMode(agentId);
    const eligibleState =
      claim.previousLifecycleState === 'WORKING' ||
      (claim.previousLifecycleState === 'AWAITING_APPROVAL' &&
        (effectivePermMode === 'auto' || effectivePermMode === 'full_auto'));
    if (!eligibleState) {
      skippedAgentIds.push(agentId);
      continue;
    }

    const session = deps.getOrCreateSession(agentId);
    if (session.messages.length > 0) {
      const healed = healInterruptedToolCalls(session.messages);
      if (healed.repairedCount > 0) {
        session.messages = healed.messages;
        try {
          deps.orchestrator.store.replaceAgentMessages({
            projectId: project.projectId,
            agentId,
            messages: session.messages
          });
        } catch {
          // Best-effort persistence
        }
      }
    }

    if (session.messages.length === 0) {
      skippedAgentIds.push(agentId);
      continue;
    }

    const lastMsg = session.messages[session.messages.length - 1];
    const latestActivityAt = claim.latestMessageCreatedAt ?? lastMsg?.createdAt;
    if (latestActivityAt === undefined || deps.nowFn() - latestActivityAt > maxAgeMs) {
      skippedAgentIds.push(agentId);
      continue;
    }

    if (options?.canRunModel && !options.canRunModel(latestAgent)) {
      skippedAgentIds.push(agentId);
      continue;
    }

    while (session.messages.length > 0) {
      const tail = session.messages[session.messages.length - 1];
      if (
        tail &&
        tail.role === 'user' &&
        extractCanonicalMessageText(tail).startsWith(AUTO_RESUME_PROMPT_PREFIX)
      ) {
        session.messages.pop();
      } else {
        break;
      }
    }

    if (session.messages.length === 0) {
      skippedAgentIds.push(agentId);
      continue;
    }

    const tailMsg = session.messages[session.messages.length - 1];
    const tailText = tailMsg && tailMsg.role === 'user' ? extractCanonicalMessageText(tailMsg) : '';
    const hasUnansweredRealUserPrompt =
      Boolean(tailMsg && tailMsg.role === 'user') && !isInternalSystemUserPromptText(tailText);

    let activeRun: ActiveRunState;
    if (hasUnansweredRealUserPrompt && tailMsg) {
      const tailAttachments: ChatImageAttachment[] = tailMsg.blocks
        .filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image')
        .map((b) => ({
          mimeType: b.mimeType as ChatImageAttachment['mimeType'],
          dataBase64: b.dataBase64,
          ...(b.fileName !== undefined ? { fileName: b.fileName } : {}),
          ...(b.width !== undefined ? { width: b.width } : {}),
          ...(b.height !== undefined ? { height: b.height } : {})
        }));
      const existingEvents = deps.orchestrator.store.listAgentEvents(project.projectId, agentId, {
        excludeDeltas: true
      });
      const alreadyRecordedUserEvent = existingEvents.some(
        (ev) => ev.payload.type === 'message.user' && ev.payload.messageId === tailMsg.id
      );
      activeRun = deps.launchRun(project, latestAgent, {
        projectId: project.projectId,
        agentId,
        prompt: tailText,
        ...(tailAttachments.length > 0 ? { attachments: tailAttachments } : {}),
        clientMessageId: tailMsg.id,
        userMessageSource: 'user',
        suppressUserMessageEvent: alreadyRecordedUserEvent
      });
    } else {
      activeRun = deps.launchRun(project, latestAgent, {
        projectId: project.projectId,
        agentId,
        prompt: AUTO_RESUME_CONTINUATION_PROMPT,
        userMessageSource: 'system',
        suppressUserMessageEvent: true
      });
    }

    void activeRun.promise.catch((err) => {
      deps.onRunError?.(err, {
        projectId: project.projectId,
        agentId,
        runId: activeRun.runId
      });
    });

    resumedAgentIds.push(agentId);
    runIdsByAgentId[agentId] = activeRun.runId;
  }

  return {
    resumedAgentIds,
    skippedAgentIds,
    runIdsByAgentId
  };
}
