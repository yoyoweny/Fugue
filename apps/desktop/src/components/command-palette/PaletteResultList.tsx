import {
  Archive,
  ArrowCircleUp,
  ChatCircleText,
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
import type { EffectiveLocale } from '../../i18n';
import type { ThemePreference } from '../../state/workbench-store';
import { splitSnippetHighlight } from './builder';
import type { CommandPaletteGroupId, CommandPaletteItem } from './types';

export interface PaletteResultListProps {
  items: readonly CommandPaletteItem[];
  query: string;
  locale: EffectiveLocale;
  activeIndex: number;
  themePreference: ThemePreference;
  onHoverIndex: (index: number) => void;
  onExecute: (item: CommandPaletteItem) => void;
}

const GROUPED_ORDER: readonly CommandPaletteGroupId[] = [
  'agents',
  'projects',
  'files',
  'messages',
  'models',
  'actions'
];

function renderItemIcon(item: CommandPaletteItem, themePreference: ThemePreference) {
  switch (item.group) {
    case 'agents':
      return item.archived ? (
        <Archive size={14} weight="regular" />
      ) : (
        <ChatCircleText size={14} weight="regular" />
      );
    case 'projects':
      return <FolderSimple size={14} weight="regular" />;
    case 'files':
      return <FileText size={14} weight="regular" />;
    case 'messages':
      return <MagnifyingGlass size={14} weight="regular" />;
    case 'models':
      return <Cpu size={14} weight="regular" />;
    case 'actions':
      switch (item.actionId) {
        case 'new-chat':
          return <NotePencil size={14} weight="regular" />;
        case 'toggle-theme':
          return themePreference === 'dark' ? (
            <Sun size={14} weight="regular" />
          ) : (
            <Moon size={14} weight="regular" />
          );
        case 'check-updates':
          return <ArrowCircleUp size={14} weight="regular" />;
        case 'toggle-archive-active':
          return <Archive size={14} weight="regular" />;
        case 'open-skills':
          return <Sparkle size={14} weight="regular" />;
        case 'open-settings':
          return <GearSix size={14} weight="regular" />;
      }
  }
}

export function PaletteResultList({
  items,
  query,
  locale,
  activeIndex,
  themePreference,
  onHoverIndex,
  onExecute
}: PaletteResultListProps) {
  const isZh = locale === 'zh-CN';
  const groupLabels: Record<CommandPaletteGroupId, string> = isZh
    ? {
        agents: '对话',
        projects: '项目',
        files: '工作区文件',
        messages: '历史消息',
        models: '切换模型',
        actions: '快捷操作'
      }
    : {
        agents: 'Chats',
        projects: 'Projects',
        files: 'Workspace Files',
        messages: 'Message History',
        models: 'Switch Model',
        actions: 'Quick Actions'
      };

  const indexById = new Map<string, number>();
  items.forEach((item, idx) => indexById.set(item.id, idx));

  if (items.length === 0) {
    return (
      <div role="listbox" className="flex-1 overflow-y-auto p-1.5">
        <div className="px-4 py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
          {isZh ? '未找到匹配项' : 'No matching results'}
        </div>
      </div>
    );
  }

  return (
    <div role="listbox" className="fg-scroll-contain flex-1 overflow-y-auto p-1.5">
      {GROUPED_ORDER.map((groupId) => {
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
                  data-palette-index={flatIdx}
                  onMouseEnter={() => onHoverIndex(flatIdx)}
                  onClick={() => onExecute(item)}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="mt-0.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true">
                    {renderItemIcon(item, themePreference)}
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
      })}
    </div>
  );
}
