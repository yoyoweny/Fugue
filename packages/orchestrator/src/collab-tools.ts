import type {
  CollabGroupMember,
  SandboxedTool,
  TaskStatus,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import {
  CrossProjectIsolationError,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';

export interface CollaborationToolScope {
  projectId: string;
  agentId: string;
}

const VALID_TASK_STATUSES = new Set<TaskStatus>([
  'pending',
  'ready',
  'in_progress',
  'completed',
  'blocked'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new TypeError(`Argument "${key}" must be a string.`);
  }
  return val;
}

function readRequiredString(args: Record<string, unknown>, key: string): string {
  const val = readOptionalString(args, key);
  if (!val || val.trim().length === 0) {
    throw new TypeError(`Argument "${key}" must be a non-empty string.`);
  }
  return val;
}

function readOptionalStringArray(
  args: Record<string, unknown>,
  key: string
): string[] | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || !val.every((item): item is string => typeof item === 'string')) {
    throw new TypeError(`Argument "${key}" must be an array of strings.`);
  }
  return val;
}

function verifyScopeContext(
  scope: CollaborationToolScope,
  ctx: ToolExecutionContext
): ToolExecutionResult | undefined {
  if (ctx.projectId !== scope.projectId) {
    return {
      ok: false,
      output: `CrossProjectIsolationError: Execution context project "${ctx.projectId}" does not match bound collaboration scope "${scope.projectId}".`
    };
  }
  if (ctx.agentId !== scope.agentId) {
    return {
      ok: false,
      output: `ValidationError: Execution context agent "${ctx.agentId}" does not match bound collaboration scope "${scope.agentId}".`
    };
  }
  return undefined;
}

function formatToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return {
      ok: false,
      output: `${err.name}: ${err.message}`
    };
  }
  return {
    ok: false,
    output: `Error: ${String(err)}`
  };
}

/**
 * Creates the 4 on-demand natural-language collaboration primitive tools bound
 * to a specific (projectId, agentId) isolation scope:
 * - workspace_list_agents
 * - collab_form_or_update_group
 * - collab_assign_task
 * - collab_post_board
 */
