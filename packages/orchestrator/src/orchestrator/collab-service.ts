import { randomUUID } from 'node:crypto';
import type { CollabGroup, CollabGroupMember } from '@fugue/protocol';
import type { OrchestratorStore } from '../store.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type FormOrUpdateCollabGroupParams,
  type OrchestratorServiceDeps
} from './types.js';

export function normalizeMentionToken(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

export function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function assertAgentInCollabGroup(
  store: OrchestratorStore,
  group: CollabGroup,
  agentId: string
): CollabGroupMember {
  const agent = store.getAgent(agentId);
  if (!agent) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  if (agent.projectId !== group.projectId) {
    throw new CrossProjectIsolationError(
      `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", cannot access group "${group.groupId}" in project "${group.projectId}".`
    );
  }
  const member = store.getCollabGroupMember(group.groupId, agentId);
  if (!member) {
    throw new OrchestratorValidationError(
      `Agent "${agentId}" is not a member of CollabGroup "${group.groupId}".`
    );
  }
  return member;
}

export function formOrUpdateCollabGroupRecord(
  deps: Pick<OrchestratorServiceDeps, 'store' | 'nowFn'>,
  params: FormOrUpdateCollabGroupParams
): CollabGroup {
  const project = deps.store.getProject(params.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
  }

  const name = params.name.trim();
  const sharedGoal = params.sharedGoal.trim();
  if (!name) {
    throw new OrchestratorValidationError('CollabGroup name must be non-empty.');
  }
  if (!sharedGoal) {
    throw new OrchestratorValidationError('CollabGroup sharedGoal must be non-empty.');
  }
  if (!Array.isArray(params.members) || params.members.length === 0) {
    throw new OrchestratorValidationError('CollabGroup must include at least one member.');
  }

  const now = deps.nowFn();
  const seenAgentIds = new Set<string>();
  const seenAliases = new Set<string>();
  const normalizedMembers: Array<{
    agentId: string;
    memberAlias: string;
    roleDirective: string;
    focusScope?: string;
  }> = [];

  for (const rawMember of params.members) {
    const agentId = rawMember.agentId.trim();
    const memberAlias = normalizeMentionToken(rawMember.memberAlias);
    const roleDirective = rawMember.roleDirective.trim();

    if (!agentId || !memberAlias || !roleDirective) {
      throw new OrchestratorValidationError(
        'Each group member requires non-empty agentId, memberAlias, and roleDirective.'
      );
    }

    const agent = deps.store.getAgent(agentId);
    if (!agent) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    if (agent.projectId !== params.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", cannot join group in project "${params.projectId}".`
      );
    }

    if (seenAgentIds.has(agentId)) {
      throw new OrchestratorValidationError(`Duplicate member agentId in group: ${agentId}`);
    }
    const aliasKey = memberAlias.toLowerCase();
    if (seenAliases.has(aliasKey)) {
      throw new OrchestratorValidationError(`Duplicate memberAlias in group: "${memberAlias}"`);
    }

    seenAgentIds.add(agentId);
    seenAliases.add(aliasKey);

    const focusScope = rawMember.focusScope?.trim();
    normalizedMembers.push({
      agentId,
      memberAlias,
      roleDirective,
      ...(focusScope ? { focusScope } : {})
    });
  }

  let leadAgentId: string | undefined;
  if (params.leadAgentId !== undefined && params.leadAgentId.trim().length > 0) {
    leadAgentId = params.leadAgentId.trim();
    const leadAgent = deps.store.getAgent(leadAgentId);
    if (!leadAgent) {
      throw new OrchestratorNotFoundError(`Lead agent not found: ${leadAgentId}`);
    }
    if (leadAgent.projectId !== params.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: leadAgentId "${leadAgentId}" belongs to project "${leadAgent.projectId}", not "${params.projectId}".`
      );
    }
    if (!seenAgentIds.has(leadAgentId)) {
      throw new OrchestratorValidationError(
        `leadAgentId "${leadAgentId}" must be listed in the group members.`
      );
    }
  }

  return deps.store.withTransaction(() => {
    let existing: CollabGroup | undefined;
    if (params.groupId) {
      existing = deps.store.getCollabGroup(params.groupId);
      if (!existing) {
        throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
      }
      if (existing.projectId !== params.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: group "${params.groupId}" belongs to project "${existing.projectId}", not "${params.projectId}".`
        );
      }
    } else {
      existing = deps.store.getCollabGroupByName(params.projectId, name);
    }

    const status = params.status ?? existing?.status ?? 'active';
    let savedGroup: CollabGroup;

    if (existing) {
      const updated = deps.store.updateCollabGroup({
        groupId: existing.groupId,
        name,
        sharedGoal,
        leadAgentId: leadAgentId ?? null,
        status
      });
      if (!updated) {
        throw new OrchestratorNotFoundError(`CollabGroup disappeared: ${existing.groupId}`);
      }
      savedGroup = updated;
    } else {
      const newGroup: CollabGroup = {
        groupId: `grp_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        projectId: params.projectId,
        name,
        sharedGoal,
        status,
        createdAt: now,
        ...(leadAgentId !== undefined ? { leadAgentId } : {})
      };
      savedGroup = deps.store.insertCollabGroup(newGroup);
    }

    const memberRecords: CollabGroupMember[] = normalizedMembers.map((m) => ({
      groupId: savedGroup.groupId,
      agentId: m.agentId,
      memberAlias: m.memberAlias,
      roleDirective: m.roleDirective,
      joinedAt: now,
      ...(m.focusScope !== undefined ? { focusScope: m.focusScope } : {})
    }));

    deps.store.replaceCollabGroupMembers(savedGroup.groupId, memberRecords);
    return savedGroup;
  });
}

export function listProjectCollabGroupRecords(
  store: OrchestratorStore,
  projectId: string,
  status?: 'active' | 'archived'
): CollabGroup[] {
  const project = store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  return store.listProjectCollabGroups(projectId, status);
}

export function listCollabGroupMemberRecords(
  store: OrchestratorStore,
  groupId: string
): CollabGroupMember[] {
  const group = store.getCollabGroup(groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
  }
  return store.listCollabGroupMembers(groupId);
}
