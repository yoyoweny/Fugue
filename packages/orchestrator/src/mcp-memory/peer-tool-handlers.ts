import { randomUUID } from 'node:crypto';
import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson
} from '@fugue/client-core';
import {
  resolveEnginePeerCollabCapability,
  type AccessClearanceTier,
  type PeerHandoffMetadata
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import {
  MAX_PEER_PREVIEW_CHARS,
  MAX_PEER_TURN_CHARS,
  summarizeMessageText,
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
        ...(groupId !== undefined ? { groupId } : {})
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
 * Immediately omits `fugue_send_peer_message` whenever `allowPeerAgentCollaboration` is false.
 */
export function resolveActiveMcpMemoryToolDefinitions(
  deps: Pick<McpMemoryToolDeps, 'peer'>
): readonly McpToolDefinition[] {
  if (!deps.peer) {
    return MCP_MEMORY_TOOL_DEFINITIONS;
  }
  const allowSend = deps.peer.isPeerCollaborationAllowed?.() !== false;
  return allowSend
    ? [
        ...MCP_MEMORY_TOOL_DEFINITIONS,
        ...MCP_PEER_READ_ONLY_TOOL_DEFINITIONS,
        MCP_PEER_SEND_TOOL_DEFINITION
      ]
    : [...MCP_MEMORY_TOOL_DEFINITIONS, ...MCP_PEER_READ_ONLY_TOOL_DEFINITIONS];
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
        let lastPreview = '';
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const candidate = messages[i];
          if (!candidate || (candidate.role !== 'user' && candidate.role !== 'assistant')) continue;
          const summary = summarizeMessageText(candidate);
          if (summary.length > 0) {
            const clean = scrubPersonalPathsInText(summary.replace(/\s+/g, ' '), scope.workspaceRoot);
            lastPreview = truncateText(clean, MAX_PEER_PREVIEW_CHARS);
            break;
          }
        }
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
    if (targetAgent.projectId !== scope.projectId && peerBridge.ensureCrossProjectPeerAccess) {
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

    const readableTurns: Array<{
      role: 'user' | 'assistant';
      turnIndex: number;
      text: string;
      createdAt: number;
    }> = [];
    for (const msg of sanitizedMsgs) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const summary = summarizeMessageText(msg);
      if (!summary) continue;
      const clean = scrubPersonalPathsInText(summary, targetRoot);
      readableTurns.push({
        role: msg.role,
        turnIndex: msg.turnIndex,
        text: truncateText(clean, MAX_PEER_TURN_CHARS),
        createdAt: msg.createdAt
      });
    }

    return {
      text: clipMcpOutput(
        JSON.stringify(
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
            totalMessages: readableTurns.length,
            messages: readableTurns.slice(-limit)
          },
          null,
          2
        )
      )
    };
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
