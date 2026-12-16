import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Archive,
  ArrowCircleUp,
  ChatCircleText,
  CircleNotch,
  Cpu,
  FileText,
  FolderSimple,
  GearSix,
  MagnifyingGlass,
  Moon,
  NotePencil,
  Sparkle,
  Sun
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  ProjectWorkspace,
  ProviderModelConfigItem,
  SessionSearchHit,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../i18n';
import { GENERAL_PROJECT_ID, type ThemePreference } from '../state/workbench-store';
import {
  filterWorkspaceMentionCandidates,
  flattenWorkspaceTreeEntries
} from './chat/ChatComposer';

export type CommandPaletteGroupId =
  | 'agents'
  | 'projects'
  | 'files'
  | 'messages'
  | 'models'
  | 'actions';

export type CommandPaletteItem =
  | {
      id: string;
      group: 'agents';
      title: string;
      subtitle?: string;
      archived?: boolean;
      agentId: string;
    }
  | {
      id: string;
      group: 'projects';
      title: string;
      subtitle?: string;
      projectId: string;
    }
  | {
      id: string;
      group: 'files';
      title: string;
      subtitle?: string;
      filePath: string;
    }
  | {
      id: string;
      group: 'messages';
      title: string;
      subtitle?: string;
      snippet: string;
      hit: SessionSearchHit;
    }
  | {
      id: string;
      group: 'models';
      title: string;
      subtitle?: string;
      modelId: string;
    }
  | {
      id: string;
      group: 'actions';
      title: string;
      subtitle?: string;
      actionId:
        | 'new-chat'
        | 'toggle-theme'
        | 'check-updates'
        | 'toggle-archive-active'
        | 'open-skills'
        | 'open-settings';
    };

export interface HighlightSegment {
  text: string;
  match: boolean;
}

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

export interface BuildCommandPaletteItemsInput {
  query: string;
  locale: EffectiveLocale;
  projects: readonly ProjectWorkspace[];
  agents: readonly AgentInstanceSummary[];
  activeAgent: AgentInstanceSummary | null;
  enabledModels: readonly ProviderModelConfigItem[];
  workspaceTree?: readonly WorkspaceTreeEntry[];
  themePreference: ThemePreference;
  messageHits?: readonly SessionSearchHit[];
}

