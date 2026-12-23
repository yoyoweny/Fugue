import type {
  AgentEngineType,
  AgentInstanceSummary,
  AnchoredStateCard,
  CanonicalMessage,
  PeerCollabCapability,
  ProjectWorkspace,
  ReferencedPeerSnapshot
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  collectReadablePeerTurns,
  MAX_PEER_TURN_CHARS,
  truncateText,
  type CrossProjectPeerAccessRequest
} from '../peer-tools/index.js';

const MAX_INJECTED_PEERS = 5;
const MAX_INJECTED_TURNS_PER_PEER = 6;
const MAX_PEER_INJECTION_CHARS = 16_000;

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

function resolveProjectDisplayName(
  orchestrator: LocalWorkspaceOrchestrator,
  projectId: string
): string {
  if (projectId === GENERAL_WORKSPACE_PROJECT_ID) {
    return 'Standalone Chats';
  }
  return orchestrator.store.getProject(projectId)?.name ?? projectId;
}

export function toReferencedPeerSnapshots(
  peers: readonly AgentInstanceSummary[],
  orchestrator?: LocalWorkspaceOrchestrator
): ReferencedPeerSnapshot[] {
  return peers.map((peer) => {
    const projectName = orchestrator
      ? resolveProjectDisplayName(orchestrator, peer.projectId)
      : peer.projectId === GENERAL_WORKSPACE_PROJECT_ID
        ? 'Standalone Chats'
        : undefined;
    return {
      agentId: peer.agentId,
      displayName: peer.displayName,
      engineType: peer.engineType,
      projectId: peer.projectId,
      ...(projectName !== undefined ? { projectName } : {})
    };
  });
}

/**
 * Resolves peer agents referenced explicitly via `referencedPeerAgentIds` OR via `@DisplayName` / `@agentId`
 * mentions in the prompt across ALL non-archived projects + Standalone Chats (prioritizing the current
 * project first, excluding self, deduplicated, capped to `MAX_INJECTED_PEERS`).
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
    const sameProjectPeers: AgentInstanceSummary[] = [];
    const crossProjectPeers: AgentInstanceSummary[] = [];
    for (const proj of orchestrator.store.listProjects()) {
      for (const peer of orchestrator.store.listProjectAgents(proj.projectId)) {
        if (seenIds.has(peer.agentId) || peer.archivedAt !== undefined) continue;
        if (peer.projectId === projectId) {
          sameProjectPeers.push(peer);
        } else {
          crossProjectPeers.push(peer);
        }
      }
    }
    sameProjectPeers.sort((a, b) => b.displayName.length - a.displayName.length);
    crossProjectPeers.sort((a, b) => b.displayName.length - a.displayName.length);
    for (const peer of [...sameProjectPeers, ...crossProjectPeers]) {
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

/**
 * Builds a concise dynamic-tail pointer for Native engine runs whenever the user dragged
 * peer agent chips (`referencedPeerAgentIds`) or mentioned `@DisplayName` / `@agentId`,
 * telling the model the exact peer identifiers and Native tool names (`read_peer_context`,
 * `send_peer_message`).
 */
