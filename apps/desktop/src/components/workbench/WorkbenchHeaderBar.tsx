import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  ChatCircleDots,
  FileText,
  Gauge,
  GitDiff,
  Globe,
  Plus,
  Sparkle,
  Terminal,
  Trash,
  UsersThree,
  X
} from '@phosphor-icons/react';
import type { SwarmSessionSnapshot } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { isWindowsDesktopShell } from '../../services/desktop-bridge';
import type { WorkbenchPaneTab, WorkbenchPaneTabKind } from '../../state/demo-data';
import { WorkbenchSubTabStrip } from './WorkbenchSubTabStrip';
import type { DynamicWorkbenchTabKind, PrimaryWorkbenchTabKind } from './types';
import {
  resolveTargetTabForKind,
  type WorkbenchTabMenuTarget
} from './workbench-tab-menu';
import {
  PRIMARY_WORKBENCH_TAB_KINDS,
  PROJECT_ONLY_PRIMARY_KINDS,
  resolveVisibleDynamicTabKinds
} from './workbench-utils';

export interface WorkbenchHeaderBarProps {
  locale: EffectiveLocale;
  isProjectAgent: boolean;
  projectName?: string;
  tabs: readonly WorkbenchPaneTab[];
  activeTab?: WorkbenchPaneTab;
  activeKind: WorkbenchPaneTabKind;
  diffTotals: { additions: number; deletions: number };
  swarmSession?: SwarmSessionSnapshot;
  labsSwarmEnabled?: boolean;
  developerDiagnosticsEnabled?: boolean;
  sideChatMessageCount: number;
  onSelectPrimaryKind: (kind: PrimaryWorkbenchTabKind) => void;
  onSelectDynamicKind: (kind: DynamicWorkbenchTabKind) => void;
  onSelectTabId: (tabId: string) => void;
  onCloseTabInstance: (tab: WorkbenchPaneTab) => void;
  onTabContextMenu?: (
    event: ReactMouseEvent<HTMLElement>,
    target: WorkbenchTabMenuTarget
  ) => void;
  onCreateNewTabForContext: () => void;
  onClearSideChat: () => void;
  onCloseDrawer: () => void;
}

