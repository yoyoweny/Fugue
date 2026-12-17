import type {
  AcpPermissionOption,
  AcpPermissionRequestParams,
  AcpPermissionRequestResult,
  EventEnvelope
} from '@fugue/protocol';
import { type BridgeEventSequencer, isRecord } from '../bridge-utils.js';
import type { BridgeApprovalHandler, BridgeDispatchParams } from '../types.js';
import type { AcpRpcRespondFn } from './diff-tracker.js';

export function selectPermissionOptionId(
  options: readonly AcpPermissionOption[],
  approved: boolean,
  rememberForSession: boolean
): string | undefined {
  if (approved) {
    if (rememberForSession) {
      const always = options.find((o) => o.kind === 'allow_always');
      if (always) return always.optionId;
    }
    const once = options.find((o) => o.kind === 'allow_once');
    if (once) return once.optionId;
    return options.find((o) => o.kind === 'allow_always')?.optionId;
  }
  const rejectOnce = options.find((o) => o.kind === 'reject_once');
  if (rejectOnce) return rejectOnce.optionId;
  return options.find((o) => o.kind === 'reject_always')?.optionId;
}

export async function handleAcpPermissionRequest(options: {
  msgId: string | number;
  permParams: AcpPermissionRequestParams;
  dispatchParams: BridgeDispatchParams;
  approvalHandler?: BridgeApprovalHandler;
  sequencer: BridgeEventSequencer;
  pushEvent: (envelope: EventEnvelope) => void;
  sendResponse: AcpRpcRespondFn;
}): Promise<void> {
  const {
    msgId,
    permParams,
    dispatchParams,
    approvalHandler,
    sequencer,
    pushEvent,
    sendResponse
  } = options;
  const callId = permParams.toolCall?.toolCallId || `acp_perm_${msgId}`;
  const toolName =
    permParams.toolCall?.title?.trim() || permParams.toolCall?.kind || 'acp_permission';
  const args = isRecord(permParams.toolCall?.rawInput) ? permParams.toolCall.rawInput : {};
  const permOptions = Array.isArray(permParams.options) ? permParams.options : [];

  if (approvalHandler !== undefined) {
    pushEvent(
      sequencer.next({
        type: 'tool.approval_required',
        callId,
        toolName,
        args
      })
    );
    try {
      const decision = await approvalHandler({
        projectId: dispatchParams.projectId,
        agentId: dispatchParams.agentId,
        runId: dispatchParams.runId,
        callId,
        toolName,
        args
      });
      pushEvent(
        sequencer.next({
          type: 'tool.approval_resolved',
          callId,
          toolName,
          approved: decision.approved,
          ...(decision.feedback !== undefined && decision.feedback.trim().length > 0
            ? { feedback: decision.feedback.trim() }
            : {})
        })
      );
      const optionId = selectPermissionOptionId(
        permOptions,
        decision.approved,
        Boolean(decision.rememberForSession)
      );
      const resp: AcpPermissionRequestResult =
        optionId !== undefined
          ? { outcome: { outcome: 'selected', optionId } }
          : { outcome: { outcome: 'cancelled' } };
      sendResponse(msgId, resp);
    } catch {
      sendResponse(msgId, { outcome: { outcome: 'cancelled' } });
    }
    return;
  }

  // No interactive handler: respect `ask` by rejecting; auto-allow in `auto`/`full_auto`.
  const autoApprove = dispatchParams.permissionMode !== 'ask';
  const optionId = selectPermissionOptionId(permOptions, autoApprove, false);
  const resp: AcpPermissionRequestResult =
    optionId !== undefined
      ? { outcome: { outcome: 'selected', optionId } }
      : { outcome: { outcome: 'cancelled' } };
  sendResponse(msgId, resp);
}
