import { trackWorkbenchTabOpened } from '../../services/desktop-diagnostics';
import { STORAGE_KEYS, omitRecordKey, ownRecordGet, withOwnRecordValue, writeStoredValue } from '../helpers/preferences-storage';
import {
  clampRightPanelWidth,
  isRightPanelTabAllowedForStandalone,
  legacyRightPanelTabToPaneKind
} from '../workbench-tabs-state';
import type {
  ArtifactPreviewLanguage,
  RightPanelTabId,
  WorkbenchPaneTab
} from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export function setPreviewUrl(
  ctx: WorkbenchStoreContext,
  agentId: string,
  url: string | null
): void {
  const cleanAgentId = agentId.trim();
  if (!cleanAgentId) {
    return;
  }
  const cleanUrl = url?.trim() ?? '';
  ctx.setState((prev) => ({
    ...prev,
    previewUrlByAgent: cleanUrl
      ? withOwnRecordValue(prev.previewUrlByAgent, cleanAgentId, cleanUrl)
      : omitRecordKey(prev.previewUrlByAgent, cleanAgentId)
  }));
}

export function openArtifactPreview(
  ctx: WorkbenchStoreContext,
  agentId: string,
  spec: { lang: ArtifactPreviewLanguage; code: string; title?: string }
): WorkbenchPaneTab {
  const fallbackTitle =
    spec.title?.trim() ||
    (spec.lang === 'svg'
      ? 'SVG Preview'
      : spec.lang === 'mermaid'
        ? 'Mermaid Diagram'
        : 'HTML Preview');
  return ctx.openWorkbenchTab(agentId, {
    kind: 'artifact',
    title: fallbackTitle,
    artifactLang: spec.lang,
    artifactCode: spec.code,
    reuseSingleton: false
  });
}

export function openRightPanel(ctx: WorkbenchStoreContext, tab: RightPanelTabId): void {
  const state = ctx.getState();
  const activeAgentId = state.activeAgentId;
  if (!activeAgentId || state.newChatDraft !== null) {
    return;
  }
  const agent = state.agents.find((a) => a.agentId === activeAgentId);
  if (!agent) {
    return;
  }
  const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
  const resolvedTab: RightPanelTabId =
    isStandalone &&
    !isRightPanelTabAllowedForStandalone(tab, activeAgentId, state.previewUrlByAgent)
      ? 'side-chat'
      : tab;

  const mappedKind = legacyRightPanelTabToPaneKind(resolvedTab);
  const previewUrl = ownRecordGet(state.previewUrlByAgent, activeAgentId);
  ctx.openWorkbenchTab(activeAgentId, {
    kind: mappedKind,
    ...(mappedKind === 'browser' && previewUrl ? { url: previewUrl } : {}),
    reuseSingleton: true
  });

  ctx.setState((prev) => ({
    ...prev,
    inspectorOpen: true,
    rightPanelTab: resolvedTab
  }));
  trackWorkbenchTabOpened(resolvedTab);
}

export function toggleRightPanelTab(ctx: WorkbenchStoreContext, tab: RightPanelTabId): void {
  const state = ctx.getState();
  const activeAgentId = state.activeAgentId;
  if (!activeAgentId || state.newChatDraft !== null) {
    return;
  }
  const agent = state.agents.find((a) => a.agentId === activeAgentId);
  if (!agent) {
    return;
  }
  const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
  const resolvedTab: RightPanelTabId =
    isStandalone &&
    !isRightPanelTabAllowedForStandalone(tab, activeAgentId, state.previewUrlByAgent)
      ? 'side-chat'
      : tab;

  if (state.inspectorOpen && state.rightPanelTab === resolvedTab) {
    ctx.setState((prev) => ({ ...prev, inspectorOpen: false }));
    return;
  }
  openRightPanel(ctx, resolvedTab);
}

export function setRightPanelWidth(ctx: WorkbenchStoreContext, width: number): void {
  const clamped = clampRightPanelWidth(width);
  writeStoredValue(STORAGE_KEYS.rightPanelWidth, String(clamped));
  ctx.setState((prev) => ({ ...prev, rightPanelWidth: clamped }));
}

export function toggleInspector(
  ctx: WorkbenchStoreContext,
  selectTabFn: (ctx: WorkbenchStoreContext, agentId: string, tabId: string) => void,
  open?: boolean
): void {
  const state = ctx.getState();
  const nextOpen = open !== undefined ? open : !state.inspectorOpen;
  if (!nextOpen) {
    ctx.setState((prev) => ({ ...prev, inspectorOpen: false }));
    return;
  }

  const activeAgentId = state.activeAgentId;
  if (!activeAgentId || state.newChatDraft !== null) {
    ctx.setState((prev) => ({ ...prev, inspectorOpen: false }));
    return;
  }
  const agent = state.agents.find((a) => a.agentId === activeAgentId);
  if (!agent) {
    ctx.setState((prev) => ({ ...prev, inspectorOpen: false }));
    return;
  }

  const existingTabs = ownRecordGet(state.workbenchTabsByAgent, activeAgentId) ?? [];
  if (existingTabs.length > 0) {
    const activeId = ownRecordGet(state.activeWorkbenchTabIdByAgent, activeAgentId) ?? existingTabs[0]!.id;
    selectTabFn(ctx, activeAgentId, activeId);
    return;
  }

  const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
  const defaultTab: RightPanelTabId = isStandalone
    ? 'inspector'
    : (ownRecordGet(state.workspaceGitDiffByAgent, activeAgentId)?.files.length ?? 0) > 0
      ? 'diff'
      : 'files';

  openRightPanel(ctx, defaultTab);
}
