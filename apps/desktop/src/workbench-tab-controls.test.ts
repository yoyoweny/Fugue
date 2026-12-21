import {
  createElement,
  isValidElement,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: () => {
      throw new Error('Production Electron Menu must not be called in unit tests without stub');
    }
  }
}));

import {
  MAX_CONTEXT_MENU_ITEMS,
  popupNativeContextMenu as popupElectronNativeContextMenu,
  sanitizeContextMenuItems,
  type NativeMenuFactoryLike
} from '../electron/context-menu';
import { WorkbenchHeaderBar } from './components/workbench/WorkbenchHeaderBar';
import { WorkbenchSubTabStrip } from './components/workbench/WorkbenchSubTabStrip';
import {
  WorkbenchTabContextMenu,
  WorkbenchTabContextMenuSurface
} from './components/workbench/WorkbenchTabContextMenu';
import {
  disposeWorkbenchTabNativeResource,
  resolveTerminalPtySessionId
} from './components/workbench/useWorkbenchDrawerController';
import {
  buildWorkbenchTabContextMenuItems,
  executeWorkbenchTabContextAction,
  resolveTargetTabForKind,
  type WorkbenchTabContextActionHandlers,
  type WorkbenchTabMenuTarget
} from './components/workbench/workbench-tab-menu';
import {
  isNativeContextMenuSupported,
  popupNativeContextMenu,
  type FugueDesktopApi
} from './services/desktop-bridge';
import type { WorkbenchPaneTab } from './state/demo-data';
import { createDemoWorkbenchSnapshot } from './state/demo-fixtures';
import { WorkbenchStore } from './state/workbench-store';

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>>[] {
  const results: ReactElement<Record<string, unknown>>[] = [];
  const visit = (current: ReactNode): void => {
    if (Array.isArray(current)) {
      for (const child of current) {
        visit(child);
      }
      return;
    }
    if (!isValidElement(current)) {
      return;
    }
    const el = current as ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      results.push(el);
    }
    if ('children' in el.props) {
      visit(el.props.children as ReactNode);
    }
  };
  visit(node);
  return results;
}

function makeFakeMouseEvent(overrides: Partial<ReactMouseEvent<HTMLElement>> = {}) {
  return {
    button: 0,
    clientX: 320,
    clientY: 64,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides
  } as unknown as ReactMouseEvent<HTMLElement>;
}

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    globalThis.window = originalWindow;
  }
});

