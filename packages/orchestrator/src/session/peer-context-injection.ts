import { scrubPersonalPathsInText } from '@fugue/client-core';
import type {
  AgentEngineType,
  AgentInstanceSummary,
  AnchoredStateCard,
  CanonicalMessage,
  PeerCollabCapability,
  ProjectWorkspace
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  MAX_PEER_TURN_CHARS,
  summarizeMessageText,
  truncateText,
  type CrossProjectPeerAccessRequest
} from '../peer-tools/index.js';

const MAX_INJECTED_PEERS = 5;
const MAX_INJECTED_TURNS_PER_PEER = 6;
const MAX_PEER_INJECTION_CHARS = 6_000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasMentionInPrompt(prompt: string, token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  const escaped = escapeRegex(trimmed);
  const re = new RegExp(`(?:^|[\\s(\\[{"'「『（])${'@'}${escaped}(?=$|[\\s),.!?:;\\]}"'」』），。！？：；/])`, 'i');
  return re.test(prompt);
}

/**
 * Resolves peer agents referenced explicitly via `referencedPeerAgentIds` OR via `@DisplayName` / `@agentId`
 * mentions in the prompt (excluding self, deduplicated, capped to `MAX_INJECTED_PEERS`).
 */
export function resolveReferencedPeerAgents(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  projectId: string;
  callerAgentId: string;
  prompt: string;
  referencedPeerAgentIds?: readonly string[];
}): AgentInstanceSummary[] {
  const { orchestrator, projectId, callerAgentId, prompt, referencedPeerAgentIds } = params;
  const resolved: AgentInstanceSummary[] = [];
  const seenIds = new Set<string>([callerAgentId]);

  if (Array.isArray(referencedPeerAgentIds)) {
    for (const rawId of referencedPeerAgentIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || seenIds.has(id)) continue;
      const found = orchestrator.store.getAgent(id);
      if (found) {
        seenIds.add(found.agentId);
        resolved.push(found);
        if (resolved.length >= MAX_INJECTED_PEERS) return resolved;
      }
    }
  }

  if (prompt.includes('@')) {
    const projectPeers = orchestrator.store
      .listProjectAgents(projectId)
      .filter((peer) => !seenIds.has(peer.agentId))
      .sort((a, b) => b.displayName.length - a.displayName.length);
    for (const peer of projectPeers) {
      if (
        hasMentionInPrompt(prompt, peer.displayName) ||
        hasMentionInPrompt(prompt, peer.agentId)
      ) {
        seenIds.add(peer.agentId);
        resolved.push(peer);
        if (resolved.length >= MAX_INJECTED_PEERS) break;
      }
    }
  }

  return resolved;
}

function formatStateCardLines(card: AnchoredStateCard): string[] {
  const lines: string[] = [];
  if (card.slot1_goalAndHardConstraintsRef.length > 0) {
    lines.push(`- Goal & Constraints: ${card.slot1_goalAndHardConstraintsRef.slice(0, 4).join('; ')}`);
  }
  if (card.slot2_architecturalConsensus.length > 0) {
    lines.push(`- Decisions: ${card.slot2_architecturalConsensus.slice(0, 4).join('; ')}`);
  }
  if (card.slot3_modifiedFilesLedger.length > 0) {
    const files = card.slot3_modifiedFilesLedger
      .slice(0, 8)
      .map((f) => `${f.path} (${truncateText(f.changeSummary, 80)})`)
      .join(', ');
    lines.push(`- Modified Files: ${files}`);
  }
  if (card.slot6_currentActiveFocus.trim().length > 0) {
    lines.push(`- Active Focus: ${card.slot6_currentActiveFocus.trim()}`);
  }
  if (card.slot7_pendingNextSteps.length > 0) {
    lines.push(`- Next Steps: ${card.slot7_pendingNextSteps.slice(0, 4).join('; ')}`);
  }
  return lines;
}

