import { GENERAL_PROJECT_ID } from '../../state/workbench-store';
import {
  filterWorkspaceMentionCandidates,
  flattenWorkspaceTreeEntries
} from '../chat/ChatComposer';
import type {
  BuildCommandPaletteItemsInput,
  CommandPaletteItem,
  HighlightSegment
} from './types';

export function splitSnippetHighlight(snippet: string, query: string): HighlightSegment[] {
  const cleanQuery = query.trim();
  if (!cleanQuery || !snippet) {
    return [{ text: snippet, match: false }];
  }
  const lowerSnippet = snippet.toLowerCase();
  const lowerQuery = cleanQuery.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < snippet.length) {
    const idx = lowerSnippet.indexOf(lowerQuery, cursor);
    if (idx === -1) {
      segments.push({ text: snippet.slice(cursor), match: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: snippet.slice(cursor, idx), match: false });
    }
    segments.push({ text: snippet.slice(idx, idx + cleanQuery.length), match: true });
    cursor = idx + cleanQuery.length;
  }

  return segments.length > 0 ? segments : [{ text: snippet, match: false }];
}

function scoreSingleField(queryLower: string, rawField: string): number {
  const field = rawField.toLowerCase();
  if (field === queryLower) {
    return 100;
  }
  if (field.startsWith(queryLower)) {
    return 90;
  }
  const subIdx = field.indexOf(queryLower);
  if (subIdx !== -1) {
    const prev = subIdx > 0 ? field[subIdx - 1] : ' ';
    const atBoundary = prev === ' ' || prev === '/' || prev === '-' || prev === '_' || prev === '.';
    return atBoundary ? 82 : 70;
  }
  if (queryLower.length >= 2 && !queryLower.includes(' ')) {
    let qi = 0;
    let firstMatch = -1;
    let lastMatch = -1;
    for (let i = 0; i < field.length && qi < queryLower.length; i += 1) {
      if (field[i] === queryLower[qi]) {
        if (firstMatch === -1) {
          firstMatch = i;
        }
        lastMatch = i;
        qi += 1;
      }
    }
    if (qi === queryLower.length && firstMatch !== -1) {
      const span = lastMatch - firstMatch + 1;
      if (span <= Math.max(queryLower.length * 5, 24)) {
        return Math.max(25, 55 - Math.min(30, span - queryLower.length));
      }
    }
  }
  return 0;
}

export function scoreFuzzyFields(
  queryLower: string,
  ...fields: Array<string | undefined>
): number {
  if (!queryLower) {
    return 1;
  }
  let best = 0;
  const nonEmpty: string[] = [];
  for (const field of fields) {
    if (!field) {
      continue;
    }
    nonEmpty.push(field);
    const score = scoreSingleField(queryLower, field);
    if (score > best) {
      best = score;
    }
  }
  if (best > 0) {
    return best;
  }
  const tokens = queryLower.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && nonEmpty.length > 0) {
    const combined = nonEmpty.join(' ').toLowerCase();
    if (tokens.every((token) => combined.includes(token))) {
      return 60;
    }
  }
  return 0;
}

