import type { MouseEvent as ReactMouseEvent } from 'react';
import { Globe, Plus, Sparkle, Terminal, X } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { WorkbenchPaneTab, WorkbenchPaneTabKind } from '../../state/demo-data';
import { extractBrowserTabTitle } from '../BrowserPane';
import { renderFileGlyph } from './FileGlyph';
import type { WorkbenchTabMenuTarget } from './workbench-tab-menu';
import { pathBasename } from './workbench-utils';

export interface WorkbenchSubTabStripProps {
  locale: EffectiveLocale;
  projectName?: string;
  activeKind: WorkbenchPaneTabKind;
  activeTabId?: string;
  instances: readonly WorkbenchPaneTab[];
  onSelectTabId: (tabId: string) => void;
  onCloseTabInstance: (tab: WorkbenchPaneTab) => void;
  onTabContextMenu?: (
    event: ReactMouseEvent<HTMLElement>,
    target: WorkbenchTabMenuTarget
  ) => void;
  onCreateNewTabForContext: () => void;
}

export function WorkbenchSubTabStrip({
  locale,
  projectName,
  activeKind,
  activeTabId,
  instances,
  onSelectTabId,
  onCloseTabInstance,
  onTabContextMenu,
  onCreateNewTabForContext
}: WorkbenchSubTabStripProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  if (instances.length <= 1) {
    return null;
  }

  const formatInstanceTitle = (tab: WorkbenchPaneTab): string => {
    switch (tab.kind) {
      case 'files':
        return tab.filePath ? pathBasename(tab.filePath) : m.rightPanel.tabs.files;
      case 'terminal':
        return tab.title || projectName || m.rightPanel.tabs.terminal;
      case 'browser':
        return tab.title || (tab.url ? extractBrowserTabTitle(tab.url) : m.rightPanel.tabs.browser);
      case 'artifact':
        return tab.title || (zh ? '画布预览' : 'Artifact');
      default:
        return tab.title;
    }
  };

  const renderInstanceIcon = (tab: WorkbenchPaneTab) => {
    if (tab.kind === 'files' && tab.filePath) {
      return renderFileGlyph(pathBasename(tab.filePath), 12);
    }
    if (tab.kind === 'terminal') {
      return <Terminal size={12} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
    }
    if (tab.kind === 'browser') {
      return <Globe size={12} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
    }
    return <Sparkle size={12} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />;
  };

  return (
    <div
      data-testid="workbench-subtabs"
      className="flex h-[30px] shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-2 fg-no-scrollbar"
    >
      {instances.map((tab) => {
        const isCurrent = tab.id === activeTabId;
        const label = formatInstanceTitle(tab);
        return (
          <div
            key={tab.id}
            data-testid={`workbench-subtab-${tab.id}`}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
              }
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                e.stopPropagation();
                onCloseTabInstance(tab);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onTabContextMenu?.(e, { kind: tab.kind, tab });
            }}
            className={`group inline-flex h-[22px] max-w-[168px] shrink-0 items-center gap-1 rounded-md pl-2 pr-1 text-[11.5px] transition-colors ${
              isCurrent
                ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <button
              type="button"
              title={tab.filePath ?? tab.url ?? label}
              onClick={() => onSelectTabId(tab.id)}
              className="flex min-w-0 flex-1 items-center gap-1 cursor-pointer"
            >
              {renderInstanceIcon(tab)}
              <span className="truncate">{label}</span>
            </button>
            <button
              type="button"
              data-testid={`workbench-subtab-close-${tab.id}`}
              aria-label={m.rightPanel.launcher.closeTab}
              title={m.rightPanel.launcher.closeTab}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTabInstance(tab);
              }}
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-opacity duration-150 cursor-pointer ${
                isCurrent
                  ? 'opacity-65 hover:opacity-100'
                  : 'opacity-0 group-hover:opacity-80 group-focus-within:opacity-80 hover:!opacity-100 focus-visible:opacity-100'
              }`}
            >
              <X size={9} weight="bold" aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {(activeKind === 'browser' || activeKind === 'terminal') && (
        <button
          type="button"
          aria-label={m.rightPanel.launcher.newTabButton}
          onClick={onCreateNewTabForContext}
          className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
        >
          <Plus size={11} weight="bold" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
