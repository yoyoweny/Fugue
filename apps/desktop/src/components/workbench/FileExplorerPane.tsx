import { useState } from 'react';
import {
  ArrowClockwise,
  ArrowElbowDownLeft,
  Check,
  CircleNotch,
  Code,
  Copy,
  Eye,
  FileText,
  SidebarSimple
} from '@phosphor-icons/react';
import type { WorkspaceGitDiffRpcResult, WorkspaceTreeEntry } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import { MarkdownContent } from '../MarkdownContent';
import { FileCodeViewer } from './FileCodeViewer';
import { FileTreeSidebar } from './FileTreeSidebar';
import type { CachedFileEntry } from './types';
import { isMarkdownFile } from './workbench-utils';

export interface FileExplorerPaneProps {
  locale: EffectiveLocale;
  projectName?: string;
  width: number;
  activeTabId?: string;
  activeFilePath: string | null;
  scrollLine?: number;
  activeFileEntry?: CachedFileEntry;
  fileTree?: WorkspaceTreeEntry[];
  gitDiff?: WorkspaceGitDiffRpcResult;
  treeLoading: boolean;
  copiedKey: string | null;
  onCopyWithFeedback: (key: string, text: string) => void;
  onReloadFile: (relPath: string) => void;
  onRefreshTree: () => void;
  onOpenFileFromTree: (relPath: string) => void;
  onSendPathToChat?: (relPath: string, isDir?: boolean) => void;
  onSaveScrollLine: (tabId: string, scrollLine: number) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
}

