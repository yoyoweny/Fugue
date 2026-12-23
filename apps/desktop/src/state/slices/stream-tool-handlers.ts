import type { EventEnvelope, PersistedToolStep } from '@fugue/protocol';
import {
  buildInteractionScopedKey,
  resolveInteractionScopedKey
} from '../helpers/interaction-and-utils';
import { coalesceAgentDiffCards, isAssistantChatBubble } from '../helpers/message-hydration';
import { ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { MultiAgentDiffCard, PendingToolApproval } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export function handleToolAndCollabEnvelope(
  ctx: WorkbenchStoreContext,
  envelope: EventEnvelope,
  prevLastSeenSeq: number
): boolean {
  const { payload } = envelope;

  switch (payload.type) {
    case 'tool.approval_required': {
      ctx.batcher.flushNow();
      const scopedKey = buildInteractionScopedKey(
        envelope.projectId,
        envelope.agentId,
        envelope.runId,
        payload.callId
      );
      const approval: PendingToolApproval = {
        callId: payload.callId,
        scopedKey,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId,
        toolName: payload.toolName,
        args: payload.args,
        requestedAt: envelope.timestamp,
        status: 'pending'
      };
      const isStaleHistorical = ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
      ctx.setState((prev) => {
        const isUnfocused =
          prev.activeAgentId !== envelope.agentId ||
          prev.newChatDraft !== null ||
          prev.activeMainView !== 'chat';
        return {
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId ? { ...a, lifecycleState: 'AWAITING_APPROVAL' } : a
          ),
          unreadAgentIds:
            !isStaleHistorical && isUnfocused && !prev.unreadAgentIds.includes(envelope.agentId)
              ? [...prev.unreadAgentIds, envelope.agentId]
              : prev.unreadAgentIds,
          approvals: [
            ...prev.approvals.filter((a) => resolveInteractionScopedKey(a) !== scopedKey),
            approval
          ]
        };
      });
      if (!isStaleHistorical) {
        const agent = ctx.getState().agents.find((a) => a.agentId === envelope.agentId);
        ctx.notifyInBackground(
          `${agent?.displayName ?? 'Fugue'} · Approval required`,
          `Tool "${payload.toolName}" is waiting for your confirmation.`
        );
      }
      return true;
    }
    case 'tool.approval_resolved': {
      const scopedKey = buildInteractionScopedKey(
        envelope.projectId,
        envelope.agentId,
        envelope.runId,
        payload.callId
      );
      ctx.setState((prev) => ({
        ...prev,
        approvals: prev.approvals.map((a) =>
          resolveInteractionScopedKey(a) === scopedKey
            ? {
                ...a,
                status: payload.approved ? 'approved' : 'rejected',
                ...(payload.feedback !== undefined ? { feedback: payload.feedback } : {})
              }
            : a
        ),
        agents: prev.agents.map((a) =>
          a.agentId === envelope.agentId && a.lifecycleState === 'AWAITING_APPROVAL'
            ? { ...a, lifecycleState: 'WORKING' }
            : a
        )
      }));
      return true;
    }
    case 'tool.started': {
      ctx.batcher.flushNow();
      const newStep: PersistedToolStep = {
        callId: payload.callId,
        toolName: payload.toolName,
        args: { ...payload.args },
        ...(payload.peerHandoff !== undefined ? { peerHandoff: payload.peerHandoff } : {}),
        status: 'running',
        startedAt: envelope.timestamp
      };
      ctx.setState((prev) => {
        const nextMessages = [...prev.messages];
        let lastAgentMsgIdx = -1;
        for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
          const candidate = nextMessages[i];
          if (
            candidate &&
            candidate.projectId === envelope.projectId &&
            candidate.agentId === envelope.agentId
          ) {
            lastAgentMsgIdx = i;
            break;
          }
        }

        const tail = lastAgentMsgIdx !== -1 ? nextMessages[lastAgentMsgIdx] : undefined;
        const canAttachToTail = Boolean(
          tail &&
            isAssistantChatBubble(tail) &&
            tail.runId === envelope.runId &&
            (tail.text.trim().length === 0 ||
              Boolean(tail.toolSteps?.some((s) => s.callId === newStep.callId)))
        );

        if (canAttachToTail && tail) {
          const existingSteps = tail.toolSteps ?? [];
          const hasStep = existingSteps.some((s) => s.callId === newStep.callId);
          const nextSteps = hasStep
            ? existingSteps.map((s) => (s.callId === newStep.callId ? newStep : s))
            : [...existingSteps, newStep];
          nextMessages[lastAgentMsgIdx] = {
            ...tail,
            ...(payload.peerHandoff !== undefined ? { peerHandoff: payload.peerHandoff } : {}),
            toolSteps: nextSteps,
            streaming: true
          };
        } else {
          if (tail && tail.role === 'assistant' && tail.streaming) {
            nextMessages[lastAgentMsgIdx] = { ...tail, streaming: false };
          }
          const activeAgent = prev.agents.find((a) => a.agentId === envelope.agentId);
          const maxAgentTurn = prev.messages
            .filter(
              (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
            )
            .reduce((max, item) => Math.max(max, item.turn), 0);
          const nextTurn =
            tail &&
            tail.role === 'assistant' &&
            tail.runId === envelope.runId &&
            tail.text.trim().length > 0
              ? Math.max(maxAgentTurn, tail.turn) + 1
              : maxAgentTurn || 1;
          nextMessages.push({
            id: `stream-${envelope.agentId}-${envelope.runId}-${nextTurn}-tools-${payload.callId}`,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            runId: envelope.runId,
            ...(activeAgent?.modelId ? { modelId: activeAgent.modelId } : {}),
            ...(activeAgent?.engineType ? { originEngineType: activeAgent.engineType } : {}),
            ...(payload.peerHandoff !== undefined ? { peerHandoff: payload.peerHandoff } : {}),
            role: 'assistant',
            kind: 'chat',
            turn: nextTurn,
            text: '',
            toolSteps: [newStep],
            streaming: true,
            createdAt: envelope.timestamp
          });
        }

        const startedScopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        return {
          ...prev,
          messages: nextMessages,
          approvals: prev.approvals.map((a) =>
            resolveInteractionScopedKey(a) === startedScopedKey && a.status === 'pending'
              ? { ...a, status: 'approved' }
              : a
          ),
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId && a.lifecycleState === 'AWAITING_APPROVAL'
              ? { ...a, lifecycleState: 'WORKING' }
              : a
          ),
          agentActivityById: withOwnRecordValue(prev.agentActivityById, envelope.agentId, {
            phase: 'tool',
            toolName: payload.toolName,
            startedAt: ownRecordGet(prev.agentActivityById, envelope.agentId)?.startedAt ?? envelope.timestamp
          })
        };
      });
      return true;
    }
    case 'tool.finished': {
      ctx.batcher.flushNow();
      const finishedScopedKey = buildInteractionScopedKey(
        envelope.projectId,
        envelope.agentId,
        envelope.runId,
        payload.callId
      );
      ctx.setState((prev) => {
        const nextMessages = prev.messages.map((m) => {
          if (
            m.agentId !== envelope.agentId ||
            (m.runId !== undefined && m.runId !== envelope.runId) ||
            !m.toolSteps ||
            !m.toolSteps.some((s) => s.callId === payload.callId)
          ) {
            return m;
          }
          return {
            ...m,
            ...(payload.peerHandoff !== undefined ? { peerHandoff: payload.peerHandoff } : {}),
            toolSteps: m.toolSteps.map((s) =>
              s.callId === payload.callId
                ? {
                    ...s,
                    status: payload.ok ? ('completed' as const) : ('failed' as const),
                    ok: payload.ok,
                    outputPreview: payload.outputPreview,
                    ...(payload.diffPreview !== undefined
                      ? { diffPreview: payload.diffPreview }
                      : {}),
                    ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
                    ...(payload.peerHandoff !== undefined
                      ? { peerHandoff: payload.peerHandoff }
                      : {}),
                    durationMs: payload.durationMs,
                    finishedAt: envelope.timestamp
                  }
                : s
            )
          };
        });

        return {
          ...prev,
          messages: nextMessages,
          approvals: prev.approvals.map((a) =>
            resolveInteractionScopedKey(a) === finishedScopedKey && a.status === 'pending'
              ? { ...a, status: !payload.ok ? 'rejected' : 'approved' }
              : a
          ),
          agentActivityById: withOwnRecordValue(prev.agentActivityById, envelope.agentId, {
            phase: 'responding',
            startedAt: ownRecordGet(prev.agentActivityById, envelope.agentId)?.startedAt ?? envelope.timestamp
          })
        };
      });
      if (payload.diffPreview && payload.filePath) {
        const agent = ctx.getState().agents.find((a) => a.agentId === envelope.agentId);
        const lines = payload.diffPreview.split('\n');
        const additions = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
        const deletions = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
        const diffCard: MultiAgentDiffCard = {
          id: `diff-${payload.callId}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          agentLabel: agent?.displayName ?? envelope.agentId,
          branchName: agent?.worktreeBranch,
          filePath: payload.filePath,
          toolName: payload.toolName,
          summary: payload.outputPreview.slice(0, 140),
          diffPreview: payload.diffPreview,
          additions,
          deletions,
          timestamp: envelope.timestamp
        };
        ctx.setState((prev) => ({
          ...prev,
          diffs: coalesceAgentDiffCards(prev.diffs, diffCard)
        }));
      }
      if (
        envelope.projectId !== GENERAL_PROJECT_ID &&
        payload.ok &&
        (Boolean(payload.filePath) ||
          Boolean(payload.diffPreview) ||
          payload.toolName === 'write_file' ||
          payload.toolName === 'edit_file' ||
          payload.toolName === 'run_shell')
      ) {
        void ctx.refreshWorkspaceDiff(envelope.agentId);
      }
      return true;
    }
    case 'collab.board_posted': {
      ctx.setState((prev) => ({
        ...prev,
        boardMessages: [
          ...prev.boardMessages.filter(
            (m) =>
              !(m.groupId === payload.message.groupId && m.msgSeq === payload.message.msgSeq)
          ),
          payload.message
        ].sort((a, b) => a.msgSeq - b.msgSeq)
      }));
      return true;
    }
    case 'collab.task_updated': {
      ctx.setState((prev) => ({
        ...prev,
        tasks: [
          ...prev.tasks.filter((t) => t.taskId !== payload.task.taskId),
          payload.task
        ]
      }));
      return true;
    }
    default:
      return false;
  }
}
