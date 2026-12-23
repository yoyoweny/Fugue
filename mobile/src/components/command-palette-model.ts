import type { AgentEngineType } from '@fugue/protocol';
import { formatEngineBadgeLabel } from '../core/mobile-helpers';
import { POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import type { MobileStoreSnapshot } from '../store/types';

export type CommandPaletteGroupId =
  | 'recent'
  | 'threads'
  | 'projects'
  | 'engines'
  | 'files'
  | 'actions';

export type CommandPaletteItemAction =
  | { kind: 'select_standalone'; sessionId: string }
  | { kind: 'select_host_agent'; deviceId: string; projectId: string; agentId: string }
  | { kind: 'select_project'; deviceId: string; projectId: string }
  | { kind: 'switch_host_engine'; deviceId: string; engineType: AgentEngineType; modelId?: string }
  | { kind: 'switch_direct_model'; modelId: string }
  | { kind: 'open_or_attach_file'; filePath: string }
  | { kind: 'quick_action'; actionId: 'new_chat' | 'toggle_sidebar' | 'toggle_workbench' | 'open_settings' | 'toggle_theme' };

export interface CommandPaletteEntry {
  id: string;
  group: CommandPaletteGroupId;
  title: string;
  subtitle?: string;
  shortcut?: string;
  engineType?: AgentEngineType | 'direct' | 'native';
  mentionToken?: string;
  action: CommandPaletteItemAction;
}

export interface CommandPaletteGroup {
  groupId: CommandPaletteGroupId;
  items: CommandPaletteEntry[];
}

export function fuzzyScoreText(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const target = candidate.toLowerCase();
  if (target === q) return 100;
  if (target.startsWith(q)) return 80;
  if (target.includes(q)) return 60;

  // Ordered subsequence match
  let qi = 0;
  let streak = 0;
  let maxStreak = 0;
  for (let i = 0; i < target.length && qi < q.length; i += 1) {
    if (target[i] === q[qi]) {
      qi += 1;
      streak += 1;
      if (streak > maxStreak) maxStreak = streak;
    } else {
      streak = 0;
    }
  }
  if (qi === q.length) {
    return 20 + Math.min(20, maxStreak * 4);
  }
  return 0;
}

function collectWorkspaceFiles(snapshot: MobileStoreSnapshot): CommandPaletteEntry[] {
  if (snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) return [];
  const cache = snapshot.hostWorkspaces[snapshot.selectedNodeId];
  if (!cache || !cache.selectedAgentId) return [];

  const paths = new Set<string>();
  for (const diff of cache.diffsByAgent[cache.selectedAgentId] ?? []) {
    if (diff.filePath?.trim()) paths.add(diff.filePath.trim());
  }
  for (const msg of cache.messagesByAgent[cache.selectedAgentId] ?? []) {
    for (const step of msg.toolSteps ?? []) {
      const p =
        step.filePath ??
        (typeof step.args.path === 'string'
          ? step.args.path
          : typeof step.args.filePath === 'string'
            ? step.args.filePath
            : undefined);
      if (p?.trim()) paths.add(p.trim());
    }
  }

  return Array.from(paths)
    .slice(0, 24)
    .map((filePath) => {
      const base = filePath.split(/[\\/]/).pop() || filePath;
      return {
        id: `file:${filePath}`,
        group: 'files',
        title: base,
        subtitle: filePath,
        action: { kind: 'open_or_attach_file', filePath }
      };
    });
}

/**
 * Builds grouped Command Palette items matching the active query (`§6`).
 * Empty query returns Recent threads + 4 core Quick Actions; non-empty fuzzy-searches all 5 groups.
 */
export function buildCommandPaletteGroups(
  snapshot: MobileStoreSnapshot,
  query: string,
  labels: {
    toggleThemeTitle: string;
    newChatTitle: string;
    toggleSidebarTitle: string;
    toggleWorkbenchTitle: string;
    openSettingsTitle: string;
  }
): CommandPaletteGroup[] {
  const trimmedQuery = query.trim();

  const recentThreads: CommandPaletteEntry[] = [...snapshot.standaloneSessions]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, trimmedQuery ? 18 : 4)
    .map((s) => ({
      id: `thread:standalone:${s.sessionId}`,
      group: trimmedQuery ? 'threads' : 'recent',
      title: s.title,
      subtitle: s.modelId,
      mentionToken: s.title.split(/\s+/)[0] || s.sessionId,
      engineType: s.engineType ?? 'direct',
      action: { kind: 'select_standalone', sessionId: s.sessionId }
    }));

  const hostPeers: CommandPaletteEntry[] = [];
  const projectEntries: CommandPaletteEntry[] = [];
  for (const host of snapshot.hostDevices) {
    const cache = snapshot.hostWorkspaces[host.deviceId];
    if (!cache) continue;
    for (const proj of cache.projects) {
      projectEntries.push({
        id: `proj:${host.deviceId}:${proj.projectId}`,
        group: 'projects',
        title: proj.name,
        subtitle: host.name,
        action: { kind: 'select_project', deviceId: host.deviceId, projectId: proj.projectId }
      });
      for (const agent of cache.agentsByProject[proj.projectId] ?? []) {
        hostPeers.push({
          id: `peer:${host.deviceId}:${agent.agentId}`,
          group: 'threads',
          title: agent.displayName,
          subtitle: `${host.name} · ${proj.name}`,
          mentionToken: agent.displayName.replace(/\s+/g, ''),
          engineType: agent.engineType,
          action: {
            kind: 'select_host_agent',
            deviceId: host.deviceId,
            projectId: proj.projectId,
            agentId: agent.agentId
          }
        });
      }
    }
  }

  const engineEntries: CommandPaletteEntry[] = [];
  const activeHost = snapshot.hostDevices.find(
    (h) => h.online && h.deviceId === snapshot.selectedNodeId
  );
  if (activeHost) {
    const localEngines: AgentEngineType[] =
      activeHost.engines && activeHost.engines.length > 0
        ? activeHost.engines.filter((e) => e.available).map((e) => e.engineType)
        : ['acp:claude-code', 'acp:codex', 'acp:gemini', 'native'];
    for (const engineType of localEngines) {
      engineEntries.push({
        id: `engine:host:${activeHost.deviceId}:${engineType}`,
        group: 'engines',
        title: formatEngineBadgeLabel(engineType),
        subtitle: activeHost.name,
        engineType,
        action: { kind: 'switch_host_engine', deviceId: activeHost.deviceId, engineType }
      });
    }
  }

  for (const model of snapshot.directModels) {
    if (!model.enabled) continue;
    const hasKey = Boolean(snapshot.directCredentials[model.slotId]?.apiKey?.trim());
    if (!hasKey && trimmedQuery.length === 0) continue;
    engineEntries.push({
      id: `engine:direct:${model.modelId}`,
      group: 'engines',
      title: model.displayName,
      subtitle: hasKey ? model.slotId : `${model.slotId} (key needed)`,
      engineType: 'direct',
      action: { kind: 'switch_direct_model', modelId: model.modelId }
    });
  }

  const actionEntries: CommandPaletteEntry[] = [
    {
      id: 'action:new_chat',
      group: 'actions',
      title: labels.newChatTitle,
      shortcut: '⌘N',
      action: { kind: 'quick_action', actionId: 'new_chat' }
    },
    {
      id: 'action:toggle_theme',
      group: 'actions',
      title: labels.toggleThemeTitle,
      action: { kind: 'quick_action', actionId: 'toggle_theme' }
    },
    {
      id: 'action:toggle_workbench',
      group: 'actions',
      title: labels.toggleWorkbenchTitle,
      shortcut: '⌘⇧B',
      action: { kind: 'quick_action', actionId: 'toggle_workbench' }
    },
    {
      id: 'action:toggle_sidebar',
      group: 'actions',
      title: labels.toggleSidebarTitle,
      shortcut: '⌘\\',
      action: { kind: 'quick_action', actionId: 'toggle_sidebar' }
    },
    {
      id: 'action:open_settings',
      group: 'actions',
      title: labels.openSettingsTitle,
      shortcut: '⌘,',
      action: { kind: 'quick_action', actionId: 'open_settings' }
    }
  ];

  if (!trimmedQuery) {
    const groups: CommandPaletteGroup[] = [];
    if (recentThreads.length > 0) groups.push({ groupId: 'recent', items: recentThreads });
    groups.push({ groupId: 'actions', items: actionEntries.slice(0, 4) });
    return groups;
  }

  const fileEntries = collectWorkspaceFiles(snapshot);
  const buckets: Array<[CommandPaletteGroupId, CommandPaletteEntry[]]> = [
    ['threads', [...recentThreads, ...hostPeers]],
    ['projects', projectEntries],
    ['engines', engineEntries],
    ['files', fileEntries],
    ['actions', actionEntries]
  ];

  const groups: CommandPaletteGroup[] = [];
  for (const [groupId, pool] of buckets) {
    const ranked = pool
      .map((item) => {
        const titleScore = fuzzyScoreText(trimmedQuery, item.title);
        const subScore = item.subtitle ? fuzzyScoreText(trimmedQuery, item.subtitle) * 0.6 : 0;
        return { item, score: Math.max(titleScore, subScore) };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((entry) => entry.item);
    if (ranked.length > 0) {
      groups.push({ groupId, items: ranked });
    }
  }
  return groups;
}
