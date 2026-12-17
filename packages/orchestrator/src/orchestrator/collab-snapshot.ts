import type { AgentInstanceSummary, BlackboardTask, BoardMessage, CollabGroupMember } from '@fugue/protocol';
import type { AgentActiveGroupMembership, OrchestratorStore } from '../store.js';
import type { SplitCollabContext } from './types.js';

const MAX_RECENT_BOARD_MESSAGES = 8;
const MAX_BOARD_MESSAGE_PREVIEW_CHARS = 240;

interface MemberLookup {
  readonly allMembers: CollabGroupMember[];
  readonly aliasByAgentId: Map<string, string>;
  readonly agentSummaryById: Map<string, AgentInstanceSummary>;
}

function buildMemberLookup(store: OrchestratorStore, groupId: string): MemberLookup {
  const allMembers = store.listCollabGroupMembers(groupId);
  const aliasByAgentId = new Map<string, string>();
  const agentSummaryById = new Map<string, AgentInstanceSummary>();

  for (const member of allMembers) {
    aliasByAgentId.set(member.agentId, member.memberAlias);
    const summary = store.getAgent(member.agentId);
    if (summary) {
      agentSummaryById.set(member.agentId, summary);
    }
  }

  return { allMembers, aliasByAgentId, agentSummaryById };
}

function formatLeadLabel(leadAgentId: string | undefined, aliasByAgentId: ReadonlyMap<string, string>): string {
  return leadAgentId
    ? `@${aliasByAgentId.get(leadAgentId) ?? leadAgentId} (\`${leadAgentId}\`)`
    : 'Peer-to-peer (no designated lead)';
}

function formatTasksSection(
  tasks: readonly BlackboardTask[],
  aliasByAgentId: ReadonlyMap<string, string>
): string[] {
  const lines: string[] = ['', `### Blackboard Tasks & Contract References (${tasks.length})`];
  if (tasks.length === 0) {
    lines.push('- No blackboard tasks assigned yet.');
    return lines;
  }

  for (const task of tasks) {
    const assigneeLabel = task.assigneeAgentId
      ? `@${aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId}`
      : 'unassigned';
    const depsLabel = task.dependsOn.length > 0 ? task.dependsOn.join(', ') : 'none';
    const contractsLabel = task.contractRefs.length > 0 ? task.contractRefs.join(', ') : 'none';
    const deliverablePart = task.deliverableSummary
      ? ` | deliverable: ${task.deliverableSummary}`
      : '';
    lines.push(
      `- [${task.status}] \`${task.taskId}\` **${task.title}** (assignee: ${assigneeLabel} | dependsOn: ${depsLabel} | contracts: ${contractsLabel}) — acceptance: ${task.acceptanceCriteria}${deliverablePart}`
    );
  }
  return lines;
}

function formatRecentBoardMessage(
  msg: BoardMessage,
  aliasByAgentId: ReadonlyMap<string, string>
): string {
  const author = msg.authorAgentId
    ? `@${aliasByAgentId.get(msg.authorAgentId) ?? msg.authorAgentId}`
    : 'system/user';
  const taskPart = msg.relatedTaskId ? ` (task: ${msg.relatedTaskId})` : '';
  const flattened = msg.content.replace(/\s+/g, ' ').trim();
  const preview =
    flattened.length > MAX_BOARD_MESSAGE_PREVIEW_CHARS
      ? `${flattened.slice(0, MAX_BOARD_MESSAGE_PREVIEW_CHARS - 3)}...`
      : flattened;
  return `- [#${msg.msgSeq}] ${author}${taskPart}: ${preview}`;
}

function renderStaticTopologyFromMemberships(
  store: OrchestratorStore,
  memberships: readonly AgentActiveGroupMembership[]
): string | undefined {
  if (memberships.length === 0) {
    return undefined;
  }

  const sections: string[] = ['# Active Collaboration Group Topology'];

  for (const { group, member: self } of memberships) {
    const { allMembers, aliasByAgentId, agentSummaryById } = buildMemberLookup(store, group.groupId);
    const leadLabel = formatLeadLabel(group.leadAgentId, aliasByAgentId);

    const lines: string[] = [
      '',
      `## Group: ${group.name} (\`${group.groupId}\`)`,
      `- **Shared Goal**: ${group.sharedGoal}`,
      `- **Lead**: ${leadLabel}`,
      '',
      '### Your Role Directive',
      `- **Member Alias**: @${self.memberAlias}`,
      `- **Role Directive**: ${self.roleDirective}`
    ];
    if (self.focusScope) {
      lines.push(`- **Focus Scope**: ${self.focusScope}`);
    }

    lines.push('', `### Group Roster (${allMembers.length} members)`);
    for (const member of allMembers) {
      const agent = agentSummaryById.get(member.agentId);
      const displayName = agent ? agent.displayName : member.agentId;
      const scopeText = member.focusScope ? ` | scope: ${member.focusScope}` : '';
      // Strictly omit mutable lifecycleState / tasks / board messages so Segment 2 stays byte-identical!
      lines.push(
        `- **@${member.memberAlias}** (\`${member.agentId}\`, "${displayName}"): ${member.roleDirective}${scopeText}`
      );
    }

    sections.push(lines.join('\n'));
  }

  return sections.join('\n');
}

