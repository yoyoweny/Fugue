import { randomUUID } from 'node:crypto';
import type {
  BlackboardTask,
  CollabGroupMember,
  EventEnvelope,
  TaskStatus
} from '@fugue/protocol';
import { assertAgentInCollabGroup, dedupeStrings } from './collab-service.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type AgentWakeupEvent,
  type CreateTaskParams,
  type OrchestratorServiceDeps,
  type UpdateTaskStatusParams,
  type UpdateTaskStatusResult
} from './types.js';

export async function createBlackboardTask(
  deps: OrchestratorServiceDeps,
  params: CreateTaskParams
): Promise<BlackboardTask> {
  const group = deps.store.getCollabGroup(params.groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
  }

  const title = params.title.trim();
  const briefContext = params.briefContext.trim();
  const acceptanceCriteria = params.acceptanceCriteria.trim();
  if (!title || !briefContext || !acceptanceCriteria) {
    throw new OrchestratorValidationError(
      'Task requires non-empty title, briefContext, and acceptanceCriteria.'
    );
  }

  const taskId = params.taskId?.trim() || `task_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const dependsOn = dedupeStrings(params.dependsOn ?? []);
  const contractRefs = dedupeStrings(params.contractRefs ?? []);

  if (dependsOn.includes(taskId)) {
    throw new OrchestratorValidationError(`Task "${taskId}" cannot depend on itself.`);
  }

  let assigneeMember: CollabGroupMember | undefined;
  if (params.assigneeAgentId !== undefined && params.assigneeAgentId.trim().length > 0) {
    assigneeMember = assertAgentInCollabGroup(deps.store, group, params.assigneeAgentId.trim());
  }

  let allDepsCompleted = true;
  for (const depTaskId of dependsOn) {
    const depTask = deps.store.getTask(depTaskId);
    if (!depTask) {
      throw new OrchestratorNotFoundError(`Prerequisite task not found: ${depTaskId}`);
    }
    if (depTask.groupId !== group.groupId) {
      const depGroup = deps.store.getCollabGroup(depTask.groupId);
      if (depGroup && depGroup.projectId !== group.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: task "${depTaskId}" belongs to project "${depGroup.projectId}", not "${group.projectId}".`
        );
      }
      throw new OrchestratorValidationError(
        `Prerequisite task "${depTaskId}" belongs to another group ("${depTask.groupId}").`
      );
    }
    if (depTask.status !== 'completed') {
      allDepsCompleted = false;
    }
  }

  const initialStatus: TaskStatus = allDepsCompleted ? 'ready' : 'pending';
  const now = deps.nowFn();

  const { createdTask, envelope, wakeups } = deps.store.withTransaction(() => {
    const task: BlackboardTask = {
      taskId,
      groupId: group.groupId,
      title,
      briefContext,
      contractRefs,
      acceptanceCriteria,
      status: initialStatus,
      dependsOn,
      updatedAt: now,
      ...(assigneeMember ? { assigneeAgentId: assigneeMember.agentId } : {})
    };

    const saved = deps.store.insertTask(task);
    const env = deps.store.appendEvent({
      projectId: group.projectId,
      agentId: assigneeMember?.agentId ?? group.leadAgentId ?? 'orchestrator',
      groupId: group.groupId,
      runId: 'orchestrator',
      timestamp: now,
      payload: {
        type: 'collab.task_updated',
        groupId: group.groupId,
        task: saved
      }
    });

    const pendingWakeups: AgentWakeupEvent[] = [];
    if (saved.status === 'ready' && assigneeMember) {
      pendingWakeups.push({
        reason: 'task_assigned',
        projectId: group.projectId,
        groupId: group.groupId,
        targetAgentId: assigneeMember.agentId,
        targetMemberAlias: assigneeMember.memberAlias,
        task: saved,
        summary: `Task "${saved.title}" (${saved.taskId}) is ready and assigned to @${assigneeMember.memberAlias}.`,
        timestamp: now
      });
    }

    return { createdTask: saved, envelope: env, wakeups: pendingWakeups };
  });

  deps.emitEvent(envelope);
  await deps.dispatchWakeups(wakeups);
  return createdTask;
}

export function listGroupBlackboardTasks(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  groupId: string
): BlackboardTask[] {
  const group = deps.store.getCollabGroup(groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
  }
  return deps.store.listGroupTasks(groupId);
}

