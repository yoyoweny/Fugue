import type { CollabGroupMember, SandboxedTool } from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  formatToolError,
  isRecord,
  readOptionalString,
  readRequiredString,
  verifyScopeContext,
  type CollaborationToolScope
} from './helpers.js';

export function createGroupCollaborationTools(
  orchestrator: LocalWorkspaceOrchestrator,
  scope: CollaborationToolScope
): [SandboxedTool, SandboxedTool] {
  const workspaceListAgentsTool: SandboxedTool = {
    definition: {
      name: 'workspace_list_agents',
      description:
        'List all Agent instances in the current project workspace along with their display names, lifecycle states, and active collaboration group memberships.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    async execute(_args, ctx) {
      const scopeErr = verifyScopeContext(scope, ctx);
      if (scopeErr) {
        return scopeErr;
      }
      try {
        const agents = await orchestrator.listProjectAgents(scope.projectId);
        const enriched = agents.map((agent) => {
          const activeGroups = orchestrator.store
            .listActiveMembershipsForAgent(agent.agentId)
            .map(({ group, member }) => ({
              groupId: group.groupId,
              groupName: group.name,
              memberAlias: member.memberAlias,
              roleDirective: member.roleDirective
            }));
          return {
            ...agent,
            activeGroups
          };
        });
        return {
          ok: true,
          output: JSON.stringify(
            {
              projectId: scope.projectId,
              count: enriched.length,
              agents: enriched
            },
            null,
            2
          )
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const collabFormOrUpdateGroupTool: SandboxedTool = {
    definition: {
      name: 'collab_form_or_update_group',
      description:
        'Create or dynamically update an intent-driven CollabGroup within the current project using free-form natural-language role directives. Unlisted agents remain completely independent with zero board noise.',
      inputSchema: {
        type: 'object',
        properties: {
          groupId: {
            type: 'string',
            description: 'Optional existing CollabGroup ID to update.'
          },
          name: {
            type: 'string',
            description: 'Human-readable collaboration group name.'
          },
          sharedGoal: {
            type: 'string',
            description: 'Shared objective of this collaboration group.'
          },
          leadAgentId: {
            type: 'string',
            description: 'Optional lead agentId (must belong to members).'
          },
          status: {
            type: 'string',
            enum: ['active', 'archived'],
            description: 'Lifecycle status of the group.'
          },
          members: {
            type: 'array',
            description: 'Members to include in the collaboration group.',
            items: {
              type: 'object',
              properties: {
                agentId: { type: 'string' },
                memberAlias: { type: 'string' },
                roleDirective: { type: 'string' },
                focusScope: { type: 'string' }
              },
              required: ['agentId', 'memberAlias', 'roleDirective'],
              additionalProperties: false
            }
          }
        },
        required: ['name', 'sharedGoal', 'members'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: false
    },
    async execute(args, ctx) {
      const scopeErr = verifyScopeContext(scope, ctx);
      if (scopeErr) {
        return scopeErr;
      }
      try {
        const groupId = readOptionalString(args, 'groupId');
        const name = readRequiredString(args, 'name');
        const sharedGoal = readRequiredString(args, 'sharedGoal');
        const leadAgentId = readOptionalString(args, 'leadAgentId');
        const rawStatus = readOptionalString(args, 'status');
        if (rawStatus !== undefined && rawStatus !== 'active' && rawStatus !== 'archived') {
          throw new TypeError('Argument "status" must be "active" or "archived".');
        }

        const rawMembers = args.members;
        if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
          throw new TypeError('Argument "members" must be a non-empty array.');
        }

        const members: Array<
          Pick<CollabGroupMember, 'agentId' | 'memberAlias' | 'roleDirective' | 'focusScope'>
        > = rawMembers.map((entry, idx) => {
          if (!isRecord(entry)) {
            throw new TypeError(`members[${idx}] must be an object.`);
          }
          const focusScope = readOptionalString(entry, 'focusScope');
          return {
            agentId: readRequiredString(entry, 'agentId'),
            memberAlias: readRequiredString(entry, 'memberAlias'),
            roleDirective: readRequiredString(entry, 'roleDirective'),
            ...(focusScope !== undefined ? { focusScope } : {})
          };
        });

        const group = await orchestrator.formOrUpdateCollabGroup({
          projectId: scope.projectId,
          name,
          sharedGoal,
          members,
          ...(groupId !== undefined ? { groupId } : {}),
          ...(leadAgentId !== undefined ? { leadAgentId } : {}),
          ...(rawStatus !== undefined ? { status: rawStatus } : {})
        });
        const savedMembers = await orchestrator.listCollabGroupMembers(group.groupId);

        return {
          ok: true,
          output: JSON.stringify({ group, members: savedMembers }, null, 2)
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  return [workspaceListAgentsTool, collabFormOrUpdateGroupTool];
}
