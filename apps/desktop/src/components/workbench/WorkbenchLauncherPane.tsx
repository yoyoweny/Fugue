import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  ChatCircleDots,
  DotsThree,
  FileText,
  Gauge,
  GitDiff,
  Globe,
  MagnifyingGlass,
  Terminal,
  UsersThree,
  X
} from '@phosphor-icons/react';
import type { SwarmSessionSnapshot, WorkspaceTreeEntry } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { OpenWorkbenchTabSpec, WorkbenchPaneTabKind } from '../../state/demo-data';
import { extractBrowserTabTitle, normalizeBrowserUrl } from '../BrowserPane';
import { renderFileGlyph } from './FileGlyph';
import {
  flattenWorkspaceFiles,
  looksLikeUrlQuery,
  makePtySessionId,
  splitRelativePath
} from './workbench-utils';

export interface WorkbenchLauncherPaneProps {
  locale: EffectiveLocale;
  agentId: string;
  isProjectAgent: boolean;
  projectName?: string;
  fileTree?: WorkspaceTreeEntry[];
  omniboxQuery: string;
  moreMenuOpen: boolean;
  swarmSession?: SwarmSessionSnapshot;
  labsSwarmEnabled?: boolean;
  developerDiagnosticsEnabled?: boolean;
  onChangeOmniboxQuery: (value: string) => void;
  onSetMoreMenuOpen: (open: boolean) => void;
  onMorphOrOpenTab: (spec: OpenWorkbenchTabSpec) => void;
}

