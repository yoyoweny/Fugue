import { randomUUID } from 'node:crypto';
import { scrubPersonalPathsInText } from '@fugue/client-core';
import type { PeerHandoffMetadata, PeerHandoffStatus } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import {
  DEFAULT_PEER_MAX_DEPTH,
  DEFAULT_PEER_REPLY_TIMEOUT_MS,
  MAX_PEER_HANDOFF_SUMMARY_CHARS,
  truncateText
} from '../peer-tools/index.js';
import type { McpPeerActiveRunContext, McpPeerToolDeps } from './peer-tool-handlers.js';
import { MCP_PEER_LIST_TOOL_NAME, MCP_PEER_SEND_TOOL_NAME } from './peer-tool-schemas.js';
import { clipMcpOutput } from './session-extractors.js';
import type { McpMemoryTokenScope } from './token-registry.js';
import type { McpMemoryToolDeps, McpToolExecutionResult } from './tool-handlers.js';

function resolveProjectLabel(projectId: string, projectName?: string): string {
  return projectId === GENERAL_WORKSPACE_PROJECT_ID ? 'Standalone Chats' : (projectName ?? projectId);
}

function resolveHandoffStatus(params: {
  delivered: boolean;
  async?: boolean;
  status?: 'completed' | 'aborted' | 'failed' | 'timeout' | 'still_running';
}): PeerHandoffStatus {
  if (
    !params.delivered ||
    params.status === 'failed' ||
    params.status === 'aborted' ||
    params.status === 'timeout'
  ) {
    return 'failed';
  }
  if (params.async || params.status === 'still_running') {
    return 'pending';
  }
  return 'replied';
}

