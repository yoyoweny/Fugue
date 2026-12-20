import { generateClientId } from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import {
  deriveWorkbenchTabTitle,
  paneKindToLegacyRightPanelTab,
  PROJECT_ONLY_WORKBENCH_TAB_KINDS,
  SINGLETON_WORKBENCH_TAB_KINDS
} from '../workbench-tabs-state';
import type {
  OpenWorkbenchTabSpec,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';
import { toggleInspector as toggleInspectorPanel } from './workbench-panels-ops';

export {
  openArtifactPreview,
  openRightPanel,
  setPreviewUrl,
  setRightPanelWidth,
  toggleRightPanelTab
} from './workbench-panels-ops';

function triggerLazyLoadForTabKind(
  ctx: WorkbenchStoreContext,
  agentId: string,
  kind: WorkbenchPaneTabKind
): void {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent) {
    return;
  }
  const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
  if (!isStandalone) {
    if (kind === 'diff') {
      void ctx.refreshWorkspaceDiff(agentId);
    } else if (kind === 'files' && !ownRecordGet(state.workspaceTreeByAgent, agentId)) {
      void ctx.loadWorkspaceTree(agentId);
    }
  }
  if (kind === 'swarm' && state.connectionMode === 'live' && ctx.getClient()) {
    void ctx.refreshSwarmSession(agentId).catch(() => undefined);
  }
}

export function openWorkbenchTab(
  ctx: WorkbenchStoreContext,
  agentId: string,
  spec: OpenWorkbenchTabSpec
): WorkbenchPaneTab {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  const isStandalone = agent?.projectId === GENERAL_PROJECT_ID;
  const requestedKind: WorkbenchPaneTabKind =
    isStandalone && PROJECT_ONLY_WORKBENCH_TAB_KINDS.has(spec.kind) ? 'new-tab' : spec.kind;
  const cleanFilePath = spec.filePath?.trim() || undefined;
  const cleanUrl = spec.url?.trim() || undefined;
  const preferZh = ctx.preferChineseLocale();

  const existingTabs = ownRecordGet(state.workbenchTabsByAgent, agentId) ?? [];
  let matchedTab: WorkbenchPaneTab | undefined;

  if (spec.id) {
    matchedTab = existingTabs.find((t) => t.id === spec.id);
  } else if (SINGLETON_WORKBENCH_TAB_KINDS.has(requestedKind) && spec.reuseSingleton !== false) {
    matchedTab = existingTabs.find((t) => t.kind === requestedKind);
  } else if (requestedKind === 'files') {
    if (cleanFilePath) {
      matchedTab = existingTabs.find((t) => t.kind === 'files' && t.filePath === cleanFilePath);
    } else if (spec.reuseSingleton === true) {
      matchedTab = existingTabs.find((t) => t.kind === 'files');
    }
  } else if (requestedKind === 'browser') {
    if (cleanUrl && spec.reuseSingleton !== false) {
      matchedTab = existingTabs.find((t) => t.kind === 'browser' && t.url === cleanUrl);
    }
    if (!matchedTab && spec.reuseSingleton === true) {
      matchedTab = existingTabs.find((t) => t.kind === 'browser');
    }
  } else if (requestedKind === 'terminal' && spec.reuseSingleton === true) {
    matchedTab = existingTabs.find((t) => t.kind === 'terminal');
  }

  let targetTab: WorkbenchPaneTab;
  if (matchedTab) {
    const updatedTitle =
      spec.title?.trim() ||
      (cleanUrl && cleanUrl !== matchedTab.url
        ? deriveWorkbenchTabTitle({ kind: requestedKind, url: cleanUrl }, preferZh)
        : cleanFilePath && cleanFilePath !== matchedTab.filePath
          ? deriveWorkbenchTabTitle({ kind: requestedKind, filePath: cleanFilePath }, preferZh)
          : matchedTab.title);
    targetTab = {
      ...matchedTab,
      title: updatedTitle,
      ...(cleanFilePath !== undefined ? { filePath: cleanFilePath } : {}),
      ...(spec.scrollLine !== undefined ? { scrollLine: spec.scrollLine } : {}),
      ...(cleanUrl !== undefined ? { url: cleanUrl } : {}),
      ...(spec.artifactLang !== undefined ? { artifactLang: spec.artifactLang } : {}),
      ...(spec.artifactCode !== undefined ? { artifactCode: spec.artifactCode } : {})
    };
  } else {
    const tabId = spec.id?.trim() || generateClientId(`tab-${requestedKind}`);
    targetTab = {
      id: tabId,
      kind: requestedKind,
      title: deriveWorkbenchTabTitle(
        { kind: requestedKind, title: spec.title, filePath: cleanFilePath, url: cleanUrl },
        preferZh
      ),
      ...(cleanFilePath !== undefined ? { filePath: cleanFilePath } : {}),
      ...(spec.scrollLine !== undefined ? { scrollLine: spec.scrollLine } : {}),
      ...(cleanUrl !== undefined ? { url: cleanUrl } : {}),
      ...(spec.artifactLang !== undefined ? { artifactLang: spec.artifactLang } : {}),
      ...(spec.artifactCode !== undefined ? { artifactCode: spec.artifactCode } : {}),
      ...(requestedKind === 'terminal'
        ? { ptySessionId: spec.ptySessionId?.trim() || tabId }
        : {}),
      createdAt: Date.now()
    };
  }

  ctx.setState((prev) => {
    const prevTabs = ownRecordGet(prev.workbenchTabsByAgent, agentId) ?? [];
    const nextTabs = matchedTab
      ? prevTabs.map((t) => (t.id === targetTab.id ? targetTab : t))
      : [...prevTabs, targetTab];

    const isActiveAgent = prev.activeAgentId === agentId && prev.newChatDraft === null;
    return {
      ...prev,
      workbenchTabsByAgent: withOwnRecordValue(prev.workbenchTabsByAgent, agentId, nextTabs),
      activeWorkbenchTabIdByAgent: withOwnRecordValue(prev.activeWorkbenchTabIdByAgent, agentId, targetTab.id),
      ...(cleanUrl && requestedKind === 'browser'
        ? { previewUrlByAgent: withOwnRecordValue(prev.previewUrlByAgent, agentId, cleanUrl) }
        : {}),
      ...(isActiveAgent
        ? {
            inspectorOpen: true,
            rightPanelTab: paneKindToLegacyRightPanelTab(targetTab.kind, prev.rightPanelTab)
          }
        : {})
    };
  });

  triggerLazyLoadForTabKind(ctx, agentId, targetTab.kind);
  return targetTab;
}

