export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type EffectiveLocale = 'zh-CN' | 'en';

export interface CommonMessages {
  close: string;
  cancel: string;
  save: string;
  saving: string;
  delete: string;
  rename: string;
  copy: string;
  copied: string;
  refresh: string;
  refreshing: string;
  enable: string;
  disable: string;
  enabled: string;
  disabled: string;
  ready: string;
  unavailable: string;
  quotaExhausted: string;
  untitledChat: string;
  expand: string;
  collapse: string;
  comingSoon: string;
}

export interface TopbarMessages {
  toggleSidebar: string;
  pendingApprovalCount: (count: number) => string;
  viewSwitcherLabel: string;
}

export interface DaemonMessages {
  daemonErrorTitle: string;
  daemonErrorDetail: string;
  daemonRestart: string;
  daemonRetrying: string;
}

export interface SidebarMessages {
  newChat: string;
  chatsSection: string;
  projectsSection: string;
  addProject: string;
  newProjectAgent: string;
  draftAgent: string;
  emptyProjectHint: string;
  projectSettings: string;
  noProjects: string;
  emptyChats: string;
  teamBadge: (count: number) => string;
  leadRole: string;
  settings: string;
  noModelStatus: string;
  connectionLost: string;
  retryConnection: string;
  daemonOffline: string;
  restartDaemon: string;
  renameChat: string;
  deleteChat: string;
  moreActions: string;
  pinChat: string;
  unpinChat: string;
  copyAgentId: string;
  agentIdCopied: string;
  copyChatTitle: string;
  chatTitleCopied: string;
  forkChat: string;
  filterChatsPlaceholder: string;
  clearFilter: string;
  noFilteredChats: string;
  dirtyWorktreeDeleteTitle: string;
  dirtyWorktreeDeleteDesc: (branch?: string) => string;
  dirtyWorktreeFilesSummary: (
    dirtyCount: number,
    untrackedCount: number,
    unmergedCount: number
  ) => string;
  dirtyWorktreeUninspectable: string;
  keepWorktreeDeleteChat: string;
  discardWorktreeDeleteChat: string;
}

export interface StageMessages {
  setupTitle: string;
  setupDesc: string;
  setupCta: string;
  idleTitle: string;
  startNewWork: string;
  idleNewChat: string;
  idleAddProject: string;
  needModelBanner: string;
  draftReadyTitle: string;
  draftReadySubtitle: string;
  projectDraftHeading: (projectName: string) => string;
  createsAgentOnFirstMessage: string;
  localFolderTag: string;
  standaloneDraftTitle: string;
  standaloneDraftSubtitle: string;
  projectDraftBreadcrumb: string;
  standaloneDraftBreadcrumb: string;
  sidebarDraftAgent: string;
  connectModelToStart: string;
  scanLocalAgents: string;
  scanningLocalAgents: string;
  addApiKeyOrSignIn: string;
  scanNoneFoundHint: string;
  scanAuthRequiredHint: (agents: string) => string;
  configureModelOrEngine: string;
  signInToSyncConfig: string;
  howCanIHelp: string;
  backToBottom: string;
  projectStarters: {
    exploreProject: { title: string; prompt: string };
    reviewRecentChanges: { title: string; prompt: string };
    diagnoseBug: { title: string; prompt: string };
    planFeature: { title: string; prompt: string };
  };
  standaloneStarters: {
    compareArchitectures: { title: string; prompt: string };
    reviewRefactor: { title: string; prompt: string };
    explainError: { title: string; prompt: string };
  };
}

export interface CitationMessages {
  titleFallback: (docId: string) => string;
  sourceExcerpt: string;
  noLocalExcerpt: string;
  versionLineage: (count: number) => string;
  citedBadge: string;
}

export interface DialogsMessages {
  openProjectTitle: string;
  openProjectSubtitle: string;
  projectNameLabel: string;
  projectNamePlaceholder: string;
  folderPathLabel: string;
  folderPathPlaceholder: string;
  folderPathHint: string;
  openProjectSubmit: string;
  openingProject: string;
  pickFromOs: string;
}

export interface UpdaterMessages {
  sectionTitle: string;
  currentVersion: (version: string) => string;
  checkNow: string;
  checking: string;
  upToDate: string;
  upToDateToast: (version?: string) => string;
  checkFailedToast: string;
  toastOk: string;
  toastRetry: string;
  available: (version: string) => string;
  downloading: (version: string, percent?: number) => string;
  readyTitle: (version: string) => string;
  readySidebarCta: (version: string) => string;
  availableSidebarCta: (version: string) => string;
  updateReadyInline: (version: string) => string;
  downloadNow: string;
  downloadFromGithub: string;
  restartToUpdate: string;
  restarting: string;
  autoDownloadLabel: string;
  autoDownloadDesc: string;
  releaseNotes: string;
  readOnlyVolumeHint: string;
  manualInstallHint: string;
  unavailableInWeb: string;
}

export interface CommonDomainMessages {
  common: CommonMessages;
  topbar: TopbarMessages;
  daemon: DaemonMessages;
  sidebar: SidebarMessages;
  stage: StageMessages;
  citation: CitationMessages;
  dialogs: DialogsMessages;
  updater: UpdaterMessages;
}
