import { getMessages, type EffectiveLocale } from '../../i18n';
import type { DesktopContextMenuItem } from '../../services/desktop-bridge';
import type { WorkbenchPaneTab, WorkbenchPaneTabKind } from '../../state/demo-data';

export type WorkbenchTabContextActionId =
  | 'new-terminal'
  | 'new-browser'
  | 'refresh'
  | 'close-tab'
  | 'close-other-tabs'
  | 'close-workbench';

export interface WorkbenchTabMenuTarget {
  kind: WorkbenchPaneTabKind;
  /** Concrete open instance targeted by close/refresh/close-others (undefined if kind is not yet open). */
  tab?: WorkbenchPaneTab;
  /** True when a project-only primary tab is disabled in standalone chat mode. */
  disabled?: boolean;
}

export interface FallbackTabContextMenuState {
  x: number;
  y: number;
  target: WorkbenchTabMenuTarget;
  items: DesktopContextMenuItem[];
}

export interface BuildWorkbenchTabContextMenuOptions {
  locale: EffectiveLocale;
  isProjectAgent: boolean;
  tabs: readonly WorkbenchPaneTab[];
  target: WorkbenchTabMenuTarget;
}

export interface WorkbenchTabContextActionHandlers {
  onNewTerminalTab: () => void;
  onNewBrowserTab: () => void;
  onRefreshDiff: () => void;
  onRefreshFiles: (tab?: WorkbenchPaneTab) => void;
  onRefreshBrowser: (tab: WorkbenchPaneTab) => void;
  onCloseTabInstance: (tab: WorkbenchPaneTab) => void;
  onCloseOtherTabInstances: (keepTab: WorkbenchPaneTab) => void;
  onCloseWorkbench: () => void;
}

/**
 * Resolves the concrete tab instance associated with a primary or dynamic tab header button.
 * Prefers the active tab when it matches `kind`, otherwise picks the most recently opened instance.
 */
export function resolveTargetTabForKind(
  tabs: readonly WorkbenchPaneTab[],
  kind: WorkbenchPaneTabKind,
  activeTab?: WorkbenchPaneTab
): WorkbenchPaneTab | undefined {
  if (activeTab && activeTab.kind === kind) {
    return activeTab;
  }
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    if (tabs[i]?.kind === kind) {
      return tabs[i];
    }
  }
  return undefined;
}

/**
 * Builds the bilingual context menu item template shared between Electron's native OS menu
 * (`menu:popupContextMenu`) and the lightweight Warm Atelier web fallback popover.
 */
export function buildWorkbenchTabContextMenuItems({
  locale,
  isProjectAgent,
  tabs,
  target
}: BuildWorkbenchTabContextMenuOptions): DesktopContextMenuItem[] {
  const copy = getMessages(locale).rightPanel.tabMenu;
  const items: DesktopContextMenuItem[] = [];

  if (target.kind === 'terminal') {
    items.push({
      id: 'new-terminal',
      label: copy.newTerminalTab,
      enabled: isProjectAgent && !target.disabled
    });
  } else if (target.kind === 'browser') {
    items.push({
      id: 'new-browser',
      label: copy.newBrowserTab,
      enabled: true
    });
  }

  if (target.kind === 'diff' || target.kind === 'files') {
    items.push({
      id: 'refresh',
      label: copy.refresh,
      enabled: isProjectAgent && !target.disabled
    });
  } else if (target.kind === 'browser') {
    items.push({
      id: 'refresh',
      label: copy.refresh,
      enabled: Boolean(target.tab)
    });
  }

  if (items.length > 0) {
    items.push({ type: 'separator' });
  }

  const hasTargetTab = Boolean(target.tab);
  const hasOtherTabs = Boolean(
    target.tab && tabs.some((tab) => tab.id !== target.tab!.id)
  );

  items.push({
    id: 'close-tab',
    label: copy.closeCurrentTab,
    enabled: hasTargetTab
  });
  items.push({
    id: 'close-other-tabs',
    label: copy.closeOtherTabs,
    enabled: hasOtherTabs
  });
  items.push({ type: 'separator' });
  items.push({
    id: 'close-workbench',
    label: copy.closeWorkbench,
    enabled: true
  });

  return items;
}

/**
 * Executes a selected workbench tab context menu action cleanly against the drawer handlers.
 */
export function executeWorkbenchTabContextAction(
  actionId: string | null | undefined,
  target: WorkbenchTabMenuTarget,
  handlers: WorkbenchTabContextActionHandlers
): boolean {
  switch (actionId as WorkbenchTabContextActionId) {
    case 'new-terminal':
      if (!target.disabled) {
        handlers.onNewTerminalTab();
        return true;
      }
      return false;
    case 'new-browser':
      handlers.onNewBrowserTab();
      return true;
    case 'refresh':
      if (target.kind === 'diff' && !target.disabled) {
        handlers.onRefreshDiff();
        return true;
      }
      if (target.kind === 'files' && !target.disabled) {
        handlers.onRefreshFiles(target.tab);
        return true;
      }
      if (target.kind === 'browser' && target.tab) {
        handlers.onRefreshBrowser(target.tab);
        return true;
      }
      return false;
    case 'close-tab':
      if (target.tab) {
        handlers.onCloseTabInstance(target.tab);
        return true;
      }
      return false;
    case 'close-other-tabs':
      if (target.tab) {
        handlers.onCloseOtherTabInstances(target.tab);
        return true;
      }
      return false;
    case 'close-workbench':
      handlers.onCloseWorkbench();
      return true;
    default:
      return false;
  }
}
