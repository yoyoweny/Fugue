import type { BlackboardTask, CollabGroup, CollabGroupMember } from '@fugue/protocol';
import type { OrchestratorStore } from '../store.js';
import type { StallWatchdogOptions, StallWatchdogPulse } from './types.js';

export interface StallWatchdogHost {
  readonly store: OrchestratorStore;
  emitStallWatchdogPulse(params: {
    group: CollabGroup;
    leadMember: CollabGroupMember;
    incompleteTasks: BlackboardTask[];
    content: string;
    timestamp: number;
  }): Promise<StallWatchdogPulse>;
}

/**
 * Zero-Token Group-Scoped Stall Watchdog.
 *
 * Pure deterministic inspection over SQLite state: whenever an active CollabGroup has
 * all members in WAITING state, zero pending human approvals, and >= 1 incomplete
 * blackboard task, it emits a lightweight wakeup pulse exclusively to the group's
 * lead_agent_id with an incomplete task snapshot.
 */
export class StallWatchdog {
  private readonly orchestrator: StallWatchdogHost;
  private readonly projectId?: string;
  private readonly cooldownMs: number;
  private readonly hasPendingApprovals?: (groupId: string) => boolean;
  private readonly nowFn: () => number;
  private readonly lastPulseByGroup = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(orchestrator: StallWatchdogHost, options: StallWatchdogOptions = {}) {
    this.orchestrator = orchestrator;
    this.projectId = options.projectId;
    this.cooldownMs = options.cooldownMs ?? 0;
    this.hasPendingApprovals = options.hasPendingApprovals;
    this.nowFn = options.now ?? (() => Date.now());
  }

  async checkStalledGroups(projectIdOverride?: string): Promise<StallWatchdogPulse[]> {
    const scopeProjectId = projectIdOverride ?? this.projectId;
    const activeGroups = this.orchestrator.store.listActiveCollabGroups(scopeProjectId);
    const now = this.nowFn();
    const pulses: StallWatchdogPulse[] = [];

    for (const group of activeGroups) {
      if (!group.leadAgentId) {
        continue;
      }

      if (this.cooldownMs > 0) {
        const prev = this.lastPulseByGroup.get(group.groupId);
        if (prev !== undefined && now - prev < this.cooldownMs) {
          continue;
        }
      }

      if (this.hasPendingApprovals?.(group.groupId)) {
        continue;
      }

      const members = this.orchestrator.store.listCollabGroupMembers(group.groupId);
      if (members.length === 0) {
        continue;
      }

      const leadMember = members.find((m) => m.agentId === group.leadAgentId);
      if (!leadMember) {
        continue;
      }

      const aliasByAgentId = new Map<string, string>(
        members.map((m) => [m.agentId, m.memberAlias])
      );

      let allWaiting = true;
      for (const m of members) {
        const agent = this.orchestrator.store.getAgent(m.agentId);
        if (!agent || agent.lifecycleState !== 'WAITING') {
          allWaiting = false;
          break;
        }
      }

      if (!allWaiting) {
        continue;
      }

      const tasks = this.orchestrator.store.listGroupTasks(group.groupId);
      const incompleteTasks = tasks.filter((t) => t.status !== 'completed');
      if (incompleteTasks.length === 0) {
        continue;
      }

      const snapshotLines = incompleteTasks.map((task) => {
        const assignee = task.assigneeAgentId
          ? `@${aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId}`
          : 'unassigned';
        const deps = task.dependsOn.length > 0 ? ` dependsOn=[${task.dependsOn.join(', ')}]` : '';
        return `- [${task.status}] ${task.taskId}: ${task.title} (assignee: ${assignee}${deps})`;
      });

      const content = [
        `[StallWatchdog] @${leadMember.memberAlias} All ${members.length} members in "${group.name}" are WAITING with no pending approvals, but ${incompleteTasks.length} task(s) remain incomplete:`,
        ...snapshotLines
      ].join('\n');

      const pulse = await this.orchestrator.emitStallWatchdogPulse({
        group,
        leadMember,
        incompleteTasks,
        content,
        timestamp: now
      });

      this.lastPulseByGroup.set(group.groupId, now);
      pulses.push(pulse);
    }

    return pulses;
  }

  start(intervalMs = 30_000): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.checkStalledGroups();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
