import {
  resolveEnginePeerCollabCapability,
  type AgentEngineType,
  type AgentLifecycleState,
  type PeerCollabCapability
} from '@fugue/protocol';
import { POCKET_DIRECT_NODE_ID } from '../../core/mobile-types';
import type { MobileStoreSnapshot } from '../../store/types';

export interface PeerReferenceCandidate {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  projectId: string;
  projectName: string;
  deviceId: string;
  lifecycleState: AgentLifecycleState;
  peerCollabCapability?: PeerCollabCapability;
}

export interface ReferencedPeerChip {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  projectId: string;
  projectName: string;
  readOnly: boolean;
}

export interface AtMentionMatch {
  query: string;
  triggerStart: number;
}

/**
 * Resolves whether the active composer target supports bidirectional MCP peer messaging
 * or falls back to honest `context_only` summary injection (`§1.2`).
 */
export function resolveActiveEnginePeerCapability(
  snapshot: MobileStoreSnapshot
): PeerCollabCapability {
  if (!snapshot.allowPeerAgentCollaboration) return 'context_only';
  if (snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) return 'context_only';
  const cache = snapshot.hostWorkspaces[snapshot.selectedNodeId];
  const projId = cache?.selectedProjectId;
  const agId = cache?.selectedAgentId;
  if (!cache || !projId || !agId) return 'context_only';
  const activeAgent = (cache.agentsByProject[projId] ?? []).find((a) => a.agentId === agId);
  if (!activeAgent) return 'context_only';
  if (activeAgent.peerCollabCapability) return activeAgent.peerCollabCapability;
  return resolveEnginePeerCollabCapability(activeAgent.engineType);
}

/**
 * Collects selectable non-active peer agents across paired host workspaces.
 */
export function collectSelectablePeerAgents(
  snapshot: MobileStoreSnapshot
): PeerReferenceCandidate[] {
  const out: PeerReferenceCandidate[] = [];
  const activeDeviceId =
    snapshot.selectedNodeId !== POCKET_DIRECT_NODE_ID ? snapshot.selectedNodeId : null;
  const activeAgentId = activeDeviceId
    ? snapshot.hostWorkspaces[activeDeviceId]?.selectedAgentId
    : undefined;

  for (const host of snapshot.hostDevices) {
    const cache = snapshot.hostWorkspaces[host.deviceId];
    if (!cache) continue;
    for (const proj of cache.projects) {
      for (const agt of cache.agentsByProject[proj.projectId] ?? []) {
        if (agt.agentId === activeAgentId && host.deviceId === activeDeviceId) continue;
        out.push({
          agentId: agt.agentId,
          displayName: agt.displayName,
          engineType: agt.engineType,
          projectId: proj.projectId,
          projectName: proj.name,
          deviceId: host.deviceId,
          lifecycleState: agt.lifecycleState,
          peerCollabCapability: agt.peerCollabCapability
        });
      }
    }
  }
  return out;
}

/**
 * Detects an active trailing `@mention` token inside composer input.
 */
export function detectAtMentionTrigger(draftText: string): AtMentionMatch | null {
  const match = /(?:^|\s)@([^\s@]{0,32})$/.exec(draftText);
  if (!match) return null;
  const query = match[1] ?? '';
  const atPos = draftText.lastIndexOf('@');
  if (atPos < 0) return null;
  return { query, triggerStart: atPos };
}

export function stripTrailingMentionToken(draftText: string, triggerStart: number): string {
  if (triggerStart < 0 || triggerStart > draftText.length) return draftText;
  const before = draftText.slice(0, triggerStart).replace(/[ \t]+$/, '');
  return before;
}

export function filterPeerMentionCandidates(
  candidates: readonly PeerReferenceCandidate[],
  query: string
): PeerReferenceCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return candidates.slice(0, 8);
  return candidates
    .filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.projectName.toLowerCase().includes(q) ||
        c.engineType.toLowerCase().includes(q)
    )
    .slice(0, 8);
}

export function buildPeerChipFromCandidate(
  candidate: PeerReferenceCandidate,
  activeCapability: PeerCollabCapability
): ReferencedPeerChip {
  return {
    agentId: candidate.agentId,
    displayName: candidate.displayName,
    engineType: candidate.engineType,
    projectId: candidate.projectId,
    projectName: candidate.projectName,
    readOnly: activeCapability === 'context_only' || candidate.peerCollabCapability === 'context_only'
  };
}

/**
 * Inserts a peer chip if not already present (idempotent deduplication by `agentId`).
 */
export function upsertPeerChipDeduplicated(
  existing: readonly ReferencedPeerChip[],
  chip: ReferencedPeerChip
): { next: ReferencedPeerChip[]; duplicateId: string | null } {
  if (existing.some((c) => c.agentId === chip.agentId)) {
    return { next: [...existing], duplicateId: chip.agentId };
  }
  return { next: [...existing, chip], duplicateId: null };
}

/**
 * Locates the host device/project/agent or standalone thread matching a peer agent ID.
 */
export function findPeerAgentLocation(
  snapshot: MobileStoreSnapshot,
  agentId: string,
  hintProjectId?: string
):
  | { type: 'host_agent'; deviceId: string; projectId: string; agentId: string }
  | { type: 'standalone'; sessionId: string }
  | null {
  for (const host of snapshot.hostDevices) {
    const cache = snapshot.hostWorkspaces[host.deviceId];
    if (!cache) continue;
    const orderedProjects = hintProjectId
      ? [
          ...cache.projects.filter((p) => p.projectId === hintProjectId),
          ...cache.projects.filter((p) => p.projectId !== hintProjectId)
        ]
      : cache.projects;
    for (const proj of orderedProjects) {
      const hit = (cache.agentsByProject[proj.projectId] ?? []).find((a) => a.agentId === agentId);
      if (hit) {
        return {
          type: 'host_agent',
          deviceId: host.deviceId,
          projectId: proj.projectId,
          agentId: hit.agentId
        };
      }
    }
  }
  const standalone = snapshot.standaloneSessions.find((s) => s.sessionId === agentId);
  if (standalone) {
    return { type: 'standalone', sessionId: standalone.sessionId };
  }
  return null;
}