export async function buildPeerContextPrefixForBridge(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  engineType: AgentEngineType;
  workspaceRoot: string;
  runId: string;
  prompt: string;
  referencedPeerAgentIds?: readonly string[];
  peerCollabCapability: PeerCollabCapability;
  signal?: AbortSignal;
  getAgentMessages: (agentId: string) => CanonicalMessage[];
  loadStateCard: (projectId: string, agentId: string) => Promise<AnchoredStateCard | undefined>;
  sanitizeForTarget: (
    messages: readonly CanonicalMessage[],
    stateCard?: AnchoredStateCard
  ) => Promise<{ messages: CanonicalMessage[]; stateCard?: AnchoredStateCard }>;
  ensureCrossProjectPeerAccess?: (
    req: CrossProjectPeerAccessRequest
  ) => Promise<{ allowed: boolean; reason?: string }>;
}): Promise<string | undefined> {
  const peers = resolveReferencedPeerAgents({
    orchestrator: params.orchestrator,
    projectId: params.project.projectId,
    callerAgentId: params.agent.agentId,
    prompt: params.prompt,
    ...(params.referencedPeerAgentIds !== undefined
      ? { referencedPeerAgentIds: params.referencedPeerAgentIds }
      : {})
  });
  if (peers.length === 0) return undefined;

  // Bidirectional engines already have MCP tools; supply a lightweight pointer when peers were explicitly referenced.
  if (params.peerCollabCapability === 'bidirectional') {
    if (!params.referencedPeerAgentIds?.length) return undefined;
    const refs = peers
      .map((p) => `${p.displayName} (agentId=${p.agentId}, engine=${p.engineType})`)
      .join('; ');
    return `[Referenced peer agent(s): ${refs} — use fugue_read_peer_context or fugue_send_peer_message when needed]`;
  }

  const sections: string[] = [
    '[Fugue Referenced Peer Context (Read-Only Fallback — Engine lacks bidirectional MCP)]',
    'You are running on a context-only engine. Below is the latest read-only StateCard and recent turns of referenced peer agent(s); you cannot send messages directly back to them.'
  ];

  for (const peer of peers) {
    const peerProject = params.orchestrator.store.getProject(peer.projectId);
    const peerProjectName =
      peer.projectId === GENERAL_WORKSPACE_PROJECT_ID
        ? 'Standalone Chats'
        : (peerProject?.name ?? peer.projectId);
    if (peer.projectId !== params.project.projectId) {
      if (!params.ensureCrossProjectPeerAccess) {
        sections.push(`### Peer: ${peer.displayName} (${peer.agentId})\n- [Cross-project context skipped: approval gate unavailable]`);
        continue;
      }
      const gate = await params.ensureCrossProjectPeerAccess({
        callerProjectId: params.project.projectId,
        callerAgentId: params.agent.agentId,
        runId: params.runId,
        toolName: 'read_peer_context',
        targetProjectId: peer.projectId,
        targetProjectName: peerProjectName,
        targetAgentId: peer.agentId,
        targetAgentName: peer.displayName,
        ...(params.signal ? { signal: params.signal } : {})
      });
      if (!gate.allowed) {
        sections.push(`### Peer: ${peer.displayName} (${peer.agentId})\n- [Cross-project context skipped: access not approved]`);
        continue;
      }
    }

    const rawMsgs = params.getAgentMessages(peer.agentId);
    const rawCard = await params.loadStateCard(peer.projectId, peer.agentId).catch(() => undefined);
    const safe = await params.sanitizeForTarget(rawMsgs, rawCard);
    const peerRoot = peerProject?.workspaceRoot ?? params.workspaceRoot;

    const peerLines: string[] = [
      `### Peer: ${peer.displayName} (agentId=${peer.agentId}, engine=${peer.engineType}, state=${peer.lifecycleState})`
    ];
    if (safe.stateCard) {
      const cardLines = formatStateCardLines(safe.stateCard);
      if (cardLines.length > 0) {
        peerLines.push('#### State Card', ...cardLines);
      }
    }
    const turns: string[] = [];
    for (const msg of safe.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const summary = summarizeMessageText(msg);
      if (!summary) continue;
      const label = msg.role === 'user' ? 'User' : 'Assistant';
      const clean = scrubPersonalPathsInText(summary, peerRoot);
      turns.push(`- **${label}**: ${truncateText(clean, Math.min(MAX_PEER_TURN_CHARS, 500))}`);
    }
    const recentTurns = turns.slice(-MAX_INJECTED_TURNS_PER_PEER);
    if (recentTurns.length > 0) {
      peerLines.push('#### Recent Turns', ...recentTurns);
    } else if (!safe.stateCard) {
      peerLines.push('- No prior turns recorded yet.');
    }
    sections.push(peerLines.join('\n'));
  }

  let output = sections.join('\n\n');
  if (output.length > MAX_PEER_INJECTION_CHARS) {
    output = `${output.slice(0, MAX_PEER_INJECTION_CHARS - 28)}\n... [peer context truncated]`;
  }
  return output;
}
