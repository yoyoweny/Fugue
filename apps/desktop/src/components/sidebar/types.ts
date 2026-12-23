import type {
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  CloudConnectionStatus,
  CloudDeviceSummary,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace,
  WorktreeDeleteAction
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { EventStreamStatus } from '../../services/daemon-client';
import type { AppUpdateState } from '../../services/updater-client';

export interface SidebarProps {
  locale: EffectiveLocale;
  isOpen: boolean;
  macOverlay: boolean;
  projects: ProjectWorkspace[];
  standaloneChats: AgentInstanceSummary[];
  getProjectAgents: (projectId: string) => AgentInstanceSummary[];
  activeProjectId: string;
  activeAgentId: string;
  draftProjectId?: string | null;
  isStandaloneDraft?: boolean;
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  pendingApprovalAgentIds: ReadonlySet<string>;
  hasAnyActiveModel: boolean;
  connectionMode: 'connecting' | 'live' | 'demo' | 'error';
  streamStatus: EventStreamStatus;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onNewStandaloneChat: () => void;
  onAddProject: () => void;
  onCreateProjectAgent: (projectId: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onRenameAgent: (agentId: string, displayName: string) => Promise<void>;
  onDeleteAgent: (agentId: string, worktreeAction?: WorktreeDeleteAction) => Promise<void>;
  onInspectDeleteAgentSafety?: (
    agentId: string
  ) => Promise<AgentInspectDeleteSafetyRpcResult | null>;
  pinnedAgentIds?: readonly string[];
  onTogglePinAgent?: (agentId: string) => void;
  pinnedProjectIds?: readonly string[];
  onTogglePinProject?: (projectId: string) => void;
  unreadAgentIds?: ReadonlySet<string>;
  onMarkAgentUnread?: (agentId: string) => void;
  archivedAgents?: readonly AgentInstanceSummary[];
  onToggleArchiveAgent?: (agentId: string, archived: boolean) => Promise<void> | void;
  onOpenCommandPalette?: () => void;
  onForkAgent?: (agentId: string) => Promise<void> | void;
  onOpenCollab: (agentId?: string, groupId?: string) => void;
  onOpenSettings: () => void;
  onOpenProviders: () => void;
  onRetryConnection: () => void;
  onRestartDaemon?: () => void;
  updateState?: AppUpdateState;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenUpdateSettings?: () => void;
  cloudStatus?: CloudConnectionStatus | null;
  dismissedRelayDeviceIds?: readonly string[];
  onTakeOverRemoteDevice?: (device: CloudDeviceSummary) => void;
  onDismissRelayDevice?: (deviceId: string) => void;
  onOpenAccountSync?: () => void;
}

export interface AgentContextMenuState {
  agent: AgentInstanceSummary;
  x: number;
  y: number;
}

export interface DirtyDeleteModalState {
  agent: AgentInstanceSummary;
  safety: AgentInspectDeleteSafetyRpcResult;
}

export const CONTEXT_MENU_WIDTH = 212;
export const CONTEXT_MENU_ESTIMATED_HEIGHT = 248;
export const CONTEXT_MENU_EDGE_MARGIN = 8;
