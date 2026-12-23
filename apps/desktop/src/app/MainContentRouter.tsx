import type {
  AcpAgentDescriptor,
  AgentInstanceSummary,
  BlackboardTask,
  BridgeStatusSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudConnectionStatus,
  CollabGroup,
  CollabGroupMember,
  ModelProfile,
  ProjectWorkspace,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { ApprovalCardsList } from '../components/chat/ApprovalChoiceCards';
import { CollabTopologyView } from '../components/CollabTopologyView';
import type { EffectiveLocale, Messages } from '../i18n';
import {
  useWorkbenchSelector,
  type AcpPresetHealthView,
  type ActiveMainView,
  type NewChatDraftState,
  type SendShortcutPreference,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import type { PendingToolApproval } from '../state/workbench-types';
import { ChatStageHost } from './ChatStageHost';
import { ColdEmptyStage, ReadyIdleStage } from './EmptyStageViews';
import { shallowEqualObject } from './selectors';

export interface MainContentRouterProps {
  store: WorkbenchStore;
  locale: EffectiveLocale;
  m: Messages;
  activeAgent: AgentInstanceSummary | undefined;
  activeProject: ProjectWorkspace | undefined;
  isStandaloneActive: boolean;
  newChatDraft: NewChatDraftState | null;
  activeMainView: ActiveMainView;
  realProjects: ProjectWorkspace[];
  allAgents: AgentInstanceSummary[];
  projectAgents: AgentInstanceSummary[];
  projectGroups: CollabGroup[];
  activeGroup: CollabGroup | undefined;
  collabMembers: CollabGroupMember[];
  tasks: BlackboardTask[];
  enabledModels: ProviderModelConfigItem[];
  enabledBridges: BridgeStatusSummary[];
  acpAgents: AcpAgentDescriptor[];
  acpHealthById: Record<string, AcpPresetHealthView>;
  cloudStatus: CloudConnectionStatus;
  models: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  sendShortcut: SendShortcutPreference;
  defaultExpandThinking: boolean;
  hasAnyActiveModel: boolean;
  sortedPendingApprovals: PendingToolApproval[];
  labsSwarmEnabled: boolean;
  developerDiagnosticsEnabled: boolean;
  onSelectCollabGroup: (groupId: string) => void;
  onSendPrompt: (
    prompt: string,
    attachments?: readonly ChatImageAttachment[],
    fileAttachments?: readonly ChatFileAttachment[],
    referencedPeerAgentIds?: readonly string[]
  ) => Promise<void>;
  onOpenProviders: () => void;
  onOpenProviderSettings: () => void;
  onOpenPermissionSettings: () => void;
  onOpenAccountSync: () => void;
  onNewStandaloneChat: () => void;
  onAddProject: (bindToDraft: boolean) => void;
}

export function MainContentRouter(props: MainContentRouterProps) {
  const {
    store,
    locale,
    m,
    activeAgent,
    activeProject,
    newChatDraft,
    activeMainView,
    realProjects,
    allAgents,
    projectAgents,
    projectGroups,
    activeGroup,
    collabMembers,
    tasks,
    hasAnyActiveModel,
    sortedPendingApprovals,
    onSelectCollabGroup,
    onOpenProviders,
    onOpenAccountSync,
    onAddProject
  } = props;

  const routerSlice = useWorkbenchSelector(
    store,
    (s: WorkbenchState) => ({
      permissionPolicy: s.permissionPolicy,
      boardMessages: s.boardMessages,
      acpScanning: s.acpScanning,
      acpScanSummary: s.acpScanSummary
    }),
    shallowEqualObject
  );

  const showStickyApprovalDock =
    sortedPendingApprovals.length > 0 &&
    (!(activeAgent || newChatDraft) || Boolean(activeAgent && activeMainView === 'collab'));

  return (
    <>
      {!activeAgent && !newChatDraft ? (
        !hasAnyActiveModel ? (
          <ColdEmptyStage
            m={m}
            scanning={routerSlice.acpScanning}
            scanSummary={routerSlice.acpScanSummary}
            onScanLocalAgents={() => {
              void store.scanLocalAcpAgents().catch(() => undefined);
            }}
            onConfigureModel={onOpenProviders}
            onOpenAccountSync={onOpenAccountSync}
          />
        ) : (
          <ReadyIdleStage
            m={m}
            onStartNewChat={() => store.startNewChatDraft(null)}
            onAddProject={() => onAddProject(false)}
          />
        )
      ) : activeAgent && activeMainView === 'collab' ? (
        <div className="flex-1 overflow-y-auto px-7 pt-3 pb-10">
          <div className="mx-auto max-w-[980px]">
            <CollabTopologyView
              locale={locale}
              projectAgents={projectAgents}
              groups={projectGroups}
              activeGroupId={activeGroup?.groupId}
              members={collabMembers}
              tasks={tasks}
              boardMessages={routerSlice.boardMessages}
              onSelectGroup={onSelectCollabGroup}
              onSelectAgent={(agentId) => {
                store.selectAgent(agentId);
                store.setActiveMainView('chat');
              }}
              onPostBoardMessage={(groupId, content, mentions) =>
                store.postHumanBoardMessage(groupId, content, mentions)
              }
            />
          </div>
        </div>
      ) : (
        <ChatStageHost {...props} />
      )}

      {showStickyApprovalDock && (
        <div data-testid="composer-action-dock" className="shrink-0 px-6 pt-1 pb-5">
          <div className="mx-auto flex max-w-[680px] flex-col gap-2">
            <ApprovalCardsList
              locale={locale}
              approvals={sortedPendingApprovals}
              activeAgent={activeAgent ?? null}
              allAgents={allAgents}
              projectAgents={projectAgents}
              projects={realProjects}
              resolvedPolicy={routerSlice.permissionPolicy}
              defaultDirectoryScope={activeProject?.workspaceRoot}
              onSelectAgent={(agentId) => {
                store.selectAgent(agentId);
                store.setActiveMainView('chat');
              }}
              onResolveApproval={(
                callId,
                approved,
                feedback,
                rememberForSession,
                allowDirectoryScope
              ) => {
                void store.resolveToolApproval(
                  callId,
                  approved,
                  feedback,
                  rememberForSession,
                  allowDirectoryScope
                );
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