export function WorkbenchHeaderBar({
  locale,
  isProjectAgent,
  projectName,
  tabs,
  activeTab,
  activeKind,
  diffTotals,
  swarmSession,
  labsSwarmEnabled,
  developerDiagnosticsEnabled,
  sideChatMessageCount,
  onSelectPrimaryKind,
  onSelectDynamicKind,
  onSelectTabId,
  onCloseTabInstance,
  onTabContextMenu,
  onCreateNewTabForContext,
  onClearSideChat,
  onCloseDrawer
}: WorkbenchHeaderBarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const visibleDynamicKinds = resolveVisibleDynamicTabKinds(tabs, {
    labsSwarmEnabled,
    hasSwarmSession: Boolean(swarmSession),
    developerDiagnosticsEnabled
  });

  const activeKindInstances =
    activeKind === 'browser' ||
    activeKind === 'terminal' ||
    activeKind === 'files' ||
    activeKind === 'artifact'
      ? tabs.filter((t) => t.kind === activeKind)
      : [];

  const primaryLabel = (kind: PrimaryWorkbenchTabKind): string => {
    switch (kind) {
      case 'diff':
        return m.rightPanel.tabs.diff;
      case 'files':
        return m.rightPanel.tabs.files;
      case 'terminal':
        return m.rightPanel.tabs.terminal;
      case 'browser':
        return m.rightPanel.tabs.browser;
    }
  };

  const renderPrimaryIcon = (kind: PrimaryWorkbenchTabKind) => {
    switch (kind) {
      case 'diff':
        return <GitDiff size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
      case 'files':
        return <FileText size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
      case 'terminal':
        return <Terminal size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
      case 'browser':
        return <Globe size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
    }
  };

  const dynamicLabel = (kind: DynamicWorkbenchTabKind): string => {
    switch (kind) {
      case 'artifact':
        return zh ? '画布预览' : 'Artifact';
      case 'swarm':
        return m.rightPanel.tabs.swarm;
      case 'inspector':
        return m.rightPanel.tabs.inspector;
      case 'subchat':
        return m.rightPanel.tabs.sideChat;
    }
  };

  const renderDynamicIcon = (kind: DynamicWorkbenchTabKind) => {
    switch (kind) {
      case 'artifact':
        return <Sparkle size={13} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />;
      case 'swarm':
        return (
          <span className="inline-flex shrink-0 items-center gap-1">
            <UsersThree size={13} weight="regular" aria-hidden="true" />
            {swarmSession?.status === 'active' && (
              <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
            )}
          </span>
        );
      case 'inspector':
        return <Gauge size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
      case 'subchat':
        return <ChatCircleDots size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
    }
  };

  const hasDiffStats = diffTotals.additions > 0 || diffTotals.deletions > 0;

  return (
    <>
      <div
        className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-1 border-b border-[var(--edge-whisper)] pl-2 ${
          isWindowsDesktopShell() ? 'pr-[120px]' : 'pr-2'
        }`}
      >
        <div className="fg-no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto fg-no-scrollbar">
          {/* Strictly 4 Persistent Primary Tabs */}
          <div
            role="tablist"
            data-testid="workbench-primary-tabs"
            aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
            className="flex shrink-0 items-center gap-0.5"
          >
            {PRIMARY_WORKBENCH_TAB_KINDS.map((kind) => {
              const isSelected = activeKind === kind;
              const disabled = !isProjectAgent && PROJECT_ONLY_PRIMARY_KINDS.has(kind);
              const label = primaryLabel(kind);
              const targetTab = disabled ? undefined : resolveTargetTabForKind(tabs, kind, activeTab);
              const canClose = Boolean(targetTab);
              return (
                <div
                  key={kind}
                  role="presentation"
                  onMouseDown={(e) => {
                    if (e.button === 1 && targetTab) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && targetTab) {
                      e.preventDefault();
                      e.stopPropagation();
                      onCloseTabInstance(targetTab);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onTabContextMenu?.(e, { kind, tab: targetTab, disabled });
                  }}
                  className={`group inline-flex h-[28px] shrink-0 items-center rounded-lg text-[12.5px] transition-colors ${
                    disabled
                      ? 'text-[var(--ink-muted)] opacity-40'
                      : isSelected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  } ${canClose ? 'gap-0.5 pl-2.5 pr-1' : ''}`}
                >
                  <button
                    type="button"
                    role="tab"
                    data-tab-kind={kind}
                    aria-selected={isSelected}
                    disabled={disabled}
                    title={
                      disabled
                        ? zh
                          ? `${label}（仅项目工作区可用）`
                          : `${label} (project workspace only)`
                        : label
                    }
                    onClick={() => onSelectPrimaryKind(kind)}
                    className={`inline-flex h-full shrink-0 items-center gap-1.5 ${
                      disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                    } ${canClose ? 'pr-0.5' : 'px-2.5'}`}
                  >
                    {renderPrimaryIcon(kind)}
                    <span>{label}</span>
                    {kind === 'diff' && isProjectAgent && hasDiffStats && (
                      <span
                        data-testid="workbench-diff-badge"
                        className="inline-flex items-center gap-1 font-mono text-[10.5px] tabular-nums"
                      >
                        {diffTotals.additions > 0 && (
                          <span className="text-[var(--tone-emerald)]">+{diffTotals.additions}</span>
                        )}
                        {diffTotals.deletions > 0 && (
                          <span className="text-[var(--tone-rose)]">-{diffTotals.deletions}</span>
                        )}
                      </span>
                    )}
                  </button>
                  {targetTab && (
                    <button
                      type="button"
                      data-testid={`workbench-primary-close-${kind}`}
                      aria-label={m.rightPanel.launcher.closeTab}
                      title={m.rightPanel.launcher.closeTab}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTabInstance(targetTab);
                      }}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] opacity-0 transition-opacity duration-150 group-hover:opacity-80 group-focus-within:opacity-80 hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] hover:!opacity-100 focus-visible:opacity-100 cursor-pointer"
                    >
                      <X size={10} weight="bold" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Dynamic Conditional Tabs (ONLY rendered when present or labs-enabled) */}
          {visibleDynamicKinds.length > 0 && (
            <>
              <span aria-hidden="true" className="mx-1 h-4 w-[1px] shrink-0 bg-[var(--edge-whisper)]" />
              <div
                data-testid="workbench-dynamic-tabs"
                className="flex shrink-0 items-center gap-0.5"
              >
                {visibleDynamicKinds.map((kind) => {
                  const isSelected = activeKind === kind;
                  const matchingTab = resolveTargetTabForKind(tabs, kind, activeTab);
                  const label = dynamicLabel(kind);
                  return (
                    <div
                      key={kind}
                      role="presentation"
                      onMouseDown={(e) => {
                        if (e.button === 1 && matchingTab) {
                          e.preventDefault();
                        }
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1 && matchingTab) {
                          e.preventDefault();
                          e.stopPropagation();
                          onCloseTabInstance(matchingTab);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onTabContextMenu?.(e, { kind, tab: matchingTab });
                      }}
                      className={`group inline-flex h-[28px] shrink-0 items-center gap-1 rounded-lg pl-2.5 pr-1 text-[12.5px] transition-colors ${
                        isSelected
                          ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        role="tab"
                        data-tab-kind={kind}
                        aria-selected={isSelected}
                        onClick={() => onSelectDynamicKind(kind)}
                        className="inline-flex items-center gap-1.5 pr-1 cursor-pointer"
                      >
                        {renderDynamicIcon(kind)}
                        <span className="max-w-[108px] truncate">{label}</span>
                      </button>
                      {matchingTab && (
                        <button
                          type="button"
                          data-testid={`workbench-dynamic-close-${kind}`}
                          aria-label={m.rightPanel.launcher.closeTab}
                          title={m.rightPanel.launcher.closeTab}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseTabInstance(matchingTab);
                          }}
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-opacity cursor-pointer ${
                            isSelected ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
                          }`}
                        >
                          <X size={10} weight="bold" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="fg-no-drag flex shrink-0 items-center gap-0.5 pl-1">
          <button
            type="button"
            aria-label={m.rightPanel.launcher.newTabButton}
            title={
              activeKind === 'terminal'
                ? zh
                  ? '新建终端标签'
                  : 'New terminal tab'
                : activeKind === 'browser'
                  ? zh
                    ? '新建浏览器标签'
                    : 'New browser tab'
                  : m.rightPanel.launcher.newTabButton
            }
            onClick={onCreateNewTabForContext}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <Plus size={14} weight="regular" aria-hidden="true" />
          </button>
          {activeKind === 'subchat' && sideChatMessageCount > 0 && (
            <button
              type="button"
              aria-label={m.rightPanel.clear}
              title={m.rightPanel.clear}
              onClick={onClearSideChat}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <Trash size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label={m.rightPanel.closePanel}
            title={m.rightPanel.closePanel}
            onClick={onCloseDrawer}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <X size={15} weight="regular" aria-hidden="true" />
          </button>
        </div>
      </div>

      <WorkbenchSubTabStrip
        locale={locale}
        projectName={projectName}
        activeKind={activeKind}
        activeTabId={activeTab?.id}
        instances={activeKindInstances}
        onSelectTabId={onSelectTabId}
        onCloseTabInstance={onCloseTabInstance}
        onTabContextMenu={onTabContextMenu}
        onCreateNewTabForContext={onCreateNewTabForContext}
      />
    </>
  );
}