export function buildPeerReferencePrefixForNative(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  projectId: string;
  callerAgentId: string;
  prompt: string;
  referencedPeerAgentIds?: readonly string[];
  allowPeerCollaboration?: boolean;
}): { prefix?: string; referencedPeers: ReferencedPeerSnapshot[] } {
  const peers = resolveReferencedPeerAgents({
    orchestrator: params.orchestrator,
    projectId: params.projectId,
    callerAgentId: params.callerAgentId,
    prompt: params.prompt,
    ...(params.referencedPeerAgentIds !== undefined
      ? { referencedPeerAgentIds: params.referencedPeerAgentIds }
      : {})
  });
  const referencedPeers = toReferencedPeerSnapshots(peers, params.orchestrator);
  if (peers.length === 0) {
    return { referencedPeers };
  }
  const refs = peers
    .map((p) => {
      const projName = resolveProjectDisplayName(params.orchestrator, p.projectId);
      return `${p.displayName} (agentId=${p.agentId}, project=${projName}, engine=${p.engineType})`;
    })
    .join('; ');
  if (params.allowPeerCollaboration === false) {
    return {
      referencedPeers,
      prefix: `## Referenced Peer Agent(s)\nThe user referenced: ${refs}. Peer agent collaboration is currently disabled in Settings (allowPeerAgentCollaboration=false); inform the user if they need peer access enabled.`
    };
  }
  return {
    referencedPeers,
    prefix: [
      '## Referenced Peer Agent(s)',
      `The user referenced: ${refs}.`,
      'Use `read_peer_context` (with `targetAgentId`) to read their recent turns and state card, or `send_peer_message` (with `targetAgentId` and `message`) to collaborate with them.'
    ].join('\n')
  };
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

  // Bidirectional engines have MCP tools; place an explicit XML directive directly above THIS user prompt.
  if (params.peerCollabCapability === 'bidirectional') {
    const peerLines = peers.map((p) => {
      const projName = resolveProjectDisplayName(params.orchestrator, p.projectId);
      const safeName = p.displayName.replace(/["\r\n]+/g, ' ').trim();
      const safeProj = projName.replace(/["\r\n]+/g, ' ').trim();
      return `- Display Name: "${safeName}" | targetAgentId: "${p.agentId}" | project: "${safeProj}" | engine: "${p.engineType}"`;
    });
    const firstId = peers[0]?.agentId ?? '';
    const actionLine =
      peers.length === 1
        ? `Call \`fugue_read_peer_context({ targetAgentId: "${firstId}" })\` directly to inspect their conversation, or \`fugue_send_peer_message({ targetAgentId: "${firstId}", message: "..." })\` to collaborate with them. Do NOT inspect other peer agents unless asked.`
        : 'Call `fugue_read_peer_context({ targetAgentId: "..." })` directly to inspect their conversation, or `fugue_send_peer_message({ targetAgentId: "...", message: "..." })` to collaborate with them. Do NOT inspect other peer agents unless asked.';
    return [
      '<referenced_peer_agents>',
      'The user explicitly attached the following peer conversation(s) to THIS message. When the user says "this chat / this agent / 这个聊天 / 这个agent", they mean THIS target (NOT earlier turns in this conversation):',
      ...peerLines,
      actionLine,
      '</referenced_peer_agents>'
    ].join('\n');
  }

  const sections: string[] = [
    '<referenced_peer_agents>',
    'The user explicitly attached the following peer conversation(s) to THIS message. When the user says "this chat / this agent / 这个聊天 / 这个agent", they mean THIS target (NOT earlier turns in this conversation).',
    '[Fugue Referenced Peer Context (Read-Only Fallback — Engine lacks bidirectional MCP; you cannot send messages directly back to them.)]'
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
    const perPeerBudget = Math.max(
      2_000,
      Math.floor((MAX_PEER_INJECTION_CHARS - 1_500) / Math.max(1, peers.length))
    );
    const collected = collectReadablePeerTurns({
      messages: safe.messages,
      limit: MAX_INJECTED_TURNS_PER_PEER,
      ...(peerRoot ? { workspaceRoot: peerRoot } : {}),
      maxCharsPerTurn: Math.min(MAX_PEER_TURN_CHARS, perPeerBudget),
      totalBudgetChars: perPeerBudget
    });
    const recentTurns = collected.messages.map((turn) => {
      const label = turn.role === 'user' ? 'User' : 'Assistant';
      return `- **${label}**: ${turn.text}`;
    });
    if (recentTurns.length > 0) {
      peerLines.push('#### Recent Turns', ...recentTurns);
    } else if (!safe.stateCard) {
      peerLines.push('- No prior turns recorded yet.');
    }
    sections.push(peerLines.join('\n'));
  }

  sections.push('</referenced_peer_agents>');
  let output = sections.join('\n\n');
  if (output.length > MAX_PEER_INJECTION_CHARS) {
    output = `${output.slice(0, MAX_PEER_INJECTION_CHARS - 28)}\n... [peer context truncated]`;
  }
  return output;
}
