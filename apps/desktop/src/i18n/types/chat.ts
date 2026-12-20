export interface ChatMessages {
  viewChat: string;
  viewTeam: (done: number, total: number) => string;
  isolatedBranch: (branch: string) => string;
  branchBadge: (branch: string) => string;
  inspectorBtn: string;
  inspectorBtnActive: string;
  standaloneLabel: string;
  you: string;
  streaming: string;
  thinkingSummary: (chars: number) => string;
  thoughtForSeconds: (seconds: number) => string;
  statusConnecting: string;
  statusThinking: string;
  statusResponding: string;
  statusRunningTool: (toolName: string) => string;
  toolRunning: string;
  errorTitle: string;
  credentialErrorTitle: string;
  missingKeyErrorTitle: string;
  authRejectedErrorTitle: string;
  openProviderSettings: string;
  retryPrompt: string;
  abortedNotice: string;
  previousTurnRunningError: string;
  unknownModelError: string;
  fallbackBanner: (fromLabel: string, toModel: string, detail?: string) => string;
  changesTitle: (count: number) => string;
  turnMinimapLabel: string;
  turnCount: (count: number) => string;
  jumpToTurn: (index: number) => string;
  emptyPromptFallback: string;
  copyMessage: string;
  copiedMessage: string;
  forkFromHere: string;
  undoToHere: string;
  copyAgentId: string;
  agentIdCopied: string;
  loadEarlierMessages: (count: number) => string;
  findInChatPlaceholder: string;
  findPrevious: string;
  findNext: string;
  confirmPlanAndBuild: string;
  revisePlan: string;
}

export interface ComposerMessages {
  placeholderEnter: string;
  placeholderModEnter: string;
  draftPlaceholderEnter: string;
  draftPlaceholderModEnter: string;
  workingSteerPlaceholder: string;
  attachImages: string;
  removeAttachment: string;
  maxAttachmentsHint: (max: number) => string;
  visionUnsupportedHint: string;
  fileMentionEmpty: string;
  restorePreviousDraft: string;
  dismissPreviousDraft: string;
  noModelsHint: string;
  goToSettings: string;
  modelAndEffort: string;
  noModelOption: string;
  effortPrefix: string;
  alwaysThinkingBadge: string;
  alwaysThinkingTooltip: string;
  projectLabel: string;
  noProjectOption: string;
  addProjectOption: string;
  branchLabel: string;
  checkingGit: string;
  worktreeToggle: string;
  worktreeActive: string;
  worktreeDraftTooltip: string;
  contextRingTitle: (pct: number, used: string, limit: string) => string;
  send: string;
  steer: string;
  stop: string;
  quickCommandsLabel: string;
  slashTeamHint: string;
  slashSwarmHint: string;
  slashNewHint: string;
  projectionHint: string;
  swarmToggle: string;
  swarmTooltip: string;
  choiceBlockedPlaceholder: string;
  engineGroupLocalAcp: string;
  engineGroupLocalCli: string;
  engineGroupRemoteDevices: string;
  engineGroupDirectApi: string;
  subscriptionBadge: string;
  quotaFallbackBadge: string;
  quotaSwitchedModelBadge: string;
  engineHandoffStatus: (engineLabel: string) => string;
  handoffSwitchedEngine: (engineLabel: string, turns: number) => string;
  handoffSwitchedModel: (modelLabel: string) => string;
  summaryHandoffStrip: (turns: number, engineLabel: string) => string;
  remoteDeviceStatus: (deviceLabel: string) => string;
  planMode: string;
  buildMode: string;
  planModeHint: string;
}

export interface ChoiceMessages {
  regionLabel: string;
  singleHint: string;
  multiHint: string;
  customInputPlaceholder: string;
  skip: string;
  confirm: string;
  submitting: string;
  selectedPrefix: string;
  skippedLabel: string;
}

export interface ApprovalMessages {
  title: string;
  requestedBy: (agentName: string) => string;
  viewArgs: string;
  feedbackPlaceholder: string;
  approve: string;
  reject: string;
  switchToAgent: string;
  allowOnce: string;
  allowForDirectory: string;
  alwaysAllowSession: string;
  decline: string;
  denyAction: string;
  directoryGrantedHint: (dir: string) => string;
  addNote: string;
  hideNote: string;
  notePlaceholder: string;
  argsToggle: string;
  runCommandTitle: string;
  editFileTitle: string;
  writeFileTitle: string;
  genericActionTitle: (toolName: string) => string;
  composerBlockedPlaceholder: string;
  blocklistHint: string;
}

export interface ToolsMessages {
  processingOutput: string;
  runningStep: string;
  stepsSummary: (count: number, summary: string, durationText?: string) => string;
  verbs: {
    list_dir: string;
    find_files: string;
    read_file: string;
    search_files: string;
    edit_file: string;
    write_file: string;
    run_shell: string;
    web_search: string;
    web_fetch: string;
    open_url: string;
    ask_user_choice: string;
    recall_session_history: string;
    swarm_spawn_worker: string;
    swarm_post_board: string;
    swarm_read_board: string;
    swarm_wait_board: string;
    swarm_status: string;
    swarm_retire_worker: string;
    generic: (toolName: string) => string;
  };
  matchesCount: (count: number) => string;
  noOutput: string;
  stepFailed: string;
}

export interface ChatDomainMessages {
  chat: ChatMessages;
  composer: ComposerMessages;
  choice: ChoiceMessages;
  approval: ApprovalMessages;
  tools: ToolsMessages;
}
