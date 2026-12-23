import type {
  AgentEngineType,
  AgentInstanceSummary,
  PeerCollabCapability,
  ProjectWorkspace,
  WorkspaceTreeEntry
} from '@fugue/protocol';

export interface FlattenedWorkspaceEntry {
  path: string;
  name: string;
  dir: string;
  type: 'file' | 'directory';
}

export type UnifiedMentionCandidate =
  | {
      kind: 'agent';
      id: string;
      agentId: string;
      engineType: AgentEngineType;
      projectId?: string;
      lifecycleState?: string;
      peerCollabCapability?: PeerCollabCapability;
      label: string;
      insertText: string;
      subtitle?: string;
    }
  | {
      kind: 'file';
      id: string;
      entry: FlattenedWorkspaceEntry;
      label: string;
      insertText: string;
      subtitle?: string;
    };

export interface AtMentionContext {
  startIndex: number;
  query: string;
}

export function flattenWorkspaceTreeEntries(
  entries: readonly WorkspaceTreeEntry[] | undefined,
  maxEntries = 1_200
): FlattenedWorkspaceEntry[] {
  if (!entries || entries.length === 0) {
    return [];
  }
  const out: FlattenedWorkspaceEntry[] = [];
  const walk = (nodes: readonly WorkspaceTreeEntry[]): void => {
    for (const node of nodes) {
      if (out.length >= maxEntries) {
        return;
      }
      const cleanPath = node.path.replace(/\\/g, '/').replace(/^[./]+/, '').trim();
      if (cleanPath) {
        const lastSlash = cleanPath.lastIndexOf('/');
        const name = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : node.name || cleanPath;
        const dir = lastSlash >= 0 ? cleanPath.slice(0, lastSlash) : '';
        out.push({ path: cleanPath, name, dir, type: node.type });
      }
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(entries);
  return out;
}

function fuzzyMatchScore(target: string, query: string): number {
  if (!query) {
    return 1;
  }
  const t = target.toLowerCase();
  const q = query.toLowerCase();
  if (t === q) {
    return 120;
  }
  if (t.startsWith(q)) {
    return 100 - Math.min(20, t.length - q.length);
  }
  const idx = t.indexOf(q);
  if (idx !== -1) {
    return 80 - Math.min(30, idx);
  }
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) {
      qi += 1;
      consecutive += 1;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  if (qi < q.length) {
    return 0;
  }
  return 20 + Math.min(40, bonus) - Math.min(15, t.length - q.length);
}

export function filterWorkspaceMentionCandidates(
  entries: readonly FlattenedWorkspaceEntry[],
  query: string,
  limit = 12
): FlattenedWorkspaceEntry[] {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return entries.slice(0, limit);
  }
  const scored: Array<{ entry: FlattenedWorkspaceEntry; score: number }> = [];
  for (const entry of entries) {
    const nameScore = fuzzyMatchScore(entry.name, cleanQuery) * 1.4;
    const pathScore = fuzzyMatchScore(entry.path, cleanQuery);
    const best = Math.max(nameScore, pathScore);
    if (best > 0) {
      scored.push({ entry, score: best + (entry.type === 'file' ? 4 : 0) });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length);
  return scored.slice(0, limit).map((item) => item.entry);
}

export function buildUnifiedMentionCandidates(params: {
  peerAgents: readonly AgentInstanceSummary[];
  workspaceEntries: readonly FlattenedWorkspaceEntry[];
  query: string;
  activeAgentId?: string | null;
  projects?: readonly ProjectWorkspace[];
  limitPerSection?: number;
}): UnifiedMentionCandidate[] {
  const limit = params.limitPerSection ?? 8;
  const cleanQuery = params.query.trim().toLowerCase();
  const projectMap = new Map((params.projects ?? []).map((p) => [p.projectId, p.name]));
  const out: UnifiedMentionCandidate[] = [];

  const scoredAgents: Array<{ agent: AgentInstanceSummary; score: number }> = [];
  for (const agent of params.peerAgents) {
    if (agent.agentId === params.activeAgentId || agent.archivedAt !== undefined) {
      continue;
    }
    const nameScore = fuzzyMatchScore(agent.displayName, cleanQuery) * 1.4;
    const idScore = fuzzyMatchScore(agent.agentId, cleanQuery);
    const best = cleanQuery ? Math.max(nameScore, idScore) : 10;
    if (best > 0) {
      scoredAgents.push({ agent, score: best });
    }
  }
  scoredAgents.sort(
    (a, b) => b.score - a.score || a.agent.displayName.localeCompare(b.agent.displayName)
  );
  for (const { agent } of scoredAgents.slice(0, Math.min(6, limit))) {
    out.push({
      kind: 'agent',
      id: `agent:${agent.agentId}`,
      agentId: agent.agentId,
      engineType: agent.engineType,
      ...(agent.projectId ? { projectId: agent.projectId } : {}),
      lifecycleState: agent.lifecycleState,
      ...(agent.peerCollabCapability !== undefined
        ? { peerCollabCapability: agent.peerCollabCapability }
        : {}),
      label: agent.displayName,
      insertText: agent.displayName,
      subtitle: projectMap.get(agent.projectId) ?? agent.modelId
    });
  }

  const files = filterWorkspaceMentionCandidates(params.workspaceEntries, cleanQuery, limit);
  for (const entry of files) {
    out.push({
      kind: 'file',
      id: `file:${entry.path}`,
      entry,
      label: entry.name,
      insertText: entry.path,
      subtitle: entry.dir || undefined
    });
  }

  return out;
}

export function extractAtMentionContext(
  text: string,
  caretIndex: number
): AtMentionContext | null {
  if (caretIndex <= 0 || caretIndex > text.length) {
    return null;
  }
  const beforeCaret = text.slice(0, caretIndex);
  const atIndex = beforeCaret.lastIndexOf('@');
  if (atIndex === -1) {
    return null;
  }
  if (atIndex > 0) {
    const prevChar = beforeCaret[atIndex - 1] ?? '';
    if (!/[\s([{,;:!?]/.test(prevChar)) {
      return null;
    }
  }
  const query = beforeCaret.slice(atIndex + 1);
  if (/[\s\r\n]/.test(query)) {
    return null;
  }
  return { startIndex: atIndex, query };
}

export function applyAtMentionSelection(
  text: string,
  startIndex: number,
  caretIndex: number,
  selectedPath: string
): { nextText: string; nextCaret: number } {
  const trailing = text.slice(caretIndex);
  const needsSpace = trailing.length === 0 || !/^\s/.test(trailing);
  const insertion = needsSpace ? `@${selectedPath} ` : `@${selectedPath}`;
  const nextText = `${text.slice(0, startIndex)}${insertion}${trailing}`;
  return {
    nextText,
    nextCaret: startIndex + insertion.length + (needsSpace ? 0 : 1)
  };
}