export function buildCommandPaletteItems(
  input: BuildCommandPaletteItemsInput
): CommandPaletteItem[] {
  const {
    query,
    locale,
    projects,
    agents,
    activeAgent,
    acpAgents = [],
    enabledModels,
    workspaceTree,
    themePreference,
    messageHits = []
  } = input;
  const isZh = locale === 'zh-CN';
  const q = query.trim().toLowerCase();
  const projectMap = new Map(projects.map((p) => [p.projectId, p]));
  const items: CommandPaletteItem[] = [];

  // 1. Conversations (unarchived first, ranked by fuzzy score then recency)
  const scoredAgents = agents
    .map((agent) => {
      const projectName =
        agent.projectId === GENERAL_PROJECT_ID
          ? isZh
            ? '独立对话'
            : 'Standalone'
          : (projectMap.get(agent.projectId)?.name ?? '');
      const score = scoreFuzzyFields(q, agent.displayName, agent.agentId, projectName, agent.modelId);
      return { agent, projectName, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      const aArch = a.agent.archivedAt !== undefined ? 1 : 0;
      const bArch = b.agent.archivedAt !== undefined ? 1 : 0;
      if (aArch !== bArch) {
        return aArch - bArch;
      }
      if (q && b.score !== a.score) {
        return b.score - a.score;
      }
      return b.agent.createdAt - a.agent.createdAt;
    })
    .slice(0, q ? 8 : 6);

  for (const { agent, projectName } of scoredAgents) {
    items.push({
      id: `agent:${agent.agentId}`,
      group: 'agents',
      title: agent.displayName,
      subtitle: projectName || undefined,
      archived: agent.archivedAt !== undefined,
      agentId: agent.agentId,
      engineType: agent.engineType
    });
  }

  // 2. Projects
  const scoredProjects = projects
    .map((proj) => ({
      proj,
      score: scoreFuzzyFields(q, proj.name, proj.workspaceRoot)
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => (q ? b.score - a.score : 0))
    .slice(0, q ? 6 : 4);

  for (const { proj } of scoredProjects) {
    items.push({
      id: `project:${proj.projectId}`,
      group: 'projects',
      title: proj.name,
      subtitle: proj.workspaceRoot,
      projectId: proj.projectId
    });
  }

  // 3. Workspace files
  if (workspaceTree && workspaceTree.length > 0 && (q.length > 0 || activeAgent)) {
    const flattened = flattenWorkspaceTreeEntries(workspaceTree).filter((e) => e.type === 'file');
    const fileCandidates = filterWorkspaceMentionCandidates(flattened, q, q ? 6 : 4);
    for (const file of fileCandidates) {
      items.push({
        id: `file:${file.path}`,
        group: 'files',
        title: file.name,
        subtitle: file.dir || file.path,
        filePath: file.path
      });
    }
  }

  // 4. Full-text message hits
  for (const hit of messageHits.slice(0, 8)) {
    items.push({
      id: `msg:${hit.agentId}:${hit.messageId}`,
      group: 'messages',
      title: hit.agentName,
      subtitle: hit.projectName,
      snippet: hit.snippet,
      hit
    });
  }

  // 5. Switch Engine / Model (Local Agents + Direct Models with custom brand SVGs)
  const readyAcp = acpAgents.filter((a) => a.enabled && a.available);
  if (readyAcp.length > 0) {
    const matchedAcp = readyAcp
      .map((agent) => ({
        agent,
        score: scoreFuzzyFields(
          q,
          agent.displayName,
          agent.engineType,
          agent.defaultModel,
          'engine',
          'agent',
          '引擎',
          '智能体'
        )
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => (q ? b.score - a.score : 0))
      .slice(0, q ? 5 : 4);
    for (const { agent } of matchedAcp) {
      items.push({
        id: `engine:${agent.id}`,
        group: 'models',
        title: agent.displayName,
        subtitle: agent.defaultModel || (isZh ? '本机智能体' : 'Local Agent'),
        modelId: agent.defaultModel || agent.engineType,
        engineType: agent.engineType,
        brandKey: agent.engineType
      });
    }
  }
  if (enabledModels.length > 0 && (q.length > 0 || readyAcp.length < 4)) {
    const matchingModels = enabledModels
      .map((model) => ({
        model,
        score: scoreFuzzyFields(q, model.displayName, model.modelId, model.providerId, 'model', '模型')
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => (q ? b.score - a.score : 0))
      .slice(0, q ? 5 : 3);
    for (const { model } of matchingModels) {
      items.push({
        id: `model:${model.modelId}`,
        group: 'models',
        title: model.displayName,
        subtitle: model.modelId,
        modelId: model.modelId,
        engineType: 'native',
        brandKey: model.provider
      });
    }
  }

  // 6. Quick Actions
  const nextThemeLabel =
    themePreference === 'dark'
      ? isZh
        ? '切换到浅色外观'
        : 'Switch to Light theme'
      : themePreference === 'light'
        ? isZh
          ? '切换到跟随系统外观'
          : 'Switch to System theme'
        : isZh
          ? '切换到深色外观'
          : 'Switch to Dark theme';

  const actions: Array<Extract<CommandPaletteItem, { group: 'actions' }> & { keywords: string }> = [
    {
      id: 'action:new-chat',
      group: 'actions',
      actionId: 'new-chat',
      title: isZh ? '新建对话' : 'New Chat',
      subtitle: isZh ? '开始独立对话或项目草稿' : 'Start a fresh chat draft',
      keywords: 'new chat draft 新建 对话'
    },
    {
      id: 'action:toggle-theme',
      group: 'actions',
      actionId: 'toggle-theme',
      title: nextThemeLabel,
      subtitle: isZh ? '外观主题' : 'Appearance',
      keywords: 'theme dark light appearance 主题 深色 浅色 外观'
    },
    {
      id: 'action:check-updates',
      group: 'actions',
      actionId: 'check-updates',
      title: isZh ? '检查应用更新' : 'Check for Updates',
      subtitle: isZh ? '静默更新' : 'Updater',
      keywords: 'update upgrade release beta 更新 升级'
    },
    ...(activeAgent
      ? [
          {
            id: 'action:toggle-archive-active',
            group: 'actions' as const,
            actionId: 'toggle-archive-active' as const,
            title:
              activeAgent.archivedAt !== undefined
                ? isZh
                  ? `取消归档「${activeAgent.displayName}」`
                  : `Unarchive "${activeAgent.displayName}"`
                : isZh
                  ? `归档当前对话「${activeAgent.displayName}」`
                  : `Archive "${activeAgent.displayName}"`,
            subtitle: isZh ? '对话归档' : 'Archive',
            keywords: 'archive unarchive 归档 取消归档'
          }
        ]
      : []),
    {
      id: 'action:open-skills',
      group: 'actions',
      actionId: 'open-skills',
      title: isZh ? '打开技能与知识库' : 'Open Skills & Knowledge',
      subtitle: isZh ? '技能 · 记忆 · 知识库' : 'Skills · Memory · Knowledge',
      keywords: 'skill memory knowledge rules import 技能 记忆 知识库 规则 导入'
    },
    {
      id: 'action:open-settings',
      group: 'actions',
      actionId: 'open-settings',
      title: isZh ? '打开设置' : 'Open Settings',
      subtitle: isZh ? '模型与引擎 · 权限 · 扩展工具' : 'Models · Permissions · Extensions',
      keywords: 'settings preferences providers models extensions 设置 偏好 模型 扩展工具'
    }
  ];

  for (const act of actions) {
    if (scoreFuzzyFields(q, act.title, act.subtitle, act.keywords) > 0) {
      items.push({
        id: act.id,
        group: 'actions',
        actionId: act.actionId,
        title: act.title,
        subtitle: act.subtitle
      });
    }
  }

  return items;
}
