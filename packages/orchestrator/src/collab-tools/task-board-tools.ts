import type { SandboxedTool, TaskStatus } from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  VALID_TASK_STATUSES,
  formatToolError,
  readOptionalString,
  readOptionalStringArray,
  readRequiredString,
  verifyScopeContext,
  type CollaborationToolScope
} from './helpers.js';

export function createTaskBoardCollaborationTools(
  orchestrator: LocalWorkspaceOrchestrator,
  scope: CollaborationToolScope
): [SandboxedTool, SandboxedTool] {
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

  return [collabAssignTaskTool, collabPostBoardTool];
}
