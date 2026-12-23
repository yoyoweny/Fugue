import type { SandboxedTool } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  formatPeerToolError,
  readOptionalBoolean,
  readOptionalInt,
  readOptionalString,
  readRequiredString,
  summarizeMessageText,
  truncateText
} from './helpers.js';
import {
  DEFAULT_PEER_MAX_DEPTH,
  DEFAULT_PEER_REPLY_TIMEOUT_MS,
  MAX_PEER_PREVIEW_CHARS,
  MAX_PEER_TURN_CHARS,
  type PeerToolScope,
  type PeerToolsHostBridge
} from './types.js';

/**
 * Creates built-in peer-to-peer cross-agent communication tools available to all native
 * agents (both project and standalone chats):
 * - `list_peer_agents`
 * - `read_peer_context`
 * - `send_peer_message`
 */
export function createPeerTools(
  orchestrator: LocalWorkspaceOrchestrator,
  host: PeerToolsHostBridge,
  scope: PeerToolScope
): SandboxedTool[] {
  const maxDepth = Math.max(1, scope.maxDepth ?? DEFAULT_PEER_MAX_DEPTH);
  const defaultTimeoutMs = Math.max(10, scope.defaultTimeoutMs ?? DEFAULT_PEER_REPLY_TIMEOUT_MS);

  const listPeerAgentsTool: SandboxedTool = {
    definition: {
      name: 'list_peer_agents',
      description:
        'List active peer agents in your current workspace project (ID, title, project, model, state, and latest message preview).',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: {
            type: 'string',
            description:
              'Optional projectId filter; defaults strictly to your own projectId (cross-project listing requires explicit user authorization).'
          }
        },
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    execute: async (args, ctx) => {
      try {
        const explicitProjectId = readOptionalString(args, 'projectId')?.trim();
        const effectiveProjectId =
          explicitProjectId && explicitProjectId.length > 0 ? explicitProjectId : scope.projectId;

        if (effectiveProjectId !== scope.projectId && host.ensureCrossProjectPeerAccess) {
          const targetProj = orchestrator.store.getProject(effectiveProjectId);
          const targetProjectName =
            effectiveProjectId === GENERAL_WORKSPACE_PROJECT_ID
              ? 'Standalone Chats'
              : (targetProj?.name ?? effectiveProjectId);
          const gate = await host.ensureCrossProjectPeerAccess({
            callerProjectId: scope.projectId,
            callerAgentId: scope.agentId,
            runId: ctx.runId,
            toolName: 'list_peer_agents',
            targetProjectId: effectiveProjectId,
            targetProjectName,
            ...(ctx.signal ? { signal: ctx.signal } : {})
          });
          if (!gate.allowed) {
            return {
              ok: false,
              output:
                gate.reason ??
                `PermissionDenied: Cross-project peer listing for "${targetProjectName}" was not approved.`
            };
          }
        }

        const project = orchestrator.store.getProject(effectiveProjectId);
        const projects = project ? [project] : [];
        const peers: Array<{
          agentId: string;
          displayName: string;
          projectId: string;
          projectName: string;
          modelId: string;
          lifecycleState: string;
          messageCount: number;
          lastMessagePreview: string;
          isSelf: boolean;
        }> = [];

        for (const proj of projects) {
          const projectName =
            proj.projectId === GENERAL_WORKSPACE_PROJECT_ID ? 'Standalone Chats' : proj.name;
          const agents = orchestrator.store.listProjectAgents(proj.projectId);
          for (const agent of agents) {
            const messages = host.getAgentMessages(agent.agentId);
            let lastPreview = '';
            for (let i = messages.length - 1; i >= 0; i -= 1) {
              const candidate = messages[i];
              if (!candidate || (candidate.role !== 'user' && candidate.role !== 'assistant')) {
                continue;
              }
              const summary = summarizeMessageText(candidate);
              if (summary.length > 0) {
                lastPreview = truncateText(summary.replace(/\s+/g, ' '), MAX_PEER_PREVIEW_CHARS);
                break;
              }
            }
            peers.push({
              agentId: agent.agentId,
              displayName: agent.displayName,
              projectId: proj.projectId,
              projectName,
              modelId: agent.modelId,
              lifecycleState: agent.lifecycleState,
              messageCount: messages.length,
              lastMessagePreview: lastPreview,
              isSelf: agent.agentId === scope.agentId
            });
          }
        }

        return {
          ok: true,
          output: JSON.stringify({ count: peers.length, agents: peers }, null, 2)
        };
      } catch (err) {
        return formatPeerToolError(err);
      }
    }
  };

  const readPeerContextTool: SandboxedTool = {
    definition: {
      name: 'read_peer_context',
      description:
        'Read recent conversation turns from another agent by targetAgentId (truncated safely per turn).',
      inputSchema: {
        type: 'object',
        properties: {
          targetAgentId: {
            type: 'string',
            description: 'Target agentId to inspect.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Number of latest turns to return (1..20, default 8).'
          }
        },
        required: ['targetAgentId'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    execute: async (args, ctx) => {
      try {
        if (scope.allowSendPeerMessage?.() === false) {
          return {
            ok: false,
            output:
              'PermissionDenied: Peer agent collaboration is disabled (allowPeerAgentCollaboration=false).'
          };
        }
        const targetAgentId = readRequiredString(args, 'targetAgentId');
        const rawLimit = readOptionalInt(args, 'limit') ?? 8;
        const limit = Math.min(20, Math.max(1, rawLimit));

        const targetAgent = orchestrator.store.getAgent(targetAgentId);
        if (!targetAgent) {
          return {
            ok: false,
            output: `Peer agent not found: "${targetAgentId}". Call list_peer_agents to see valid agent IDs.`
          };
        }

        const project = orchestrator.store.getProject(targetAgent.projectId);
        const projectName =
          targetAgent.projectId === GENERAL_WORKSPACE_PROJECT_ID
            ? 'Standalone Chats'
            : (project?.name ?? targetAgent.projectId);

        if (targetAgent.projectId !== scope.projectId && host.ensureCrossProjectPeerAccess) {
          const gate = await host.ensureCrossProjectPeerAccess({
            callerProjectId: scope.projectId,
            callerAgentId: scope.agentId,
            runId: ctx.runId,
            toolName: 'read_peer_context',
            targetProjectId: targetAgent.projectId,
            targetProjectName: projectName,
            targetAgentId: targetAgent.agentId,
            targetAgentName: targetAgent.displayName,
            ...(ctx.signal ? { signal: ctx.signal } : {})
          });
          if (!gate.allowed) {
            return {
              ok: false,
              output:
                gate.reason ??
                `PermissionDenied: Cross-project access to agent "${targetAgent.displayName}" in "${projectName}" was not approved.`
            };
          }
        }

        const allMessages = host.getAgentMessages(targetAgentId);
        const readableTurns: Array<{
          role: 'user' | 'assistant';
          turnIndex: number;
          text: string;
          createdAt: number;
        }> = [];

        for (const msg of allMessages) {
          if (msg.role !== 'user' && msg.role !== 'assistant') {
            continue;
          }
          const text = summarizeMessageText(msg);
          if (text.length === 0) {
            continue;
          }
          readableTurns.push({
            role: msg.role,
            turnIndex: msg.turnIndex,
            text: truncateText(text, MAX_PEER_TURN_CHARS),
            createdAt: msg.createdAt
          });
        }

        const recent = readableTurns.slice(-limit);
        return {
          ok: true,
          output: JSON.stringify(
            {
              targetAgentId: targetAgent.agentId,
              displayName: targetAgent.displayName,
              projectId: targetAgent.projectId,
              projectName,
              modelId: targetAgent.modelId,
              lifecycleState: targetAgent.lifecycleState,
              totalMessages: readableTurns.length,
              messages: recent
            },
            null,
            2
          )
        };
      } catch (err) {
        return formatPeerToolError(err);
      }
    }
  };

  const sendPeerMessageTool: SandboxedTool = {
    definition: {
      name: 'send_peer_message',
      description:
        'Send a message to another agent by targetAgentId (wakes idle peers or queues into active ones). Recommend waitForReply: false for fire-and-forget long task handoffs; use waitForReply: true for quick questions or short synchronous checks.',
      inputSchema: {
        type: 'object',
        properties: {
          targetAgentId: {
            type: 'string',
            description: 'Target peer agentId (cannot be your own agentId).'
          },
          message: {
            type: 'string',
            description: 'Message or question to deliver to the target peer agent.'
          },
          waitForReply: {
            type: 'boolean',
            description:
              'Wait for the peer agent reply before returning (default: true). Pass false for fire-and-forget long task handoffs so the target runs asynchronously in the background.'
          }
        },
        required: ['targetAgentId', 'message'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: false
    },
    execute: async (args, ctx) => {
      try {
        if (scope.allowSendPeerMessage?.() === false) {
          return {
            ok: false,
            output:
              'PermissionDenied: Peer agent collaboration is disabled (allowPeerAgentCollaboration=false).'
          };
        }
        const targetAgentId = readRequiredString(args, 'targetAgentId');
        const message = readRequiredString(args, 'message');
        const waitForReply = readOptionalBoolean(args, 'waitForReply') ?? true;

        if (targetAgentId === scope.agentId) {
          return {
            ok: false,
            output: 'Cannot send a peer message to yourself (targetAgentId matches sender agentId).'
          };
        }

        const targetAgent = orchestrator.store.getAgent(targetAgentId);
        if (!targetAgent) {
          return {
            ok: false,
            output: `Peer agent not found: "${targetAgentId}". Call list_peer_agents to see valid agent IDs.`
          };
        }

        if (targetAgent.projectId !== scope.projectId && host.ensureCrossProjectPeerAccess) {
          const project = orchestrator.store.getProject(targetAgent.projectId);
          const projectName =
            targetAgent.projectId === GENERAL_WORKSPACE_PROJECT_ID
              ? 'Standalone Chats'
              : (project?.name ?? targetAgent.projectId);
          const gate = await host.ensureCrossProjectPeerAccess({
            callerProjectId: scope.projectId,
            callerAgentId: scope.agentId,
            runId: ctx.runId,
            toolName: 'send_peer_message',
            targetProjectId: targetAgent.projectId,
            targetProjectName: projectName,
            targetAgentId: targetAgent.agentId,
            targetAgentName: targetAgent.displayName,
            ...(ctx.signal ? { signal: ctx.signal } : {})
          });
          if (!gate.allowed) {
            return {
              ok: false,
              output:
                gate.reason ??
                `PermissionDenied: Cross-project messaging to agent "${targetAgent.displayName}" in "${projectName}" was not approved.`
            };
          }
        }

        const currentDepth = host.getActivePeerDepth(scope.agentId);
        const nextDepth = currentDepth + 1;
        if (nextDepth > maxDepth) {
          return {
            ok: false,
            output: `Peer communication recursion depth limit exceeded (maxDepth=${maxDepth}). Respond directly instead of forwarding further.`
          };
        }

        const result = await host.sendPeerMessage({
          senderAgentId: scope.agentId,
          senderName: scope.displayName,
          ...(scope.engineType !== undefined ? { senderEngineType: scope.engineType } : {}),
          senderProjectId: scope.projectId,
          targetAgentId: targetAgent.agentId,
          message,
          waitForReply,
          nextDepth,
          timeoutMs: defaultTimeoutMs,
          ...(ctx.signal ? { signal: ctx.signal } : {})
        });

        return {
          ok: true,
          output: JSON.stringify(result, null, 2)
        };
      } catch (err) {
        return formatPeerToolError(err);
      }
    }
  };

  return scope.allowSendPeerMessage?.() === false
    ? [listPeerAgentsTool, readPeerContextTool]
    : [listPeerAgentsTool, readPeerContextTool, sendPeerMessageTool];
}
