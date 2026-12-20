import { ownRecordGet } from './helpers/preferences-storage';
import type { RightPanelTabId, WorkbenchPaneTab, WorkbenchPaneTabKind } from './demo-data';

export const RIGHT_PANEL_DEFAULT_WIDTH = 520;
export const RIGHT_PANEL_MIN_WIDTH = 360;
export const RIGHT_PANEL_MAX_WIDTH = 860;

export const PROJECT_ONLY_RIGHT_PANEL_TABS: ReadonlySet<RightPanelTabId> = new Set<RightPanelTabId>([
  'diff',
  'files',
  'terminal'
]);

export const PROJECT_ONLY_WORKBENCH_TAB_KINDS: ReadonlySet<WorkbenchPaneTabKind> =
  new Set<WorkbenchPaneTabKind>(['diff', 'files', 'terminal']);

export const SINGLETON_WORKBENCH_TAB_KINDS: ReadonlySet<WorkbenchPaneTabKind> =
  new Set<WorkbenchPaneTabKind>(['diff', 'subchat', 'swarm', 'inspector', 'new-tab']);

export function clampRightPanelWidth(raw: number): number {
  if (!Number.isFinite(raw)) {
    return RIGHT_PANEL_DEFAULT_WIDTH;
  }
  return Math.min(RIGHT_PANEL_MAX_WIDTH, Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(raw)));
}

export function legacyRightPanelTabToPaneKind(tab: RightPanelTabId): WorkbenchPaneTabKind {
  switch (tab) {
    case 'diff':
      return 'diff';
    case 'files':
      return 'files';
    case 'terminal':
      return 'terminal';
    case 'side-chat':
      return 'subchat';
    case 'preview':
      return 'browser';
    case 'artifact':
      return 'artifact';
    case 'inspector':
      return 'inspector';
    case 'swarm':
      return 'swarm';
  }
}

export function paneKindToLegacyRightPanelTab(
  kind: WorkbenchPaneTabKind,
  fallback: RightPanelTabId = 'files'
): RightPanelTabId {
  switch (kind) {
    case 'diff':
      return 'diff';
    case 'files':
      return 'files';
    case 'terminal':
      return 'terminal';
    case 'subchat':
      return 'side-chat';
    case 'browser':
      return 'preview';
    case 'artifact':
      return 'artifact';
    case 'inspector':
      return 'inspector';
    case 'swarm':
      return 'swarm';
    case 'new-tab':
      return fallback;
  }
}

export function deriveWorkbenchTabTitle(
  spec: { kind: WorkbenchPaneTabKind; title?: string; filePath?: string; url?: string },
  preferChinese: boolean
): string {
  const explicit = spec.title?.trim();
  if (explicit) {
    return explicit;
  }
  if (spec.kind === 'files' && spec.filePath?.trim()) {
    const cleanPath = spec.filePath.trim().replace(/[\\/]+$/, '');
    const parts = cleanPath.split(/[\\/]+/).filter(Boolean);
    const base = parts[parts.length - 1];
    if (base) {
      return base;
    }
  }
  if (spec.kind === 'browser' && spec.url?.trim()) {
    try {
      const parsed = new URL(spec.url.trim());
      if (parsed.host) {
        return parsed.host;
      }
    } catch {
      // Fall through to localized default.
    }
  }
  if (preferChinese) {
    switch (spec.kind) {
      case 'new-tab':
        return '新标签页';
      case 'files':
        return '文件';
      case 'terminal':
        return '终端';
      case 'diff':
        return '变更';
      case 'browser':
        return '页面';
      case 'artifact':
        return '画布预览';
      case 'subchat':
        return '子对话';
      case 'swarm':
        return '蜂群';
      case 'inspector':
        return '运行详情';
    }
  }
  switch (spec.kind) {
    case 'new-tab':
      return 'New Tab';
    case 'files':
      return 'Files';
    case 'terminal':
      return 'Terminal';
    case 'diff':
      return 'Changes';
    case 'browser':
      return 'Browser';
    case 'artifact':
      return 'Artifact';
    case 'subchat':
      return 'Sub-Chat';
    case 'swarm':
      return 'Swarm';
    case 'inspector':
      return 'Run Details';
  }
}

export function isRightPanelTabAllowedForStandalone(
  tab: RightPanelTabId,
  agentId: string,
  previewUrlByAgent: Readonly<Record<string, string>>
): boolean {
  if (PROJECT_ONLY_RIGHT_PANEL_TABS.has(tab)) {
    return false;
  }
  if (tab === 'preview') {
    return Boolean(ownRecordGet(previewUrlByAgent, agentId)?.trim());
  }
  return true;
}

export interface AgentNativeResources {
  browserTabIds: string[];
  ptySessionIds: string[];
}

/**
 * Collects all native Chromium `WebContentsView` tab IDs and interactive PTY session IDs
 * owned by one or more agents so deleting an agent or project cleanly destroys every
 * background renderer/shell process with zero leaks (`ARCH-02`).
 */
export function collectAgentNativeResources(
  workbenchTabsByAgent: Readonly<Record<string, readonly WorkbenchPaneTab[]>>,
  agentIds: Iterable<string>
): AgentNativeResources {
  const browserTabIdSet = new Set<string>();
  const ptySessionIdSet = new Set<string>();

  for (const agentId of agentIds) {
    const tabs = ownRecordGet(workbenchTabsByAgent, agentId);
    if (!tabs || tabs.length === 0) {
      continue;
    }
    for (const tab of tabs) {
      if (tab.kind === 'browser') {
        const cleanId = tab.id.trim();
        if (cleanId) {
          browserTabIdSet.add(cleanId);
        }
      } else if (tab.kind === 'terminal') {
        const cleanPty = (tab.ptySessionId ?? tab.id).trim();
        if (cleanPty) {
          ptySessionIdSet.add(cleanPty);
        }
      }
    }
  }

  return {
    browserTabIds: Array.from(browserTabIdSet),
    ptySessionIds: Array.from(ptySessionIdSet)
  };
}