export function WorkbenchLauncherPane({
  locale,
  agentId,
  isProjectAgent,
  projectName,
  fileTree,
  omniboxQuery,
  moreMenuOpen,
  swarmSession,
  labsSwarmEnabled,
  developerDiagnosticsEnabled,
  onChangeOmniboxQuery,
  onSetMoreMenuOpen,
  onMorphOrOpenTab
}: WorkbenchLauncherPaneProps) {
  const m = getMessages(locale);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointer = (ev: MouseEvent) => {
      if (ev.target instanceof Node && moreMenuRef.current?.contains(ev.target)) return;
      onSetMoreMenuOpen(false);
    };
    const handleKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') onSetMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [moreMenuOpen, onSetMoreMenuOpen]);

  const flatFiles = useMemo(() => flattenWorkspaceFiles(fileTree ?? []), [fileTree]);
  const omniboxTrimmed = omniboxQuery.trim();
  const omniboxIsUrl = looksLikeUrlQuery(omniboxTrimmed);
  const omniboxNormalizedUrl = useMemo(
    () => (omniboxIsUrl ? normalizeBrowserUrl(omniboxTrimmed) : null),
    [omniboxIsUrl, omniboxTrimmed]
  );

  const omniboxFileMatches = useMemo(() => {
    if (!omniboxTrimmed || omniboxIsUrl || !isProjectAgent) return [];
    const q = omniboxTrimmed.toLowerCase();
    return flatFiles
      .filter((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q))
      .slice(0, 7);
  }, [omniboxTrimmed, omniboxIsUrl, isProjectAgent, flatFiles]);

  const showSwarmOption = Boolean(labsSwarmEnabled) || Boolean(swarmSession);
  const showInspectorOption = developerDiagnosticsEnabled === true;

  const handleOmniboxSubmit = () => {
    if (omniboxNormalizedUrl) {
      onMorphOrOpenTab({
        kind: 'browser',
        url: omniboxNormalizedUrl,
        title: extractBrowserTabTitle(omniboxNormalizedUrl)
      });
      onChangeOmniboxQuery('');
      return;
    }
    const firstFile = omniboxFileMatches[0];
    if (firstFile) {
      onMorphOrOpenTab({ kind: 'files', filePath: firstFile.path, title: firstFile.name });
      onChangeOmniboxQuery('');
    }
  };

  const launcherTiles: Array<{
    kind: WorkbenchPaneTabKind;
    label: string;
    icon: ReactNode;
    action: () => void;
  }> = isProjectAgent
    ? [
        {
          kind: 'diff',
          label: m.rightPanel.tabs.diff,
          icon: <GitDiff size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => onMorphOrOpenTab({ kind: 'diff', title: m.rightPanel.tabs.diff })
        },
        {
          kind: 'files',
          label: m.rightPanel.tabs.files,
          icon: <FileText size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => onMorphOrOpenTab({ kind: 'files', title: m.rightPanel.tabs.files })
        },
        {
          kind: 'terminal',
          label: m.rightPanel.tabs.terminal,
          icon: <Terminal size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () =>
            onMorphOrOpenTab({
              kind: 'terminal',
              title: projectName || m.rightPanel.tabs.terminal,
              ptySessionId: makePtySessionId(agentId)
            })
        },
        {
          kind: 'browser',
          label: m.rightPanel.tabs.browser,
          icon: <Globe size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => onMorphOrOpenTab({ kind: 'browser', title: m.rightPanel.tabs.browser })
        }
      ]
    : [
        {
          kind: 'browser',
          label: m.rightPanel.tabs.browser,
          icon: <Globe size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => onMorphOrOpenTab({ kind: 'browser', title: m.rightPanel.tabs.browser })
        },
        {
          kind: 'subchat',
          label: m.rightPanel.tabs.sideChat,
          icon: <ChatCircleDots size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => onMorphOrOpenTab({ kind: 'subchat', title: m.rightPanel.tabs.sideChat })
        },
        ...(showSwarmOption
          ? [
              {
                kind: 'swarm' as const,
                label: m.rightPanel.tabs.swarm,
                icon: <UsersThree size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
                action: () => onMorphOrOpenTab({ kind: 'swarm', title: m.rightPanel.tabs.swarm })
              }
            ]
          : []),
        ...(showInspectorOption
          ? [
              {
                kind: 'inspector' as const,
                label: m.rightPanel.tabs.inspector,
                icon: <Gauge size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
                action: () => onMorphOrOpenTab({ kind: 'inspector', title: m.rightPanel.tabs.inspector })
              }
            ]
          : [])
      ];

  return (
    <div className="fg-scroll-contain flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-[14vh] pb-10">
      <div className="mx-auto w-full max-w-[440px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleOmniboxSubmit();
          }}
          className="flex h-[40px] items-center gap-2.5 rounded-full bg-[var(--surface-field)] px-4 focus-within:ring-1 focus-within:ring-[var(--edge-subtle)]"
        >
          <MagnifyingGlass size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <input
            type="text"
            value={omniboxQuery}
            onChange={(e) => onChangeOmniboxQuery(e.target.value)}
            placeholder={m.rightPanel.launcher.omniboxPlaceholder}
            aria-label={m.rightPanel.launcher.omniboxPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          {omniboxQuery && (
            <button
              type="button"
              aria-label={m.rightPanel.clear}
              onClick={() => onChangeOmniboxQuery('')}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X size={12} weight="bold" aria-hidden="true" />
            </button>
          )}
        </form>

        {omniboxTrimmed.length > 0 && (
          <div className="mt-2 flex flex-col gap-0.5 border-b border-[var(--edge-whisper)] pb-3">
            {omniboxNormalizedUrl ? (
              <button
                type="button"
                onClick={handleOmniboxSubmit}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <Globe size={14} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
                <span className="min-w-0 truncate">{m.rightPanel.launcher.openUrlHint(omniboxNormalizedUrl)}</span>
              </button>
            ) : omniboxFileMatches.length > 0 ? (
              omniboxFileMatches.map((entry) => {
                const { dir, base } = splitRelativePath(entry.path);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => {
                      onMorphOrOpenTab({ kind: 'files', filePath: entry.path, title: base });
                      onChangeOmniboxQuery('');
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {renderFileGlyph(base, 13)}
                      <span className="truncate font-medium text-[var(--ink-primary)]">{base}</span>
                    </span>
                    {dir && <span className="truncate font-mono text-[11px] text-[var(--ink-muted)]">{dir}</span>}
                  </button>
                );
              })
            ) : (
              <p className="px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                {m.rightPanel.launcher.noFileMatches}
              </p>
            )}
          </div>
        )}

        <div className="relative mt-6 flex items-center justify-between text-[12px] text-[var(--ink-muted)]">
          <span>{m.rightPanel.launcher.openHeading}</span>
          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              aria-expanded={moreMenuOpen}
              aria-label={m.rightPanel.launcher.moreActions}
              title={m.rightPanel.launcher.moreActions}
              onClick={() => onSetMoreMenuOpen(!moreMenuOpen)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <DotsThree size={16} weight="bold" aria-hidden="true" />
            </button>

            {moreMenuOpen && (
              <div
                role="menu"
                className="fg-popover-menu absolute right-0 top-7 z-30 flex w-[176px] flex-col gap-0.5 p-1.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSetMoreMenuOpen(false);
                    onMorphOrOpenTab({ kind: 'subchat', title: m.rightPanel.tabs.sideChat });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <ChatCircleDots size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                  <span>{m.rightPanel.tabs.sideChat}</span>
                </button>
                {showSwarmOption && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSetMoreMenuOpen(false);
                      onMorphOrOpenTab({ kind: 'swarm', title: m.rightPanel.tabs.swarm });
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <UsersThree size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                      <span>{m.rightPanel.tabs.swarm}</span>
                    </span>
                    {swarmSession?.status === 'active' && (
                      <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
                    )}
                  </button>
                )}
                {showInspectorOption && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSetMoreMenuOpen(false);
                      onMorphOrOpenTab({ kind: 'inspector', title: m.rightPanel.tabs.inspector });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <Gauge size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>{m.rightPanel.tabs.inspector}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className={`mt-2.5 grid gap-2.5 ${launcherTiles.length <= 2 ? 'grid-cols-2' : 'grid-cols-4'}`}>
          {launcherTiles.map((tile) => (
            <button
              key={tile.kind}
              type="button"
              onClick={tile.action}
              className="flex h-[84px] flex-col justify-between rounded-xl bg-[var(--surface-elevated)] p-3.5 text-left hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <span>{tile.icon}</span>
              <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                {tile.label}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