function renderDynamicSnapshotFromMemberships(
  store: OrchestratorStore,
  agentId: string,
  memberships: readonly AgentActiveGroupMembership[]
): string | undefined {
  if (memberships.length === 0) {
    return undefined;
  }

  const sections: string[] = ['# Active Collaboration Group Snapshot'];

  for (const { group } of memberships) {
    const { aliasByAgentId } = buildMemberLookup(store, group.groupId);
    const lines: string[] = ['', `## Group: ${group.name} (\`${group.groupId}\`)`];

    const tasks = store.listGroupTasks(group.groupId);
    lines.push(...formatTasksSection(tasks, aliasByAgentId));

    const unread = store.readUnreadBoardMessages(group.groupId, agentId, false);
    const allBoardMessages = store.listGroupBoardMessages(group.groupId);
    const recentMessages = allBoardMessages.slice(-MAX_RECENT_BOARD_MESSAGES);

    lines.push('', '### Board Status', `- Unread board messages: ${unread.length}`);
    if (recentMessages.length > 0) {
      lines.push('', `### Recent Board Messages (${recentMessages.length})`);
      for (const msg of recentMessages) {
        lines.push(formatRecentBoardMessage(msg, aliasByAgentId));
      }
    }

    sections.push(lines.join('\n'));
  }

  return sections.join('\n');
}

/**
 * Upgrade 3 (Static Track — Cacheable Segment 2):
 * Returns ONLY static group charter & member role topology (group name, shared goal, lead alias,
 * member aliases + roleDirective + focusScope, and this agent's role directive). Never includes
 * mutable task statuses, live blackboard messages, or volatile lifecycle states.
 * Returns `undefined` for standalone solo agents (strictly zero noise).
 */
export function buildStaticCollabTopologyForAgent(
  store: OrchestratorStore,
  agentId: string
): string | undefined {
  const memberships = store.listActiveMembershipsForAgent(agentId);
  return renderStaticTopologyFromMemberships(store, memberships);
}

/**
 * Upgrade 3 (Dynamic Track — Non-Cacheable Segment 4):
 * Returns ONLY volatile runtime collaboration state (current blackboard tasks + statuses +
 * assignees + dependencies, unread alert count, and recent board messages).
 * Returns `undefined` for standalone solo agents (strictly zero noise).
 */
export function buildDynamicCollabSnapshotForAgent(
  store: OrchestratorStore,
  agentId: string
): string | undefined {
  const memberships = store.listActiveMembershipsForAgent(agentId);
  return renderDynamicSnapshotFromMemberships(store, agentId, memberships);
}

/**
 * Computes both static topology (Segment 2) and volatile dynamic snapshot (Segment 4)
 * from a single membership query so session-host keeps prompt cache prefixes byte-identical.
 */
export function buildSplitCollabContextForAgent(
  store: OrchestratorStore,
  agentId: string
): SplitCollabContext {
  const memberships = store.listActiveMembershipsForAgent(agentId);
  if (memberships.length === 0) {
    return {};
  }

  const primaryGroupId = memberships[0]?.group.groupId;
  const staticTopology = renderStaticTopologyFromMemberships(store, memberships);
  const dynamicSnapshot = renderDynamicSnapshotFromMemberships(store, agentId, memberships);

  return {
    ...(primaryGroupId !== undefined ? { groupId: primaryGroupId } : {}),
    ...(staticTopology !== undefined ? { staticTopology } : {}),
    ...(dynamicSnapshot !== undefined ? { dynamicSnapshot } : {})
  };
}

/**
 * Legacy combined Tier-0 CollabGroup snapshot generator (100% backward-compatible).
 * Returns `undefined` for standalone solo agents (zero board/roster noise).
 */
export function buildGroupSnapshotForAgent(
  store: OrchestratorStore,
  agentId: string
): string | undefined {
  const memberships = store.listActiveMembershipsForAgent(agentId);
  if (memberships.length === 0) {
    return undefined;
  }

  const sections: string[] = ['# Active Collaboration Group Snapshot'];

  for (const { group, member: self } of memberships) {
    const { allMembers, aliasByAgentId, agentSummaryById } = buildMemberLookup(store, group.groupId);
    const leadLabel = formatLeadLabel(group.leadAgentId, aliasByAgentId);

    const lines: string[] = [
      '',
      `## Group: ${group.name} (\`${group.groupId}\`)`,
      `- **Shared Goal**: ${group.sharedGoal}`,
      `- **Lead**: ${leadLabel}`,
      '',
      '### Your Role Directive',
      `- **Member Alias**: @${self.memberAlias}`,
      `- **Role Directive**: ${self.roleDirective}`
    ];
    if (self.focusScope) {
      lines.push(`- **Focus Scope**: ${self.focusScope}`);
    }

    lines.push('', `### Group Roster (${allMembers.length} members)`);
    for (const member of allMembers) {
      const agent = agentSummaryById.get(member.agentId);
      const displayName = agent ? agent.displayName : member.agentId;
      const state = agent ? agent.lifecycleState : 'UNKNOWN';
      const scopeText = member.focusScope ? ` | scope: ${member.focusScope}` : '';
      lines.push(
        `- **@${member.memberAlias}** (\`${member.agentId}\`, "${displayName}", state=${state}): ${member.roleDirective}${scopeText}`
      );
    }

    const tasks = store.listGroupTasks(group.groupId);
    lines.push(...formatTasksSection(tasks, aliasByAgentId));

    const unread = store.readUnreadBoardMessages(group.groupId, agentId, false);
    lines.push('', '### Board Status', `- Unread board messages: ${unread.length}`);

    sections.push(lines.join('\n'));
  }

  return sections.join('\n');
}
