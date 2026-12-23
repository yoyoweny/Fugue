import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { CaretDown, CaretRight, CircleNotch, FolderSimple, MagnifyingGlass, PaperPlaneTilt, X } from '@phosphor-icons/react';
import type { WorkspaceGitDiffRpcResult, WorkspaceTreeEntry } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import {
  FUGUE_WORKSPACE_FILE_DRAG_MIME,
  setActiveDragPreview
} from '../chat/composer/composer-chips-types';
import { renderFileGlyph } from './FileGlyph';
import { filterTreeEntries, pathBasename, statusLetterMeta } from './workbench-utils';

export interface FileTreeSidebarProps {
  locale: EffectiveLocale;
  fileTree?: WorkspaceTreeEntry[];
  gitDiff?: WorkspaceGitDiffRpcResult;
  treeLoading: boolean;
  activeFilePath: string | null;
  onOpenFile: (relPath: string) => void;
  onSendPathToChat?: (relPath: string, isDir?: boolean) => void;
}

export function FileTreeSidebar({
  locale,
  fileTree,
  gitDiff,
  treeLoading,
  activeFilePath,
  onOpenFile,
  onSendPathToChat
}: FileTreeSidebarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const [fileFilter, setFileFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [changedSectionOpen, setChangedSectionOpen] = useState(true);
  const [allFilesSectionOpen, setAllFilesSectionOpen] = useState(true);
  const [contextMenu, setContextMenu] = useState<{
    path: string;
    isDir: boolean;
    x: number;
    y: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const handleDragStartPath = (
    event: DragEvent<HTMLButtonElement>,
    relPath: string,
    isDir: boolean
  ) => {
    setActiveDragPreview({ kind: 'file', file: { path: relPath, isDir } });
    try {
      event.dataTransfer.setData(
        FUGUE_WORKSPACE_FILE_DRAG_MIME,
        JSON.stringify({ path: relPath, isDir })
      );
      event.dataTransfer.setData('text/plain', `@${relPath}`);
      event.dataTransfer.effectAllowed = 'copy';
    } catch {
      // Ignore dataTransfer restriction in test environments.
    }
  };

  const handleOpenPathContextMenu = (
    event: ReactMouseEvent<HTMLButtonElement>,
    relPath: string,
    isDir: boolean
  ) => {
    if (!onSendPathToChat) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      path: relPath,
      isDir,
      x: Math.min(window.innerWidth - 190, event.clientX),
      y: Math.min(window.innerHeight - 64, event.clientY)
    });
  };

  const filteredTree = useMemo(
    () => filterTreeEntries(fileTree ?? [], fileFilter.trim().toLowerCase()),
    [fileTree, fileFilter]
  );

  const renderTreeNodes = (nodes: readonly WorkspaceTreeEntry[], depth: number) => {
    const isFiltering = fileFilter.trim().length > 0;
    return (
      <ul className="flex flex-col gap-0.5" role="list">
        {nodes.map((entry) => {
          const padLeft = 8 + depth * 12;
          if (entry.type === 'directory') {
            const isOpen = isFiltering || Boolean(ownRecordGet(expandedDirs, entry.path));
            return (
              <li key={entry.path} className="flex flex-col">
                <button
                  type="button"
                  draggable
                  onDragStart={(e) => handleDragStartPath(e, entry.path, true)}
                  onDragEnd={() => setActiveDragPreview(null)}
                  onContextMenu={(e) => handleOpenPathContextMenu(e, entry.path, true)}
                  aria-expanded={isOpen}
                  onClick={() =>
                    setExpandedDirs((prev) =>
                      withOwnRecordValue(prev, entry.path, !ownRecordGet(prev, entry.path))
                    )
                  }
                  style={{ paddingLeft: `${padLeft}px` }}
                  className="flex h-7 items-center gap-1.5 rounded-md pr-2 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {isOpen ? (
                    <CaretDown size={10} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  ) : (
                    <CaretRight size={10} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  )}
                  <FolderSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
                {isOpen && entry.children && entry.children.length > 0
                  ? renderTreeNodes(entry.children, depth + 1)
                  : null}
              </li>
            );
          }

          const isSelected = activeFilePath === entry.path;
          return (
            <li key={entry.path}>
              <button
                type="button"
                draggable
                onDragStart={(e) => handleDragStartPath(e, entry.path, false)}
                onDragEnd={() => setActiveDragPreview(null)}
                onContextMenu={(e) => handleOpenPathContextMenu(e, entry.path, false)}
                onClick={() => onOpenFile(entry.path)}
                style={{ paddingLeft: `${padLeft + 12}px` }}
                className={`flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12px] transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {renderFileGlyph(entry.name, 13)}
                <span className="min-w-0 truncate">{entry.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="flex w-[220px] shrink-0 flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]">
      <div className="shrink-0 px-2.5 py-2">
        <div className="flex h-7 items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-2.5">
          <MagnifyingGlass size={12} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <input
            type="text"
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            placeholder={m.rightPanel.files.filterPlaceholder}
            aria-label={m.rightPanel.files.filterPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          {fileFilter && (
            <button
              type="button"
              aria-label={m.rightPanel.clear}
              onClick={() => setFileFilter('')}
              className="inline-flex h-4 w-4 items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X size={10} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 flex flex-col gap-3">
        {gitDiff && gitDiff.files.length > 0 && (
          <div>
            <button
              type="button"
              aria-expanded={changedSectionOpen}
              onClick={() => setChangedSectionOpen((prev) => !prev)}
              className="flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {changedSectionOpen ? (
                <CaretDown size={10} weight="bold" aria-hidden="true" />
              ) : (
                <CaretRight size={10} weight="bold" aria-hidden="true" />
              )}
              <span>{m.rightPanel.files.changedFilesSection}</span>
              <span className="ml-auto font-mono text-[10.5px] tabular-nums">
                {gitDiff.files.length}
              </span>
            </button>

            {changedSectionOpen && (
              <ul className="mt-0.5 flex flex-col gap-0.5" role="list">
                {gitDiff.files.map((file) => {
                  const status = statusLetterMeta(file.status);
                  const isSelected = activeFilePath === file.path;
                  return (
                    <li key={file.path}>
                      <button
                        type="button"
                        draggable
                        onDragStart={(e) => handleDragStartPath(e, file.path, false)}
                        onDragEnd={() => setActiveDragPreview(null)}
                        onContextMenu={(e) => handleOpenPathContextMenu(e, file.path, false)}
                        title={file.path}
                        onClick={() => onOpenFile(file.path)}
                        className={`flex h-7 w-full items-center justify-between gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {renderFileGlyph(pathBasename(file.path), 13)}
                          <span className="truncate">{pathBasename(file.path)}</span>
                        </span>
                        <span className={`shrink-0 font-mono text-[10.5px] font-semibold ${status.colorClass}`}>
                          {status.letter}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        <div>
          <button
            type="button"
            aria-expanded={allFilesSectionOpen}
            onClick={() => setAllFilesSectionOpen((prev) => !prev)}
            className="flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            {allFilesSectionOpen ? (
              <CaretDown size={10} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRight size={10} weight="bold" aria-hidden="true" />
            )}
            <span>{m.rightPanel.files.allFilesSection}</span>
          </button>

          {allFilesSectionOpen && (
            <div className="mt-0.5">
              {treeLoading && !fileTree ? (
                <div className="flex items-center justify-center gap-1.5 py-6 text-[12px] text-[var(--ink-muted)]">
                  <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
                  <span>{m.rightPanel.files.loading}</span>
                </div>
              ) : filteredTree.length === 0 ? (
                <p className="px-2 py-4 text-center text-[11.5px] text-[var(--ink-muted)]">
                  {m.rightPanel.files.emptyTree}
                </p>
              ) : (
                renderTreeNodes(filteredTree, 0)
              )}
            </div>
          )}
        </div>
      </div>

      {contextMenu && onSendPathToChat && (
        <div
          ref={menuRef}
          role="menu"
          data-testid="file-tree-context-menu"
          style={{ position: 'fixed', top: `${contextMenu.y}px`, left: `${contextMenu.x}px` }}
          className="fg-quiet-enter z-50 min-w-[176px] rounded-[12px] border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] p-1 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="file-tree-send-to-chat-btn"
            onClick={() => {
              onSendPathToChat(contextMenu.path, contextMenu.isDir);
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <PaperPlaneTilt size={13} className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
            <span>{zh ? '发送到当前对话' : 'Send to Current Chat'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
