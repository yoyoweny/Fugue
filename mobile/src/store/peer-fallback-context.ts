import { redactDiagnosticText } from '../core/mobile-helpers';
import type { MobileChatMessage } from '../core/mobile-types';
import type { MobileStoreInternals } from './types';

const MAX_RECENT_TURNS = 6;
const MAX_LATEST_TURN_CHARS = 4_000;
const MAX_OLDER_TURN_CHARS = 1_200;
const MAX_PEER_SECTION_CHARS = 6_000;
const MAX_TOTAL_DIRECTIVE_CHARS = 12_000;

function formatClippedTurn(role: string, rawText: string, maxChars: number): string {
  const clean = redactDiagnosticText(rawText)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const clipped = clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
  return `  - [${role}]: ${clipped}`;
}

function appendFilteredTurns(
  lines: string[],
  rawMessages: readonly MobileChatMessage[],
  maxSectionChars = MAX_PEER_SECTION_CHARS
): void {
  // Exclude empty and tool-only assistant messages so prose reports are never crowded out.
  const proseTurns = rawMessages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0)
    .slice(-MAX_RECENT_TURNS);
  if (proseTurns.length === 0) return;

  const headerChars = lines.reduce((sum, l) => sum + l.length + 1, 0);
  let budgetLeft = Math.max(0, maxSectionChars - headerChars);
  if (budgetLeft < 120) return;
  const selectedReversed: string[] = [];

  for (let i = proseTurns.length - 1; i >= 0; i -= 1) {
    const turn = proseTurns[i]!;
    const isLatest = i === proseTurns.length - 1;
    const perTurnCap = Math.min(
      isLatest ? MAX_LATEST_TURN_CHARS : MAX_OLDER_TURN_CHARS,
      budgetLeft
    );
    if (perTurnCap < 120) break;

    const formatted = formatClippedTurn(turn.role, turn.text, perTurnCap);
    if (!isLatest && formatted.length + 1 > budgetLeft) break;

    selectedReversed.push(formatted);
    budgetLeft -= formatted.length + 1;
    if (budgetLeft <= 0) break;
  }

  for (let i = selectedReversed.length - 1; i >= 0; i -= 1) {
    lines.push(selectedReversed[i]!);
  }
}

/**
 * Builds rich, bounded read-only context for Pocket Direct (`context_only`) turns from
 * both host workspaces and standalone sessions, including StateCard summaries and non-empty turns
 * (up to 4,000 chars for the latest turn).
 */
export function buildReferencedPeersFallbackDirective(
  store: MobileStoreInternals,
  referencedPeerAgentIds?: readonly string[]
): string | undefined {
  if (!referencedPeerAgentIds || referencedPeerAgentIds.length === 0) return undefined;
  const sections: string[] = [];
  let totalChars = 0;

  for (const agentId of referencedPeerAgentIds) {
    if (totalChars >= MAX_TOTAL_DIRECTIVE_CHARS) break;
    const sectionBudget = Math.min(MAX_PEER_SECTION_CHARS, MAX_TOTAL_DIRECTIVE_CHARS - totalChars);
    let matched = false;

    for (const host of store.snapshot.hostDevices) {
      const cache = store.snapshot.hostWorkspaces[host.deviceId];
      if (!cache) continue;
      for (const proj of cache.projects) {
        const agt = (cache.agentsByProject[proj.projectId] ?? []).find((a) => a.agentId === agentId);
        if (!agt) continue;
        matched = true;
        const lines: string[] = [
          `Peer @${agt.displayName} (${agt.engineType} · ${proj.name} on ${host.name} · ${agt.lifecycleState})`
        ];
        appendFilteredTurns(lines, cache.messagesByAgent[agentId] ?? [], sectionBudget);
        const section = lines.join('\n');
        sections.push(section);
        totalChars += section.length;
        break;
      }
      if (matched) break;
    }
    if (matched) continue;

    const standalone = store.snapshot.standaloneSessions.find((s) => s.sessionId === agentId);
    if (standalone) {
      const lines: string[] = [
        `Peer @${standalone.title} (${standalone.engineType ?? 'direct'} · ${standalone.modelId})`
      ];
      if (standalone.stateCard?.slot6_currentActiveFocus) {
        lines.push(`  Focus: ${redactDiagnosticText(standalone.stateCard.slot6_currentActiveFocus).slice(0, 220)}`);
      }
      if (standalone.stateCard?.slot2_architecturalConsensus?.length) {
        lines.push(
          `  Decisions: ${redactDiagnosticText(standalone.stateCard.slot2_architecturalConsensus.slice(-3).join('; ')).slice(0, 260)}`
        );
      }
      appendFilteredTurns(lines, standalone.messages, sectionBudget);
      const section = lines.join('\n');
      sections.push(section);
      totalChars += section.length;
    }
  }

  if (sections.length === 0) return undefined;
  return `<referenced_peer_agents_readonly>\nThe user explicitly attached the following peer conversation(s) to THIS message (NOT earlier turns):\n${sections.join('\n\n')}\n</referenced_peer_agents_readonly>`;
}
