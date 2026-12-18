import type { ChatDomainMessages } from './chat';
import type { CommonDomainMessages } from './common';
import type { SettingsDomainMessages } from './settings';
import type { SyncDomainMessages } from './sync';
import type { WorkbenchDomainMessages } from './workbench';

export type {
  CitationMessages,
  CommonDomainMessages,
  CommonMessages,
  DaemonMessages,
  DialogsMessages,
  EffectiveLocale,
  LocalePreference,
  SidebarMessages,
  StageMessages,
  TopbarMessages,
  UpdaterMessages
} from './common';
export type {
  ApprovalMessages,
  ChatDomainMessages,
  ChatMessages,
  ChoiceMessages,
  ComposerMessages,
  ToolsMessages
} from './chat';
export type {
  CollabMessages,
  InspectorMessages,
  RightPanelMessages,
  WorkbenchDomainMessages
} from './workbench';
export type {
  KbMessages,
  PermissionsMessages,
  ProjectSettingsMessages,
  SettingsDomainMessages,
  SettingsMessages
} from './settings';
export type { AccountSyncMessages, SyncDomainMessages } from './sync';

export interface Messages
  extends CommonDomainMessages,
    ChatDomainMessages,
    WorkbenchDomainMessages,
    SettingsDomainMessages,
    SyncDomainMessages {}
