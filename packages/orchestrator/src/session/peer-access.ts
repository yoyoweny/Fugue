import { randomUUID } from 'node:crypto';
import type { ExecutionPermissionMode } from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { CrossProjectPeerAccessRequest } from '../peer-tools.js';
import type { AgentSessionState } from './types.js';

export interface PeerAccessDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly sessions: Map<string, AgentSessionState>;
  readonly interactions: InteractionRegistry;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly resolveCallerEffectivePermissionMode: (agentId: string) => ExecutionPermissionMode;
}

/**
 * P0-04: Grants revocable cross-project peer access for an agent session.
 */
export function grantPeerAccessForAgent(
  getOrCreateSession: (agentId: string) => AgentSessionState,
  agentId: string,
  grant: { targetAgentId?: string; targetProjectId?: string }
): void {
  const session = getOrCreateSession(agentId);
  if (grant.targetAgentId) {
    session.peerAccessGrants.add(`agent:${grant.targetAgentId}`);
  }
  if (grant.targetProjectId) {
    session.peerAccessGrants.add(`project:${grant.targetProjectId}`);
  }
}

/**
 * P0-04: Revokes a specific cross-project peer grant (or all grants when `grant` is omitted).
 */
export function revokePeerAccessForAgent(
  sessions: ReadonlyMap<string, AgentSessionState>,
  agentId: string,
  grant?: { targetAgentId?: string; targetProjectId?: string }
): void {
  const session = sessions.get(agentId);
  if (!session) {
    return;
  }
  if (!grant) {
    session.peerAccessGrants.clear();
    return;
  }
  if (grant.targetAgentId) {
    session.peerAccessGrants.delete(`agent:${grant.targetAgentId}`);
  }
  if (grant.targetProjectId) {
    session.peerAccessGrants.delete(`project:${grant.targetProjectId}`);
  }
}

export function hasPeerAccessGrantForAgent(
  sessions: ReadonlyMap<string, AgentSessionState>,
  agentId: string,
  grant: { targetAgentId?: string; targetProjectId?: string }
): boolean {
  const session = sessions.get(agentId);
  if (!session) {
    return false;
  }
  if (grant.targetProjectId && session.peerAccessGrants.has(`project:${grant.targetProjectId}`)) {
    return true;
  }
  if (grant.targetAgentId && session.peerAccessGrants.has(`agent:${grant.targetAgentId}`)) {
    return true;
  }
  return false;
}

export function listPeerAccessGrantsForAgent(
  sessions: ReadonlyMap<string, AgentSessionState>,
  agentId: string
): string[] {
  const session = sessions.get(agentId);
  return session ? [...session.peerAccessGrants].sort() : [];
}

/**
 * P0-04: Enforces interactive approval + revocable session-scoped `peerAccessGrants` for
 * any cross-project / standalone peer listing, context read, or message/wakeup in `auto`
 * or `ask` permission mode (allowing `full_auto` directly).
 */
export async function ensureCrossProjectPeerAccessForAgent(
  deps: PeerAccessDeps,
  req: CrossProjectPeerAccessRequest
): Promise<{ allowed: boolean; reason?: string }> {
  if (req.targetProjectId === req.callerProjectId) {
    return { allowed: true };
  }

  const effectiveMode = deps.resolveCallerEffectivePermissionMode(req.callerAgentId);
  if (effectiveMode === 'full_auto') {
    return { allowed: true };
  }

  if (
    hasPeerAccessGrantForAgent(deps.sessions, req.callerAgentId, {
      targetAgentId: req.targetAgentId,
      targetProjectId: req.targetProjectId
    })
  ) {
    return { allowed: true };
  }

  const prompt =
    req.targetAgentId && req.targetAgentName
      ? `允许本会话与项目「${req.targetProjectName}」的 Agent「${req.targetAgentName}」互通`
      : `允许本会话访问项目「${req.targetProjectName}」的 Agent 列表`;

  const session = deps.getOrCreateSession(req.callerAgentId);
  const runSignal =
    req.signal ?? session.activeRun?.controller.signal ?? new AbortController().signal;
  const memberships = deps.orchestrator.store.listActiveMembershipsForAgent(req.callerAgentId);
  const groupId = memberships[0]?.group.groupId;
  const callId = `peer_grant_${randomUUID().replace(/-/g, '').slice(0, 10)}`;

  const callerProject = deps.orchestrator.store.getProject(req.callerProjectId);
  const sourceProjectName = callerProject?.name ?? req.callerProjectId;
  const targetAgent = req.targetAgentId
    ? deps.orchestrator.store.getAgent(req.targetAgentId)
    : undefined;
  const messagePreview = req.message?.trim() ? req.message.trim().slice(0, 600) : undefined;

  const decision = await deps.interactions.requestStandaloneToolApproval(
    {
      projectId: req.callerProjectId,
      agentId: req.callerAgentId,
      runId: req.runId,
      callId,
      toolName: req.toolName,
      args: {
        prompt,
        description: prompt,
        approvalPrompt: prompt,
        sourceProjectId: req.callerProjectId,
        sourceProjectName,
        targetProjectId: req.targetProjectId,
        targetProjectName: req.targetProjectName,
        ...(req.targetAgentId !== undefined ? { targetAgentId: req.targetAgentId } : {}),
        ...(req.targetAgentName !== undefined ? { targetAgentName: req.targetAgentName } : {}),
        ...(targetAgent !== undefined ? { targetEngineType: targetAgent.engineType } : {}),
        ...(messagePreview !== undefined ? { message: messagePreview } : {})
      }
    },
    runSignal,
    groupId
  );

  if (!decision.approved) {
    return {
      allowed: false,
      reason:
        decision.feedback ??
        `PermissionDenied: User declined cross-project peer access ("${prompt}").`
    };
  }

  if (decision.rememberForSession || effectiveMode === 'auto') {
    if (req.targetAgentId) {
      session.peerAccessGrants.add(`agent:${req.targetAgentId}`);
    } else {
      session.peerAccessGrants.add(`project:${req.targetProjectId}`);
    }
  }

  return { allowed: true };
}