export function selectWorkbenchTab(
  ctx: WorkbenchStoreContext,
  agentId: string,
  tabId: string
): void {
  const existingTabs = ownRecordGet(ctx.getState().workbenchTabsByAgent, agentId) ?? [];
  const target = existingTabs.find((t) => t.id === tabId);
  if (!target) {
    return;
  }

  ctx.setState((prev) => {
    const isActiveAgent = prev.activeAgentId === agentId && prev.newChatDraft === null;
    return {
      ...prev,
      activeWorkbenchTabIdByAgent: withOwnRecordValue(prev.activeWorkbenchTabIdByAgent, agentId, target.id),
      ...(isActiveAgent
        ? {
            inspectorOpen: true,
            rightPanelTab: paneKindToLegacyRightPanelTab(target.kind, prev.rightPanelTab)
          }
        : {})
    };
  });

  triggerLazyLoadForTabKind(ctx, agentId, target.kind);
}

export function closeWorkbenchTab(
  ctx: WorkbenchStoreContext,
  agentId: string,
  tabId: string
): void {
  const existingTabs = ownRecordGet(ctx.getState().workbenchTabsByAgent, agentId) ?? [];
  const closedIdx = existingTabs.findIndex((t) => t.id === tabId);
  if (closedIdx === -1) {
    return;
  }

  let nextActiveKind: WorkbenchPaneTabKind | undefined;
  ctx.setState((prev) => {
    const currentTabs = ownRecordGet(prev.workbenchTabsByAgent, agentId) ?? [];
    const idx = currentTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) {
      return prev;
    }
    const remaining = currentTabs.filter((t) => t.id !== tabId);
    const isActiveAgent = prev.activeAgentId === agentId;

    if (remaining.length === 0) {
      return {
        ...prev,
        workbenchTabsByAgent: omitRecordKey(prev.workbenchTabsByAgent, agentId),
        activeWorkbenchTabIdByAgent: omitRecordKey(prev.activeWorkbenchTabIdByAgent, agentId),
        ...(isActiveAgent ? { inspectorOpen: false } : {})
      };
    }

    const prevActiveId = ownRecordGet(prev.activeWorkbenchTabIdByAgent, agentId);
    const nextActiveTab =
      prevActiveId === tabId
        ? remaining[Math.min(idx, remaining.length - 1)]!
        : (remaining.find((t) => t.id === prevActiveId) ?? remaining[remaining.length - 1]!);
    nextActiveKind = nextActiveTab.kind;

    return {
      ...prev,
      workbenchTabsByAgent: withOwnRecordValue(prev.workbenchTabsByAgent, agentId, remaining),
      activeWorkbenchTabIdByAgent: withOwnRecordValue(prev.activeWorkbenchTabIdByAgent, agentId, nextActiveTab.id),
      ...(isActiveAgent
        ? {
            rightPanelTab: paneKindToLegacyRightPanelTab(nextActiveTab.kind, prev.rightPanelTab)
          }
        : {})
    };
  });

  if (nextActiveKind) {
    triggerLazyLoadForTabKind(ctx, agentId, nextActiveKind);
  }
}

