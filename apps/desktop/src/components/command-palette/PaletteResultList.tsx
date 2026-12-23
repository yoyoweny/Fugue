import {
  Archive,
  ArrowCircleUp,
  At,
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
import { EngineBrandIcon } from '../ui/EngineBrandIcon';
import { splitSnippetHighlight } from './builder';
import type { CommandPaletteGroupId, CommandPaletteItem } from './types';

export interface PaletteResultListProps {
  items: readonly CommandPaletteItem[];
  query: string;
  locale: EffectiveLocale;
  activeIndex: number;
  activeAgentId?: string;
  themePreference: ThemePreference;
  onHoverIndex: (index: number) => void;
  onExecute: (item: CommandPaletteItem) => void;
  onSecondaryExecute?: (item: CommandPaletteItem) => void;
}

const GROUPED_ORDER: readonly CommandPaletteGroupId[] = [
  'agents',
  'projects',
  'models',
  'files',
  'messages',
  'actions'
];

function renderItemIcon(item: CommandPaletteItem, themePreference: ThemePreference) {
  switch (item.group) {
    case 'agents':
      return item.archived ? (
        <Archive size={14} weight="regular" />
      ) : (
        <EngineBrandIcon engine={item.engineType} size={14} />
      );
    case 'projects':
      return <FolderSimple size={14} weight="regular" />;
    case 'files':
      return <FileText size={14} weight="regular" />;
    case 'messages':
      return <MagnifyingGlass size={14} weight="regular" />;
    case 'models':
      return <EngineBrandIcon engine={item.brandKey ?? item.engineType} size={14} />;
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
  activeAgentId,
  themePreference,
  onHoverIndex,
  onExecute,
  onSecondaryExecute
}: PaletteResultListProps) {
  const isZh = locale === 'zh-CN';
  const groupLabels: Record<CommandPaletteGroupId, string> = isZh
    ? {
        agents: '对话与协作者',
        projects: '项目',
        models: '切换引擎与模型',
        files: '工作区文件',
        messages: '历史消息',
        actions: '快捷操作与设置'
      }
    : {
        agents: 'Threads & Peers',
        projects: 'Projects',
        models: 'Switch Engine / Model',
        files: 'Workspace Files',
        messages: 'Message History',
        actions: 'Quick Actions & Settings'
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
              const canSecondary = Boolean(
                onSecondaryExecute &&
                  ((item.group === 'agents' && item.agentId !== activeAgentId) ||
                    item.group === 'files')
              );
              const secondaryLabel =
                item.group === 'agents'
                  ? isZh
                    ? '插入 @协作者 (⇧⏎)'
                    : 'Insert @peer (⇧⏎)'
                  : isZh
                    ? '引用 @路径 (⇧⏎)'
                    : 'Attach @path (⇧⏎)';
              return (
                <div
                  key={item.id}
                  data-palette-index={flatIdx}
                  onMouseEnter={() => onHoverIndex(flatIdx)}
                  className={`flex w-full items-center gap-1 rounded-lg pr-1.5 transition-colors ${
                    isActive
                      ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => onExecute(item)}
                    className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2 text-left cursor-pointer"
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
                          <span className="max-w-[180px] shrink-0 truncate font-mono text-[11px] text-[var(--ink-muted)]">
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

                  {canSecondary && onSecondaryExecute && (
                    <button
                      type="button"
                      data-testid={`palette-secondary-${item.id}`}
                      aria-label={secondaryLabel}
                      title={secondaryLabel}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSecondaryExecute(item);
                      }}
                      className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--accent-ink)] transition-colors cursor-pointer"
                    >
                      <At size={12} weight="bold" aria-hidden="true" />
                      <span className="font-mono text-[10px]">⇧⏎</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