function matchesSearchText(queryLower: string, ...fields: Array<string | undefined>): boolean {
  if (!queryLower) {
    return true;
  }
  return fields.some((field) => field && field.toLowerCase().includes(queryLower));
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
    enabledModels,
    workspaceTree,
    themePreference,
    messageHits = []
  } = input;
  const isZh = locale === 'zh-CN';
  const q = query.trim().toLowerCase();
  const projectMap = new Map(projects.map((p) => [p.projectId, p]));
  const items: CommandPaletteItem[] = [];

  // 1. Agents (unarchived first, then archived if matching or queried)
  const matchingAgents = agents
    .filter((agent) => {
      const projectName =
        agent.projectId === GENERAL_PROJECT_ID
          ? isZh
            ? '独立对话'
            : 'Standalone'
          : (projectMap.get(agent.projectId)?.name ?? '');
      return matchesSearchText(q, agent.displayName, agent.agentId, projectName, agent.modelId);
    })
    .sort((a, b) => {
      const aArch = a.archivedAt !== undefined ? 1 : 0;
      const bArch = b.archivedAt !== undefined ? 1 : 0;
      if (aArch !== bArch) {
        return aArch - bArch;
      }
      return b.createdAt - a.createdAt;
    })
    .slice(0, q ? 8 : 6);

  for (const agent of matchingAgents) {
    const projectName =
      agent.projectId === GENERAL_PROJECT_ID
        ? isZh
          ? '独立对话'
          : 'Standalone'
        : projectMap.get(agent.projectId)?.name;
    items.push({
      id: `agent:${agent.agentId}`,
      group: 'agents',
      title: agent.displayName,
      subtitle: projectName,
      archived: agent.archivedAt !== undefined,
      agentId: agent.agentId
    });
  }

  // 2. Projects
  const matchingProjects = projects
    .filter((proj) => matchesSearchText(q, proj.name, proj.workspaceRoot))
    .slice(0, q ? 6 : 4);
  for (const proj of matchingProjects) {
    items.push({
      id: `project:${proj.projectId}`,
      group: 'projects',
      title: proj.name,
      subtitle: proj.workspaceRoot,
      projectId: proj.projectId
    });
  }

  // 3. Workspace files (when active agent has a loaded project workspace tree)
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

  // 4. Full-text message hits (from debounced session.searchMessages)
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

  // 5. Switch Model (only show when queried or active agent exists)
  if (q.length > 0 && enabledModels.length > 0) {
    const matchingModels = enabledModels
      .filter((m) => matchesSearchText(q, m.displayName, m.modelId, m.providerId, 'model', '模型'))
      .slice(0, 5);
    for (const model of matchingModels) {
      items.push({
        id: `model:${model.modelId}`,
        group: 'models',
        title: model.displayName,
        subtitle: model.modelId,
        modelId: model.modelId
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
      subtitle: isZh ? '自动更新' : 'Updater',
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
      title: isZh ? '打开技能与记忆中心' : 'Open Skills & Memory',
      subtitle: isZh ? 'SKILL.md · MEMORY.md · 导入外部技能' : 'SKILL.md · MEMORY.md · Import',
      keywords: 'skill memory rules import 技能 记忆 规则 导入'
    },
    {
      id: 'action:open-settings',
      group: 'actions',
      actionId: 'open-settings',
      title: isZh ? '打开偏好设置' : 'Open Settings',
      subtitle: isZh ? '模型供应商 · 权限 · MCP' : 'Providers · Permissions · MCP',
      keywords: 'settings preferences providers mcp 设置 偏好 供应商'
    }
  ];

  for (const act of actions) {
    if (matchesSearchText(q, act.title, act.subtitle, act.keywords)) {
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

export interface CommandPaletteProps {
  open: boolean;
  locale: EffectiveLocale;
  projects: readonly ProjectWorkspace[];
  agents: readonly AgentInstanceSummary[];
  activeAgent: AgentInstanceSummary | null;
  enabledModels: readonly ProviderModelConfigItem[];
  workspaceTree?: readonly WorkspaceTreeEntry[];
  themePreference: ThemePreference;
  onClose: () => void;
  onSearchMessages: (query: string) => Promise<SessionSearchHit[]>;
  onSelectAgent: (agentId: string) => void;
  onSelectProject: (projectId: string) => void;
  onOpenFile: (filePath: string) => void;
  onSwitchModel: (modelId: string) => void;
  onNewChat: () => void;
  onToggleTheme: () => void;
  onCheckUpdates: () => void;
  onToggleArchiveActive: () => void;
  onOpenSkills: () => void;
  onOpenSettings: () => void;
}

export function CommandPalette({
  open,
  locale,
  projects,
  agents,
  activeAgent,
  enabledModels,
  workspaceTree,
  themePreference,
  onClose,
  onSearchMessages,
  onSelectAgent,
  onSelectProject,
  onOpenFile,
  onSwitchModel,
  onNewChat,
  onToggleTheme,
  onCheckUpdates,
  onToggleArchiveActive,
  onOpenSkills,
  onOpenSettings
}: CommandPaletteProps) {
  const isZh = locale === 'zh-CN';
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [messageHits, setMessageHits] = useState<SessionSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Reset state and focus input when opened.
  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery('');
    setActiveIndex(0);
    setMessageHits([]);
    setSearching(false);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  // Debounced full-text message search across all sessions.
  useEffect(() => {
    if (!open) {
      return;
    }
    const clean = query.trim();
    if (clean.length < 2) {
      setMessageHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void onSearchMessages(clean)
        .then((hits) => {
          if (!cancelled) {
            setMessageHits(hits);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMessageHits([]);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setSearching(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, onSearchMessages]);

  const items = useMemo(
    () =>
      buildCommandPaletteItems({
        query,
        locale,
        projects,
        agents,
        activeAgent,
        enabledModels,
        workspaceTree,
        themePreference,
        messageHits
      }),
    [
      query,
      locale,
      projects,
      agents,
      activeAgent,
      enabledModels,
      workspaceTree,
      themePreference,
      messageHits
    ]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, messageHits.length]);

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    switch (item.group) {
      case 'agents':
        onSelectAgent(item.agentId);
        return;
      case 'projects':
        onSelectProject(item.projectId);
        return;
      case 'files':
        onOpenFile(item.filePath);
        return;
      case 'messages':
        onSelectAgent(item.hit.agentId);
        return;
      case 'models':
        onSwitchModel(item.modelId);
        return;
      case 'actions':
        switch (item.actionId) {
          case 'new-chat':
            onNewChat();
            return;
          case 'toggle-theme':
            onToggleTheme();
            return;
          case 'check-updates':
            onCheckUpdates();
            return;
          case 'toggle-archive-active':
            onToggleArchiveActive();
            return;
          case 'open-skills':
            onOpenSkills();
            return;
          case 'open-settings':
            onOpenSettings();
            return;
        }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev + 1) % items.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      }
      return;
    }
    if (event.key === 'Enter' && items.length > 0) {
      event.preventDefault();
      const selected = items[Math.min(activeIndex, items.length - 1)];
      if (selected) {
        executeItem(selected);
      }
    }
  };

  if (!open) {
    return null;
  }

  const groupLabels: Record<CommandPaletteGroupId, string> = isZh
    ? {
        agents: '对话与 Agent',
        projects: '项目',
        files: '工作区文件',
        messages: '历史消息',
        models: '切换模型',
        actions: '快捷操作'
      }
    : {
        agents: 'Chats & Agents',
        projects: 'Projects',
        files: 'Workspace Files',
        messages: 'Message History',
        models: 'Switch Model',
        actions: 'Quick Actions'
      };

  const groupedOrder: CommandPaletteGroupId[] = [
    'agents',
    'projects',
    'files',
    'messages',
    'models',
    'actions'
  ];

  // Track flat index across groups so keyboard navigation maps 1:1
  const indexById = new Map<string, number>();
  items.forEach((item, idx) => indexById.set(item.id, idx));

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[59] bg-[var(--scrim-base)] backdrop-blur-[3px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        data-testid="command-palette"
        aria-label={isZh ? '全局命令面板' : 'Global Command Palette'}
        className="fixed top-[14vh] left-1/2 z-[60] flex max-h-[min(480px,70vh)] w-[580px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-[var(--surface-modal-nested)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-dialog-nested)]"
      >
        {/* Flat Borderless Input Row */}
        <div className="flex h-[48px] shrink-0 items-center gap-2.5 border-b border-[var(--edge-whisper)] px-4">
          <MagnifyingGlass
            size={16}
            weight="regular"
            className="shrink-0 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isZh
                ? '搜索对话、历史消息、项目、文件或操作…'
                : 'Search chats, messages, projects, files, or commands…'
            }
            aria-label={isZh ? '搜索命令或历史消息' : 'Search commands or messages'}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          {searching && (
            <CircleNotch
              size={14}
              weight="bold"
              className="shrink-0 animate-spin text-[var(--ink-muted)]"
              aria-hidden="true"
            />
          )}
          <kbd className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
            Esc
          </kbd>
        </div>

        {/* Grouped Flat Scrollable Results */}
        <div role="listbox" className="flex-1 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
              {isZh ? '未找到匹配项' : 'No matching results'}
            </div>
          ) : (
            groupedOrder.map((groupId) => {
              const groupItems = items.filter((item) => item.group === groupId);
              if (groupItems.length === 0) {
                return null;
              }
              return (
                <div key={groupId} className="mb-1 last:mb-0">
                  <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--ink-muted)] select-none">
                    {groupLabels[groupId]}
                  </div>
                  {groupItems.map((item) => {
                    const flatIdx = indexById.get(item.id) ?? 0;
                    const isActive = flatIdx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => executeItem(item)}
                        className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="mt-0.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true">
                          {item.group === 'agents' ? (
                            item.archived ? (
                              <Archive size={14} weight="regular" />
                            ) : (
                              <ChatCircleText size={14} weight="regular" />
                            )
                          ) : item.group === 'projects' ? (
                            <FolderSimple size={14} weight="regular" />
                          ) : item.group === 'files' ? (
                            <FileText size={14} weight="regular" />
                          ) : item.group === 'messages' ? (
                            <MagnifyingGlass size={14} weight="regular" />
                          ) : item.group === 'models' ? (
                            <Cpu size={14} weight="regular" />
                          ) : item.actionId === 'new-chat' ? (
                            <NotePencil size={14} weight="regular" />
                          ) : item.actionId === 'toggle-theme' ? (
                            themePreference === 'dark' ? (
                              <Sun size={14} weight="regular" />
                            ) : (
                              <Moon size={14} weight="regular" />
                            )
                          ) : item.actionId === 'check-updates' ? (
                            <ArrowCircleUp size={14} weight="regular" />
                          ) : item.actionId === 'toggle-archive-active' ? (
                            <Archive size={14} weight="regular" />
                          ) : item.actionId === 'open-skills' ? (
                            <Sparkle size={14} weight="regular" />
                          ) : (
                            <GearSix size={14} weight="regular" />
                          )}
                        </span>

                        <span className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                              {item.title}
                            </span>
                            {item.subtitle && (
                              <span className="max-w-[200px] shrink-0 truncate font-mono text-[11px] text-[var(--ink-muted)]">
                                {item.subtitle}
                              </span>
                            )}
                          </span>
                          {item.group === 'messages' && (
                            <span className="line-clamp-2 text-[12px] leading-snug text-[var(--ink-secondary)]">
                              {splitSnippetHighlight(item.snippet, query).map((seg, segIdx) =>
                                seg.match ? (
                                  <span
                                    key={segIdx}
                                    className="font-semibold text-[var(--ink-primary)] underline decoration-[var(--accent-ink)] underline-offset-2"
                                  >
                                    {seg.text}
                                  </span>
                                ) : (
                                  <span key={segIdx}>{seg.text}</span>
                                )
                              )}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        {/* Whisper Keyboard Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[var(--edge-whisper)] px-3.5 py-1.5 text-[11px] text-[var(--ink-muted)] select-none">
          <span>
            {isZh ? '↑↓ 选择 · Enter 跳转 · Esc 关闭' : '↑↓ Select · Enter Open · Esc Close'}
          </span>
          {query.trim().length === 1 && (
            <span>{isZh ? '再输入 1 字以全文检索历史消息' : 'Type 1 more char to search history'}</span>
          )}
        </div>
      </div>
    </>
  );
}
