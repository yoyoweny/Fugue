import type {
  AcpAgentDescriptor,
  AgentEngineType,
  AgentInstanceSummary,
  ProjectWorkspace,
  ProviderModelConfigItem,
  SessionSearchHit,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { ThemePreference } from '../../state/workbench-store';

export type CommandPaletteGroupId =
  | 'agents'
  | 'projects'
  | 'files'
  | 'messages'
  | 'models'
  | 'actions';

export type CommandPaletteActionId =
  | 'new-chat'
  | 'toggle-theme'
  | 'check-updates'
  | 'toggle-archive-active'
  | 'open-skills'
  | 'open-settings';

export type CommandPaletteItem =
  | {
      id: string;
      group: 'agents';
      title: string;
      subtitle?: string;
      archived?: boolean;
      agentId: string;
      engineType?: AgentEngineType;
    }
  | {
      id: string;
      group: 'projects';
      title: string;
      subtitle?: string;
      projectId: string;
    }
  | {
      id: string;
      group: 'files';
      title: string;
      subtitle?: string;
      filePath: string;
    }
  | {
      id: string;
      group: 'messages';
      title: string;
      subtitle?: string;
      snippet: string;
      hit: SessionSearchHit;
    }
  | {
      id: string;
      group: 'models';
      title: string;
      subtitle?: string;
      modelId: string;
      engineType: AgentEngineType;
      brandKey?: string;
    }
  | {
      id: string;
      group: 'actions';
      title: string;
      subtitle?: string;
      actionId: CommandPaletteActionId;
    };

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export interface BuildCommandPaletteItemsInput {
  query: string;
  locale: EffectiveLocale;
  projects: readonly ProjectWorkspace[];
  agents: readonly AgentInstanceSummary[];
  activeAgent: AgentInstanceSummary | null;
  acpAgents?: readonly AcpAgentDescriptor[];
  enabledModels: readonly ProviderModelConfigItem[];
  workspaceTree?: readonly WorkspaceTreeEntry[];
  themePreference: ThemePreference;
  messageHits?: readonly SessionSearchHit[];
}

export interface CommandPaletteProps {
  open: boolean;
  locale: EffectiveLocale;
  projects: readonly ProjectWorkspace[];
  agents: readonly AgentInstanceSummary[];
  activeAgent: AgentInstanceSummary | null;
  acpAgents?: readonly AcpAgentDescriptor[];
  enabledModels: readonly ProviderModelConfigItem[];
  workspaceTree?: readonly WorkspaceTreeEntry[];
  themePreference: ThemePreference;
  onClose: () => void;
  onSearchMessages: (query: string) => Promise<SessionSearchHit[]>;
  onSelectAgent: (agentId: string) => void;
  onInsertPeerChip?: (agentId: string) => void;
  onSelectProject: (projectId: string) => void;
  onOpenFile: (filePath: string) => void;
  onAttachFileChip?: (filePath: string) => void;
  onSwitchModel: (modelId: string, engineType?: AgentEngineType) => void;
  onNewChat: () => void;
  onToggleTheme: () => void;
  onCheckUpdates: () => void;
  onToggleArchiveActive: () => void;
  onOpenSkills: () => void;
  onOpenSettings: () => void;
}