export function createCollaborationTools(
  orchestrator: LocalWorkspaceOrchestrator,
  scope: CollaborationToolScope
): SandboxedTool[] {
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

  const collabAssignTaskTool: SandboxedTool = {
    definition: {
      name: 'collab_assign_task',
      description:
        'Create a new group blackboard task with optional DAG prerequisites, or update an existing task status/assignee/deliverable (automatically unlocking downstream ready tasks when completed).',
      inputSchema: {
        type: 'object',
        properties: {
          groupId: {
            type: 'string',
            description: 'Target CollabGroup ID.'
          },
          taskId: {
            type: 'string',
            description: 'Existing taskId to update, or optional custom ID for a new task.'
          },
          title: {
            type: 'string',
            description: 'Task title (required when creating a new task).'
          },
          briefContext: {
            type: 'string',
            description: 'Self-contained task context and objective (required when creating).'
          },
          contractRefs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Paths to shared design or API contract documents.'
          },
          acceptanceCriteria: {
            type: 'string',
            description: 'Acceptance criteria for task completion (required when creating).'
          },
          assigneeAgentId: {
            type: 'string',
            description: 'Assigned group member agentId or @memberAlias.'
          },
          dependsOn: {
            type: 'array',
            items: { type: 'string' },
            description: 'Prerequisite task IDs that must complete before this task unlocks.'
          },
          status: {
            type: 'string',
            enum: ['pending', 'ready', 'in_progress', 'completed', 'blocked'],
            description: 'Updated status when modifying an existing task.'
          },
          deliverableSummary: {
            type: 'string',
            description: 'Summary of delivered output when updating/completing a task.'
          }
        },
        required: ['groupId'],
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
        const groupId = readRequiredString(args, 'groupId');
        const group = await orchestrator.getCollabGroup(groupId);
        if (!group) {
          return { ok: false, output: `OrchestratorNotFoundError: CollabGroup not found: ${groupId}` };
        }
        if (group.projectId !== scope.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: group "${groupId}" belongs to project "${group.projectId}", not "${scope.projectId}".`
          );
        }

        const callerMember = orchestrator.store.getCollabGroupMember(groupId, scope.agentId);
        if (!callerMember) {
          return {
            ok: false,
            output: `OrchestratorValidationError: Agent "${scope.agentId}" is not a member of group "${groupId}".`
          };
        }

        const rawAssignee = readOptionalString(args, 'assigneeAgentId');
        let resolvedAssigneeAgentId: string | undefined;
        if (rawAssignee !== undefined && rawAssignee.trim().length > 0) {
          const members = await orchestrator.listCollabGroupMembers(groupId);
          const cleaned = rawAssignee.trim().replace(/^@+/, '');
          const matchedByAlias = members.find(
            (m) => m.memberAlias.toLowerCase() === cleaned.toLowerCase()
          );
          resolvedAssigneeAgentId = matchedByAlias ? matchedByAlias.agentId : rawAssignee.trim();
        }

        const taskId = readOptionalString(args, 'taskId');
        const existingTask = taskId ? orchestrator.store.getTask(taskId) : undefined;

        if (existingTask) {
          if (existingTask.groupId !== groupId) {
            return {
              ok: false,
              output: `OrchestratorValidationError: Task "${existingTask.taskId}" does not belong to group "${groupId}".`
            };
          }
          const rawStatus = readOptionalString(args, 'status');
          const nextStatus = (rawStatus ?? existingTask.status) as TaskStatus;
          if (!VALID_TASK_STATUSES.has(nextStatus)) {
            throw new TypeError(`Invalid task status: ${String(rawStatus)}`);
          }
          const deliverableSummary = readOptionalString(args, 'deliverableSummary');
          const result = await orchestrator.updateTaskStatus({
            taskId: existingTask.taskId,
            status: nextStatus,
            actorAgentId: scope.agentId,
            ...(deliverableSummary !== undefined ? { deliverableSummary } : {}),
            ...(resolvedAssigneeAgentId !== undefined
              ? { assigneeAgentId: resolvedAssigneeAgentId }
              : {})
          });
          return {
            ok: true,
            output: JSON.stringify(result, null, 2)
          };
        }

        const title = readRequiredString(args, 'title');
        const briefContext = readRequiredString(args, 'briefContext');
        const acceptanceCriteria = readRequiredString(args, 'acceptanceCriteria');
        const contractRefs = readOptionalStringArray(args, 'contractRefs');
        const dependsOn = readOptionalStringArray(args, 'dependsOn');

        const created = await orchestrator.createTask({
          groupId,
          title,
          briefContext,
          acceptanceCriteria,
          ...(taskId !== undefined ? { taskId } : {}),
          ...(contractRefs !== undefined ? { contractRefs } : {}),
          ...(dependsOn !== undefined ? { dependsOn } : {}),
          ...(resolvedAssigneeAgentId !== undefined
            ? { assigneeAgentId: resolvedAssigneeAgentId }
            : {})
        });
        return {
          ok: true,
          output: JSON.stringify({ task: created }, null, 2)
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const collabPostBoardTool: SandboxedTool = {
    definition: {
      name: 'collab_post_board',
      description:
        'Post a coordination message to a CollabGroup board and selectively wake only explicitly @mentioned teammates in that group.',
      inputSchema: {
        type: 'object',
        properties: {
          groupId: {
            type: 'string',
            description: 'Target CollabGroup ID.'
          },
          content: {
            type: 'string',
            description: 'Board message body. Mention teammates with @alias to wake them.'
          },
          mentions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional explicit list of member aliases or agentIds to wake.'
          },
          relatedTaskId: {
            type: 'string',
            description: 'Optional blackboard task ID associated with this message.'
          }
        },
        required: ['groupId', 'content'],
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
        const groupId = readRequiredString(args, 'groupId');
        const group = await orchestrator.getCollabGroup(groupId);
        if (!group) {
          return { ok: false, output: `OrchestratorNotFoundError: CollabGroup not found: ${groupId}` };
        }
        if (group.projectId !== scope.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: group "${groupId}" belongs to project "${group.projectId}", not "${scope.projectId}".`
          );
        }

        const content = readRequiredString(args, 'content');
        const mentions = readOptionalStringArray(args, 'mentions');
        const relatedTaskId = readOptionalString(args, 'relatedTaskId');

        const result = await orchestrator.postBoardMessage({
          groupId,
          authorAgentId: scope.agentId,
          content,
          ...(mentions !== undefined ? { mentions } : {}),
          ...(relatedTaskId !== undefined ? { relatedTaskId } : {})
        });
        return {
          ok: true,
          output: JSON.stringify(result, null, 2)
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  return [
    workspaceListAgentsTool,
    collabFormOrUpdateGroupTool,
    collabAssignTaskTool,
    collabPostBoardTool
  ];
}