export function FileExplorerPane({
  locale,
  projectName,
  width,
  activeTabId,
  activeFilePath,
  scrollLine,
  activeFileEntry,
  fileTree,
  gitDiff,
  treeLoading,
  copiedKey,
  onCopyWithFeedback,
  onReloadFile,
  onRefreshTree,
  onOpenFileFromTree,
  onSendPathToChat,
  onSaveScrollLine,
  onOpenCitation
}: FileExplorerPaneProps) {
  const m = getMessages(locale);
  const [filesTreeUserPref, setFilesTreeUserPref] = useState<boolean | null>(null);
  const [markdownSourceModeByPath, setMarkdownSourceModeByPath] = useState<Record<string, boolean>>({});
  const [softWrap, setSoftWrap] = useState(false);

  const filesTreeOpen =
    filesTreeUserPref !== null ? filesTreeUserPref : !activeFilePath || width >= 520;
  const activeIsMarkdown = isMarkdownFile(activeFilePath ?? undefined);
  const showMarkdownSource = activeFilePath
    ? Boolean(ownRecordGet(markdownSourceModeByPath, activeFilePath))
    : false;
  const activeBreadcrumbParts = activeFilePath
    ? activeFilePath.replace(/\\/g, '/').split('/').filter(Boolean)
    : [];

  const highlightedLineNumber =
    typeof scrollLine === 'number' && Number.isFinite(scrollLine) && scrollLine >= 1
      ? Math.floor(scrollLine)
      : undefined;

  return (
    <div data-testid="file-explorer-pane" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
        <div className="inline-flex min-w-0 max-w-[65%] items-center gap-1 overflow-hidden rounded-full bg-[var(--surface-field)] px-3 py-1 text-[12px]">
          <span className="shrink-0 text-[var(--ink-muted)]">{projectName || '/'}</span>
          {activeBreadcrumbParts.map((seg, idx) => (
            <span key={`${seg}-${idx}`} className="flex min-w-0 items-center gap-1">
              <span aria-hidden="true" className="text-[var(--ink-muted)] opacity-55">
                /
              </span>
              <span
                className={
                  idx === activeBreadcrumbParts.length - 1
                    ? 'truncate font-medium text-[var(--ink-primary)]'
                    : 'truncate text-[var(--ink-muted)]'
                }
              >
                {seg}
              </span>
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeFilePath && activeIsMarkdown && (
            <button
              type="button"
              onClick={() =>
                setMarkdownSourceModeByPath((prev) =>
                  withOwnRecordValue(prev, activeFilePath, !ownRecordGet(prev, activeFilePath))
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              {showMarkdownSource ? (
                <>
                  <Eye size={12} weight="regular" aria-hidden="true" />
                  <span>{m.rightPanel.files.viewPreview}</span>
                </>
              ) : (
                <>
                  <Code size={12} weight="regular" aria-hidden="true" />
                  <span>{m.rightPanel.files.viewSource}</span>
                </>
              )}
            </button>
          )}

          {activeFilePath && (!activeIsMarkdown || showMarkdownSource) && (
            <>
              <button
                type="button"
                aria-pressed={softWrap}
                aria-label={m.rightPanel.files.wrapLines}
                title={m.rightPanel.files.wrapLines}
                onClick={() => setSoftWrap((prev) => !prev)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                  softWrap
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <ArrowElbowDownLeft size={13} weight="bold" aria-hidden="true" />
              </button>

              {activeFileEntry?.data && !activeFileEntry.data.binary && (
                <button
                  type="button"
                  aria-label={m.rightPanel.files.copyContent}
                  title={
                    copiedKey === `file:${activeFilePath}`
                      ? m.rightPanel.files.copiedContent
                      : m.rightPanel.files.copyContent
                  }
                  onClick={() =>
                    onCopyWithFeedback(`file:${activeFilePath}`, activeFileEntry.data?.content ?? '')
                  }
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {copiedKey === `file:${activeFilePath}` ? (
                    <Check size={13} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
                  ) : (
                    <Copy size={13} weight="regular" aria-hidden="true" />
                  )}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            aria-label={m.rightPanel.refresh}
            title={m.rightPanel.refresh}
            disabled={treeLoading}
            onClick={() => {
              if (activeFilePath) onReloadFile(activeFilePath);
              onRefreshTree();
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <ArrowClockwise
              size={13}
              weight="regular"
              className={treeLoading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            aria-pressed={filesTreeOpen}
            aria-label={m.rightPanel.files.toggleTree}
            title={m.rightPanel.files.toggleTree}
            onClick={() => setFilesTreeUserPref(!filesTreeOpen)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
              filesTreeOpen
                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <SidebarSimple size={14} weight="regular" className="-scale-x-100" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {!activeFilePath ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <FileText size={24} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
              <p className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.rightPanel.files.emptyOpenFileTitle}
              </p>
              <p className="max-w-[260px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.rightPanel.files.emptyOpenFileHint}
              </p>
            </div>
          ) : activeFileEntry?.loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
              <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
              <span>{m.rightPanel.files.loading}</span>
            </div>
          ) : activeFileEntry?.error ? (
            <div className="flex flex-1 items-center justify-center px-5 text-center text-[12.5px] text-[var(--tone-rose)]">
              {activeFileEntry.error}
            </div>
          ) : activeFileEntry?.data?.binary ? (
            <div className="flex flex-1 items-center justify-center px-5 text-center text-[12.5px] text-[var(--ink-muted)]">
              {m.rightPanel.files.binaryFile}
            </div>
          ) : (
            <>
              {activeFileEntry?.data?.truncated && (
                <div className="shrink-0 bg-[var(--tone-amber-soft)] px-3.5 py-1.5 text-[11.5px] text-[var(--tone-amber)]">
                  {m.rightPanel.files.truncatedNotice}
                </div>
              )}

              {activeIsMarkdown && !showMarkdownSource && !highlightedLineNumber ? (
                <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-6 py-5">
                  <div className="max-w-[700px]">
                    <MarkdownContent
                      text={activeFileEntry?.data?.content ?? ''}
                      onOpenCitation={onOpenCitation}
                      copyLabel={m.common.copy}
                      copiedLabel={m.common.copied}
                    />
                  </div>
                </div>
              ) : (
                <FileCodeViewer
                  activeTabId={activeTabId}
                  filePath={activeFilePath}
                  content={activeFileEntry?.data?.content ?? ''}
                  softWrap={softWrap}
                  highlightedLineNumber={highlightedLineNumber}
                  onSaveScrollLine={onSaveScrollLine}
                />
              )}
            </>
          )}
        </div>

        {filesTreeOpen && (
          <FileTreeSidebar
            locale={locale}
            fileTree={fileTree}
            gitDiff={gitDiff}
            treeLoading={treeLoading}
            activeFilePath={activeFilePath}
            onOpenFile={onOpenFileFromTree}
            onSendPathToChat={onSendPathToChat}
          />
        )}
      </div>
    </div>
  );
}
