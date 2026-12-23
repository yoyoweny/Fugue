import { POCKET_DIRECT_NODE_ID } from '../../core/mobile-types';
import type { MobileStoreSnapshot } from '../../store/types';

export interface LiveRelayBarItem {
  key: string;
  kind: 'running' | 'approval';
  deviceName: string;
  taskTitle: string;
  targetType: 'host_agent' | 'standalone';
  deviceId?: string;
  projectId?: string;
  agentId?: string;
  sessionId?: string;
}

/**
 * Selects the highest-priority background cross-device run or pending approval
 * that the user is NOT currently viewing (`§8`), or `null` when idle / dismissed.
 */
export function selectCrossDeviceLiveRelayItem(
  snapshot: MobileStoreSnapshot,
  dismissedKeys: Readonly<Record<string, boolean>> = {}
): LiveRelayBarItem | null {
  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeHostId = isPocket ? null : snapshot.selectedNodeId;
  const activeCache = activeHostId ? snapshot.hostWorkspaces[activeHostId] : undefined;
  const activeProjectId = activeCache?.selectedProjectId;
  const activeAgentId = activeCache?.selectedAgentId;

  let firstRunning: LiveRelayBarItem | null = null;

  for (const host of snapshot.hostDevices) {
    if (!host.online) continue;
    const cache = snapshot.hostWorkspaces[host.deviceId];
    if (!cache) continue;

    for (const proj of cache.projects) {
      for (const agent of cache.agentsByProject[proj.projectId] ?? []) {
        const isCurrentlyViewing =
          !isPocket &&
          activeHostId === host.deviceId &&
          activeProjectId === proj.projectId &&
          activeAgentId === agent.agentId;
        if (isCurrentlyViewing) continue;

        const key = `host:${host.deviceId}:${proj.projectId}:${agent.agentId}`;
        if (dismissedKeys[key]) continue;

        const approvals = cache.pendingApprovalsByAgent[agent.agentId] ?? [];
        const taskTitle = agent.displayName || proj.name;

        if (approvals.length > 0 || agent.lifecycleState === 'AWAITING_APPROVAL') {
          return {
            key,
            kind: 'approval',
            deviceName: host.name,
            taskTitle,
            targetType: 'host_agent',
            deviceId: host.deviceId,
            projectId: proj.projectId,
            agentId: agent.agentId
          };
        }

        if (
          !firstRunning &&
          (agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'PAUSED')
        ) {
          firstRunning = {
            key,
            kind: 'running',
            deviceName: host.name,
            taskTitle,
            targetType: 'host_agent',
            deviceId: host.deviceId,
            projectId: proj.projectId,
            agentId: agent.agentId
          };
        }
      }
    }
  }

  if (firstRunning) return firstRunning;

  for (const [sessionId, active] of Object.entries(snapshot.remoteGeneratingBySessionId)) {
    if (!active) continue;
    if (isPocket && snapshot.activeStandaloneSessionId === sessionId) continue;
    const key = `standalone:${sessionId}`;
    if (dismissedKeys[key]) continue;
    const session = snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
    const peerDevice = snapshot.accountDevices.find(
      (d) => d.online && d.deviceId !== snapshot.deviceId
    );
    return {
      key,
      kind: 'running',
      deviceName: peerDevice?.name ?? 'Fugue',
      taskTitle: session?.title ?? 'Task',
      targetType: 'standalone',
      sessionId
    };
  }

  return null;
}