describe('Workbench Tab Hover Close, Middle-Click Close & Native Resource Cleanup', () => {
  it('shows hover close buttons ONLY on primary tabs with open instances and cleans up browser/PTY on click or middle-click', () => {
    const browserTabClose = vi.fn().mockResolvedValue(undefined);
    const ptyKill = vi.fn().mockResolvedValue(undefined);
    (globalThis as Record<string, unknown>).window = {
      fugueDesktop: {
        runtime: 'electron',
        platform: 'darwin',
        browserTabClose,
        ptyKill
      } satisfies Partial<FugueDesktopApi>
    };

    const browserTab: WorkbenchPaneTab = {
      id: 'tab-browser-1',
      kind: 'browser',
      title: 'localhost:5173',
      url: 'http://localhost:5173',
      createdAt: 100
    };
    const termTab: WorkbenchPaneTab = {
      id: 'tab-term-1',
      kind: 'terminal',
      title: 'Fugue',
      ptySessionId: 'pty-session-alpha',
      createdAt: 101
    };
    const artifactTab: WorkbenchPaneTab = {
      id: 'tab-art-1',
      kind: 'artifact',
      title: 'Architecture',
      artifactLang: 'mermaid',
      artifactCode: 'graph TD; A-->B;',
      createdAt: 102
    };

    const closedTabs: WorkbenchPaneTab[] = [];
    const contextCalls: WorkbenchTabMenuTarget[] = [];

    const props = {
      locale: 'zh-CN' as const,
      isProjectAgent: true,
      projectName: 'Fugue',
      tabs: [browserTab, termTab, artifactTab],
      activeTab: browserTab,
      activeKind: 'browser' as const,
      diffTotals: { additions: 0, deletions: 0 },
      sideChatMessageCount: 0,
      onSelectPrimaryKind: vi.fn(),
      onSelectDynamicKind: vi.fn(),
      onSelectTabId: vi.fn(),
      onCloseTabInstance: (tab: WorkbenchPaneTab) => {
        disposeWorkbenchTabNativeResource(tab);
        closedTabs.push(tab);
      },
      onTabContextMenu: (_e: ReactMouseEvent<HTMLElement>, target: WorkbenchTabMenuTarget) => {
        contextCalls.push(target);
      },
      onCreateNewTabForContext: vi.fn(),
      onClearSideChat: vi.fn(),
      onCloseDrawer: vi.fn()
    };

    const html = renderToStaticMarkup(createElement(WorkbenchHeaderBar, props));

    // Strictly 4 primary tabs with stable testid + role="tab"
    expect(html).toContain('data-testid="workbench-primary-tabs"');
    const primaryMatches = html.match(/data-tab-kind="(diff|files|terminal|browser)"/g) ?? [];
    expect(primaryMatches).toHaveLength(4);

    // Opened primary tabs render hover close buttons; unopened ones do NOT
    expect(html).toContain('data-testid="workbench-primary-close-browser"');
    expect(html).toContain('data-testid="workbench-primary-close-terminal"');
    expect(html).not.toContain('data-testid="workbench-primary-close-diff"');
    expect(html).not.toContain('data-testid="workbench-primary-close-files"');

    // Inspect React tree to fire click, middle-click (auxclick button === 1), and contextmenu
    const tree = WorkbenchHeaderBar(props);
    const browserCloseBtn = findElements(
      tree,
      (el) => el.props['data-testid'] === 'workbench-primary-close-browser'
    )[0];
    expect(browserCloseBtn).toBeDefined();

    const clickEvt = makeFakeMouseEvent();
    (browserCloseBtn!.props.onClick as (e: ReactMouseEvent<HTMLElement>) => void)(clickEvt);
    expect(clickEvt.stopPropagation).toHaveBeenCalledTimes(1);
    expect(closedTabs).toEqual([browserTab]);
    expect(browserTabClose).toHaveBeenCalledWith('tab-browser-1');

    // Find primary tab wrappers (role="presentation") inside workbench-primary-tabs
    const primaryList = findElements(
      tree,
      (el) => el.props['data-testid'] === 'workbench-primary-tabs'
    )[0]!;
    const primaryWrappers = findElements(
      primaryList,
      (el) => el.type === 'div' && el.props.role === 'presentation'
    );
    expect(primaryWrappers).toHaveLength(4);
    const diffWrapper = primaryWrappers[0]!;
    const termWrapper = primaryWrappers[2]!;
    const browserWrapper = primaryWrappers[3]!;

    // Left auxclick (button 0) must NOT close
    (termWrapper.props.onAuxClick as (e: ReactMouseEvent<HTMLElement>) => void)(
      makeFakeMouseEvent({ button: 0 })
    );
    expect(ptyKill).not.toHaveBeenCalled();

    // Middle-click (button 1) closes terminal instance & kills its PTY
    const midClickEvt = makeFakeMouseEvent({ button: 1 });
    (termWrapper.props.onAuxClick as (e: ReactMouseEvent<HTMLElement>) => void)(midClickEvt);
    expect(midClickEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(midClickEvt.stopPropagation).toHaveBeenCalledTimes(1);
    expect(closedTabs).toEqual([browserTab, termTab]);
    expect(ptyKill).toHaveBeenCalledWith('pty-session-alpha');

    // Fallback sessionId when ptySessionId is absent
    expect(
      resolveTerminalPtySessionId({ id: 'tab-term-fallback', kind: 'terminal', title: 'T', createdAt: 1 })
    ).toBe('pty-tab-term-fallback');

    // Context menu on unopened primary tab (diff) passes tab=undefined, while browser passes browserTab
    const diffCtxEvt = makeFakeMouseEvent();
    (diffWrapper.props.onContextMenu as (e: ReactMouseEvent<HTMLElement>) => void)(diffCtxEvt);
    const browserCtxEvt = makeFakeMouseEvent();
    (browserWrapper.props.onContextMenu as (e: ReactMouseEvent<HTMLElement>) => void)(browserCtxEvt);
    expect(diffCtxEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(contextCalls).toEqual([
      { kind: 'diff', tab: undefined, disabled: false },
      { kind: 'browser', tab: browserTab, disabled: false }
    ]);
  });

  it('supports hover close, middle-click close, and right-click menu on WorkbenchSubTabStrip instances', () => {
    const b1: WorkbenchPaneTab = {
      id: 'tab-b1',
      kind: 'browser',
      title: 'Docs',
      url: 'https://example.com/docs',
      createdAt: 1
    };
    const b2: WorkbenchPaneTab = {
      id: 'tab-b2',
      kind: 'browser',
      title: 'Preview',
      url: 'http://localhost:3000',
      createdAt: 2
    };
    const onClose = vi.fn();
    const onCtx = vi.fn();

    const tree = WorkbenchSubTabStrip({
      locale: 'zh-CN',
      activeKind: 'browser',
      activeTabId: 'tab-b1',
      instances: [b1, b2],
      onSelectTabId: vi.fn(),
      onCloseTabInstance: onClose,
      onTabContextMenu: onCtx,
      onCreateNewTabForContext: vi.fn()
    });
    expect(tree).not.toBeNull();

    const subTab2 = findElements(tree, (el) => el.props['data-testid'] === 'workbench-subtab-tab-b2')[0]!;
    const midEvt = makeFakeMouseEvent({ button: 1 });
    (subTab2.props.onAuxClick as (e: ReactMouseEvent<HTMLElement>) => void)(midEvt);
    expect(onClose).toHaveBeenCalledWith(b2);

    const ctxEvt = makeFakeMouseEvent();
    (subTab2.props.onContextMenu as (e: ReactMouseEvent<HTMLElement>) => void)(ctxEvt);
    expect(ctxEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(onCtx).toHaveBeenCalledWith(ctxEvt, { kind: 'browser', tab: b2 });

    const closeBtn1 = findElements(
      tree,
      (el) => el.props['data-testid'] === 'workbench-subtab-close-tab-b1'
    )[0]!;
    (closeBtn1.props.onClick as (e: ReactMouseEvent<HTMLElement>) => void)(makeFakeMouseEvent());
    expect(onClose).toHaveBeenLastCalledWith(b1);
  });
});

describe('Workbench Tab Context Menu Template, Actions, Fallback Popover & Close-Others Cleanup', () => {
  it('builds accurate bilingual menus and dispatches all tab context actions', () => {
    const diffTab: WorkbenchPaneTab = { id: 'tab-diff', kind: 'diff', title: '变更', createdAt: 1 };
    const filesTab: WorkbenchPaneTab = {
      id: 'tab-file',
      kind: 'files',
      title: 'App.tsx',
      filePath: 'src/App.tsx',
      createdAt: 2
    };
    const termTab: WorkbenchPaneTab = {
      id: 'tab-term',
      kind: 'terminal',
      title: '终端',
      ptySessionId: 'pty-term-9',
      createdAt: 3
    };
    const browserTab: WorkbenchPaneTab = {
      id: 'tab-web',
      kind: 'browser',
      title: 'localhost:3000',
      url: 'http://localhost:3000',
      createdAt: 4
    };
    const allTabs = [diffTab, filesTab, termTab, browserTab];

    expect(resolveTargetTabForKind(allTabs, 'browser', browserTab)).toBe(browserTab);
    expect(resolveTargetTabForKind(allTabs, 'terminal', browserTab)).toBe(termTab);

    // Chinese browser menu (opened, with other tabs)
    const zhBrowserItems = buildWorkbenchTabContextMenuItems({
      locale: 'zh-CN',
      isProjectAgent: true,
      tabs: allTabs,
      target: { kind: 'browser', tab: browserTab }
    });
    expect(zhBrowserItems).toEqual([
      { id: 'new-browser', label: '新建浏览器标签', enabled: true },
      { id: 'refresh', label: '刷新', enabled: true },
      { type: 'separator' },
      { id: 'close-tab', label: '关闭当前标签', enabled: true },
      { id: 'close-other-tabs', label: '关闭其他标签', enabled: true },
      { type: 'separator' },
      { id: 'close-workbench', label: '关闭右侧工作台', enabled: true }
    ]);

    // English terminal menu (unopened) disables close-tab & close-other-tabs
    const enTermUnopened = buildWorkbenchTabContextMenuItems({
      locale: 'en',
      isProjectAgent: true,
      tabs: [diffTab],
      target: { kind: 'terminal', tab: undefined }
    });
    expect(enTermUnopened).toEqual([
      { id: 'new-terminal', label: 'New Terminal Tab', enabled: true },
      { type: 'separator' },
      { id: 'close-tab', label: 'Close Current Tab', enabled: false },
      { id: 'close-other-tabs', label: 'Close Other Tabs', enabled: false },
      { type: 'separator' },
      { id: 'close-workbench', label: 'Close Workbench', enabled: true }
    ]);

    // Single open browser tab disables close-other-tabs while enabling close-tab & refresh
    const soloBrowserItems = buildWorkbenchTabContextMenuItems({
      locale: 'zh-CN',
      isProjectAgent: true,
      tabs: [browserTab],
      target: { kind: 'browser', tab: browserTab }
    });
    expect(soloBrowserItems.find((i) => i.type !== 'separator' && i.id === 'close-tab')).toMatchObject({
      enabled: true
    });
    expect(
      soloBrowserItems.find((i) => i.type !== 'separator' && i.id === 'close-other-tabs')
    ).toMatchObject({ enabled: false });

    // Action dispatcher covers all 6 action ids
    const handlers: WorkbenchTabContextActionHandlers = {
      onNewTerminalTab: vi.fn(),
      onNewBrowserTab: vi.fn(),
      onRefreshDiff: vi.fn(),
      onRefreshFiles: vi.fn(),
      onRefreshBrowser: vi.fn(),
      onCloseTabInstance: vi.fn(),
      onCloseOtherTabInstances: vi.fn(),
      onCloseWorkbench: vi.fn()
    };

    expect(executeWorkbenchTabContextAction('new-terminal', { kind: 'terminal' }, handlers)).toBe(true);
    expect(executeWorkbenchTabContextAction('new-browser', { kind: 'browser' }, handlers)).toBe(true);
    expect(executeWorkbenchTabContextAction('refresh', { kind: 'diff', tab: diffTab }, handlers)).toBe(true);
    expect(executeWorkbenchTabContextAction('refresh', { kind: 'files', tab: filesTab }, handlers)).toBe(true);
    expect(executeWorkbenchTabContextAction('refresh', { kind: 'browser', tab: browserTab }, handlers)).toBe(
      true
    );
    expect(executeWorkbenchTabContextAction('close-tab', { kind: 'browser', tab: browserTab }, handlers)).toBe(
      true
    );
    expect(
      executeWorkbenchTabContextAction('close-other-tabs', { kind: 'diff', tab: diffTab }, handlers)
    ).toBe(true);
    expect(executeWorkbenchTabContextAction('close-workbench', { kind: 'diff', tab: diffTab }, handlers)).toBe(
      true
    );
    expect(executeWorkbenchTabContextAction(null, { kind: 'diff', tab: diffTab }, handlers)).toBe(false);

    expect(handlers.onNewTerminalTab).toHaveBeenCalledTimes(1);
    expect(handlers.onNewBrowserTab).toHaveBeenCalledTimes(1);
    expect(handlers.onRefreshDiff).toHaveBeenCalledTimes(1);
    expect(handlers.onRefreshFiles).toHaveBeenCalledWith(filesTab);
    expect(handlers.onRefreshBrowser).toHaveBeenCalledWith(browserTab);
    expect(handlers.onCloseTabInstance).toHaveBeenCalledWith(browserTab);
    expect(handlers.onCloseOtherTabInstances).toHaveBeenCalledWith(diffTab);
    expect(handlers.onCloseWorkbench).toHaveBeenCalledTimes(1);

    // Fallback Warm Atelier React context menu renders menu items & forwards clicks
    const onSelect = vi.fn();
    const fallbackProps = {
      menu: { x: 240, y: 42, target: { kind: 'browser' as const, tab: browserTab }, items: zhBrowserItems },
      onSelect,
      onClose: vi.fn()
    };
    const menuHtml = renderToStaticMarkup(createElement(WorkbenchTabContextMenu, fallbackProps));
    expect(menuHtml).toContain('data-testid="workbench-tab-context-menu"');
    expect(menuHtml).toContain('role="menu"');
    expect(menuHtml).toContain('新建浏览器标签');
    expect(menuHtml).toContain('关闭当前标签');
    expect(menuHtml).toContain('关闭其他标签');
    expect(menuHtml).toContain('关闭右侧工作台');

    const closeOtherBtn = findElements(
      WorkbenchTabContextMenuSurface({ menu: fallbackProps.menu, onSelect }),
      (el) => el.props['data-menu-action'] === 'close-other-tabs'
    )[0]!;
    (closeOtherBtn.props.onClick as () => void)();
    expect(onSelect).toHaveBeenCalledWith('close-other-tabs');
  });

  it('close-other-tabs destroys every other browser WebContentsView and terminal PTY while keeping target tab active in store', () => {
    const browserTabClose = vi.fn().mockResolvedValue(undefined);
    const ptyKill = vi.fn().mockResolvedValue(undefined);
    (globalThis as Record<string, unknown>).window = {
      fugueDesktop: {
        runtime: 'electron',
        platform: 'darwin',
        browserTabClose,
        ptyKill
      } satisfies Partial<FugueDesktopApi>
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const agentId = store.getSnapshot().activeAgentId!;

    const diffTab = store.openWorkbenchTab(agentId, { kind: 'diff', title: '变更' });
    const webA = store.openWorkbenchTab(agentId, {
      kind: 'browser',
      title: 'App A',
      url: 'http://localhost:3000',
      reuseSingleton: false
    });
    const webB = store.openWorkbenchTab(agentId, {
      kind: 'browser',
      title: 'App B',
      url: 'http://localhost:5173',
      reuseSingleton: false
    });
    const termA = store.openWorkbenchTab(agentId, {
      kind: 'terminal',
      title: 'Shell A',
      ptySessionId: 'pty-a',
      reuseSingleton: false
    });

    // Simulate closing all tabs other than diffTab
    const tabsSnapshot = store.getSnapshot().workbenchTabsByAgent[agentId] ?? [];
    store.selectWorkbenchTab(agentId, diffTab.id);
    for (const other of tabsSnapshot.filter((t) => t.id !== diffTab.id)) {
      disposeWorkbenchTabNativeResource(other);
      store.closeWorkbenchTab(agentId, other.id);
    }

    expect(browserTabClose).toHaveBeenCalledWith(webA.id);
    expect(browserTabClose).toHaveBeenCalledWith(webB.id);
    expect(ptyKill).toHaveBeenCalledWith('pty-a');
    expect(store.getSnapshot().workbenchTabsByAgent[agentId]).toEqual([diffTab]);
    expect(store.getSnapshot().activeWorkbenchTabIdByAgent[agentId]).toBe(diffTab.id);
    expect(store.getSnapshot().inspectorOpen).toBe(true);

    // Closing the sole remaining browser/diff tab cleanly removes it without leaking
    store.closeWorkbenchTab(agentId, diffTab.id);
    expect(store.getSnapshot().workbenchTabsByAgent[agentId]).toBeUndefined();
    expect(termA.ptySessionId).toBe('pty-a');
    store.dispose();
  });
});

describe('Electron menu:popupContextMenu IPC Sanitization & Bridge Integration', () => {
  it('sanitizes untrusted renderer items, strips forbidden Electron fields, collapses separators, and enforces item cap', () => {
    const sanitized = sanitizeContextMenuItems([
      { type: 'separator' },
      {
        id: ' close-tab \n',
        label: '关闭当前标签\u0007',
        enabled: true,
        role: 'quit',
        submenu: [{ label: 'evil' }]
      },
      { type: 'separator' },
      { type: 'separator' },
      { id: '', label: 'Missing id' },
      { id: 'missing-label', label: '   ' },
      { id: 'bad-type', label: 'Bad', type: 'checkbox' },
      { id: 'close-workbench', label: '关闭右侧工作台', enabled: false },
      { type: 'separator' }
    ]);

    expect(sanitized).toEqual([
      { type: 'normal', id: 'close-tab', label: '关闭当前标签', enabled: true },
      { type: 'separator' },
      { type: 'normal', id: 'close-workbench', label: '关闭右侧工作台', enabled: false }
    ]);

    // Enforces MAX_CONTEXT_MENU_ITEMS cap
    const oversized = Array.from({ length: 50 }, (_, idx) => ({
      id: `item-${idx}`,
      label: `Item ${idx}`
    }));
    expect(sanitizeContextMenuItems(oversized)).toHaveLength(MAX_CONTEXT_MENU_ITEMS);
    expect(sanitizeContextMenuItems('not-an-array')).toEqual([]);
  });

  it('pops up native Electron Menu over WebContentsView, resolves clicked id even if callback precedes click, and resolves null on cancel', async () => {
    const fakeWin = { isDestroyed: () => false } as unknown as BrowserWindow;

    // 1. Standard click before close callback
    let capturedTemplate: MenuItemConstructorOptions[] = [];
    const clickBeforeCloseFactory: NativeMenuFactoryLike = {
      buildFromTemplate(template) {
        capturedTemplate = template;
        return {
          popup(opts) {
            expect(opts?.window).toBe(fakeWin);
            const item = template[0]!;
            item.click?.({} as never, fakeWin, {} as never);
            opts?.callback?.();
          }
        };
      }
    };
    const selected1 = await popupElectronNativeContextMenu(
      fakeWin,
      {
        items: [
          { id: 'refresh', label: '刷新' },
          { type: 'separator' },
          { id: 'close-tab', label: '关闭当前标签', enabled: false }
        ]
      },
      { menuFactory: clickBeforeCloseFactory, closeSettleDelayMs: 5 }
    );
    expect(selected1).toBe('refresh');
    expect(capturedTemplate).toHaveLength(3);
    expect(capturedTemplate[0]).toMatchObject({ label: '刷新', enabled: true });
    expect(capturedTemplate[1]).toEqual({ type: 'separator' });
    expect(capturedTemplate[2]).toMatchObject({ label: '关闭当前标签', enabled: false });

    // 2. macOS/Windows race condition: menu-will-close callback fires BEFORE item.click
    const closeBeforeClickFactory: NativeMenuFactoryLike = {
      buildFromTemplate(template) {
        return {
          popup(opts) {
            opts?.callback?.();
            setTimeout(() => {
              template[0]?.click?.({} as never, fakeWin, {} as never);
            }, 2);
          }
        };
      }
    };
    const selected2 = await popupElectronNativeContextMenu(
      fakeWin,
      { items: [{ id: 'close-tab', label: '关闭当前标签' }] },
      { menuFactory: closeBeforeClickFactory, closeSettleDelayMs: 30 }
    );
    expect(selected2).toBe('close-tab');

    // 3. Dismissed without selection -> null
    const dismissFactory: NativeMenuFactoryLike = {
      buildFromTemplate() {
        return {
          popup(opts) {
            opts?.callback?.();
          }
        };
      }
    };
    const cancelled = await popupElectronNativeContextMenu(
      fakeWin,
      { items: [{ id: 'close-tab', label: '关闭当前标签' }] },
      { menuFactory: dismissFactory, closeSettleDelayMs: 5 }
    );
    expect(cancelled).toBeNull();

    // 4. Destroyed window or empty items -> null immediately
    const destroyedWin = { isDestroyed: () => true } as unknown as BrowserWindow;
    expect(
      await popupElectronNativeContextMenu(destroyedWin, {
        items: [{ id: 'close-tab', label: 'Close' }]
      })
    ).toBeNull();
    expect(await popupElectronNativeContextMenu(fakeWin, { items: [] })).toBeNull();
  });

  it('exposes isNativeContextMenuSupported and popupNativeContextMenu safely via desktop-bridge', async () => {
    expect(isNativeContextMenuSupported({ desktopBridge: {} })).toBe(false);
    expect(
      await popupNativeContextMenu(
        { items: [{ id: 'close-tab', label: '关闭当前标签' }] },
        { desktopBridge: {} }
      )
    ).toBeNull();

    const popupSpy = vi.fn().mockResolvedValue('close-other-tabs');
    const bridge: Partial<FugueDesktopApi> = {
      runtime: 'electron',
      platform: 'darwin',
      popupContextMenu: popupSpy
    };
    expect(isNativeContextMenuSupported({ desktopBridge: bridge })).toBe(true);
    const result = await popupNativeContextMenu(
      { items: [{ id: 'close-other-tabs', label: '关闭其他标签' }], x: 120.4, y: 48.7 },
      { desktopBridge: bridge }
    );
    expect(result).toBe('close-other-tabs');
    expect(popupSpy).toHaveBeenCalledWith({
      items: [{ id: 'close-other-tabs', label: '关闭其他标签' }],
      x: 120,
      y: 49
    });
  });
});
