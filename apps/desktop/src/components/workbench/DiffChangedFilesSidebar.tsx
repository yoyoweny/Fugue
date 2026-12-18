import type { WorkspaceGitFileChange } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { renderFileGlyph } from './FileGlyph';
import { pathBasename, statusLetterMeta } from './workbench-utils';

export interface DiffChangedFilesSidebarProps {
  locale: EffectiveLocale;
  files: readonly WorkspaceGitFileChange[];
  activePath: string | null;
  onSelectFile: (filePath: string) => void;
}

export function DiffChangedFilesSidebar({
  locale,
  files,
  activePath,
  onSelectFile
}: DiffChangedFilesSidebarProps) {
  const m = getMessages(locale);

  return (
    <div className="flex w-[216px] shrink-0 flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]">
      <div className="flex shrink-0 items-center justify-between px-3 py-2 text-[11px] font-medium text-[var(--ink-muted)]">
        <span>{m.rightPanel.diff.changedFilesTitle}</span>
        <span className="font-mono text-[10.5px] tabular-nums">{files.length}</span>
      </div>
      <ul
        className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 flex flex-col gap-0.5"
        role="list"
      >
        {files.map((file) => {
          const status = statusLetterMeta(file.status);
          const isActive = activePath === file.path;
          return (
            <li key={file.path}>
              <button
                type="button"
                title={file.path}
                onClick={() => onSelectFile(file.path)}
                className={`flex h-7 w-full items-center justify-between gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors cursor-pointer ${
                  isActive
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
    </div>
  );
}
