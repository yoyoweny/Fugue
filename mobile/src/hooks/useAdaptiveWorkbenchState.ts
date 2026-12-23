import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentPlanSnapshot,
  MobileArtifactItem,
  MobileDiffEntry,
  PersistedToolStep,
  SwarmSessionSnapshot
} from '../core';

export type WorkbenchPreference = 'auto' | 'open' | 'closed';
export type WorkbenchTabId = 'changes' | 'canvas' | 'activity';

export interface WorkbenchOpenTarget {
  tab: WorkbenchTabId;
  diffId?: string | null;
  artifactId?: string | null;
  toolCallId?: string | null;
}

export interface ResolveRightWorkbenchOpenParams {
  isSplitView: boolean;
  isWideWorkbench: boolean;
  workbenchPref: WorkbenchPreference;
  hasWorkbenchContent: boolean;
}

/**
 * Pure workbench visibility resolver:
 * - Phone (`!isSplitView`): always `false` (bottom sheets handle detail views).
 * - Tier 2 (`!isWideWorkbench`): opens ONLY on explicit user intent (`workbenchPref === 'open'`).
 * - Tier 3 (`isWideWorkbench`): respects manual `'open'` / `'closed'`, or `'auto'` iff deliverables exist.
 */
export function resolveRightWorkbenchOpen({
  isSplitView,
  isWideWorkbench,
  workbenchPref,
  hasWorkbenchContent
}: ResolveRightWorkbenchOpenParams): boolean {
  if (!isSplitView) return false;
  if (!isWideWorkbench) return workbenchPref === 'open';
  if (workbenchPref === 'open') return true;
  if (workbenchPref === 'closed') return false;
  return hasWorkbenchContent;
}

export function pickDefaultWorkbenchTab(counts: {
  diffsCount: number;
  artifactsCount: number;
  activityCount: number;
}): WorkbenchTabId {
  if (counts.diffsCount > 0) return 'changes';
  if (counts.artifactsCount > 0) return 'canvas';
  return 'activity';
}

export interface UseAdaptiveWorkbenchStateParams {
  isSplitView: boolean;
  isWideWorkbench: boolean;
  activeConversationKey: string;
  diffs: readonly MobileDiffEntry[];
  artifacts: readonly MobileArtifactItem[];
  activePlan?: AgentPlanSnapshot | null;
  activeSwarm?: SwarmSessionSnapshot | null;
  toolSteps: readonly PersistedToolStep[];
  initialLeftSidebarOpen?: boolean;
  initialWorkbenchPref?: WorkbenchPreference;
  initialTab?: WorkbenchTabId;
}

/**
 * Coordinates collapsible Left Rail & Right Workbench state across conversations and viewport tiers,
 * enforcing cold-empty auto-collapse and preserving manual user close during live updates.
 */