export async function executeMcpPeerSendTool(params: {
  deps: McpMemoryToolDeps;
  peerDeps: McpPeerToolDeps;
  scope: McpMemoryTokenScope;
  rawArgs: Record<string, unknown>;
  activeRun?: McpPeerActiveRunContext;
  effectiveRunId: string;
}): Promise<McpToolExecutionResult> {
  const { deps, peerDeps, scope, rawArgs, activeRun, effectiveRunId } = params;
  const { peerBridge } = peerDeps;
  const effectiveSignal = activeRun?.signal;

  if (peerDeps.isPeerCollaborationAllowed?.() === false) {
    return {
      isError: true,
      text: 'PermissionDenied: Peer agent collaboration is disabled (allowPeerAgentCollaboration=false).'
    };
  }

  const targetAgentId =
    typeof rawArgs['targetAgentId'] === 'string' ? rawArgs['targetAgentId'].trim() : '';
  if (!targetAgentId) {
    return { isError: true, text: 'Invalid arguments: "targetAgentId" must be a non-empty string.' };
  }
  const message = typeof rawArgs['message'] === 'string' ? rawArgs['message'].trim() : '';
  if (!message) {
    return { isError: true, text: 'Invalid arguments: "message" must be a non-empty string.' };
  }
  const rawWait = rawArgs['waitForReply'];
  if (rawWait !== undefined && typeof rawWait !== 'boolean') {
    return { isError: true, text: 'Invalid arguments: "waitForReply" must be a boolean.' };
  }
  const waitForReply = rawWait ?? true;

  if (targetAgentId === scope.agentId) {
    return {
      isError: true,
      text: 'Cannot send a peer message to yourself (targetAgentId matches sender agentId).'
    };
  }

  const targetAgent = deps.orchestrator.store.getAgent(targetAgentId);
  if (!targetAgent) {
    return {
      isError: true,
      text: `Peer agent not found: "${targetAgentId}". Call ${MCP_PEER_LIST_TOOL_NAME} to see valid agent IDs.`
    };
  }

  if (targetAgent.projectId !== scope.projectId && peerBridge.ensureCrossProjectPeerAccess) {
    const targetProj = deps.orchestrator.store.getProject(targetAgent.projectId);
    const targetProjectName = resolveProjectLabel(targetAgent.projectId, targetProj?.name);
    const gate = await peerBridge.ensureCrossProjectPeerAccess({
      callerProjectId: scope.projectId,
      callerAgentId: scope.agentId,
      runId: effectiveRunId,
      toolName: 'send_peer_message',
      targetProjectId: targetAgent.projectId,
      targetProjectName,
      targetAgentId: targetAgent.agentId,
      targetAgentName: targetAgent.displayName,
      message,
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });
    if (!gate.allowed) {
      return {
        isError: true,
        text:
          gate.reason ??
          `PermissionDenied: Cross-project messaging to agent "${targetAgent.displayName}" in "${targetProjectName}" was not approved.`
      };
    }
  }

  const maxDepth = Math.max(1, peerDeps.maxDepth ?? DEFAULT_PEER_MAX_DEPTH);
  const currentDepth = peerBridge.getActivePeerDepth(scope.agentId);
  const nextDepth = currentDepth + 1;
  if (nextDepth > maxDepth) {
    return {
      isError: true,
      text: `Peer communication recursion depth limit exceeded (maxDepth=${maxDepth}). Respond directly instead of forwarding further.`
    };
  }

  const callerAgent = deps.orchestrator.store.getAgent(scope.agentId);
  const callId = `mcp_peer_send_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const startedAt = Date.now();
  const pendingHandoff: PeerHandoffMetadata = {
    direction: 'outgoing',
    peerAgentId: targetAgent.agentId,
    peerDisplayName: targetAgent.displayName,
    peerEngineType: targetAgent.engineType,
    status: 'pending',
    summary: truncateText(scrubPersonalPathsInText(message, scope.workspaceRoot), 240)
  };
  await peerDeps.recordPeerHandoffEvent?.({
    projectId: scope.projectId,
    agentId: scope.agentId,
    runId: effectiveRunId,
    ...(activeRun?.groupId !== undefined ? { groupId: activeRun.groupId } : {}),
    callId,
    toolName: MCP_PEER_SEND_TOOL_NAME,
    phase: 'started',
    args: { targetAgentId: targetAgent.agentId, message: truncateText(message, 400), waitForReply },
    peerHandoff: pendingHandoff
  });

  try {
    const timeoutMs = Math.max(10, peerDeps.defaultTimeoutMs ?? DEFAULT_PEER_REPLY_TIMEOUT_MS);
    const result = await peerBridge.sendPeerMessage({
      senderAgentId: scope.agentId,
      senderName: callerAgent?.displayName ?? scope.agentId,
      senderEngineType: callerAgent?.engineType ?? scope.engineType,
      senderProjectId: scope.projectId,
      targetAgentId: targetAgent.agentId,
      message,
      waitForReply,
      nextDepth,
      timeoutMs,
      ...(effectiveSignal ? { signal: effectiveSignal } : {})
    });
    const finalStatus = resolveHandoffStatus(result);
    const rawSummary = result.reply?.trim() || result.note?.trim() || message;
    const finalHandoff: PeerHandoffMetadata = {
      direction: 'outgoing',
      peerAgentId: targetAgent.agentId,
      peerDisplayName: targetAgent.displayName,
      peerEngineType: targetAgent.engineType,
      status: finalStatus,
      summary: truncateText(
        scrubPersonalPathsInText(rawSummary, scope.workspaceRoot),
        MAX_PEER_HANDOFF_SUMMARY_CHARS
      ),
      ...(result.runId !== undefined ? { targetRunId: result.runId } : {})
    };
    const ok = result.delivered && finalStatus !== 'failed';
    const outputJson = JSON.stringify({ ...result, peerHandoff: finalHandoff }, null, 2);
    await peerDeps.recordPeerHandoffEvent?.({
      projectId: scope.projectId,
      agentId: scope.agentId,
      runId: effectiveRunId,
      ...(activeRun?.groupId !== undefined ? { groupId: activeRun.groupId } : {}),
      callId,
      toolName: MCP_PEER_SEND_TOOL_NAME,
      phase: 'finished',
      ok,
      outputPreview: truncateText(scrubPersonalPathsInText(outputJson, scope.workspaceRoot), 500),
      durationMs: Math.max(0, Date.now() - startedAt),
      peerHandoff: finalHandoff
    });
    return {
      isError: !ok,
      text: clipMcpOutput(scrubPersonalPathsInText(outputJson, scope.workspaceRoot))
    };
  } catch (err) {
    const detail = scrubPersonalPathsInText(
      err instanceof Error ? err.message : String(err),
      scope.workspaceRoot
    );
    const failedHandoff: PeerHandoffMetadata = {
      direction: 'outgoing',
      peerAgentId: targetAgent.agentId,
      peerDisplayName: targetAgent.displayName,
      peerEngineType: targetAgent.engineType,
      status: 'failed',
      summary: truncateText(detail, 240)
    };
    await peerDeps.recordPeerHandoffEvent?.({
      projectId: scope.projectId,
      agentId: scope.agentId,
      runId: effectiveRunId,
      ...(activeRun?.groupId !== undefined ? { groupId: activeRun.groupId } : {}),
      callId,
      toolName: MCP_PEER_SEND_TOOL_NAME,
      phase: 'finished',
      ok: false,
      outputPreview: truncateText(detail, 500),
      durationMs: Math.max(0, Date.now() - startedAt),
      peerHandoff: failedHandoff
    });
    return { isError: true, text: `Peer message delivery failed: ${detail}` };
  }
}