export function updateWorkbenchTab(
  ctx: WorkbenchStoreContext,
  agentId: string,
  tabId: string,
  patch: Partial<
    Pick<
      WorkbenchPaneTab,
      'kind' | 'title' | 'filePath' | 'scrollLine' | 'url' | 'ptySessionId' | 'artifactLang' | 'artifactCode'
    >
  >
): void {
  const state = ctx.getState();
  const existingTabs = ownRecordGet(state.workbenchTabsByAgent, agentId) ?? [];
  const current = existingTabs.find((t) => t.id === tabId);
  if (!current) {
    return;
  }

  const agent = state.agents.find((a) => a.agentId === agentId);
  const isStandalone = agent?.projectId === GENERAL_PROJECT_ID;
  const nextKind: WorkbenchPaneTabKind =
    patch.kind !== undefined
      ? isStandalone && PROJECT_ONLY_WORKBENCH_TAB_KINDS.has(patch.kind)
        ? 'new-tab'
        : patch.kind
      : current.kind;
  const nextFilePath =
    patch.filePath !== undefined ? patch.filePath.trim() || undefined : current.filePath;
  const nextScrollLine =
    patch.scrollLine !== undefined
      ? Number.isFinite(patch.scrollLine) && patch.scrollLine >= 1
        ? Math.trunc(patch.scrollLine)
        : undefined
      : current.scrollLine;
  const nextUrl = patch.url !== undefined ? patch.url.trim() || undefined : current.url;
  const nextArtifactLang =
    patch.artifactLang !== undefined ? patch.artifactLang : current.artifactLang;
  const nextArtifactCode =
    patch.artifactCode !== undefined ? patch.artifactCode : current.artifactCode;
  const preferZh = ctx.preferChineseLocale();

  const kindOrTargetChanged =
    patch.kind !== undefined || patch.filePath !== undefined || patch.url !== undefined;
  const nextTitle =
    patch.title?.trim() ||
    (kindOrTargetChanged
      ? deriveWorkbenchTabTitle({ kind: nextKind, filePath: nextFilePath, url: nextUrl }, preferZh)
      : current.title);

  const nextPtySessionId =
    nextKind === 'terminal'
      ? (patch.ptySessionId?.trim() || current.ptySessionId || current.id)
      : patch.ptySessionId !== undefined
        ? patch.ptySessionId.trim() || undefined
        : current.ptySessionId;

  const updated: WorkbenchPaneTab = {
    ...current,
    kind: nextKind,
    title: nextTitle,
    ...(nextFilePath !== undefined ? { filePath: nextFilePath } : { filePath: undefined }),
    ...(nextScrollLine !== undefined ? { scrollLine: nextScrollLine } : { scrollLine: undefined }),
    ...(nextUrl !== undefined ? { url: nextUrl } : { url: undefined }),
    ...(nextArtifactLang !== undefined ? { artifactLang: nextArtifactLang } : {}),
    ...(nextArtifactCode !== undefined ? { artifactCode: nextArtifactCode } : {}),
    ...(nextPtySessionId !== undefined
      ? { ptySessionId: nextPtySessionId }
      : { ptySessionId: undefined })
  };

  ctx.setState((prev) => {
    const prevTabs = ownRecordGet(prev.workbenchTabsByAgent, agentId) ?? [];
    const nextTabs = prevTabs.map((t) => (t.id === tabId ? updated : t));
    const isActiveTab =
      prev.activeAgentId === agentId && ownRecordGet(prev.activeWorkbenchTabIdByAgent, agentId) === tabId;

    return {
      ...prev,
      workbenchTabsByAgent: withOwnRecordValue(prev.workbenchTabsByAgent, agentId, nextTabs),
      ...(nextKind === 'browser' && nextUrl
        ? { previewUrlByAgent: withOwnRecordValue(prev.previewUrlByAgent, agentId, nextUrl) }
        : {}),
      ...(isActiveTab
        ? {
            rightPanelTab: paneKindToLegacyRightPanelTab(updated.kind, prev.rightPanelTab)
          }
        : {})
    };
  });

  if (patch.kind !== undefined && patch.kind !== current.kind) {
    triggerLazyLoadForTabKind(ctx, agentId, nextKind);
  }
}

export function toggleInspector(ctx: WorkbenchStoreContext, open?: boolean): void {
  toggleInspectorPanel(ctx, selectWorkbenchTab, open);
}