export function useAdaptiveWorkbenchState({
  isSplitView,
  isWideWorkbench,
  activeConversationKey,
  diffs,
  artifacts,
  activePlan,
  activeSwarm,
  toolSteps,
  initialLeftSidebarOpen = true,
  initialWorkbenchPref = 'auto',
  initialTab
}: UseAdaptiveWorkbenchStateParams) {
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(initialLeftSidebarOpen);
  const [workbenchPref, setWorkbenchPref] = useState<WorkbenchPreference>(initialWorkbenchPref);
  const [activeTab, setActiveTabState] = useState<WorkbenchTabId>(
    () =>
      initialTab ??
      pickDefaultWorkbenchTab({
        diffsCount: diffs.length,
        artifactsCount: artifacts.length,
        activityCount: toolSteps.length + (activePlan ? 1 : 0) + (activeSwarm ? 1 : 0)
      })
  );
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(diffs[0]?.id ?? null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(artifacts[0]?.id ?? null);
  const [selectedToolCallId, setSelectedToolCallId] = useState<string | null>(null);

  const prevConversationRef = useRef<string>(activeConversationKey);
  const userPickedTabInConvRef = useRef<boolean>(Boolean(initialTab));

  const activityCount = toolSteps.length + (activePlan ? 1 : 0) + (activeSwarm ? 1 : 0);
  const hasWorkbenchContent = diffs.length > 0 || artifacts.length > 0 || activityCount > 0;
  const badgeCount = diffs.length + artifacts.length + (activePlan ? 1 : 0) + (activeSwarm ? 1 : 0);

  // Reset per-conversation manual override when switching threads so empty conversations stay clean.
  useEffect(() => {
    if (prevConversationRef.current === activeConversationKey) return;
    prevConversationRef.current = activeConversationKey;
    userPickedTabInConvRef.current = false;
    setWorkbenchPref('auto');
    setSelectedToolCallId(null);
    setSelectedDiffId(diffs[0]?.id ?? null);
    setSelectedArtifactId(artifacts[0]?.id ?? null);
    setActiveTabState(
      pickDefaultWorkbenchTab({
        diffsCount: diffs.length,
        artifactsCount: artifacts.length,
        activityCount
      })
    );
  }, [activeConversationKey, activityCount, artifacts, diffs]);

  // Keep selected items synchronized with available list while respecting explicit selections.
  useEffect(() => {
    const firstDiff = diffs[0];
    if (!firstDiff) {
      if (selectedDiffId !== null) setSelectedDiffId(null);
    } else if (!selectedDiffId || !diffs.some((d) => d.id === selectedDiffId)) {
      setSelectedDiffId(firstDiff.id);
    }
  }, [diffs, selectedDiffId]);

  useEffect(() => {
    const lastArtifact = artifacts[artifacts.length - 1];
    if (!lastArtifact) {
      if (selectedArtifactId !== null) setSelectedArtifactId(null);
    } else if (!selectedArtifactId || !artifacts.some((a) => a.id === selectedArtifactId)) {
      setSelectedArtifactId(lastArtifact.id);
    }
  }, [artifacts, selectedArtifactId]);

  // If the user hasn't explicitly chosen a tab for this conversation and the current tab is empty,
  // automatically switch to the highest-priority populated tab as deliverables arrive.
  useEffect(() => {
    if (userPickedTabInConvRef.current) return;
    const currentEmpty =
      (activeTab === 'changes' && diffs.length === 0) ||
      (activeTab === 'canvas' && artifacts.length === 0) ||
      (activeTab === 'activity' && activityCount === 0);
    if (!currentEmpty) return;
    const suggested = pickDefaultWorkbenchTab({
      diffsCount: diffs.length,
      artifactsCount: artifacts.length,
      activityCount
    });
    if (suggested !== activeTab) {
      setActiveTabState(suggested);
    }
  }, [activeTab, activityCount, artifacts.length, diffs.length]);

  const rightWorkbenchOpen = useMemo(
    () =>
      resolveRightWorkbenchOpen({
        isSplitView,
        isWideWorkbench,
        workbenchPref,
        hasWorkbenchContent
      }),
    [hasWorkbenchContent, isSplitView, isWideWorkbench, workbenchPref]
  );

  const toggleLeftSidebar = useCallback(() => {
    setLeftSidebarOpen((prev) => !prev);
  }, []);

  const toggleRightWorkbench = useCallback(() => {
    setWorkbenchPref((prev) => {
      const currentlyOpen = resolveRightWorkbenchOpen({
        isSplitView,
        isWideWorkbench,
        workbenchPref: prev,
        hasWorkbenchContent
      });
      return currentlyOpen ? 'closed' : 'open';
    });
  }, [hasWorkbenchContent, isSplitView, isWideWorkbench]);

  const closeRightWorkbench = useCallback(() => {
    setWorkbenchPref('closed');
  }, []);

  const setActiveTab = useCallback((tab: WorkbenchTabId) => {
    userPickedTabInConvRef.current = true;
    setActiveTabState(tab);
  }, []);

  const openWorkbenchTarget = useCallback((target: WorkbenchOpenTarget) => {
    userPickedTabInConvRef.current = true;
    setActiveTabState(target.tab);
    if (target.diffId !== undefined) setSelectedDiffId(target.diffId);
    if (target.artifactId !== undefined) setSelectedArtifactId(target.artifactId);
    if (target.toolCallId !== undefined) setSelectedToolCallId(target.toolCallId);
    setWorkbenchPref('open');
  }, []);

  return {
    leftSidebarOpen,
    setLeftSidebarOpen,
    workbenchPref,
    setWorkbenchPref,
    rightWorkbenchOpen,
    activeTab,
    setActiveTab,
    selectedDiffId,
    setSelectedDiffId,
    selectedArtifactId,
    setSelectedArtifactId,
    selectedToolCallId,
    setSelectedToolCallId,
    hasWorkbenchContent,
    badgeCount,
    toggleLeftSidebar,
    toggleRightWorkbench,
    closeRightWorkbench,
    openWorkbenchTarget
  };
}
