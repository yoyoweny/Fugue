import { useMemo } from 'react';
import type { AgentInstanceSummary, ModelProfile, ProjectWorkspace } from '@fugue/protocol';
import { RightWorkbenchDrawer } from '../components/RightWorkbenchDrawer';
import type { EffectiveLocale } from '../i18n';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import {
  useWorkbenchSelector,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import { shallowEqualObject } from './selectors';
import { filterVisibleWorkbenchTabs } from './useLabsPrefs';

export interface RightWorkbenchHostProps {
  store: WorkbenchStore;
  locale: EffectiveLocale;
  activeAgent: AgentInstanceSummary;
  activeProject: ProjectWorkspace | undefined;
  isStandaloneActive: boolean;
  activeModel: ModelProfile | undefined;
  width: number;
  sidebarOpen: boolean;
  occluded: boolean;
  developerDiagnosticsEnabled: boolean;
  labsSwarmEnabled: boolean;
  onSendPrompt: (formattedPrompt: string) => Promise<void>;
}

/**
 * Fine-grained RightWorkbenchDrawer host.
 * Filters out `inspector` (`HarnessInspectorDrawer`) unless `developerDiagnosticsEnabled`,
 * and hides `swarm` tabs unless `labsSwarmEnabled` or an active swarm session is running.
 */
export function RightWorkbenchHost({
  store,
  locale,
  activeAgent,
  activeProject,
  isStandaloneActive,
  activeModel,
  width,
  sidebarOpen,
  occluded,
  developerDiagnosticsEnabled,
  labsSwarmEnabled,
  onSendPrompt
}: RightWorkbenchHostProps) {
  const agentId = activeAgent.agentId;

  const drawerSlice = useWorkbenchSelector(
    store,
    (s: WorkbenchState) => ({
      tabs: ownRecordGet(s.workbenchTabsByAgent, agentId),
      activeTabId: ownRecordGet(s.activeWorkbenchTabIdByAgent, agentId),
      swarmSession: ownRecordGet(s.swarmSessionsByAgent, agentId),
      swarmWorkerMessagesByAgent: s.swarmWorkerMessagesByAgent,
      gitDiff: ownRecordGet(s.workspaceGitDiffByAgent, agentId),
      fileTree: ownRecordGet(s.workspaceTreeByAgent, agentId),
      sideChatMessages: ownRecordGet(s.sideChatByAgent, agentId),
      sideChatBusy: Boolean(ownRecordGet(s.sideChatBusyByAgent, agentId)),
      inspectorTurns: s.inspectorTurns,
      selectedInspectorTurnId: s.selectedInspectorTurnId,
      compactions: s.compactions,
      diffUndoToast: s.diffUndoToast
    }),
    shallowEqualObject
  );

  const visibleTabs = useMemo(
    () =>
      filterVisibleWorkbenchTabs(drawerSlice.tabs ?? [], {
        developerDiagnosticsEnabled,
        labsSwarmEnabled,
        hasActiveSwarmSession: Boolean(drawerSlice.swarmSession)
      }),
    [
      drawerSlice.tabs,
      developerDiagnosticsEnabled,
      labsSwarmEnabled,
      drawerSlice.swarmSession
    ]
  );

  const activeTabId = useMemo(() => {
    const candidate = drawerSlice.activeTabId;
    if (candidate && visibleTabs.some((t) => t.id === candidate)) {
      return candidate;
    }
    return visibleTabs[0]?.id ?? '';
  }, [drawerSlice.activeTabId, visibleTabs]);

  const agentInspectorTurns = useMemo(
    () =>
      developerDiagnosticsEnabled
        ? drawerSlice.inspectorTurns.filter(
            (t) => t.projectId === activeAgent.projectId && t.agentId === agentId
          )
        : [],
    [developerDiagnosticsEnabled, drawerSlice.inspectorTurns, activeAgent.projectId, agentId]
  );

  const agentCompactions = useMemo(
    () =>
      developerDiagnosticsEnabled
        ? drawerSlice.compactions.filter(
            (c) => c.projectId === activeAgent.projectId && c.agentId === agentId
          )
        : [],
    [developerDiagnosticsEnabled, drawerSlice.compactions, activeAgent.projectId, agentId]
  );

  return (
    <>
      <div
        className="fg-workbench-overlay-backdrop"
        aria-hidden="true"
        onClick={() => store.toggleInspector(false)}
      />
      <RightWorkbenchDrawer
        locale={locale}
        agentId={agentId}
        isProjectAgent={!isStandaloneActive}
        projectName={activeProject?.name}
        workspaceRoot={activeAgent.worktreePath ?? activeProject?.workspaceRoot}
        tabs={visibleTabs}
        activeTabId={activeTabId}
        onSelectTabId={(tabId) => store.selectWorkbenchTab(agentId, tabId)}
        onOpenTab={(spec) => store.openWorkbenchTab(agentId, spec)}
        onCloseTab={(tabId) => store.closeWorkbenchTab(agentId, tabId)}
        onUpdateTab={(tabId, patch) => store.updateWorkbenchTab(agentId, tabId, patch)}
        width={width}
        sidebarOpen={sidebarOpen}
        occluded={occluded}
        onWidthChange={(nextWidth) => store.setRightPanelWidth(nextWidth)}
        onClose={() => store.toggleInspector(false)}
        swarmSession={drawerSlice.swarmSession}
        swarmWorkerMessagesByAgent={drawerSlice.swarmWorkerMessagesByAgent}
        onRefreshSwarm={async () => {
          await store.refreshSwarmSession(agentId);
        }}
        onStopSwarm={async () => {
          await store.stopSwarm(agentId);
        }}
        onLoadSwarmWorkerMessages={(workerAgentId, projectId) =>
          store.loadSwarmWorkerMessages(workerAgentId, projectId)
        }
        gitDiff={drawerSlice.gitDiff}
        diffUndoToast={drawerSlice.diffUndoToast}
        onRefreshDiff={async () => {
          await store.refreshWorkspaceDiff(agentId);
        }}
        onRevertDiffHunk={(filePath, hunk) =>
          store.revertDiffHunk({
            agentId,
            ...(activeProject?.projectId ? { projectId: activeProject.projectId } : {}),
            filePath,
            hunk
          })
        }
        onUndoLastDiffRevert={() => store.undoLastDiffRevert()}
        onDismissDiffUndoToast={() => store.dismissDiffUndoToast()}
        onDiscardGitFile={async (filePath) => {
          await store.gitDiscardWorkspace(agentId, undefined, filePath);
        }}
        onCommitGitChanges={async (message, paths) =>
          (await store.gitCommitWorkspace(agentId, message, paths)) ?? undefined
        }
        onGenerateCommitMessage={async (paths) =>
          (await store.gitGenerateCommitMessage(agentId, paths)) ?? undefined
        }
        onSendDiffCommentsToAgent={onSendPrompt}
        onRequestArtifactTweak={onSendPrompt}
        onAttachBrowserAnnotation={(payload) => {
          store.insertIntoComposer(agentId, payload.formattedText, 'append', [payload.image]);
        }}
        developerDiagnosticsEnabled={developerDiagnosticsEnabled}
        labsSwarmEnabled={labsSwarmEnabled}
        fileTree={drawerSlice.fileTree}
        onLoadFileTree={async (subPath) => {
          await store.loadWorkspaceTree(agentId, subPath);
        }}
        onReadFile={(relPath) => store.readWorkspaceFile(agentId, relPath)}
        onSendFilePathToChat={(relPath) =>
          store.insertComposerChip(agentId, { workspaceFilePath: relPath })
        }
        onRunCommand={(command) => store.runWorkspaceCommand(agentId, command)}
        sideChatMessages={drawerSlice.sideChatMessages ?? []}
        sideChatBusy={drawerSlice.sideChatBusy}
        onSendSideChat={(prompt) => store.sendSideChatPrompt(agentId, prompt)}
        onClearSideChat={() => store.clearSideChat(agentId)}
        onInsertToMain={(text) => store.insertIntoComposer(agentId, text)}
        onOpenCitation={(docId, startLine, endLine) => store.openCitation(docId, startLine, endLine)}
        turns={agentInspectorTurns}
        selectedTurnId={drawerSlice.selectedInspectorTurnId}
        compactions={agentCompactions}
        activeModel={activeModel}
        onSelectTurn={(turnId) => store.selectInspectorTurn(turnId)}
      />
    </>
  );
}
