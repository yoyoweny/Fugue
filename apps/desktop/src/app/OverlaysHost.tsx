import { Suspense, lazy, useEffect } from 'react';
import type {
  AgentInstanceSummary,
  ProjectWorkspace,
  ProviderModelConfigItem,
  UpdateChannel
} from '@fugue/protocol';
import { CitationDialog } from '../components/CitationDialog';
import { CommandPalette } from '../components/CommandPalette';
import type { SettingsSection } from '../components/SettingsDialog';
import { RegisterProjectDialog } from '../components/SetupDialogs';
import type { EffectiveLocale } from '../i18n';
import { pickWorkspaceDirectory } from '../services/daemon-client';
import { isDesktopShell } from '../services/desktop-bridge';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import {
  useWorkbenchSelector,
  type LocalePreference,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import { shallowEqualObject } from './selectors';
import { SettingsDialogHost } from './SettingsDialogHost';

const ProjectSettingsDialog = lazy(() =>
  import('../components/ProjectSettingsDialog').then((mod) => ({
    default: mod.ProjectSettingsDialog
  }))
);
const AccountSyncDialog = lazy(() =>
  import('../components/AccountSyncDialog').then((mod) => ({
    default: mod.AccountSyncDialog
  }))
);

export interface OverlaysHostProps {
  store: WorkbenchStore;
  locale: EffectiveLocale;
  macOverlay: boolean;
  realProjects: ProjectWorkspace[];
  activeProject: ProjectWorkspace | undefined;
  activeAgent: AgentInstanceSummary | undefined;
  isStandaloneActive: boolean;
  enabledModels: ProviderModelConfigItem[];
  settingsProject: ProjectWorkspace | null;
  commandPaletteOpen: boolean;
  onCloseCommandPalette: () => void;
  projectDialogOpen: boolean;
  projectDialogBindToDraft: boolean;
  onCloseProjectDialog: () => void;
  accountSyncDialogOpen: boolean;
  onCloseAccountSync: () => void;
  settingsDialogOpen: boolean;
  settingsSection: SettingsSection;
  settingsInitialProviderId: string | null;
  settingsNotice: string | null;
  onOpenSettings: (section?: SettingsSection) => void;
  onCloseSettings: () => void;
  dataDirPath: string | null;
  updateChannel: UpdateChannel;
  onChangeUpdateChannel: (channel: UpdateChannel) => Promise<void>;
  onChangeLocale: (pref: LocalePreference) => void;
  onSelectAgent: (agentId: string) => void;
  onSelectProject: (projectId: string) => void;
  onNewStandaloneChat: () => void;
  onRestartDaemon: () => Promise<void>;
  developerDiagnosticsEnabled: boolean;
  onToggleDeveloperDiagnostics: (enabled: boolean) => void;
  labsSwarmEnabled: boolean;
  onToggleLabsSwarm: (enabled: boolean) => void;
  activeDirectoryGrants: string[];
  onRevokeDirectoryGrant: (dirPath: string) => void;
}

export function OverlaysHost({
  store,
  locale,
  macOverlay,
  realProjects,
  activeProject,
  activeAgent,
  isStandaloneActive,
  enabledModels,
  settingsProject,
  commandPaletteOpen,
  onCloseCommandPalette,
  projectDialogOpen,
  projectDialogBindToDraft,
  onCloseProjectDialog,
  accountSyncDialogOpen,
  onCloseAccountSync,
  settingsDialogOpen,
  settingsSection,
  settingsInitialProviderId,
  settingsNotice,
  onOpenSettings,
  onCloseSettings,
  dataDirPath,
  updateChannel,
  onChangeUpdateChannel,
  onChangeLocale,
  onSelectAgent,
  onSelectProject,
  onNewStandaloneChat,
  onRestartDaemon,
  developerDiagnosticsEnabled,
  onToggleDeveloperDiagnostics,
  labsSwarmEnabled,
  onToggleLabsSwarm,
  activeDirectoryGrants,
  onRevokeDirectoryGrant
}: OverlaysHostProps) {
  const overlaySlice = useWorkbenchSelector(
    store,
    (s: WorkbenchState) => ({
      agents: s.agents,
      acpAgents: s.acpAgents,
      newChatDraft: s.newChatDraft,
      themePreference: s.themePreference,
      kbCollections: s.kbCollections,
      kbDocuments: s.kbDocuments,
      kbExcerpts: s.kbExcerpts,
      activeCitation: s.activeCitation,
      cloudStatus: s.cloudStatus,
      workspaceTree:
        activeAgent && !isStandaloneActive
          ? ownRecordGet(s.workspaceTreeByAgent, activeAgent.agentId)
          : undefined
    }),
    shallowEqualObject
  );

  const openDocumentCitation = (docId: string) => {
    const excerpt = ownRecordGet(overlaySlice.kbExcerpts, docId);
    const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
    const lastLine = excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
    store.openCitation(docId, firstLine, lastLine);
  };

  useEffect(() => {
    if (
      commandPaletteOpen &&
      activeAgent &&
      !isStandaloneActive &&
      (!overlaySlice.workspaceTree || overlaySlice.workspaceTree.length === 0)
    ) {
      void store.loadWorkspaceTree(activeAgent.agentId).catch(() => undefined);
    }
  }, [activeAgent, commandPaletteOpen, isStandaloneActive, overlaySlice.workspaceTree, store]);

  return (
    <>
      <CommandPalette
        open={commandPaletteOpen}
        locale={locale}
        projects={realProjects}
        agents={overlaySlice.agents}
        activeAgent={activeAgent ?? null}
        acpAgents={overlaySlice.acpAgents}
        enabledModels={enabledModels}
        workspaceTree={overlaySlice.workspaceTree}
        themePreference={overlaySlice.themePreference}
        onClose={onCloseCommandPalette}
        onSearchMessages={(query) =>
          store.searchSessionMessages({ query, includeArchived: true, limit: 10 })
        }
        onSelectAgent={onSelectAgent}
        onInsertPeerChip={(peerAgentId) => {
          const targetId = activeAgent?.agentId ?? '__draft__';
          store.insertComposerChip(targetId, { peerAgentId });
        }}
        onSelectProject={onSelectProject}
        onOpenFile={(filePath) => {
          if (activeAgent) {
            store.openWorkbenchTab(activeAgent.agentId, {
              kind: 'files',
              filePath,
              reuseSingleton: false
            });
          }
        }}
        onAttachFileChip={(filePath) => {
          const targetId = activeAgent?.agentId ?? '__draft__';
          store.insertComposerChip(targetId, { workspaceFilePath: filePath });
        }}
        onSwitchModel={(modelId, engineType = 'native') => {
          const matchedDirect =
            engineType === 'native'
              ? enabledModels.find((m) => m.modelId === modelId)
              : undefined;
          if (overlaySlice.newChatDraft) {
            store.setDraftModel(engineType, modelId, matchedDirect?.providerId);
          } else if (activeAgent) {
            void store.updateAgentConfig(activeAgent.agentId, {
              engineType,
              modelId,
              ...(matchedDirect?.providerId ? { providerId: matchedDirect.providerId } : {})
            });
          }
        }}
        onNewChat={onNewStandaloneChat}
        onToggleTheme={() => {
          const next =
            overlaySlice.themePreference === 'dark'
              ? 'light'
              : overlaySlice.themePreference === 'light'
                ? 'system'
                : 'dark';
          store.setThemePreference(next);
        }}
        onCheckUpdates={() => {
          void store.checkForUpdate({ silent: false, source: 'menu' });
        }}
        onToggleArchiveActive={() => {
          if (activeAgent) {
            void store.archiveAgent(activeAgent.agentId, activeAgent.archivedAt === undefined);
          }
        }}
        onOpenSkills={() => onOpenSettings('skills')}
        onOpenSettings={() => onOpenSettings('general')}
      />

      <CitationDialog
        locale={locale}
        citation={overlaySlice.activeCitation}
        documents={overlaySlice.kbDocuments}
        excerpts={overlaySlice.kbExcerpts}
        onLoadExcerpt={(docId, startLine, endLine) =>
          store.loadCitationExcerpt(docId, startLine, endLine)
        }
        onClose={() => store.closeCitation()}
      />

      <RegisterProjectDialog
        locale={locale}
        open={projectDialogOpen}
        onClose={onCloseProjectDialog}
        onPickNativeFolder={
          isDesktopShell()
            ? async () => {
                const picked = await pickWorkspaceDirectory();
                if (picked) {
                  await store.addProjectWorkspace(picked, undefined, {
                    bindToDraft: projectDialogBindToDraft
                  });
                  onCloseProjectDialog();
                }
              }
            : undefined
        }
        onSubmit={async (name, workspaceRoot) => {
          await store.addProjectWorkspace(workspaceRoot, name || undefined, {
            bindToDraft: projectDialogBindToDraft
          });
          onCloseProjectDialog();
        }}
      />

      {settingsProject && (
        <Suspense fallback={null}>
          <ProjectSettingsDialog
            locale={locale}
            project={settingsProject}
            collections={overlaySlice.kbCollections}
            documents={overlaySlice.kbDocuments}
            onClose={() => store.openProjectSettings(null)}
            onInspectDocument={openDocumentCitation}
            onRenameProject={async (projectId, name) => {
              await store.renameProject(projectId, name);
            }}
            onInspectDeleteProjectSafety={(projectId) =>
              store.inspectDeleteProjectSafety(projectId)
            }
            onDeleteProject={(projectId, worktreeAction) =>
              store.deleteProject(projectId, worktreeAction)
            }
            onCreateCollection={async (input) => {
              await store.createKbCollection(input);
            }}
            onIngestDocument={async (input) => {
              await store.ingestKbDocument(input);
            }}
            onIngestFile={(input) => store.ingestKbFile(input)}
            onDeleteDocument={(docId) => store.deleteKbDocument(docId)}
          />
        </Suspense>
      )}

      {accountSyncDialogOpen && (
        <Suspense fallback={null}>
          <AccountSyncDialog
            open={accountSyncDialogOpen}
            onClose={onCloseAccountSync}
            locale={locale}
            status={overlaySlice.cloudStatus}
            onRequestEmailCode={(params) => store.requestCloudEmailCode(params)}
            onVerifyEmail={(params) => store.verifyCloudEmail(params)}
            onStartOAuth={(params) => store.startCloudOAuth(params)}
            onCompleteOAuth={(params) => store.completeCloudOAuth(params)}
            onLogout={() => store.logoutCloud()}
            onDeleteAccount={() => store.deleteCloudAccount()}
            onUnlockSync={({ passphrase }) => store.unlockCloudSync(passphrase)}
            onSyncNow={() => store.syncCloudNow()}
            onSetHostRelay={(params) => store.setCloudHostRelay(params)}
            onRevokeDevice={(targetDeviceId) => store.revokeCloudDevice(targetDeviceId)}
            onCreatePairToken={() => store.createCloudPairToken()}
          />
        </Suspense>
      )}

      <SettingsDialogHost
        store={store}
        open={settingsDialogOpen}
        macOverlay={macOverlay}
        initialSection={settingsSection}
        initialProviderId={settingsInitialProviderId}
        notice={settingsNotice}
        locale={locale}
        activeProject={activeProject}
        dataDirPath={dataDirPath}
        updateChannel={updateChannel}
        developerDiagnosticsEnabled={developerDiagnosticsEnabled}
        onToggleDeveloperDiagnostics={onToggleDeveloperDiagnostics}
        labsSwarmEnabled={labsSwarmEnabled}
        onToggleLabsSwarm={onToggleLabsSwarm}
        activeDirectoryGrants={activeDirectoryGrants}
        onRevokeDirectoryGrant={onRevokeDirectoryGrant}
        onChangeUpdateChannel={onChangeUpdateChannel}
        onChangeLocale={onChangeLocale}
        onRestartDaemon={onRestartDaemon}
        onInspectDocument={openDocumentCitation}
        onClose={onCloseSettings}
      />
    </>
  );
}
