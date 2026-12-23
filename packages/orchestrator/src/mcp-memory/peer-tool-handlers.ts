import { randomUUID } from 'node:crypto';
import {
  MAX_STATE_CARD_UTF8_BYTES,
  serializeStateCardJson
} from '@fugue/client-core';
import {
  resolveEnginePeerCollabCapability,
  type AccessClearanceTier,
  type PeerHandoffMetadata
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import {
  collectReadablePeerTurns,
  extractLatestPeerPreview,
  MAX_PEER_MCP_OUTPUT_CHARS,
  MAX_PEER_PREVIEW_CHARS,
  truncateText,
  type PeerToolsHostBridge
} from '../peer-tools/index.js';
import { sanitizeMessagesForModelClearance } from '../session/clearance-guard.js';
import { sessionHasExceedingClearanceTaint } from '../session/clearance-anchors.js';
import type { SessionHostState } from '../session/host-state.js';
import { executeMcpPeerSendTool } from './peer-send-handler.js';
import {
  MCP_PEER_LIST_TOOL_NAME,
  MCP_PEER_READ_ONLY_TOOL_DEFINITIONS,
  MCP_PEER_READ_TOOL_NAME,
  MCP_PEER_SEND_TOOL_DEFINITION,
  MCP_PEER_SEND_TOOL_NAME
} from './peer-tool-schemas.js';
import { clipMcpOutput, sanitizeStateCardForClearance } from './session-extractors.js';
import type { McpMemoryTokenScope } from './token-registry.js';
import type { McpMemoryToolDeps, McpToolExecutionResult } from './tool-handlers.js';
import { MCP_MEMORY_TOOL_DEFINITIONS, type McpToolDefinition } from './tool-schemas.js';

export interface McpPeerActiveRunContext {
  readonly runId: string;
  readonly signal?: AbortSignal;
  readonly groupId?: string;
  readonly explicitReadPeerIds?: ReadonlySet<string>;
}

export interface McpPeerToolDeps {
  readonly peerBridge: PeerToolsHostBridge;
  readonly isPeerCollaborationAllowed?: () => boolean;
  readonly getActiveRunContext?: (agentId: string) => McpPeerActiveRunContext | undefined;
  readonly recordPeerHandoffEvent?: (params: {
    projectId: string;
    agentId: string;
    runId: string;
    groupId?: string;
    callId: string;
    toolName: string;
    phase: 'started' | 'finished';
    args?: Record<string, unknown>;
    ok?: boolean;
    outputPreview?: string;
    durationMs?: number;
    peerHandoff: PeerHandoffMetadata;
  }) => Promise<void> | void;
  readonly maxDepth?: number;
  readonly defaultTimeoutMs?: number;
}

export interface PeerClearanceContext {
  readonly allowedTiers: readonly AccessClearanceTier[];
  readonly docClearances: ReadonlyMap<string, AccessClearanceTier>;
  readonly lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}

/**
 * Wires host-side peer collaboration dependencies for the built-in loopback MCP server.
 */
export function createMcpPeerHostDeps(
  state: SessionHostState,
  peerBridge: PeerToolsHostBridge
): McpPeerToolDeps {
  return {
    peerBridge,
    isPeerCollaborationAllowed: () =>
      state.getGeneralPreferences?.().allowPeerAgentCollaboration !== false,
    getActiveRunContext: (agentId) => {
      const active = state.sessions.get(agentId)?.activeRun;
      if (!active) return undefined;
      const memberships = state.orchestrator.store.listActiveMembershipsForAgent(agentId);
      const groupId = memberships[0]?.group.groupId;
      return {
        runId: active.runId,
        signal: active.controller.signal,
        ...(groupId !== undefined ? { groupId } : {}),
        ...(active.explicitReadPeerIds && active.explicitReadPeerIds.size > 0
          ? { explicitReadPeerIds: active.explicitReadPeerIds }
          : {})
      };
    },
    recordPeerHandoffEvent: async (ev) => {
      try {
        const recorded = state.orchestrator.recordEvent({
          projectId: ev.projectId,
          agentId: ev.agentId,
          runId: ev.runId,
          ...(ev.groupId !== undefined ? { groupId: ev.groupId } : {}),
          timestamp: state.nowFn(),
          payload:
            ev.phase === 'started'
              ? {
                  type: 'tool.started',
                  callId: ev.callId,
                  toolName: ev.toolName,
                  args: ev.args ?? {},
                  peerHandoff: ev.peerHandoff
                }
              : {
                  type: 'tool.finished',
                  callId: ev.callId,
                  toolName: ev.toolName,
                  ok: ev.ok ?? true,
                  outputPreview: ev.outputPreview ?? '',
                  durationMs: ev.durationMs ?? 0,
                  peerHandoff: ev.peerHandoff
                }
        });
        await state.trace.appendEvent(recorded).catch(() => {});
      } catch {
        // Best-effort peer handoff event telemetry
      }
    }
  };
}

/**
 * Returns the live list of built-in MCP tools exposed for this session.
 * Respects independent `shareCrossEngineMemory` (memory tools) and
 * `allowPeerAgentCollaboration` (peer tools) preferences.
 */
export function resolveActiveMcpMemoryToolDefinitions(
  deps: Pick<McpMemoryToolDeps, 'peer' | 'isCrossEngineMemoryAllowed'>,
  scope?: Pick<McpMemoryTokenScope, 'memoryAllowed'>
): readonly McpToolDefinition[] {
  const allowMemory =
    scope?.memoryAllowed !== false && deps.isCrossEngineMemoryAllowed?.() !== false;
  const baseMemoryTools = allowMemory ? MCP_MEMORY_TOOL_DEFINITIONS : [];
  if (!deps.peer) {
    return baseMemoryTools;
  }
  const allowSend = deps.peer.isPeerCollaborationAllowed?.() !== false;
  return allowSend
    ? [
        ...baseMemoryTools,
        ...MCP_PEER_READ_ONLY_TOOL_DEFINITIONS,
        MCP_PEER_SEND_TOOL_DEFINITION
      ]
    : [...baseMemoryTools, ...MCP_PEER_READ_ONLY_TOOL_DEFINITIONS];
}

function resolveProjectLabel(projectId: string, projectName?: string): string {
  return projectId === GENERAL_WORKSPACE_PROJECT_ID ? 'Standalone Chats' : (projectName ?? projectId);
}

export async function executeMcpPeerTool(params: {
  deps: McpMemoryToolDeps;
  scope: McpMemoryTokenScope;
  toolName: string;
  rawArgs: Record<string, unknown>;
  loadClearanceContext: () => Promise<PeerClearanceContext>;
}): Promise<McpToolExecutionResult> {
  const { deps, scope, toolName, rawArgs, loadClearanceContext } = params;
  const peerDeps = deps.peer;
  if (!peerDeps) {
    return {
      isError: true,
      text: `Peer collaboration tools are not enabled on this session host ("${toolName}").`
    };
  }

  const { peerBridge } = peerDeps;
  const activeRun = peerDeps.getActiveRunContext?.(scope.agentId);
  const effectiveRunId = activeRun?.runId ?? `mcp_peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const effectiveSignal = activeRun?.signal;

  if (toolName === MCP_PEER_LIST_TOOL_NAME) {
    if (peerDeps.isPeerCollaborationAllowed?.() === false) {
      return {
        isError: true,
        text: 'PermissionDenied: Peer agent collaboration is disabled (allowPeerAgentCollaboration=false).'
      };
    }
    const rawProjectId = rawArgs['projectId'];
    if (rawProjectId !== undefined && typeof rawProjectId !== 'string') {
      return { isError: true, text: 'Invalid arguments: "projectId" must be a string.' };
    }
    const explicitProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const effectiveProjectId = explicitProjectId.length > 0 ? explicitProjectId : scope.projectId;

    if (effectiveProjectId !== scope.projectId && peerBridge.ensureCrossProjectPeerAccess) {
      const targetProj = deps.orchestrator.store.getProject(effectiveProjectId);
      const targetProjectName = resolveProjectLabel(effectiveProjectId, targetProj?.name);
      const gate = await peerBridge.ensureCrossProjectPeerAccess({
        callerProjectId: scope.projectId,
        callerAgentId: scope.agentId,
        runId: effectiveRunId,
        toolName: 'list_peer_agents',
        targetProjectId: effectiveProjectId,
        targetProjectName,
        ...(effectiveSignal ? { signal: effectiveSignal } : {})
      });
      if (!gate.allowed) {
        return {
          isError: true,
          text:
            gate.reason ??
            `PermissionDenied: Cross-project peer listing for "${targetProjectName}" was not approved.`
        };
      }
    }

    const project = deps.orchestrator.store.getProject(effectiveProjectId);
    const projects = project ? [project] : [];
    const peers = [];
    for (const proj of projects) {
      const projectName = resolveProjectLabel(proj.projectId, proj.name);
      const agents = deps.orchestrator.store.listProjectAgents(proj.projectId);
      for (const agent of agents) {
        const messages = peerBridge.getAgentMessages(agent.agentId);
        const lastPreview = extractLatestPeerPreview({
          messages,
          workspaceRoot: scope.workspaceRoot,
          maxChars: MAX_PEER_PREVIEW_CHARS
        });
        peers.push({
          agentId: agent.agentId,
          displayName: agent.displayName,
          projectId: proj.projectId,
          projectName,
          engineType: agent.engineType,
          modelId: agent.modelId,
          lifecycleState: agent.lifecycleState,
          peerCollabCapability:
            agent.peerCollabCapability ?? resolveEnginePeerCollabCapability(agent.engineType),
          messageCount: messages.length,
          lastMessagePreview: lastPreview,
          isSelf: agent.agentId === scope.agentId
        });
      }
    }
    return { text: clipMcpOutput(JSON.stringify({ count: peers.length, agents: peers }, null, 2)) };
  }

  if (toolName === MCP_PEER_READ_TOOL_NAME) {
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
    const rawLimit = rawArgs['limit'];
    if (
      rawLimit !== undefined &&
      (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit) || !Number.isInteger(rawLimit))
    ) {
      return { isError: true, text: 'Invalid arguments: "limit" must be a finite integer.' };
    }
    const limit = typeof rawLimit === 'number' ? Math.min(20, Math.max(1, rawLimit)) : 8;

    const targetAgent = deps.orchestrator.store.getAgent(targetAgentId);
    if (!targetAgent) {
      return {
        isError: true,
        text: `Peer agent not found: "${targetAgentId}". Call ${MCP_PEER_LIST_TOOL_NAME} to see valid agent IDs.`
      };
    }

    const targetProject = deps.orchestrator.store.getProject(targetAgent.projectId);
    const targetProjectName = resolveProjectLabel(targetAgent.projectId, targetProject?.name);
    if (
      targetAgent.projectId !== scope.projectId &&
      !activeRun?.explicitReadPeerIds?.has(targetAgent.agentId) &&
      peerBridge.ensureCrossProjectPeerAccess
    ) {
      const gate = await peerBridge.ensureCrossProjectPeerAccess({
        callerProjectId: scope.projectId,
        callerAgentId: scope.agentId,
        runId: effectiveRunId,
        toolName: 'read_peer_context',
        targetProjectId: targetAgent.projectId,
        targetProjectName,
        targetAgentId: targetAgent.agentId,
        targetAgentName: targetAgent.displayName,
        ...(effectiveSignal ? { signal: effectiveSignal } : {})
      });
      if (!gate.allowed) {
        return {
          isError: true,
          text:
            gate.reason ??
            `PermissionDenied: Cross-project access to agent "${targetAgent.displayName}" in "${targetProjectName}" was not approved.`
        };
      }
    }

    const readCallId = `mcp_peer_read_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const readStartedAt = Date.now();
    const pendingReadHandoff: PeerHandoffMetadata = {
      direction: 'outgoing',
      peerAgentId: targetAgent.agentId,
      peerDisplayName: targetAgent.displayName,
      peerEngineType: targetAgent.engineType,
      status: 'pending'
    };
    await peerDeps.recordPeerHandoffEvent?.({
      projectId: scope.projectId,
      agentId: scope.agentId,
      runId: effectiveRunId,
      ...(activeRun?.groupId !== undefined ? { groupId: activeRun.groupId } : {}),
      callId: readCallId,
      toolName: MCP_PEER_READ_TOOL_NAME,
      phase: 'started',
      args: { targetAgentId: targetAgent.agentId, limit },
      peerHandoff: pendingReadHandoff
    });

    const clearance = await loadClearanceContext();
    const rawTargetMessages = peerBridge.getAgentMessages(targetAgent.agentId);
    const sanitizedMsgs = sanitizeMessagesForModelClearance({
      messages: rawTargetMessages,
      allowedTiers: clearance.allowedTiers,
      activeModelId: scope.engineType,
      docClearances: clearance.docClearances,
      lineageClearances: clearance.lineageClearances
    }).messages;
    const hasTaint = sessionHasExceedingClearanceTaint({
      messages: rawTargetMessages,
      allowedTiers: clearance.allowedTiers,
      docClearances: clearance.docClearances,
      lineageClearances: clearance.lineageClearances
    });
    const rawCard = hasTaint
      ? undefined
      : await deps.loadStateCard(targetAgent.projectId, targetAgent.agentId).catch(() => undefined);
    const targetRoot = targetProject?.workspaceRoot ?? scope.workspaceRoot;
    const serializedCard = rawCard
      ? serializeStateCardJson(
          sanitizeStateCardForClearance(
            rawCard,
            targetRoot,
            clearance.allowedTiers,
            clearance.docClearances,
            clearance.lineageClearances
          ),
          { workspaceRoot: targetRoot, maxBytes: MAX_STATE_CARD_UTF8_BYTES }
        )
      : undefined;

    const collected = collectReadablePeerTurns({
      messages: sanitizedMsgs,
      limit,
      ...(targetRoot ? { workspaceRoot: targetRoot } : {})
    });
    const recentTurns = collected.messages;
    const readSummary = recentTurns[recentTurns.length - 1]?.text
      ? truncateText(recentTurns[recentTurns.length - 1]!.text, 240)
      : serializedCard?.card?.slot6_currentActiveFocus
        ? truncateText(serializedCard.card.slot6_currentActiveFocus, 240)
        : undefined;
    const finalReadHandoff: PeerHandoffMetadata = {
      direction: 'outgoing',
      peerAgentId: targetAgent.agentId,
      peerDisplayName: targetAgent.displayName,
      peerEngineType: targetAgent.engineType,
      status: 'replied',
      ...(readSummary !== undefined ? { summary: readSummary } : {})
    };
    const responseJson = JSON.stringify(
      {
        targetAgentId: targetAgent.agentId,
        displayName: targetAgent.displayName,
        projectId: targetAgent.projectId,
        projectName: targetProjectName,
        engineType: targetAgent.engineType,
        modelId: targetAgent.modelId,
        lifecycleState: targetAgent.lifecycleState,
        peerCollabCapability:
          targetAgent.peerCollabCapability ??
          resolveEnginePeerCollabCapability(targetAgent.engineType),
        stateCard: serializedCard?.card ?? null,
        totalMessages: collected.totalMessages,
        ...(collected.skippedToolOnlyTurns > 0
          ? { skippedToolOnlyTurns: collected.skippedToolOnlyTurns }
          : {}),
        messages: recentTurns
      },
      null,
      2
    );
    await peerDeps.recordPeerHandoffEvent?.({
      projectId: scope.projectId,
      agentId: scope.agentId,
      runId: effectiveRunId,
      ...(activeRun?.groupId !== undefined ? { groupId: activeRun.groupId } : {}),
      callId: readCallId,
      toolName: MCP_PEER_READ_TOOL_NAME,
      phase: 'finished',
      ok: true,
      outputPreview: truncateText(responseJson, 500),
      durationMs: Math.max(0, Date.now() - readStartedAt),
      peerHandoff: finalReadHandoff
    });
    return { text: clipMcpOutput(responseJson, MAX_PEER_MCP_OUTPUT_CHARS) };
  }

  if (toolName === MCP_PEER_SEND_TOOL_NAME) {
    return executeMcpPeerSendTool({
      deps,
      peerDeps,
      scope,
      rawArgs,
      ...(activeRun !== undefined ? { activeRun } : {}),
      effectiveRunId
    });
  }

  return { isError: true, text: `Unknown MCP peer collaboration tool: "${toolName}".` };
}