export async function updateBlackboardTaskStatus(
  deps: OrchestratorServiceDeps,
  params: UpdateTaskStatusParams
): Promise<UpdateTaskStatusResult> {
  const existingTask = deps.store.getTask(params.taskId);
  if (!existingTask) {
    throw new OrchestratorNotFoundError(`Task not found: ${params.taskId}`);
  }
  const group = deps.store.getCollabGroup(existingTask.groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${existingTask.groupId}`);
  }

  if (params.actorAgentId !== undefined) {
    assertAgentInCollabGroup(deps.store, group, params.actorAgentId);
  }

  let nextAssigneeMember: CollabGroupMember | undefined;
  if (params.assigneeAgentId !== undefined) {
    nextAssigneeMember = assertAgentInCollabGroup(deps.store, group, params.assigneeAgentId);
  }

  const now = deps.nowFn();

  const { updatedTask, unlockedTasks, envelopes, wakeups } = deps.store.withTransaction(() => {
    const saved = deps.store.updateTask(existingTask.taskId, {
      status: params.status,
      ...(params.deliverableSummary !== undefined
        ? { deliverableSummary: params.deliverableSummary }
        : {}),
      ...(nextAssigneeMember ? { assigneeAgentId: nextAssigneeMember.agentId } : {}),
      updatedAt: now
    });

    if (!saved) {
      throw new OrchestratorNotFoundError(`Task disappeared during update: ${existingTask.taskId}`);
    }

    const emittedEnvelopes: EventEnvelope[] = [
      deps.store.appendEvent({
        projectId: group.projectId,
        agentId: params.actorAgentId ?? saved.assigneeAgentId ?? group.leadAgentId ?? 'orchestrator',
        groupId: group.groupId,
        runId: 'orchestrator',
        timestamp: now,
        payload: {
          type: 'collab.task_updated',
          groupId: group.groupId,
          task: saved
        }
      })
    ];

    const newlyUnlocked: BlackboardTask[] = [];
    const pendingWakeups: AgentWakeupEvent[] = [];

    const members = deps.store.listCollabGroupMembers(group.groupId);
    const memberByAgentId = new Map<string, CollabGroupMember>(
      members.map((m) => [m.agentId, m])
    );

    if (
      saved.status === 'ready' &&
      saved.assigneeAgentId &&
      (existingTask.status !== 'ready' || existingTask.assigneeAgentId !== saved.assigneeAgentId)
    ) {
      const assignee = memberByAgentId.get(saved.assigneeAgentId);
      if (assignee) {
        pendingWakeups.push({
          reason: 'task_assigned',
          projectId: group.projectId,
          groupId: group.groupId,
          targetAgentId: assignee.agentId,
          targetMemberAlias: assignee.memberAlias,
          ...(params.actorAgentId ? { triggeredByAgentId: params.actorAgentId } : {}),
          task: saved,
          summary: `Task "${saved.title}" (${saved.taskId}) is now ready for @${assignee.memberAlias}.`,
          timestamp: now
        });
      }
    }

    if (saved.status === 'completed') {
      const groupTasks = deps.store.listGroupTasks(group.groupId);
      const taskById = new Map<string, BlackboardTask>(groupTasks.map((t) => [t.taskId, t]));

      for (const candidate of groupTasks) {
        if (candidate.status !== 'pending' || !candidate.dependsOn.includes(saved.taskId)) {
          continue;
        }

        const allPrereqsDone = candidate.dependsOn.every((depId) => {
          const dep = taskById.get(depId);
          return dep !== undefined && dep.status === 'completed';
        });
        if (!allPrereqsDone) {
          continue;
        }

        const unlocked = deps.store.updateTask(candidate.taskId, {
          status: 'ready',
          updatedAt: now
        });
        if (!unlocked) {
          continue;
        }

        taskById.set(unlocked.taskId, unlocked);
        newlyUnlocked.push(unlocked);

        emittedEnvelopes.push(
          deps.store.appendEvent({
            projectId: group.projectId,
            agentId: unlocked.assigneeAgentId ?? group.leadAgentId ?? 'orchestrator',
            groupId: group.groupId,
            runId: 'orchestrator',
            timestamp: now,
            payload: {
              type: 'collab.task_updated',
              groupId: group.groupId,
              task: unlocked
            }
          })
        );

        const targetAgentId = unlocked.assigneeAgentId ?? group.leadAgentId;
        if (targetAgentId) {
          const targetMember = memberByAgentId.get(targetAgentId);
          if (targetMember) {
            pendingWakeups.push({
              reason: 'task_unlocked',
              projectId: group.projectId,
              groupId: group.groupId,
              targetAgentId: targetMember.agentId,
              targetMemberAlias: targetMember.memberAlias,
              ...(params.actorAgentId ? { triggeredByAgentId: params.actorAgentId } : {}),
              task: unlocked,
              summary: `Prerequisites completed (${saved.taskId}); task "${unlocked.title}" (${unlocked.taskId}) is unlocked and ready for @${targetMember.memberAlias}.`,
              timestamp: now
            });
          }
        }
      }
    }

    return {
      updatedTask: saved,
      unlockedTasks: newlyUnlocked,
      envelopes: emittedEnvelopes,
      wakeups: pendingWakeups
    };
  });

  for (const env of envelopes) {
    deps.emitEvent(env);
  }
  await deps.dispatchWakeups(wakeups);

  return {
    task: updatedTask,
    unlockedTasks,
    wakeups
  };
}
