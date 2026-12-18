import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CircleNotch, MagnifyingGlass } from '@phosphor-icons/react';
import type { SessionSearchHit } from '@fugue/protocol';
import { buildCommandPaletteItems, splitSnippetHighlight } from './command-palette/builder';
import { PaletteResultList } from './command-palette/PaletteResultList';
import type {
  BuildCommandPaletteItemsInput,
  CommandPaletteGroupId,
  CommandPaletteItem,
  CommandPaletteProps,
  HighlightSegment
} from './command-palette/types';

export {
  buildCommandPaletteItems,
  splitSnippetHighlight,
  type BuildCommandPaletteItemsInput,
  type CommandPaletteGroupId,
  type CommandPaletteItem,
  type CommandPaletteProps,
  type HighlightSegment
};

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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [messageHits, setMessageHits] = useState<SessionSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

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

  useEffect(() => {
    if (!open || !dialogRef.current) {
      return;
    }
    const activeEl = dialogRef.current.querySelector<HTMLElement>(
      `[data-palette-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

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

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[59] bg-[var(--scrim-base)] backdrop-blur-[3px]"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        data-testid="command-palette"
        aria-label={isZh ? '全局命令面板' : 'Global Command Palette'}
        className="fg-overlay-motion fixed top-[14vh] left-1/2 z-[60] flex max-h-[min(480px,70vh)] w-[580px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-[var(--surface-modal-nested)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-dialog-nested)]"
      >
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

        <PaletteResultList
          items={items}
          query={query}
          locale={locale}
          activeIndex={activeIndex}
          themePreference={themePreference}
          onHoverIndex={setActiveIndex}
          onExecute={executeItem}
        />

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
