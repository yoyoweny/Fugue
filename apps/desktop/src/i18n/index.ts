import type {
  AccessClearanceTier,
  AgentEngineType,
  AgentLifecycleState,
  CloudDevicePlatform,
  ExecutionPermissionMode,
  ExplicitReasoningEffort,
  ModelTrustDomain,
  ReasoningEffortLevel
} from '@fugue/protocol';

export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type EffectiveLocale = 'zh-CN' | 'en';

export function resolveEffectiveLocale(preference: LocalePreference): EffectiveLocale {
  if (preference === 'zh-CN' || preference === 'en') {
    return preference;
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  }
  return 'en';
}

export function modKeyLabel(): string {
  if (typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return '⌘';
  }
  return 'Ctrl+';
}

export interface Messages {
  common: {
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
  };
  topbar: {
    toggleSidebar: string;
    pendingApprovalCount: (count: number) => string;
    viewSwitcherLabel: string;
  };
  daemon: {
    daemonErrorTitle: string;
    daemonErrorDetail: string;
    daemonRestart: string;
    daemonRetrying: string;
  };
  sidebar: {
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
  };
  stage: {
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
  };
  chat: {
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
  };
  composer: {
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
    engineGroupRemoteDevices: string;
    engineGroupDirectApi: string;
    subscriptionBadge: string;
    quotaFallbackBadge: string;
    engineHandoffStatus: (engineLabel: string) => string;
    remoteDeviceStatus: (deviceLabel: string) => string;
  };
  choice: {
    regionLabel: string;
    singleHint: string;
    multiHint: string;
    customInputPlaceholder: string;
    skip: string;
    confirm: string;
    submitting: string;
    selectedPrefix: string;
    skippedLabel: string;
  };
  approval: {
    title: string;
    requestedBy: (agentName: string) => string;
    viewArgs: string;
    feedbackPlaceholder: string;
    approve: string;
    reject: string;
    switchToAgent: string;
    allowOnce: string;
    alwaysAllowSession: string;
    decline: string;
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
  };
  tools: {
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
  };
  permissions: {
    title: string;
    subtitle: string;
    defaultModeLabel: string;
    selectorAriaLabel: string;
    modes: Record<
      ExecutionPermissionMode,
      {
        label: string;
        shortLabel: string;
        description: string;
      }
    >;
    fullAutoCaution: string;
    defaultTag: string;
    openPermissionSettings: string;
    workspaceWriteLabel: string;
    workspaceWriteDesc: string;
    workspaceWriteDisabledAsk: string;
    workspaceWriteDisabledFull: string;
    safeShellLabel: string;
    safeShellDesc: string;
    safeShellDisabledAsk: string;
    safeShellDisabledFull: string;
    allowedPrefixesLabel: string;
    allowedPrefixesDesc: string;
    allowedPrefixesPlaceholder: string;
    allowedPrefixesEmpty: string;
    deniedPatternsLabel: string;
    deniedPatternsDesc: string;
    deniedPatternsPlaceholder: string;
    deniedPatternsEmpty: string;
    resetDefaults: string;
    addRule: string;
    removeRule: string;
  };
  inspector: {
    title: string;
    subtitle: string;
    empty: string;
    tabMemory: string;
    tabRequest: string;
    tabTrace: string;
    contextBudget: string;
    usedOfTrigger: (used: string, trigger: string) => string;
    headroom: string;
    overflowLabel: string;
    calibration: string;
    compactionHistory: string;
    compactionHistoryLabel: string;
    noCompactions: string;
    compactionGen: (prev: number | null, next: number) => string;
    tokensSaved: (before: string, after: string) => string;
    cacheHit: string;
    cacheRead: string;
    cacheWrite: string;
    ttft: string;
    latencyLabel: string;
    outputTokens: string;
    reasoningTokensLabel: string;
    tokensIn: string;
    tokensOut: string;
    breakpoints: string;
    rawRequest: string;
    copyJson: string;
    copiedJson: string;
    copyFullJson: string;
    expandFullJson: (bytesLabel: string) => string;
    collapseJson: string;
    noRequestSnapshot: string;
    turnTimeline: string;
    turnLabel: (seq: number) => string;
    inspectingTurnBadge: (seq: number) => string;
    slotNames: {
      goal: string;
      consensus: string;
      files: string;
      hypotheses: string;
      directives: string;
      focus: string;
      nextSteps: string;
    };
    preservedCount: (count: number) => string;
  };
  collab: {
    noTeamTitle: string;
    noTeamBody: string;
    selectGroup: string;
    leadLabel: string;
    colTodo: string;
    colDoing: string;
    colDone: string;
    blockedTag: string;
    noTasksInCol: string;
    dependsOn: string;
    boardTitle: string;
    boardHint: string;
    emptyBoard: string;
    boardPlaceholder: string;
    post: string;
    postFailed: string;
    humanLabel: string;
  };
  kb: {
    globalTitle: string;
    globalSubtitle: string;
    projectTitle: string;
    projectSubtitle: string;
    searchPlaceholder: string;
    statusAll: string;
    statusActive: string;
    statusSuperseded: string;
    archivedStatus: string;
    collectionsTitle: string;
    createCollection: string;
    collectionName: string;
    collectionNamePlaceholder: string;
    collectionTierLabel: string;
    ingestDocument: string;
    documentCollectionLabel: string;
    documentTitle: string;
    documentTitlePlaceholder: string;
    documentVersionLabel: string;
    ingestModeNew: string;
    ingestModeRevise: string;
    selectTargetDocLabel: string;
    selectTargetDocPlaceholder: string;
    effectiveFromLabel: string;
    changeSummaryLabel: string;
    changeSummaryPlaceholder: string;
    noExistingDocsToRevise: string;
    documentContent: string;
    documentContentPlaceholder: string;
    importMarkdownFile: string;
    deleteDocument: string;
    deleteDocumentConfirm: string;
    needCollectionFirst: string;
    timelineTitle: (count: number) => string;
    emptyResults: string;
    inspectSource: string;
    effectiveWindow: string;
    untilPresent: string;
    revisionsCount: (count: number) => string;
    loadingExcerpt: string;
    excerptLoadFailed: string;
  };
  settings: {
    title: string;
    navGeneral: string;
    navProviders: string;
    permissionsNav: string;
    mcpNav: string;
    vaultLockedTitle: string;
    vaultLockedDesc: string;
    vaultCorruptTitle: string;
    vaultCorruptDesc: string;
    vaultRestartDaemon: string;
    navGlobalKb: string;
    appearanceLabel: string;
    appearanceHint: string;
    themeSystem: string;
    themeLight: string;
    themeDark: string;
    languageLabel: string;
    languageHint: string;
    langSystem: string;
    langZh: string;
    langEn: string;
    sendKeyLabel: string;
    sendKeyHint: string;
    sendEnter: string;
    sendModEnter: string;
    sendEnterShort: string;
    sendModEnterShort: string;
    providersGroupApi: string;
    providersGroupCli: string;
    providersGroupOauth: string;
    providerCustomName: string;
    providerOauthName: string;
    providerOauthDesc: string;
    baseUrlLabel: string;
    apiKeyLabel: string;
    apiKeyPlaceholderNew: string;
    apiKeyPlaceholderRotate: string;
    saveCredential: string;
    clearCredential: string;
    fetchModels: string;
    fetchingModels: string;
    fetchSuccess: (count: number, source: 'remote' | 'catalog') => string;
    fetchSuccessAndSaved: (count: number) => string;
    missingCredentialToggleWarn: string;
    modelsListTitle: string;
    noModelsYet: string;
    manualModelPlaceholder: string;
    addManualModel: string;
    modelSettingsTitle: (name: string) => string;
    maxContextLabel: string;
    sweetSpotLabel: string;
    maxOutputLabel: string;
    advancedParamsToggle: string;
    advancedParamsHint: string;
    contextSpecShort: (ctx: string) => string;
    advancedSpecSummary: (ctx: string, out: string) => string;
    trustDomainLabel: string;
    thinkingSupportLabel: string;
    thinkingNone: string;
    thinkingAlwaysOn: string;
    thinkingEffortLevels: string;
    thinkingTiersLabel: string;
    thinkingSupportHint: string;
    triggerPreview: (tokens: string) => string;
    bridgeOptInDesc: string;
    detectAndEnable: string;
    detecting: string;
    recheckBridge: string;
    bridgeModelLabel: string;
    bridgeEffortLabel: string;
    bridgeFallbackLabel: string;
    bridgeFallbackNone: string;
    clearFallback: string;
    bridgeSaveConfig: string;
    configured: string;
    notConfigured: string;
    verified: string;
    unverified: string;
    invalid: string;
    fromEnv: string;
    legacyHint: string;
    updateBaseUrl: string;
    searchModelsPlaceholder: string;
    removeModel: string;
    mcpTitle: string;
    mcpSubtitle: string;
    mcpEmpty: string;
    mcpEmptyHint: string;
    mcpAddServer: string;
    mcpName: string;
    mcpNamePlaceholder: string;
    mcpTransport: string;
    mcpCommand: string;
    mcpCommandPlaceholder: string;
    mcpArgs: string;
    mcpArgsPlaceholder: string;
    mcpUrl: string;
    mcpUrlPlaceholder: string;
    mcpTest: string;
    mcpTesting: string;
    mcpConnected: (count: number) => string;
    mcpFailed: string;
    mcpNotTested: string;
    customInstructionsLabel: string;
    customInstructionsDesc: string;
    customInstructionsPlaceholder: string;
    customInstructionsSaved: string;
    defaultExpandThinkingLabel: string;
    defaultExpandThinkingDesc: string;
    desktopNotificationsLabel: string;
    desktopNotificationsDesc: string;
    dataDirLabel: string;
    revealDataDir: string;
    thinkingSourceRemote: string;
    thinkingSourceCatalog: string;
    thinkingSourceManual: string;
    wireStandardChat: string;
    backToWorkbench: string;
    groupAppearance: string;
    groupConversation: string;
    groupDataUpdates: string;
    groupCredentials: string;
    groupExecutionMode: string;
    groupAutoAllow: string;
    groupCommandRules: string;
    groupMcpConfigured: string;
    groupContextBudget: string;
    groupReasoning: string;
    groupPrivacy: string;
  };
  projectSettings: {
    title: (name: string) => string;
    workspacePath: string;
    kbSectionTitle: string;
    renameProject: string;
    renameProjectPlaceholder: string;
    deleteProject: string;
    deleteProjectHint: string;
    deleteProjectConfirm: string;
    newProjectAgent: string;
  };
  citation: {
    titleFallback: (docId: string) => string;
    sourceExcerpt: string;
    noLocalExcerpt: string;
    versionLineage: (count: number) => string;
    citedBadge: string;
  };
  dialogs: {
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
  };
  updater: {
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
    downloadNow: string;
    restartToUpdate: string;
    restarting: string;
    autoDownloadLabel: string;
    autoDownloadDesc: string;
    releaseNotes: string;
    readOnlyVolumeHint: string;
    unavailableInWeb: string;
  };
  rightPanel: {
    workbenchToggle: string;
    panelToggle: string;
    diffToggleBadge: (count: number) => string;
    swarmToggleWorking: (count: number) => string;
    swarmToggleMembers: (count: number) => string;
    tabs: {
      newTab: string;
      swarm: string;
      diff: string;
      files: string;
      terminal: string;
      sideChat: string;
      preview: string;
      browser: string;
      inspector: string;
    };
    shortTabs: {
      newTab: string;
      swarm: string;
      diff: string;
      files: string;
      terminal: string;
      sideChat: string;
      preview: string;
      browser: string;
      inspector: string;
    };
    launcher: {
      omniboxPlaceholder: string;
      openHeading: string;
      moreActions: string;
      newTabButton: string;
      closeTab: string;
      matchingFiles: string;
      openUrlHint: (url: string) => string;
      noFileMatches: string;
    };
    swarm: {
      statusActive: string;
      statusCompleted: string;
      statusStopped: string;
      stopAll: string;
      stopping: string;
      statsSummary: (workers: number, maxWorkers: number, turns: number, tokens: string) => string;
      rosterTitle: string;
      noWorkers: string;
      workerStateWorking: string;
      workerStateWaiting: string;
      workerStateDone: string;
      workerStateStopped: string;
      workerStateError: string;
      boardTitle: string;
      emptyBoard: string;
      backToSwarm: string;
      loadingTranscript: string;
      emptyTranscript: string;
      roleLabel: string;
      worktreeBadge: string;
      emptySessionTitle: string;
      emptySessionHint: string;
    };
    resizeHandleLabel: string;
    closePanel: string;
    refresh: string;
    clear: string;
    diff: {
      notGitRepo: string;
      cleanTree: string;
      filesChanged: (count: number) => string;
      stagedBadge: string;
      untrackedBadge: string;
      expandFullPatch: (lines: number) => string;
      collapsePatch: string;
      branchLabel: string;
      changedFilesTitle: string;
      toggleFilesPane: string;
    };
    files: {
      filterPlaceholder: string;
      emptyTree: string;
      backToTree: string;
      copyPath: string;
      copiedPath: string;
      copyContent: string;
      copiedContent: string;
      wrapLines: string;
      linesCount: (count: number) => string;
      closeTab: string;
      openTabsLabel: string;
      binaryFile: string;
      truncatedNotice: string;
      loading: string;
      viewSource: string;
      viewPreview: string;
      toggleTree: string;
      changedFilesSection: string;
      allFilesSection: string;
      emptyOpenFileTitle: string;
      emptyOpenFileHint: string;
    };
    terminal: {
      cwdLabel: string;
      placeholder: string;
      run: string;
      emptyHint: string;
      exitCode: (code: number | null) => string;
      timedOut: string;
      connecting: string;
      exited: (code: number | null) => string;
      restart: string;
      webFallbackNotice: string;
    };
    sideChat: {
      subtitle: string;
      placeholder: string;
      send: string;
      emptyHint: string;
      insertToMain: string;
      thinking: string;
    };
    preview: {
      urlPlaceholder: string;
      reload: string;
      openExternal: string;
      emptyTitle: string;
      emptyHint: string;
      blockedHint: string;
    };
    browser: {
      back: string;
      forward: string;
      reload: string;
      devtools: string;
      urlPlaceholder: string;
      openExternal: string;
      emptyTitle: string;
      emptyHint: string;
      nativeHiddenResizing: string;
    };
  };
  accountSync: {
    title: string;
    optionalDescription: string;
    oauthOpening: string;
    oauthPrompt: string;
    oauthReopen: string;
    oauthCodePlaceholder: string;
    oauthVerifying: string;
    oauthComplete: string;
    orEmailDivider: string;
    emailLabel: string;
    emailCodeLabel: string;
    usePassword: string;
    useEmailCode: string;
    sendCode: string;
    sendingCode: string;
    codeSentNotice: string;
    devCodeLabel: (code: string) => string;
    passwordLabel: string;
    passwordPlaceholder: string;
    signInOrCreate: string;
    signingIn: string;
    selfHostedServerTitle: string;
    selfHostedServerHint: string;
    signOut: string;
    signingOut: string;
    e2eeTitle: string;
    e2eeReady: string;
    e2eeLocked: string;
    e2eePassphraseHint: string;
    e2eePassphrasePlaceholder: string;
    unlockAndSync: string;
    unlocking: string;
    unlockedNotice: string;
    syncedNotice: string;
    e2eeActiveLabel: string;
    lastSyncedAt: (time: string) => string;
    deltaLiveCursor: (seq: number) => string;
    deltaOutboxPending: (count: number) => string;
    clockOffsetLabel: (ms: number) => string;
    syncNow: string;
    syncing: string;
    lanPairingTitle: string;
    lanPairingSubtitle: string;
    lanPairingQrAlt: string;
    lanPairingCopyCode: string;
    lanPairingCopyAddress: string;
    lanPairingCopied: string;
    lanPairingUnavailableHint: string;
    cloudQrPairingTitle: string;
    cloudQrPairingSubtitle: string;
    cloudQrPairingAlt: string;
    cloudQrPairingLoading: string;
    cloudQrPairingRefresh: string;
    cloudQrPairingGenerate: string;
    cloudQrPairingCopyLink: string;
    cloudQrPairingCopied: string;
    cloudQrPairingExpiresAt: (time: string) => string;
    cloudQrPairingError: string;
    devicesSectionTitle: (count: number) => string;
    relayConnected: string;
    relayConnecting: string;
    relayLocalOnly: string;
    deviceNameLabel: string;
    hostRelayToggleTitle: string;
    hostRelayToggleDesc: string;
    noOtherDevices: string;
    thisDeviceTag: string;
    online: string;
    offline: string;
    lastActiveJustNow: string;
    lastActiveMinutesAgo: (minutes: number) => string;
    lastActiveHoursAgo: (hours: number) => string;
    lastActiveDaysAgo: (days: number) => string;
    revokeDevice: string;
    revokingDevice: string;
    deviceRevokedNotice: (name: string) => string;
    hostNodeFallback: string;
    clientDeviceFallback: string;
    platforms: Record<CloudDevicePlatform, string>;
  };
}

const ZH_CN: Messages = {
  common: {
    close: '关闭',
    cancel: '取消',
    save: '保存',
    saving: '保存中…',
    delete: '删除',
    rename: '重命名',
    copy: '复制',
    copied: '已复制',
    refresh: '刷新',
    refreshing: '检测中…',
    enable: '启用',
    disable: '停用',
    enabled: '已启用',
    disabled: '未启用',
    ready: '已就绪',
    unavailable: '不可用',
    quotaExhausted: '本周额度已满（自动切换备用模型）',
    untitledChat: '新对话',
    expand: '展开',
    collapse: '收起',
    comingSoon: '敬请期待'
  },
  topbar: {
    toggleSidebar: '切换侧边栏',
    pendingApprovalCount: (count) => `${count} 项待确认`,
    viewSwitcherLabel: '对话或协作视图'
  },
  daemon: {
    daemonErrorTitle: '本地引擎未能启动',
    daemonErrorDetail: 'Fugue 无法连接本地运行引擎，请检查下方诊断信息后重启引擎。',
    daemonRestart: '重启引擎',
    daemonRetrying: '正在重启引擎…'
  },
  sidebar: {
    newChat: '新对话',
    chatsSection: '对话',
    projectsSection: '项目',
    addProject: '添加本地项目',
    newProjectAgent: '在此项目新建 Agent',
    draftAgent: '新 Agent（草稿）',
    emptyProjectHint: '新建 Agent',
    projectSettings: '项目设置与知识库',
    noProjects: '添加本地项目',
    emptyChats: '暂无对话',
    teamBadge: (count) => `${count} 人协作`,
    leadRole: '主控',
    settings: '设置',
    noModelStatus: '未配置模型',
    connectionLost: '连接已中断',
    retryConnection: '重试',
    daemonOffline: '引擎已离线',
    restartDaemon: '重启',
    renameChat: '重命名',
    deleteChat: '删除对话',
    moreActions: '更多操作',
    pinChat: '置顶对话',
    unpinChat: '取消置顶',
    copyAgentId: '复制 Agent ID',
    agentIdCopied: '已复制 Agent ID',
    copyChatTitle: '复制对话标题',
    chatTitleCopied: '已复制对话标题',
    forkChat: '分叉新对话',
    filterChatsPlaceholder: '筛选对话…',
    clearFilter: '清除筛选',
    noFilteredChats: '未找到匹配的对话',
    dirtyWorktreeDeleteTitle: '检测到未保存的 Worktree 改动',
    dirtyWorktreeDeleteDesc: (branch) =>
      branch
        ? `分支 ${branch} 的独立 Worktree 中存在尚未提交或尚未合并的本地代码，请选择处理方式：`
        : '该对话关联的独立 Worktree 中存在尚未提交或尚未合并的本地代码，请选择处理方式：',
    dirtyWorktreeFilesSummary: (dirtyCount, untrackedCount, unmergedCount) => {
      const parts: string[] = [];
      if (dirtyCount > 0) parts.push(`${dirtyCount} 个已修改文件`);
      if (untrackedCount > 0) parts.push(`${untrackedCount} 个未跟踪文件`);
      if (unmergedCount > 0) parts.push(`${unmergedCount} 个未合并提交`);
      return parts.join(' · ');
    },
    dirtyWorktreeUninspectable: '无法检查该 Worktree 的 Git 状态，默认按存在未保存改动保护。',
    keepWorktreeDeleteChat: '仅删除对话（保留代码）',
    discardWorktreeDeleteChat: '彻底删除并丢弃改动'
  },
  stage: {
    setupTitle: '连接你的第一个模型',
    setupDesc: '接入 API 密钥，或在设置中手动启用本地 Codex CLI / OpenCode 后即可开始对话。',
    setupCta: '配置模型提供商',
    idleTitle: '选择一个对话，或从左侧开始',
    startNewWork: '开始新的工作',
    idleNewChat: '新建对话',
    idleAddProject: '打开本地项目',
    needModelBanner: '请先启用至少一个模型，随后即可开始对话。',
    draftReadyTitle: '新对话',
    draftReadySubtitle: '可先选择归属项目与分支，发出第一条消息即创建对话。',
    projectDraftHeading: (projectName) => `在 ${projectName} 开始新任务`,
    createsAgentOnFirstMessage: '发送首条消息后创建新 Agent',
    localFolderTag: '非 Git 目录',
    standaloneDraftTitle: '新对话',
    standaloneDraftSubtitle: '临时问答、方案讨论或快速起草；可在下方随时关联本地项目。',
    projectDraftBreadcrumb: '新 Agent 草稿',
    standaloneDraftBreadcrumb: '新对话草稿',
    sidebarDraftAgent: '新 Agent（草稿）',
    projectStarters: {
      exploreProject: {
        title: '快速熟悉项目架构',
        prompt: '请快速熟悉当前项目：梳理目录结构、核心技术栈、主要模块职责以及本地运行与测试方式。'
      },
      reviewRecentChanges: {
        title: '查看近期代码改动',
        prompt: '请检查当前仓库的 Git 状态与近期提交记录，总结最近正在进行的工作与潜在风险。'
      },
      diagnoseBug: {
        title: '排查问题或定位 Bug',
        prompt: '帮我定位并修复一个问题：'
      },
      planFeature: {
        title: '规划并实现新功能',
        prompt: '帮我规划并实现以下需求：'
      }
    },
    standaloneStarters: {
      compareArchitectures: {
        title: '架构与方案权衡',
        prompt: '帮我对比以下技术方案的利弊与选型建议：'
      },
      reviewRefactor: {
        title: '代码评审与重构建议',
        prompt: '请帮我评审以下代码的潜在问题并给出重构建议：'
      },
      explainError: {
        title: '解释一段报错或日志',
        prompt: '帮我分析以下报错或日志的根因与修复方向：'
      }
    }
  },
  chat: {
    viewChat: '对话',
    viewTeam: (done, total) => `协作任务 ${done}/${total}`,
    isolatedBranch: (branch) => `独立分支 · ${branch}`,
    branchBadge: (branch) => branch,
    inspectorBtn: '透视',
    inspectorBtnActive: '透视',
    standaloneLabel: '对话',
    you: '你',
    streaming: '回复中',
    thinkingSummary: (chars) => `思考过程（${chars} 字）`,
    statusConnecting: '正在连接模型…',
    statusThinking: '正在深度思考…',
    statusResponding: '正在生成回复…',
    statusRunningTool: (toolName) => `正在执行 ${toolName}…`,
    toolRunning: '正在调用工具…',
    errorTitle: '请求未完成',
    credentialErrorTitle: '尚未配置模型 API 密钥',
    missingKeyErrorTitle: '尚未配置模型 API 密钥',
    authRejectedErrorTitle: 'API 密钥鉴权失败',
    openProviderSettings: '前往配置密钥',
    retryPrompt: '重试',
    abortedNotice: '已停止本次生成',
    previousTurnRunningError: '当前对话已有回复正在生成，请等待完成或先停止。',
    unknownModelError: '模型请求失败，未返回详细错误信息。',
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} 暂不可用或额度已满，已自动切至 ${toModel} 继续${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `代码改动（${count}）`,
    turnMinimapLabel: '对话轮次导航',
    turnCount: (n) => `${n} 轮`,
    jumpToTurn: (i) => `跳转到第 ${i} 轮`,
    emptyPromptFallback: '（空消息）',
    copyMessage: '复制',
    copiedMessage: '已复制',
    forkFromHere: '从此处分叉',
    undoToHere: '撤回到此处并重新编辑',
    copyAgentId: '复制 Agent ID',
    agentIdCopied: '已复制 Agent ID',
    loadEarlierMessages: (count) => `加载更早的 ${count} 条消息`,
    findInChatPlaceholder: '在对话中查找…',
    findPrevious: '上一个匹配',
    findNext: '下一个匹配'
  },
  composer: {
    placeholderEnter: '给当前 Agent 发消息…',
    placeholderModEnter: '给当前 Agent 发消息…（⌘/Ctrl+Enter 发送）',
    draftPlaceholderEnter: '输入第一条消息开始新对话…',
    draftPlaceholderModEnter: '输入第一条消息开始新对话…（⌘/Ctrl+Enter 发送）',
    workingSteerPlaceholder: '运行中 · 输入内容可直接插话引导…',
    attachImages: '添加图片',
    removeAttachment: '移除图片',
    maxAttachmentsHint: (max) => `单条消息最多附加 ${max} 张图片`,
    visionUnsupportedHint: '当前模型未声明支持视觉输入，附加图片可能会被忽略或报错。',
    fileMentionEmpty: '未找到匹配的工作区文件',
    restorePreviousDraft: '恢复原草稿',
    dismissPreviousDraft: '忽略',
    noModelsHint: '尚未启用可用模型，请前往模型提供商配置',
    goToSettings: '前往配置',
    modelAndEffort: '切换模型',
    noModelOption: '请先在设置中启用模型',
    effortPrefix: '思考',
    alwaysThinkingBadge: '深度思考',
    alwaysThinkingTooltip: '该模型固定开启深度思考，不支持强度档位调节',
    projectLabel: '归属项目',
    noProjectOption: '无项目',
    addProjectOption: '+ 添加本地项目…',
    branchLabel: '分支',
    checkingGit: '检测仓库…',
    worktreeToggle: '分支隔离',
    worktreeActive: '已开启独立分支隔离（Git Worktree）',
    worktreeDraftTooltip: '基于所选分支创建独立 Git Worktree，与主目录代码互不干扰',
    contextRingTitle: (pct, used, limit) =>
      `上下文已用 ${pct}%（${used} / 触发点 ${limit}）· 点击展开透视`,
    send: '发送',
    steer: '插话引导',
    stop: '停止生成',
    quickCommandsLabel: '快捷指令',
    slashTeamHint: '/team 让当前项目内的 Agent 结组协作',
    slashSwarmHint: '/swarm 开启蜂群模式，自主派生多位专家并行协作',
    slashNewHint: '/new 开启一个新对话',
    projectionHint: '超出所选模型阈值，发送时将无损投影压缩视图，原历史完整保留。',
    swarmToggle: '蜂群',
    swarmTooltip: '蜂群协作模式：允许主控派生多个并行子 Agent 协同完成复杂任务（多模型并行会增加 Token 消耗）',
    choiceBlockedPlaceholder: '直接在下方输入你的回答或新指令，或在上方点选…',
    engineGroupLocalAcp: '原厂智能体 · 本机订阅',
    engineGroupRemoteDevices: '我的其他在线设备',
    engineGroupDirectApi: 'API 直连模型',
    subscriptionBadge: '订阅',
    quotaFallbackBadge: '配额已满 · 已回退',
    engineHandoffStatus: (engineLabel: string) => `已无缝接力上下文至 ${engineLabel}`,
    remoteDeviceStatus: (deviceLabel: string) => `已切换至远程设备：${deviceLabel}`
  },
  choice: {
    regionLabel: '互动选择',
    singleHint: '单选',
    multiHint: '可多选',
    customInputPlaceholder: '其他 / 自定义补充…',
    skip: '跳过',
    confirm: '确认选择',
    submitting: '提交中…',
    selectedPrefix: '已选择：',
    skippedLabel: '已跳过选择'
  },
  approval: {
    title: '操作确认',
    requestedBy: (agentName) => `${agentName} 请求执行：`,
    viewArgs: '查看完整参数',
    feedbackPlaceholder: '拒绝时可补充修改要求（可选）…',
    approve: '允许执行',
    reject: '拒绝',
    switchToAgent: '查看该成员',
    allowOnce: '批准一次',
    alwaysAllowSession: '本会话始终允许',
    decline: '拒绝',
    addNote: '附带说明…',
    hideNote: '收起说明',
    notePlaceholder: '补充修改方向或拒绝原因，Enter 拒绝并反馈…',
    argsToggle: '参数',
    runCommandTitle: '请求运行终端命令',
    editFileTitle: '请求修改文件',
    writeFileTitle: '请求写入文件',
    genericActionTitle: (toolName) => `请求执行 ${toolName}`,
    composerBlockedPlaceholder: '直接输入新指令可插话改向，或处理上方确认…',
    blocklistHint: '命中高危拦截规则，仅支持单次确认'
  },
  tools: {
    processingOutput: '正在整理结果…',
    runningStep: '正在执行操作…',
    stepsSummary: (count, summary, durationText) =>
      `已执行 ${count} 步操作${summary ? `（${summary}）` : ''}${durationText ? ` · ${durationText}` : ''}`,
    verbs: {
      list_dir: '列出目录',
      find_files: '查找文件',
      read_file: '读取文件',
      search_files: '搜索代码',
      edit_file: '编辑文件',
      write_file: '写入文件',
      run_shell: '运行命令',
      web_search: '联网搜索',
      web_fetch: '读取网页',
      open_url: '打开链接',
      ask_user_choice: '向你确认',
      recall_session_history: '检索历史',
      swarm_spawn_worker: '派生蜂群成员',
      swarm_post_board: '发送公告板消息',
      swarm_read_board: '读取公告板',
      swarm_wait_board: '等待成员回复',
      swarm_status: '查看蜂群状态',
      swarm_retire_worker: '结束蜂群成员',
      generic: (toolName) => `调用 ${toolName}`
    },
    matchesCount: (count) => `${count} 个匹配`,
    noOutput: '无输出',
    stepFailed: '执行失败'
  },
  permissions: {
    title: '权限与安全',
    subtitle: '控制 Agent 执行终端命令与编辑工作区文件时的审批策略，修改后即时生效',
    defaultModeLabel: '默认执行模式',
    selectorAriaLabel: '执行权限模式',
    modes: {
      auto: {
        label: '智能自动',
        shortLabel: '智能自动',
        description: '自动放行只读命令与工作区文件编辑，其余终端命令请求确认'
      },
      ask: {
        label: '每次审批',
        shortLabel: '每次审批',
        description: '每次文件写入与终端命令均需确认'
      },
      full_auto: {
        label: '完全自主',
        shortLabel: '完全自主',
        description: '自动执行工作区内全部操作（仍拦截高危指令）'
      }
    },
    fullAutoCaution:
      '「完全自主」模式将自动执行工作区内的绝大多数终端命令与文件修改；下方高危拦截规则仍保持生效。',
    defaultTag: '默认',
    openPermissionSettings: '权限与安全设置…',
    workspaceWriteLabel: '工作区文件编辑',
    workspaceWriteDesc: '在「智能自动」模式下自动放行当前项目目录内的文件创建与编辑',
    workspaceWriteDisabledAsk: '「每次审批」模式下所有写入均需确认',
    workspaceWriteDisabledFull: '「完全自主」模式下已默认允许',
    safeShellLabel: '只读检查命令自动放行',
    safeShellDesc: '自动放行无副作用的只读命令（如 ls、git status/diff/log、cat、rg、find）',
    safeShellDisabledAsk: '「每次审批」模式下所有终端命令均需确认',
    safeShellDisabledFull: '「完全自主」模式下已默认允许',
    allowedPrefixesLabel: '允许的命令前缀白名单',
    allowedPrefixesDesc: '在「智能自动」模式下自动放行匹配以下前缀的单个命令（不含高危规则或串联写操作）',
    allowedPrefixesPlaceholder: '如：pnpm test, git fetch, pytest…',
    allowedPrefixesEmpty: '暂无自定义白名单前缀',
    deniedPatternsLabel: '高危拦截规则',
    deniedPatternsDesc: '匹配以下片段的命令永不自动放行（即便开启「完全自主」或会话允许）',
    deniedPatternsPlaceholder: '添加禁止自动放行的命令片段…',
    deniedPatternsEmpty: '暂无拦截规则',
    resetDefaults: '恢复默认',
    addRule: '添加',
    removeRule: '移除规则'
  },
  inspector: {
    title: '上下文透视',
    subtitle: '查看当前 Agent 的记忆占用、缓存命中与请求详情',
    empty: '当前对话还没有模型调用记录，发出第一条消息后即可查看实时占用与缓存命中率。',
    tabMemory: '上下文与记忆',
    tabRequest: '缓存与请求',
    tabTrace: '轮次记录',
    contextBudget: '当前上下文占用',
    usedOfTrigger: (used, trigger) => `已用 ${used} / 自动压缩触发点 ${trigger}`,
    headroom: '距离触发余量',
    overflowLabel: '超出触发点',
    calibration: '估算校准系数',
    compactionHistory: '记忆压缩记录',
    compactionHistoryLabel: '选择压缩记录',
    noCompactions: '尚未触发自动压缩。',
    compactionGen: (prev, next) => `第 ${prev ?? 0} → ${next} 代`,
    tokensSaved: (before, after) => `${before} → ${after} tokens`,
    cacheHit: '前缀缓存命中率',
    cacheRead: '缓存读取',
    cacheWrite: '缓存写入',
    ttft: '首字耗时',
    latencyLabel: '总耗时',
    outputTokens: '输出 Tokens',
    reasoningTokensLabel: '思考 Tokens',
    tokensIn: '输入',
    tokensOut: '输出',
    breakpoints: '缓存断点',
    rawRequest: '脱敏请求原文',
    copyJson: '复制 JSON',
    copiedJson: '已复制',
    copyFullJson: '复制完整 JSON',
    expandFullJson: (bytesLabel) => `展开全部（${bytesLabel}）`,
    collapseJson: '收起预览',
    noRequestSnapshot: '本轮暂无请求记录。',
    turnTimeline: '调用轮次',
    turnLabel: (seq) => `第 ${seq} 次调用`,
    inspectingTurnBadge: (seq) => `当前查看 · 第 ${seq} 次调用`,
    slotNames: {
      goal: '1. 核心目标与约束',
      consensus: '2. 已达成方案共识',
      files: '3. 已修改文件清单',
      hypotheses: '4. 已排除的问题与修复',
      directives: '5. 用户关键要求原文',
      focus: '6. 当前聚焦任务',
      nextSteps: '7. 待执行下一步'
    },
    preservedCount: (count) => `${count} 条原样保留`
  },
  collab: {
    noTeamTitle: '当前没有协作小组',
    noTeamBody: '各 Agent 默认独立工作。在项目对话中直接让它协作，即可按需组建任务小组。',
    selectGroup: '切换协作小组',
    leadLabel: '负责人',
    colTodo: '待办',
    colDoing: '进行中',
    colDone: '已完成',
    blockedTag: '阻塞',
    noTasksInCol: '暂无任务',
    dependsOn: '依赖',
    boardTitle: '小组沟通记录',
    boardHint: '仅唤醒被 @点名 的成员',
    emptyBoard: '暂无小组沟通记录，可在下方发言或 @某位成员。',
    boardPlaceholder: '在小组内发言或 @某位成员…',
    post: '发送',
    postFailed: '发送失败，请稍后重试。',
    humanLabel: '你'
  },
  kb: {
    globalTitle: '全局知识库',
    globalSubtitle: '跨所有项目与对话共享，自动追踪文档修订版本',
    projectTitle: '项目专属知识库',
    projectSubtitle: '仅对当前项目下的 Agent 生效',
    searchPlaceholder: '搜索文档标题、编号或变更摘要…',
    statusAll: '全部版本',
    statusActive: '现行有效',
    statusSuperseded: '已被修订',
    archivedStatus: '已归档',
    collectionsTitle: '知识集合',
    createCollection: '新建知识集合',
    collectionName: '集合名称',
    collectionNamePlaceholder: '例如：架构规范、产品文档…',
    collectionTierLabel: '默认权限级别',
    ingestDocument: '导入文档',
    documentCollectionLabel: '目标集合',
    documentTitle: '文档标题',
    documentTitlePlaceholder: '例如：接口安全规范 v1',
    documentVersionLabel: '版本号',
    ingestModeNew: '新建文档',
    ingestModeRevise: '修订已有文档',
    selectTargetDocLabel: '选择要修订的文档',
    selectTargetDocPlaceholder: '请选择同谱系文档…',
    effectiveFromLabel: '生效日期',
    changeSummaryLabel: '变更说明（可选）',
    changeSummaryPlaceholder: '简述本次修订的核心变化…',
    noExistingDocsToRevise: '当前集合中尚无可修订的文档',
    documentContent: '文档正文（支持 Markdown / 纯文本）',
    documentContentPlaceholder: '粘贴文档内容，或点击右上角按钮导入本地文件…',
    importMarkdownFile: '从本地导入文件',
    deleteDocument: '删除文档',
    deleteDocumentConfirm: '确认删除',
    needCollectionFirst: '请先创建一个知识集合，再导入文档。',
    timelineTitle: (count) => `文档版本演变（${count}）`,
    emptyResults: '暂无匹配的文档。',
    inspectSource: '查看原文',
    effectiveWindow: '生效时间',
    untilPresent: '至今',
    revisionsCount: (count) => `${count} 个版本`,
    loadingExcerpt: '正在加载原文片段…',
    excerptLoadFailed: '加载原文片段失败'
  },
  settings: {
    title: '设置',
    navGeneral: '通用',
    navProviders: '模型提供商',
    permissionsNav: '权限与安全',
    mcpNav: 'MCP 工具扩展',
    vaultLockedTitle: '密钥保险箱已锁定',
    vaultLockedDesc:
      '系统钥匙串当前被锁定或拒绝访问。已禁止覆盖写入凭证以保护磁盘上已有的加密密钥，请解锁系统钥匙串后重启守护进程重试。',
    vaultCorruptTitle: '密钥保险箱完整性校验失败',
    vaultCorruptDesc:
      '磁盘上的加密凭证文件未能通过认证校验。已禁止覆盖写入以防止数据丢失，请检查备份或重启守护进程。',
    vaultRestartDaemon: '重启守护进程重试解锁',
    navGlobalKb: '全局知识库',
    appearanceLabel: '外观主题',
    appearanceHint: '默认跟随系统的浅色 / 深色外观自动切换',
    themeSystem: '跟随系统',
    themeLight: '浅色',
    themeDark: '深色',
    languageLabel: '界面语言',
    languageHint: '默认跟随操作系统语言',
    langSystem: '跟随系统',
    langZh: '简体中文',
    langEn: 'English',
    sendKeyLabel: '发送快捷键',
    sendKeyHint: '已开启中文输入法选词防误发保护',
    sendEnter: 'Enter 发送 · Shift+Enter 换行',
    sendModEnter: '⌘/Ctrl+Enter 发送 · Enter 换行',
    sendEnterShort: 'Enter 发送',
    sendModEnterShort: '⌘/Ctrl+Enter',
    providersGroupApi: 'API 接口',
    providersGroupCli: '本地 CLI',
    providersGroupOauth: '账号授权',
    providerCustomName: '自定义兼容接口',
    providerOauthName: '官方 OAuth 登录',
    providerOauthDesc: '即将支持直接通过官方账号 OAuth 登录 ChatGPT / Claude 等服务。',
    baseUrlLabel: 'Base URL',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: '粘贴 API Key…',
    apiKeyPlaceholderRotate: '输入新 Key 替换当前密钥（本地加密保存）…',
    saveCredential: '保存密钥',
    clearCredential: '清除',
    fetchModels: '拉取模型',
    fetchingModels: '拉取中…',
    fetchSuccess: (count, source) =>
      source === 'remote' ? `已从接口拉取 ${count} 个模型` : `已加载内置列表 ${count} 个模型`,
    fetchSuccessAndSaved: (count) => `已拉取 ${count} 个模型，并自动保存了当前 API 密钥`,
    missingCredentialToggleWarn: '该提供商尚未保存 API Key，请先输入并保存密钥后再发起对话。',
    modelsListTitle: '可用模型',
    noModelsYet: '点击「拉取模型」获取列表，或在下方手动添加模型 ID。',
    manualModelPlaceholder: '手动输入模型 ID（如 deepseek-chat）…',
    addManualModel: '添加',
    modelSettingsTitle: (name) => `模型参数 · ${name}`,
    maxContextLabel: '最大上下文窗口',
    sweetSpotLabel: '有效上下文上限',
    maxOutputLabel: '单次最大输出上限',
    advancedParamsToggle: '高级参数',
    advancedParamsHint: '拉取模型时已自动同步接口上限；仅在私有中转未返回时需手动修正。',
    contextSpecShort: (ctx) => `${ctx} 上下文`,
    advancedSpecSummary: (ctx, out) => `${ctx} 窗口 · ${out} 输出`,
    trustDomainLabel: '数据隐私与知识库权限',
    thinkingSupportLabel: '思考能力',
    thinkingNone: '不支持',
    thinkingAlwaysOn: '固定开启',
    thinkingEffortLevels: '多档调节',
    thinkingTiersLabel: '可用思考档位',
    thinkingSupportHint: '拉取模型时会自动同步官方思考配置；中转或自定义模型可在此校准。',
    triggerPreview: (tokens) => `接近 ${tokens} tokens 时自动触发增量压缩`,
    bridgeOptInDesc:
      '默认关闭，Fugue 不会在后台自动扫描本机环境。点击下方按钮后才会检测安装状态并启用。',
    detectAndEnable: '检测并启用',
    detecting: '检测中…',
    recheckBridge: '重新检测',
    bridgeModelLabel: '默认模型 ID',
    bridgeEffortLabel: '默认思考深度',
    bridgeFallbackLabel: '周额度用尽时自动回退模型',
    bridgeFallbackNone: '不回退（仅提示）',
    clearFallback: '不回退（仅提示）',
    bridgeSaveConfig: '保存配置',
    configured: '已配置',
    notConfigured: '未配置',
    verified: '已验证',
    unverified: '未验证',
    invalid: '密钥无效',
    fromEnv: '环境变量',
    legacyHint: '检测到旧版密钥槽位，建议点击「拉取模型」验证或清除后重新保存。',
    updateBaseUrl: '保存 Base URL',
    searchModelsPlaceholder: '筛选模型名称或 ID…',
    removeModel: '移除模型',
    mcpTitle: 'MCP 工具扩展',
    mcpSubtitle: '连接本地 stdio 或远程 HTTP MCP 服务，扩展项目 Agent 可调用的外部工具',
    mcpEmpty: '尚未配置 MCP 工具服务',
    mcpEmptyHint: '在下方添加标准 stdio 命令或 HTTP 端点，启用后将自动挂载至项目 Agent。',
    mcpAddServer: '添加服务',
    mcpName: '服务名称',
    mcpNamePlaceholder: '例如：filesystem、postgres、github',
    mcpTransport: '传输方式',
    mcpCommand: '启动命令',
    mcpCommandPlaceholder: '例如：npx',
    mcpArgs: '命令参数',
    mcpArgsPlaceholder: '例如：-y @modelcontextprotocol/server-github',
    mcpUrl: '服务地址',
    mcpUrlPlaceholder: 'https://mcp.example.com/sse',
    mcpTest: '测试',
    mcpTesting: '测试中…',
    mcpConnected: (count) => `已连接 · ${count} 个工具`,
    mcpFailed: '连接失败',
    mcpNotTested: '未检测',
    customInstructionsLabel: '全局个人指令',
    customInstructionsDesc: '自动附加到所有原生模型对话的系统上下文中（例如偏好语言、代码风格或回答要求）',
    customInstructionsPlaceholder: '例如：优先使用简洁中文回答；修改 TypeScript 时严格遵守类型安全…',
    customInstructionsSaved: '已保存',
    defaultExpandThinkingLabel: '思考过程默认展开',
    defaultExpandThinkingDesc: '开启后，模型推理完成后仍保持思考过程面板展开，方便直接审阅推理链',
    desktopNotificationsLabel: '后台审批与完成通知',
    desktopNotificationsDesc: '窗口位于后台时，在需要操作确认或长任务完成时发送系统提醒',
    dataDirLabel: '数据与诊断',
    revealDataDir: '在访达中打开数据目录',
    thinkingSourceRemote: '接口直出',
    thinkingSourceCatalog: '官方规范匹配',
    thinkingSourceManual: '手动校准',
    wireStandardChat: '常规对话',
    backToWorkbench: '返回工作台',
    groupAppearance: '外观与交互',
    groupConversation: '对话与推理',
    groupDataUpdates: '数据与更新',
    groupCredentials: '连接凭证',
    groupExecutionMode: '执行模式',
    groupAutoAllow: '自动放行策略',
    groupCommandRules: '命令规则',
    groupMcpConfigured: '已配置服务',
    groupContextBudget: '上下文预算',
    groupReasoning: '思考与推理能力',
    groupPrivacy: '数据隐私与知识库权限'
  },
  projectSettings: {
    title: (name) => `项目设置 · ${name}`,
    workspacePath: '项目目录',
    kbSectionTitle: '项目专属知识库',
    renameProject: '项目名称',
    renameProjectPlaceholder: '输入新的项目名称',
    deleteProject: '移除此项目',
    deleteProjectHint: '仅从 Fugue 列表中移除项目记录并清理其会话与 worktree，不会删除磁盘上的本地目录。',
    deleteProjectConfirm: '确认移除项目',
    newProjectAgent: '在此项目新建 Agent'
  },
  citation: {
    titleFallback: (docId) => `引用溯源 · ${docId}`,
    sourceExcerpt: '引用原文',
    noLocalExcerpt: '该片段暂未缓存在本地，连接后可读取完整章节。',
    versionLineage: (count) => `历史版本（共 ${count} 版）`,
    citedBadge: '当前引用'
  },
  dialogs: {
    openProjectTitle: '添加本地项目',
    openProjectSubtitle: '关联本地代码目录，独立管理该项目的 Agent、文件权限与专属知识库。',
    projectNameLabel: '项目名称（可选）',
    projectNamePlaceholder: '留空则默认使用文件夹名',
    folderPathLabel: '本地目录路径',
    folderPathPlaceholder: '~/Projects/my-app',
    folderPathHint: '支持绝对路径或以 ~/ 开头的本地目录路径。',
    openProjectSubmit: '添加项目',
    openingProject: '添加中…',
    pickFromOs: '选择本地文件夹…'
  },
  updater: {
    sectionTitle: '软件更新',
    currentVersion: (version) => `当前版本 v${version}`,
    checkNow: '检查更新',
    checking: '正在检查更新…',
    upToDate: '已是最新版本',
    upToDateToast: (version) =>
      version ? `当前已是最新版本 v${version}` : '当前已是最新版本',
    checkFailedToast: '检查更新失败',
    toastOk: '好',
    toastRetry: '重试',
    available: (version) => `发现新版本 v${version}`,
    downloading: (version, percent) =>
      percent !== undefined ? `正在下载 v${version} (${percent}%)` : `正在下载 v${version}…`,
    readyTitle: (version) => `v${version} 已就绪，重启即可完成更新`,
    readySidebarCta: (version) => `v${version} 已就绪 · 重启并更新`,
    availableSidebarCta: (version) => `下载新版本 v${version}`,
    downloadNow: '下载更新',
    restartToUpdate: '立即重启并更新',
    restarting: '正在安装并重启…',
    autoDownloadLabel: '后台自动下载更新',
    autoDownloadDesc: '检测到新版本时在后台静默下载，准备好后再由你决定何时重启安装',
    releaseNotes: '更新说明',
    readOnlyVolumeHint:
      '当前正在只读磁盘映像中运行。请先将 Fugue.app 拖入「应用程序」文件夹后，再使用应用内自动更新。',
    unavailableInWeb: '应用内自动更新仅在桌面客户端中可用。'
  },
  rightPanel: {
    workbenchToggle: '工作台',
    panelToggle: '辅助面板',
    diffToggleBadge: (count) => `变更 ${count}`,
    swarmToggleWorking: (count) => `蜂群 · ${count} 运行中`,
    swarmToggleMembers: (count) => `蜂群 · ${count} 成员`,
    tabs: {
      newTab: '新标签页',
      swarm: '蜂群',
      diff: '变更',
      files: '文件',
      terminal: '终端',
      sideChat: '子对话',
      preview: '页面',
      browser: '页面',
      inspector: '透视'
    },
    shortTabs: {
      newTab: '新标签页',
      swarm: '蜂群',
      diff: '变更',
      files: '文件',
      terminal: '终端',
      sideChat: '子对话',
      preview: '页面',
      browser: '页面',
      inspector: '透视'
    },
    launcher: {
      omniboxPlaceholder: '搜索文件或输入 URL',
      openHeading: '打开',
      moreActions: '更多面板',
      newTabButton: '新建标签页',
      closeTab: '关闭标签页',
      matchingFiles: '匹配的文件',
      openUrlHint: (url) => `在页面标签中打开 ${url}`,
      noFileMatches: '没有匹配的文件'
    },
    swarm: {
      statusActive: '运行中',
      statusCompleted: '已完成',
      statusStopped: '已停止',
      stopAll: '全部停止',
      stopping: '停止中…',
      statsSummary: (workers, maxWorkers, turns, tokens) =>
        `${workers}/${maxWorkers} 成员 · ${turns} 轮 · ${tokens} tokens`,
      rosterTitle: '蜂群成员',
      noWorkers: '主控尚未派生子成员',
      workerStateWorking: '工作中',
      workerStateWaiting: '休眠',
      workerStateDone: '已完成',
      workerStateStopped: '已停止',
      workerStateError: '异常',
      boardTitle: '协作公告板',
      emptyBoard: '暂无公告板消息',
      backToSwarm: '返回蜂群',
      loadingTranscript: '正在加载成员记录…',
      emptyTranscript: '该成员暂无对话记录',
      roleLabel: '职责',
      worktreeBadge: '独立分支',
      emptySessionTitle: '暂无蜂群会话',
      emptySessionHint: '在底部开启「蜂群」或发送 /swarm 指令，即可动态编排多位专家并行协作。'
    },
    resizeHandleLabel: '调整右侧面板宽度',
    closePanel: '关闭右侧面板',
    refresh: '刷新',
    clear: '清空',
    diff: {
      notGitRepo: '当前目录不是 Git 仓库',
      cleanTree: '工作区干净，暂无未提交改动',
      filesChanged: (count) => `${count} 个文件改动`,
      stagedBadge: '已暂存',
      untrackedBadge: '未跟踪',
      expandFullPatch: (lines) => `展开完整补丁（共 ${lines} 行）`,
      collapsePatch: '收起大补丁',
      branchLabel: '分支',
      changedFilesTitle: '已更改的文件',
      toggleFilesPane: '切换变更文件列表'
    },
    files: {
      filterPlaceholder: '筛选文件…',
      emptyTree: '当前目录为空或无匹配文件',
      backToTree: '返回',
      copyPath: '复制路径',
      copiedPath: '已复制',
      copyContent: '复制内容',
      copiedContent: '已复制',
      wrapLines: '自动换行',
      linesCount: (count) => `${count} 行`,
      closeTab: '关闭标签',
      openTabsLabel: '已打开文件',
      binaryFile: '二进制文件，不支持文本预览',
      truncatedNotice: '文件较大，仅展示前段内容',
      loading: '正在读取…',
      viewSource: '查看源代码',
      viewPreview: '预览格式',
      toggleTree: '切换文件树',
      changedFilesSection: '已更改的文件',
      allFilesSection: '所有文件',
      emptyOpenFileTitle: '打开文件',
      emptyOpenFileHint: '从右侧文件树选择任意文件以查看代码或渲染后的 Markdown 文档。'
    },
    terminal: {
      cwdLabel: '工作目录',
      placeholder: '输入终端命令，Enter 执行（↑/↓ 切换历史）…',
      run: '运行',
      emptyHint: '在此执行快捷检查、测试或脚本命令；输出仅保留在本面板中。',
      exitCode: (code) => (code === null ? '已终止' : `exit ${code}`),
      timedOut: '命令执行超时，已自动终止',
      connecting: '正在启动本地终端…',
      exited: (code) => (code === null ? '终端会话已结束' : `终端会话已退出 (exit ${code})`),
      restart: '重新启动',
      webFallbackNotice: '浏览器预览模式暂不支持本地 PTY；可使用桌面端获得完整交互式终端，或在此执行单条命令。'
    },
    sideChat: {
      subtitle: '子对话 · 独立上下文，不污染主线程',
      placeholder: '在子对话中快速追问、查证思路或草拟方案…',
      send: '发送',
      emptyHint: '开启一段独立子对话，快速探讨细节、解释报错或验证方案，不会干扰主对话上下文。',
      insertToMain: '回传摘要到主对话',
      thinking: '正在思考…'
    },
    preview: {
      urlPlaceholder: 'http://localhost:3000',
      reload: '重新加载',
      openExternal: '在浏览器中打开',
      emptyTitle: '内嵌页面浏览',
      emptyHint: '输入任意网址或本地开发服务地址（如 localhost:3000）即可在工作台内直接浏览。',
      blockedHint: '若外部站点限制嵌入预览，可点击右上角在外部浏览器打开。'
    },
    browser: {
      back: '后退',
      forward: '前进',
      reload: '刷新',
      devtools: '开发者工具',
      urlPlaceholder: '输入网址或本地地址（如 localhost:3000）…',
      openExternal: '在外部浏览器中打开',
      emptyTitle: '内嵌浏览器',
      emptyHint: '输入任意网址或本地开发服务地址即可在工作台内直接浏览，不中断主对话。',
      nativeHiddenResizing: '调整布局或打开浮层时已临时隐藏原生视图'
    }
  },
  accountSync: {
    title: '多端账号与加密同步',
    optionalDescription:
      '完全可选：使用同一账号在 Mac、Windows 与手机间零知识端到端实时同步配置、记忆与对话，并可远程操控本机智能体。',
    oauthOpening: '打开中…',
    oauthPrompt: '已在浏览器打开授权页，完成后请粘贴授权码：',
    oauthReopen: '重开',
    oauthCodePlaceholder: '输入或粘贴 OAuth 授权码',
    oauthVerifying: '验证中…',
    oauthComplete: '完成登录',
    orEmailDivider: '或使用邮箱登录',
    emailLabel: '邮箱地址',
    emailCodeLabel: '6 位邮箱验证码',
    usePassword: '改用密码登录',
    useEmailCode: '改用邮箱验证码',
    sendCode: '获取验证码',
    sendingCode: '发送中…',
    codeSentNotice: '验证码已发送，请查收邮箱（6 位数字）。',
    devCodeLabel: (code) => `本地测试验证码：${code}`,
    passwordLabel: '登录密码',
    passwordPlaceholder: '输入账号密码',
    signInOrCreate: '登录 / 注册',
    signingIn: '登录中…',
    selfHostedServerTitle: '自托管服务器地址',
    selfHostedServerHint: '留空将使用默认官方同步服务；也可指向你自行部署的 Fugue Cloud 实例。',
    signOut: '退出登录',
    signingOut: '退出中…',
    e2eeTitle: '端到端加密同步',
    e2eeReady: '已就绪',
    e2eeLocked: '需解锁同步',
    e2eePassphraseHint:
      '设置或输入同步口令以在本地派生 AES-256-GCM 密钥。服务器只保存密文，永不接触你的 API Key 或聊天内容。',
    e2eePassphrasePlaceholder: '输入端到端同步口令',
    unlockAndSync: '解锁并同步',
    unlocking: '解锁中…',
    unlockedNotice: '端到端加密已解锁并完成同步。',
    syncedNotice: '已完成加密同步。',
    e2eeActiveLabel: '端到端加密已就绪',
    lastSyncedAt: (time) => `上次同步 ${time}`,
    deltaLiveCursor: (seq) => `已实时同步 · 游标 #${seq}`,
    deltaOutboxPending: (count) => `待同步队列 ${count} 项`,
    clockOffsetLabel: (ms) => `时钟校准 ${ms >= 0 ? `+${ms}` : ms}ms`,
    syncNow: '立即同步',
    syncing: '同步中…',
    lanPairingTitle: '局域网免账号连手机',
    lanPairingSubtitle: '手机与本机处于同一 Wi-Fi 时，扫码或粘贴配对码即可 1 秒直连，无需登录云端账号。',
    lanPairingQrAlt: '局域网手机配对二维码',
    lanPairingCopyCode: '复制配对码',
    lanPairingCopyAddress: '复制地址',
    lanPairingCopied: '已复制',
    lanPairingUnavailableHint: '正在检测本机局域网地址，确保桌面端与手机处于同一 Wi-Fi 网络。',
    cloudQrPairingTitle: '扫码关联移动设备',
    cloudQrPairingSubtitle:
      '在手机端 Fugue Go 中扫码即可一键登录同一账号，或直接在手机上使用相同邮箱登录。',
    cloudQrPairingAlt: '扫码关联移动设备二维码',
    cloudQrPairingLoading: '正在生成一次性配对二维码…',
    cloudQrPairingRefresh: '刷新二维码',
    cloudQrPairingGenerate: '生成配对二维码',
    cloudQrPairingCopyLink: '复制配对链接',
    cloudQrPairingCopied: '已复制',
    cloudQrPairingExpiresAt: (time) => `有效期至 ${time}`,
    cloudQrPairingError: '暂时无法生成配对二维码，请点击重试。',
    devicesSectionTitle: (count) => (count > 0 ? `已登录设备 (${count})` : '已登录设备'),
    relayConnected: '中继在线',
    relayConnecting: '正在连接中继',
    relayLocalOnly: '仅本地运行',
    deviceNameLabel: '本机名称',
    hostRelayToggleTitle: '允许其他设备远程调用本机智能体',
    hostRelayToggleDesc: '开启后，手机或其他电脑可通过加密中继直接调度本机工作区与订阅智能体。',
    noOtherDevices: '当前仅本机已登录，在另一台设备登录即可实时互联。',
    thisDeviceTag: '(本机)',
    online: '在线',
    offline: '离线',
    lastActiveJustNow: '刚刚活跃',
    lastActiveMinutesAgo: (minutes) => `${minutes} 分钟前`,
    lastActiveHoursAgo: (hours) => `${hours} 小时前`,
    lastActiveDaysAgo: (days) => `${days} 天前`,
    revokeDevice: '移除',
    revokingDevice: '移除中…',
    deviceRevokedNotice: (name) => `已移除设备「${name}」的登录会话。`,
    hostNodeFallback: '托管节点',
    clientDeviceFallback: '客户端设备',
    platforms: {
      macos: 'macOS',
      windows: 'Windows',
      linux: 'Linux',
      ios: 'iOS',
      android: 'Android',
      harmonyos: 'HarmonyOS',
      'harmonyos-pc': 'HarmonyOS PC',
      web: 'Web'
    }
  }
};

const EN: Messages = {
  common: {
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    saving: 'Saving…',
    delete: 'Delete',
    rename: 'Rename',
    copy: 'Copy',
    copied: 'Copied',
    refresh: 'Refresh',
    refreshing: 'Checking…',
    enable: 'Enable',
    disable: 'Disable',
    enabled: 'Enabled',
    disabled: 'Disabled',
    ready: 'Ready',
    unavailable: 'Unavailable',
    quotaExhausted: 'Weekly quota reached (auto-fallback active)',
    untitledChat: 'New Chat',
    expand: 'Expand',
    collapse: 'Collapse',
    comingSoon: 'Coming soon'
  },
  topbar: {
    toggleSidebar: 'Toggle sidebar',
    pendingApprovalCount: (count) => `${count} pending`,
    viewSwitcherLabel: 'Conversation or Team View'
  },
  daemon: {
    daemonErrorTitle: 'Local daemon unavailable',
    daemonErrorDetail: 'Fugue could not connect to its local daemon. Review the diagnostics below and restart.',
    daemonRestart: 'Restart Daemon',
    daemonRetrying: 'Restarting daemon…'
  },
  sidebar: {
    newChat: 'New Chat',
    chatsSection: 'Chats',
    projectsSection: 'Projects',
    addProject: 'Add local project',
    newProjectAgent: 'New Agent in this project',
    draftAgent: 'New Agent (draft)',
    emptyProjectHint: 'New Agent',
    projectSettings: 'Project settings & knowledge',
    noProjects: 'Add a local project',
    emptyChats: 'No chats yet',
    teamBadge: (count) => `${count} in team`,
    leadRole: 'Lead',
    settings: 'Settings',
    noModelStatus: 'No model configured',
    connectionLost: 'Connection lost',
    retryConnection: 'Retry',
    daemonOffline: 'Daemon offline',
    restartDaemon: 'Restart',
    renameChat: 'Rename',
    deleteChat: 'Delete',
    moreActions: 'More actions',
    pinChat: 'Pin Conversation',
    unpinChat: 'Unpin Conversation',
    copyAgentId: 'Copy Agent ID',
    agentIdCopied: 'Agent ID copied',
    copyChatTitle: 'Copy Title',
    chatTitleCopied: 'Title copied',
    forkChat: 'Fork Conversation',
    filterChatsPlaceholder: 'Filter conversations…',
    clearFilter: 'Clear filter',
    noFilteredChats: 'No matching conversations',
    dirtyWorktreeDeleteTitle: 'Uncommitted Worktree Changes Detected',
    dirtyWorktreeDeleteDesc: (branch) =>
      branch
        ? `The isolated worktree on branch ${branch} has uncommitted or unmerged local code. Choose how to proceed:`
        : 'This conversation’s isolated worktree contains uncommitted or unmerged local code. Choose how to proceed:',
    dirtyWorktreeFilesSummary: (dirtyCount, untrackedCount, unmergedCount) => {
      const parts: string[] = [];
      if (dirtyCount > 0) parts.push(`${dirtyCount} modified ${dirtyCount === 1 ? 'file' : 'files'}`);
      if (untrackedCount > 0) parts.push(`${untrackedCount} untracked ${untrackedCount === 1 ? 'file' : 'files'}`);
      if (unmergedCount > 0) parts.push(`${unmergedCount} unmerged ${unmergedCount === 1 ? 'commit' : 'commits'}`);
      return parts.join(' · ');
    },
    dirtyWorktreeUninspectable:
      'Unable to inspect Git status for this worktree; treating it as containing unsaved changes.',
    keepWorktreeDeleteChat: 'Delete Chat Only (Keep Code)',
    discardWorktreeDeleteChat: 'Delete & Discard Changes'
  },
  stage: {
    setupTitle: 'Connect your first model',
    setupDesc: 'Add an API key or opt in to local Codex CLI / OpenCode in Settings to start chatting.',
    setupCta: 'Configure Model Providers',
    idleTitle: 'Select a conversation, or start a new one',
    startNewWork: 'Start a new session',
    idleNewChat: 'New Chat',
    idleAddProject: 'Open Local Project',
    needModelBanner: 'Enable at least one model to start chatting.',
    draftReadyTitle: 'New Chat',
    draftReadySubtitle: 'Pick a project and branch if needed, then send your first message.',
    projectDraftHeading: (projectName) => `Start a task in ${projectName}`,
    createsAgentOnFirstMessage: 'Creates a new Agent on first message',
    localFolderTag: 'Local folder',
    standaloneDraftTitle: 'New Chat',
    standaloneDraftSubtitle:
      'Quick Q&A, design exploration, or drafting — bind a local project below anytime.',
    projectDraftBreadcrumb: 'New Agent draft',
    standaloneDraftBreadcrumb: 'New Chat draft',
    sidebarDraftAgent: 'New Agent (draft)',
    projectStarters: {
      exploreProject: {
        title: 'Explore project structure',
        prompt:
          'Explore this repository: summarize the directory layout, tech stack, core modules, and how to run and test it locally.'
      },
      reviewRecentChanges: {
        title: 'Review recent changes',
        prompt:
          'Inspect git status and recent commits to summarize ongoing work and any immediate risks.'
      },
      diagnoseBug: {
        title: 'Diagnose a bug',
        prompt: 'Help me diagnose and fix an issue: '
      },
      planFeature: {
        title: 'Plan a new feature',
        prompt: 'Help me plan and implement: '
      }
    },
    standaloneStarters: {
      compareArchitectures: {
        title: 'Compare architectures',
        prompt: 'Help me compare trade-offs between these approaches: '
      },
      reviewRefactor: {
        title: 'Review or refactor code',
        prompt: 'Review this code for issues and suggest clean refactors: '
      },
      explainError: {
        title: 'Explain an error or log',
        prompt: 'Explain the root cause and fix for this error or log: '
      }
    }
  },
  chat: {
    viewChat: 'Chat',
    viewTeam: (done, total) => `Team ${done}/${total}`,
    isolatedBranch: (branch) => `Branch · ${branch}`,
    branchBadge: (branch) => branch,
    inspectorBtn: 'Inspector',
    inspectorBtnActive: 'Inspector',
    standaloneLabel: 'Chat',
    you: 'You',
    streaming: 'Responding',
    thinkingSummary: (chars) => `Thinking (${chars} chars)`,
    statusConnecting: 'Connecting to model…',
    statusThinking: 'Thinking…',
    statusResponding: 'Generating reply…',
    statusRunningTool: (toolName) => `Running ${toolName}…`,
    toolRunning: 'Running tool…',
    errorTitle: 'Request failed',
    credentialErrorTitle: 'API key not configured',
    missingKeyErrorTitle: 'API key not configured',
    authRejectedErrorTitle: 'API key rejected',
    openProviderSettings: 'Configure API Key',
    retryPrompt: 'Retry',
    abortedNotice: 'Generation stopped',
    previousTurnRunningError: 'A previous turn is still running for this conversation.',
    unknownModelError: 'Model request failed with an unknown error.',
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} reached its quota or is unavailable — switched to ${toModel}${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `Code changes (${count})`,
    turnMinimapLabel: 'Conversation turns',
    turnCount: (n) => `${n} ${n === 1 ? 'turn' : 'turns'}`,
    jumpToTurn: (i) => `Jump to turn ${i}`,
    emptyPromptFallback: '(Empty message)',
    copyMessage: 'Copy',
    copiedMessage: 'Copied',
    forkFromHere: 'Fork from here',
    undoToHere: 'Undo to this point',
    copyAgentId: 'Copy Agent ID',
    agentIdCopied: 'Agent ID copied',
    loadEarlierMessages: (count) => `Load ${count} earlier messages`,
    findInChatPlaceholder: 'Find in conversation…',
    findPrevious: 'Previous match',
    findNext: 'Next match'
  },
  composer: {
    placeholderEnter: 'Message this Agent…',
    placeholderModEnter: 'Message this Agent… (⌘/Ctrl+Enter to send)',
    draftPlaceholderEnter: 'Send a message to start a new conversation…',
    draftPlaceholderModEnter: 'Send a message to start a new conversation… (⌘/Ctrl+Enter)',
    workingSteerPlaceholder: 'Working · type to steer or queue a follow-up…',
    attachImages: 'Attach images',
    removeAttachment: 'Remove image',
    maxAttachmentsHint: (max) => `Up to ${max} images per message`,
    visionUnsupportedHint: 'Current model does not declare vision support; attached images may be ignored.',
    fileMentionEmpty: 'No matching workspace files',
    restorePreviousDraft: 'Restore previous draft',
    dismissPreviousDraft: 'Dismiss',
    noModelsHint: 'No active model yet — open Model Providers to enable one',
    goToSettings: 'Configure',
    modelAndEffort: 'Model',
    noModelOption: 'Enable a model in Settings',
    effortPrefix: 'Effort',
    alwaysThinkingBadge: 'Deep thinking',
    alwaysThinkingTooltip: 'This model always uses deep reasoning and does not support effort tiers',
    projectLabel: 'Project',
    noProjectOption: 'No project',
    addProjectOption: '+ Add local project…',
    branchLabel: 'Branch',
    checkingGit: 'Checking repo…',
    worktreeToggle: 'Worktree',
    worktreeActive: 'Git worktree isolation enabled',
    worktreeDraftTooltip: 'Create an isolated Git worktree branched from the selected branch',
    contextRingTitle: (pct, used, limit) =>
      `Context ${pct}% (${used} / ${limit} compaction trigger) · Click to inspect`,
    send: 'Send',
    steer: 'Steer active run',
    stop: 'Stop generating',
    quickCommandsLabel: 'Quick commands',
    slashTeamHint: '/team Ask Agents in this project to collaborate',
    slashSwarmHint: '/swarm Launch autonomous multi-agent Swarm collaboration',
    slashNewHint: '/new Start a new chat',
    projectionHint:
      'Exceeds this model’s threshold — sending will project a lossless compacted view while keeping full history.',
    swarmToggle: 'Swarm',
    swarmTooltip:
      'Swarm mode: Coordinator can spawn parallel workers for complex tasks (increases token usage)',
    choiceBlockedPlaceholder: 'Type your answer or instruction directly here, or pick an option above…',
    engineGroupLocalAcp: 'Native Agents · Subscription',
    engineGroupRemoteDevices: 'Other Online Devices',
    engineGroupDirectApi: 'API Models',
    subscriptionBadge: 'Plan',
    quotaFallbackBadge: 'Quota full · Fallback',
    engineHandoffStatus: (engineLabel: string) => `Seamlessly handed off context to ${engineLabel}`,
    remoteDeviceStatus: (deviceLabel: string) => `Switched to remote device: ${deviceLabel}`
  },
  choice: {
    regionLabel: 'Interactive choice',
    singleHint: 'Single',
    multiHint: 'Multi',
    customInputPlaceholder: 'Other / custom input…',
    skip: 'Skip',
    confirm: 'Confirm',
    submitting: 'Submitting…',
    selectedPrefix: 'Selected: ',
    skippedLabel: 'Skipped'
  },
  approval: {
    title: 'Action confirmation',
    requestedBy: (agentName) => `${agentName} wants to run:`,
    viewArgs: 'Inspect parameters',
    feedbackPlaceholder: 'Optional note if you decline…',
    approve: 'Allow',
    reject: 'Decline',
    switchToAgent: 'Open member',
    allowOnce: 'Allow once',
    alwaysAllowSession: 'Always allow in session',
    decline: 'Decline',
    addNote: 'Add note…',
    hideNote: 'Hide note',
    notePlaceholder: 'Add guidance or a reason to decline, press Enter to submit…',
    argsToggle: 'Args',
    runCommandTitle: 'Run terminal command',
    editFileTitle: 'Edit file',
    writeFileTitle: 'Write file',
    genericActionTitle: (toolName) => `Run ${toolName}`,
    composerBlockedPlaceholder: 'Type a new instruction to steer directly, or resolve the confirmation above…',
    blocklistHint: 'Matches a protected guardrail — session-wide allow is disabled'
  },
  tools: {
    processingOutput: 'Processing tool output…',
    runningStep: 'Running step…',
    stepsSummary: (count, summary, durationText) =>
      `Ran ${count} ${count === 1 ? 'step' : 'steps'}${summary ? ` (${summary})` : ''}${durationText ? ` · ${durationText}` : ''}`,
    verbs: {
      list_dir: 'Listed dir',
      find_files: 'Found files',
      read_file: 'Read file',
      search_files: 'Searched',
      edit_file: 'Edited',
      write_file: 'Wrote',
      run_shell: 'Ran command',
      web_search: 'Searched web',
      web_fetch: 'Fetched page',
      open_url: 'Opened URL',
      ask_user_choice: 'Asked choice',
      recall_session_history: 'Recalled history',
      swarm_spawn_worker: 'Spawned worker',
      swarm_post_board: 'Posted to board',
      swarm_read_board: 'Read board',
      swarm_wait_board: 'Waited on board',
      swarm_status: 'Checked swarm',
      swarm_retire_worker: 'Retired worker',
      generic: (toolName) => `Ran ${toolName}`
    },
    matchesCount: (count) => `${count} ${count === 1 ? 'match' : 'matches'}`,
    noOutput: 'No output',
    stepFailed: 'Failed'
  },
  permissions: {
    title: 'Permissions',
    subtitle: 'Control when Agents run shell commands and edit workspace files. Changes apply immediately.',
    defaultModeLabel: 'Default execution mode',
    selectorAriaLabel: 'Execution permission mode',
    modes: {
      auto: {
        label: 'Smart Auto',
        shortLabel: 'Auto',
        description: 'Auto-runs read-only shell & workspace edits; asks for other commands'
      },
      ask: {
        label: 'Ask Every Time',
        shortLabel: 'Ask',
        description: 'Confirms every file write and shell command before running'
      },
      full_auto: {
        label: 'Full Auto',
        shortLabel: 'Full Auto',
        description: 'Runs all workspace actions autonomously (destructive guardrails stay on)'
      }
    },
    fullAutoCaution:
      'Full Auto runs most workspace shell commands and file edits without prompting. Destructive guardrails below remain active.',
    defaultTag: 'Default',
    openPermissionSettings: 'Permission settings…',
    workspaceWriteLabel: 'Workspace file edits',
    workspaceWriteDesc:
      'Automatically allow file edits and writes inside the workspace when using Smart Auto',
    workspaceWriteDisabledAsk: 'Every file write requires confirmation in Ask Every Time mode',
    workspaceWriteDisabledFull: 'Allowed automatically in Full Auto mode',
    safeShellLabel: 'Auto-allow safe read-only shell',
    safeShellDesc:
      'Auto-allow side-effect-free inspection commands (ls, git status/diff/log, cat, rg, find)',
    safeShellDisabledAsk: 'Every shell command requires confirmation in Ask Every Time mode',
    safeShellDisabledFull: 'Allowed automatically in Full Auto mode',
    allowedPrefixesLabel: 'Allowed command prefixes',
    allowedPrefixesDesc:
      'Auto-allow single commands starting with these prefixes in Smart Auto (blocked patterns always win)',
    allowedPrefixesPlaceholder: 'e.g. pnpm test, git fetch, pytest…',
    allowedPrefixesEmpty: 'No custom allowed prefixes yet',
    deniedPatternsLabel: 'Denied command patterns',
    deniedPatternsDesc:
      'Commands matching these fragments are never auto-allowed, even in Full Auto or session allow',
    deniedPatternsPlaceholder: 'Add a command pattern to block from auto-run…',
    deniedPatternsEmpty: 'No denied patterns configured',
    resetDefaults: 'Reset defaults',
    addRule: 'Add',
    removeRule: 'Remove rule'
  },
  inspector: {
    title: 'Context Inspector',
    subtitle: 'Context usage, prompt cache, and request details for this Agent',
    empty: 'No model calls recorded yet. Send a message to inspect live context usage and cache hit rate.',
    tabMemory: 'Context & Memory',
    tabRequest: 'Cache & Request',
    tabTrace: 'Turns',
    contextBudget: 'Context usage',
    usedOfTrigger: (used, trigger) => `${used} / ${trigger} compaction trigger`,
    headroom: 'Headroom',
    overflowLabel: 'Over trigger',
    calibration: 'Calibration factor',
    compactionHistory: 'Memory compaction history',
    compactionHistoryLabel: 'Select compaction',
    noCompactions: 'No compaction events triggered yet.',
    compactionGen: (prev, next) => `Gen ${prev ?? 0} → ${next}`,
    tokensSaved: (before, after) => `${before} → ${after} tokens`,
    cacheHit: 'Prefix cache hit',
    cacheRead: 'Cache read',
    cacheWrite: 'Cache write',
    ttft: 'TTFT',
    latencyLabel: 'Total latency',
    outputTokens: 'Output tokens',
    reasoningTokensLabel: 'Reasoning tokens',
    tokensIn: 'in',
    tokensOut: 'out',
    breakpoints: 'Cache breakpoints',
    rawRequest: 'Redacted request payload',
    copyJson: 'Copy JSON',
    copiedJson: 'Copied',
    copyFullJson: 'Copy full JSON',
    expandFullJson: (bytesLabel) => `Expand all (${bytesLabel})`,
    collapseJson: 'Collapse preview',
    noRequestSnapshot: 'No request payload recorded for this turn.',
    turnTimeline: 'Recent turns',
    turnLabel: (seq) => `Call #${seq}`,
    inspectingTurnBadge: (seq) => `Inspecting · Call #${seq}`,
    slotNames: {
      goal: '1. Goal & Constraints',
      consensus: '2. Architectural Consensus',
      files: '3. Modified Files',
      hypotheses: '4. Ruled-Out Hypotheses',
      directives: '5. User Directives',
      focus: '6. Active Focus',
      nextSteps: '7. Next Steps'
    },
    preservedCount: (count) => `${count} preserved verbatim`
  },
  collab: {
    noTeamTitle: 'No active team yet',
    noTeamBody:
      'Agents work independently by default. Ask any Agent in a project chat to team up when needed.',
    selectGroup: 'Switch team',
    leadLabel: 'Lead',
    colTodo: 'To Do',
    colDoing: 'In Progress',
    colDone: 'Done',
    blockedTag: 'Blocked',
    noTasksInCol: 'Empty',
    dependsOn: 'Depends on',
    boardTitle: 'Team Feed',
    boardHint: 'Only @mentioned members are woken up',
    emptyBoard: 'No team messages yet. Post below or @mention a member.',
    boardPlaceholder: 'Message the team or @mention a member…',
    post: 'Send',
    postFailed: 'Failed to send message. Please retry.',
    humanLabel: 'You'
  },
  kb: {
    globalTitle: 'Global Knowledge Base',
    globalSubtitle: 'Shared across all projects and chats with automatic revision tracking',
    projectTitle: 'Project Knowledge Base',
    projectSubtitle: 'Scoped strictly to Agents inside this project',
    searchPlaceholder: 'Search titles, document IDs, or summaries…',
    statusAll: 'All versions',
    statusActive: 'Active',
    statusSuperseded: 'Superseded',
    archivedStatus: 'Archived',
    collectionsTitle: 'Collections',
    createCollection: 'New Collection',
    collectionName: 'Collection name',
    collectionNamePlaceholder: 'e.g. Architecture Docs, Runbooks…',
    collectionTierLabel: 'Default access tier',
    ingestDocument: 'Add Document',
    documentCollectionLabel: 'Target collection',
    documentTitle: 'Document title',
    documentTitlePlaceholder: 'e.g. API Security Policy v1',
    documentVersionLabel: 'Version',
    ingestModeNew: 'New document',
    ingestModeRevise: 'Revise existing',
    selectTargetDocLabel: 'Document to revise',
    selectTargetDocPlaceholder: 'Select target document…',
    effectiveFromLabel: 'Effective date',
    changeSummaryLabel: 'Change summary (optional)',
    changeSummaryPlaceholder: 'Summarize what changed in this revision…',
    noExistingDocsToRevise: 'No existing documents to revise in this collection',
    documentContent: 'Document content (Markdown or plain text)',
    documentContentPlaceholder: 'Paste document content, or import a local file above…',
    importMarkdownFile: 'Import file',
    deleteDocument: 'Delete document',
    deleteDocumentConfirm: 'Confirm delete',
    needCollectionFirst: 'Create a collection first before adding documents.',
    timelineTitle: (count) => `Version History (${count})`,
    emptyResults: 'No matching documents.',
    inspectSource: 'Inspect',
    effectiveWindow: 'Effective',
    untilPresent: 'present',
    revisionsCount: (count) => `${count} revisions`,
    loadingExcerpt: 'Loading source excerpt…',
    excerptLoadFailed: 'Failed to load source excerpt'
  },
  settings: {
    title: 'Settings',
    navGeneral: 'General',
    navProviders: 'Model Providers',
    permissionsNav: 'Permissions',
    mcpNav: 'MCP Servers',
    vaultLockedTitle: 'Credential Vault Locked',
    vaultLockedDesc:
      'The OS keychain is currently locked or access was denied. Writes are disabled to protect your existing encrypted keys — unlock the keychain and restart the daemon to retry.',
    vaultCorruptTitle: 'Credential Vault Integrity Error',
    vaultCorruptDesc:
      'The encrypted credentials file failed authentication verification. Writes are disabled to prevent overwriting your vault.',
    vaultRestartDaemon: 'Restart Daemon to Unlock',
    navGlobalKb: 'Global Knowledge',
    appearanceLabel: 'Appearance',
    appearanceHint: 'Follows your OS light or dark mode by default',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
    languageLabel: 'Language',
    languageHint: 'Matches your OS language by default',
    langSystem: 'System',
    langZh: '简体中文',
    langEn: 'English',
    sendKeyLabel: 'Send shortcut',
    sendKeyHint: 'IME composition protection prevents accidental sends while typing CJK characters',
    sendEnter: 'Enter to send · Shift+Enter for newline',
    sendModEnter: '⌘/Ctrl+Enter to send · Enter for newline',
    sendEnterShort: 'Enter',
    sendModEnterShort: '⌘/Ctrl+Enter',
    providersGroupApi: 'API Providers',
    providersGroupCli: 'Local CLI',
    providersGroupOauth: 'Account Sign-In',
    providerCustomName: 'Custom OpenAI-Compatible',
    providerOauthName: 'Official OAuth Sign-In',
    providerOauthDesc: 'Direct OAuth sign-in for ChatGPT / Claude subscriptions is coming soon.',
    baseUrlLabel: 'Base URL',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: 'Paste API key…',
    apiKeyPlaceholderRotate: 'Enter new key to replace (stored encrypted locally)…',
    saveCredential: 'Save Key',
    clearCredential: 'Clear',
    fetchModels: 'Fetch Models',
    fetchingModels: 'Fetching…',
    fetchSuccess: (count, source) =>
      source === 'remote'
        ? `Fetched ${count} models from endpoint`
        : `Loaded ${count} built-in models`,
    fetchSuccessAndSaved: (count) => `Fetched ${count} models and saved your API key`,
    missingCredentialToggleWarn:
      'No API key saved for this provider yet. Enter and save a key before starting a chat.',
    modelsListTitle: 'Available Models',
    noModelsYet: 'Click Fetch Models or add a model ID below.',
    manualModelPlaceholder: 'Add model ID manually (e.g. deepseek-chat)…',
    addManualModel: 'Add',
    modelSettingsTitle: (name) => `Model Tuning · ${name}`,
    maxContextLabel: 'Max Context Window',
    sweetSpotLabel: 'Effective Context Limit',
    maxOutputLabel: 'Max Single-Reply Output',
    advancedParamsToggle: 'Advanced Limits',
    advancedParamsHint: 'Synced automatically from the provider API; only edit manually for custom proxies.',
    contextSpecShort: (ctx) => `${ctx} context`,
    advancedSpecSummary: (ctx, out) => `${ctx} ctx · ${out} out`,
    trustDomainLabel: 'Data Privacy & Knowledge Access',
    thinkingSupportLabel: 'Reasoning Capability',
    thinkingNone: 'Off',
    thinkingAlwaysOn: 'Always on',
    thinkingEffortLevels: 'Effort tiers',
    thinkingTiersLabel: 'Available effort tiers',
    thinkingSupportHint: 'Synced automatically when published by /models; override here for custom or proxied models.',
    triggerPreview: (tokens) =>
      `Incremental compaction triggers automatically near ${tokens} input tokens`,
    bridgeOptInDesc:
      'Disabled by default. Fugue never scans your machine automatically — click below to check installation and enable.',
    detectAndEnable: 'Detect & Enable',
    detecting: 'Detecting…',
    recheckBridge: 'Re-check',
    bridgeModelLabel: 'Default Model ID',
    bridgeEffortLabel: 'Default Reasoning Effort',
    bridgeFallbackLabel: 'Auto-Fallback Native Model',
    bridgeFallbackNone: 'None (notify only)',
    clearFallback: 'None (notify only)',
    bridgeSaveConfig: 'Save Bridge Config',
    configured: 'Configured',
    notConfigured: 'Not configured',
    verified: 'Verified',
    unverified: 'Unverified',
    invalid: 'Invalid key',
    fromEnv: 'Env var',
    legacyHint: 'Legacy key detected. Click Fetch Models to verify, or clear and re-save.',
    updateBaseUrl: 'Save Base URL',
    searchModelsPlaceholder: 'Filter models by name or ID…',
    removeModel: 'Remove model',
    mcpTitle: 'MCP Servers',
    mcpSubtitle: 'Connect local stdio or remote HTTP MCP servers to extend workspace Agent tools',
    mcpEmpty: 'No MCP servers configured',
    mcpEmptyHint: 'Add a stdio command or HTTP endpoint below to mount external tools for project Agents.',
    mcpAddServer: 'Add Server',
    mcpName: 'Server name',
    mcpNamePlaceholder: 'e.g. filesystem, postgres, github',
    mcpTransport: 'Transport',
    mcpCommand: 'Command',
    mcpCommandPlaceholder: 'e.g. npx',
    mcpArgs: 'Arguments',
    mcpArgsPlaceholder: 'e.g. -y @modelcontextprotocol/server-github',
    mcpUrl: 'Endpoint URL',
    mcpUrlPlaceholder: 'https://mcp.example.com/sse',
    mcpTest: 'Test',
    mcpTesting: 'Testing…',
    mcpConnected: (count) => `Connected · ${count} ${count === 1 ? 'tool' : 'tools'}`,
    mcpFailed: 'Failed',
    mcpNotTested: 'Not tested',
    customInstructionsLabel: 'Custom Instructions',
    customInstructionsDesc:
      'Appended to every native model session’s system instructions (e.g. preferred style, language, or rules)',
    customInstructionsPlaceholder:
      'e.g. Keep answers concise; prefer idiomatic TypeScript with strict typing…',
    customInstructionsSaved: 'Saved',
    defaultExpandThinkingLabel: 'Expand thinking by default',
    defaultExpandThinkingDesc:
      'Keep model reasoning blocks expanded after streaming completes for quick inspection',
    desktopNotificationsLabel: 'Desktop notifications',
    desktopNotificationsDesc:
      'Notify when an Agent needs tool approval or finishes a long task while Fugue is in the background',
    dataDirLabel: 'Data & Diagnostics',
    revealDataDir: 'Reveal Data Folder',
    thinkingSourceRemote: 'API Live',
    thinkingSourceCatalog: 'Spec Profile',
    thinkingSourceManual: 'Manual',
    wireStandardChat: 'Standard chat',
    backToWorkbench: 'Back',
    groupAppearance: 'Appearance & Input',
    groupConversation: 'Conversation & Reasoning',
    groupDataUpdates: 'Data & Updates',
    groupCredentials: 'Connection & Credentials',
    groupExecutionMode: 'Execution Mode',
    groupAutoAllow: 'Automatic Approval Rules',
    groupCommandRules: 'Command Rules',
    groupMcpConfigured: 'Configured Servers',
    groupContextBudget: 'Context Budget',
    groupReasoning: 'Reasoning & Thinking',
    groupPrivacy: 'Privacy & Knowledge Access'
  },
  projectSettings: {
    title: (name) => `Project Settings · ${name}`,
    workspacePath: 'Project directory',
    kbSectionTitle: 'Project Knowledge Base',
    renameProject: 'Project name',
    renameProjectPlaceholder: 'Enter project name',
    deleteProject: 'Remove Project',
    deleteProjectHint:
      'Removes this project from Fugue and cleans up its agents/worktrees. Your local files on disk are never deleted.',
    deleteProjectConfirm: 'Confirm Remove',
    newProjectAgent: 'New Agent in Project'
  },
  citation: {
    titleFallback: (docId) => `Source · ${docId}`,
    sourceExcerpt: 'Cited Excerpt',
    noLocalExcerpt: 'Excerpt not cached locally; full text loads when connected.',
    versionLineage: (count) => `Revision History (${count})`,
    citedBadge: 'Cited'
  },
  dialogs: {
    openProjectTitle: 'Add Local Project',
    openProjectSubtitle: 'Link a local directory with isolated Agents, permissions, and project knowledge.',
    projectNameLabel: 'Project name (optional)',
    projectNamePlaceholder: 'Defaults to folder name',
    folderPathLabel: 'Local directory path',
    folderPathPlaceholder: '~/Projects/my-app',
    folderPathHint: 'Must point to an existing local directory (supports ~/ home paths).',
    openProjectSubmit: 'Add Project',
    openingProject: 'Adding…',
    pickFromOs: 'Choose local folder…'
  },
  updater: {
    sectionTitle: 'Software Updates',
    currentVersion: (version) => `Current version v${version}`,
    checkNow: 'Check for Updates',
    checking: 'Checking for updates…',
    upToDate: 'You’re up to date',
    upToDateToast: (version) =>
      version ? `You’re up to date (v${version})` : 'You’re up to date',
    checkFailedToast: 'Update check failed',
    toastOk: 'OK',
    toastRetry: 'Retry',
    available: (version) => `Update v${version} available`,
    downloading: (version, percent) =>
      percent !== undefined ? `Downloading v${version} (${percent}%)` : `Downloading v${version}…`,
    readyTitle: (version) => `v${version} is ready to install`,
    readySidebarCta: (version) => `v${version} ready · Restart`,
    availableSidebarCta: (version) => `Update v${version}`,
    downloadNow: 'Download Update',
    restartToUpdate: 'Restart & Update',
    restarting: 'Installing & restarting…',
    autoDownloadLabel: 'Download updates automatically',
    autoDownloadDesc:
      'Quietly downloads new releases in the background so you can restart whenever convenient',
    releaseNotes: 'Release notes',
    readOnlyVolumeHint:
      'Fugue is running from a read-only disk image. Move Fugue.app into /Applications before installing in-app updates.',
    unavailableInWeb: 'In-app updates are only available in the desktop app.'
  },
  rightPanel: {
    workbenchToggle: 'Workbench',
    panelToggle: 'Panel',
    diffToggleBadge: (count) => `Changes ${count}`,
    swarmToggleWorking: (count) => `Swarm · ${count} active`,
    swarmToggleMembers: (count) => `Swarm · ${count} ${count === 1 ? 'worker' : 'workers'}`,
    tabs: {
      newTab: 'New Tab',
      swarm: 'Swarm',
      diff: 'Diff',
      files: 'Files',
      terminal: 'Terminal',
      sideChat: 'Sub-Chat',
      preview: 'Browser',
      browser: 'Browser',
      inspector: 'Inspector'
    },
    shortTabs: {
      newTab: 'New Tab',
      swarm: 'Swarm',
      diff: 'Diff',
      files: 'Files',
      terminal: 'Term',
      sideChat: 'Sub-Chat',
      preview: 'Page',
      browser: 'Page',
      inspector: 'Info'
    },
    launcher: {
      omniboxPlaceholder: 'Search files or enter URL',
      openHeading: 'Open',
      moreActions: 'More panels',
      newTabButton: 'New tab',
      closeTab: 'Close tab',
      matchingFiles: 'Matching files',
      openUrlHint: (url) => `Open ${url} in Browser tab`,
      noFileMatches: 'No matching files'
    },
    swarm: {
      statusActive: 'Active',
      statusCompleted: 'Completed',
      statusStopped: 'Stopped',
      stopAll: 'Stop All',
      stopping: 'Stopping…',
      statsSummary: (workers, maxWorkers, turns, tokens) =>
        `${workers}/${maxWorkers} workers · ${turns} ${turns === 1 ? 'turn' : 'turns'} · ${tokens} tokens`,
      rosterTitle: 'Workers',
      noWorkers: 'No workers spawned yet',
      workerStateWorking: 'Working',
      workerStateWaiting: 'Waiting',
      workerStateDone: 'Done',
      workerStateStopped: 'Stopped',
      workerStateError: 'Error',
      boardTitle: 'Shared Board',
      emptyBoard: 'No board messages yet',
      backToSwarm: 'Back to Swarm',
      loadingTranscript: 'Loading worker transcript…',
      emptyTranscript: 'No transcript messages yet',
      roleLabel: 'Role',
      worktreeBadge: 'Worktree',
      emptySessionTitle: 'No Swarm Session',
      emptySessionHint:
        'Toggle Swarm in the composer or send /swarm to orchestrate parallel specialists.'
    },
    resizeHandleLabel: 'Resize right panel',
    closePanel: 'Close right panel',
    refresh: 'Refresh',
    clear: 'Clear',
    diff: {
      notGitRepo: 'Not a Git repository',
      cleanTree: 'Working tree clean',
      filesChanged: (count) => `${count} ${count === 1 ? 'file' : 'files'} changed`,
      stagedBadge: 'Staged',
      untrackedBadge: 'Untracked',
      expandFullPatch: (lines) => `Expand full patch (${lines} lines)`,
      collapsePatch: 'Collapse large patch',
      branchLabel: 'Branch',
      changedFilesTitle: 'Changed files',
      toggleFilesPane: 'Toggle changed files'
    },
    files: {
      filterPlaceholder: 'Filter files…',
      emptyTree: 'No matching files found',
      backToTree: 'Back',
      copyPath: 'Copy path',
      copiedPath: 'Copied',
      copyContent: 'Copy code',
      copiedContent: 'Copied',
      wrapLines: 'Wrap',
      linesCount: (count) => `${count} ${count === 1 ? 'line' : 'lines'}`,
      closeTab: 'Close tab',
      openTabsLabel: 'Open files',
      binaryFile: 'Binary file — text preview unavailable',
      truncatedNotice: 'Large file — showing truncated preview',
      loading: 'Loading…',
      viewSource: 'View source',
      viewPreview: 'Preview',
      toggleTree: 'Toggle file tree',
      changedFilesSection: 'Changed files',
      allFilesSection: 'All files',
      emptyOpenFileTitle: 'Open a file',
      emptyOpenFileHint: 'Choose any file from the tree to inspect syntax-highlighted code or Markdown.'
    },
    terminal: {
      cwdLabel: 'Working directory',
      placeholder: 'Run a command, press Enter (↑/↓ history)…',
      run: 'Run',
      emptyHint: 'Run quick checks, tests, or scripts in this workspace; output stays in this panel.',
      exitCode: (code) => (code === null ? 'terminated' : `exit ${code}`),
      timedOut: 'Command timed out and was terminated',
      connecting: 'Starting local shell…',
      exited: (code) => (code === null ? 'Shell session ended' : `Shell exited (code ${code})`),
      restart: 'Restart',
      webFallbackNotice: 'Interactive PTY requires the desktop app; run single commands below in web preview.'
    },
    sideChat: {
      subtitle: 'Sub-Chat · Isolated context, won’t pollute main thread',
      placeholder: 'Ask a quick sub-chat question or explore an idea…',
      send: 'Send',
      emptyHint: 'Start an isolated sub-chat to explore ideas, check errors, or draft answers without cluttering the main thread.',
      insertToMain: 'Send to main chat',
      thinking: 'Thinking…'
    },
    preview: {
      urlPlaceholder: 'http://localhost:3000',
      reload: 'Reload',
      openExternal: 'Open in browser',
      emptyTitle: 'Embedded Browser',
      emptyHint: 'Enter any URL or local dev server address (e.g. localhost:3000) to browse inline.',
      blockedHint: 'If a site blocks embedding, open it in your external browser above.'
    },
    browser: {
      back: 'Back',
      forward: 'Forward',
      reload: 'Reload',
      devtools: 'Toggle DevTools',
      urlPlaceholder: 'Enter URL or local address (e.g. localhost:3000)…',
      openExternal: 'Open in external browser',
      emptyTitle: 'Embedded Browser',
      emptyHint: 'Enter any URL or local dev server address to browse directly inside the workbench.',
      nativeHiddenResizing: 'Native browser paused while resizing or viewing an overlay'
    }
  },
  accountSync: {
    title: 'Account & Encrypted Sync',
    optionalDescription:
      'Optional: sign in with the same account across Mac, Windows, and mobile for zero-knowledge end-to-end sync and remote agent control.',
    oauthOpening: 'Opening…',
    oauthPrompt: 'Browser opened for authorization. Paste the callback code below:',
    oauthReopen: 'Reopen',
    oauthCodePlaceholder: 'Paste OAuth authorization code',
    oauthVerifying: 'Verifying…',
    oauthComplete: 'Complete',
    orEmailDivider: 'Or sign in with email',
    emailLabel: 'Email address',
    emailCodeLabel: '6-digit verification code',
    usePassword: 'Use password',
    useEmailCode: 'Use email code',
    sendCode: 'Send code',
    sendingCode: 'Sending…',
    codeSentNotice: 'Verification code sent. Check your inbox for the 6-digit code.',
    devCodeLabel: (code) => `Local dev code: ${code}`,
    passwordLabel: 'Password',
    passwordPlaceholder: 'Enter password',
    signInOrCreate: 'Sign in / Create account',
    signingIn: 'Signing in…',
    selfHostedServerTitle: 'Self-hosted server URL',
    selfHostedServerHint:
      'Leave default for Fugue Cloud, or point to your own self-hosted Fugue Cloud instance.',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
    e2eeTitle: 'End-to-End Encrypted Sync',
    e2eeReady: 'Ready',
    e2eeLocked: 'Locked',
    e2eePassphraseHint:
      'Enter your sync passphrase to derive an AES-256-GCM key locally. The server only stores ciphertext and never sees your API keys or chats.',
    e2eePassphrasePlaceholder: 'Enter E2EE sync passphrase',
    unlockAndSync: 'Unlock & sync',
    unlocking: 'Unlocking…',
    unlockedNotice: 'End-to-end encryption unlocked and synced.',
    syncedNotice: 'Encrypted sync complete.',
    e2eeActiveLabel: 'End-to-end encryption active',
    lastSyncedAt: (time) => `Last synced ${time}`,
    deltaLiveCursor: (seq) => `Live sync · cursor #${seq}`,
    deltaOutboxPending: (count) => `${count} pending in outbox`,
    clockOffsetLabel: (ms) => `Clock offset ${ms >= 0 ? `+${ms}` : ms}ms`,
    syncNow: 'Sync now',
    syncing: 'Syncing…',
    lanPairingTitle: 'LAN Direct Pairing (No Account)',
    lanPairingSubtitle:
      'On the same Wi-Fi, scan this QR or paste the pairing code in Fugue Go to connect directly in 1 second.',
    lanPairingQrAlt: 'LAN direct phone pairing QR code',
    lanPairingCopyCode: 'Copy pairing code',
    lanPairingCopyAddress: 'Copy URL',
    lanPairingCopied: 'Copied',
    lanPairingUnavailableHint:
      'Waiting for local LAN address — ensure this computer and your phone share the same Wi-Fi.',
    cloudQrPairingTitle: 'Pair Mobile Device via QR',
    cloudQrPairingSubtitle:
      'Scan this QR in Fugue Go to sign in to this account instantly, or simply sign in with the same email on your phone.',
    cloudQrPairingAlt: 'Mobile device cloud pairing QR code',
    cloudQrPairingLoading: 'Generating one-time pairing QR…',
    cloudQrPairingRefresh: 'Refresh QR',
    cloudQrPairingGenerate: 'Generate pairing QR',
    cloudQrPairingCopyLink: 'Copy pairing link',
    cloudQrPairingCopied: 'Copied',
    cloudQrPairingExpiresAt: (time) => `Expires at ${time}`,
    cloudQrPairingError: 'Unable to generate pairing QR. Click to retry.',
    devicesSectionTitle: (count) => (count > 0 ? `Logged-In Devices (${count})` : 'Logged-In Devices'),
    relayConnected: 'Relay connected',
    relayConnecting: 'Connecting relay',
    relayLocalOnly: 'Local only',
    deviceNameLabel: 'Device name',
    hostRelayToggleTitle: 'Allow other devices to invoke local agents',
    hostRelayToggleDesc:
      'Lets your phone or other desktops invoke workspaces and native agents on this machine.',
    noOtherDevices: 'Only this device is connected so far. Sign in on another device to link them.',
    thisDeviceTag: '(This device)',
    online: 'Online',
    offline: 'Offline',
    lastActiveJustNow: 'Active just now',
    lastActiveMinutesAgo: (minutes) => `${minutes}m ago`,
    lastActiveHoursAgo: (hours) => `${hours}h ago`,
    lastActiveDaysAgo: (days) => `${days}d ago`,
    revokeDevice: 'Revoke',
    revokingDevice: 'Revoking…',
    deviceRevokedNotice: (name) => `Removed device "${name}".`,
    hostNodeFallback: 'Host node',
    clientDeviceFallback: 'Client device',
    platforms: {
      macos: 'macOS',
      windows: 'Windows',
      linux: 'Linux',
      ios: 'iOS',
      android: 'Android',
      harmonyos: 'HarmonyOS',
      'harmonyos-pc': 'HarmonyOS PC',
      web: 'Web'
    }
  }
};

export function getMessages(locale: EffectiveLocale): Messages {
  return locale === 'zh-CN' ? ZH_CN : EN;
}

export function formatLifecycleState(state: AgentLifecycleState, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (state) {
      case 'WORKING':
        return '执行中';
      case 'AWAITING_APPROVAL':
        return '待确认';
      case 'PAUSED':
        return '已暂停';
      case 'WAITING':
      default:
        return '待命';
    }
  }
  switch (state) {
    case 'WORKING':
      return 'Working';
    case 'AWAITING_APPROVAL':
      return 'Needs approval';
    case 'PAUSED':
      return 'Paused';
    case 'WAITING':
    default:
      return 'Idle';
  }
}

export function formatEngineLabel(engine: AgentEngineType, locale: EffectiveLocale): string {
  if (engine === 'acp:claude-code') return 'Claude Code';
  if (engine === 'acp:codex') return 'Codex';
  if (engine === 'acp:gemini') return 'Gemini CLI';
  if (engine === 'acp:dsh') return 'DeepSeek Harness';
  if (engine === 'acp:opencode') return 'OpenCode';
  if (engine.startsWith('acp:custom:')) {
    const customId = engine.slice('acp:custom:'.length).trim();
    return customId || (locale === 'zh-CN' ? '自定义智能体' : 'Custom Agent');
  }
  if (engine === 'bridge:codex') return 'Codex CLI';
  if (engine === 'bridge:opencode') return 'OpenCode';
  return locale === 'zh-CN' ? 'API 直连' : 'Direct API';
}

export function formatEffortLabel(
  effort: ReasoningEffortLevel,
  locale: EffectiveLocale,
  defaultLevel?: ExplicitReasoningEffort
): string {
  if (effort === 'default') {
    if (defaultLevel) {
      const inner = formatEffortLabel(defaultLevel, locale);
      return locale === 'zh-CN' ? `模型默认（${inner}）` : `Model default (${inner})`;
    }
    return locale === 'zh-CN' ? '模型默认' : 'Model default';
  }
  if (locale === 'zh-CN') {
    switch (effort) {
      case 'none':
        return '关闭';
      case 'minimal':
        return '极低';
      case 'low':
        return '低';
      case 'medium':
        return '中';
      case 'high':
        return '高';
      case 'xhigh':
        return '超高';
      case 'max':
        return '极深';
    }
  }
  switch (effort) {
    case 'none':
      return 'Off';
    case 'minimal':
      return 'Minimal';
    case 'low':
      return 'Low';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'xhigh':
      return 'Very high';
    case 'max':
      return 'Max';
  }
}

export function formatTrustDomainOption(
  domain: ModelTrustDomain | undefined,
  locale: EffectiveLocale
): { label: string; description: string } {
  if (locale === 'zh-CN') {
    switch (domain) {
      case 'private_local':
        return {
          label: '仅本地运行',
          description: '数据不出本机，允许访问全部含机密文档'
        };
      case 'enterprise_lan':
        return {
          label: '内网私有部署',
          description: '允许访问内部与公开文档，自动屏蔽机密文档'
        };
      case 'external_bridge':
        return {
          label: '本地 CLI 桥接',
          description: '通过外部本地工具执行，默认屏蔽机密文档'
        };
      case 'public_cloud':
      default:
        return {
          label: '公有云接口',
          description: '自动屏蔽机密文档，仅允许公开与非机密上下文'
        };
    }
  }
  switch (domain) {
    case 'private_local':
      return {
        label: 'Private local',
        description: 'Stays on this device — confidential knowledge allowed'
      };
    case 'enterprise_lan':
      return {
        label: 'Private LAN',
        description: 'Internal and public knowledge allowed; confidential blocked'
      };
    case 'external_bridge':
      return {
        label: 'Local CLI bridge',
        description: 'Routed through local CLI tool; confidential blocked by default'
      };
    case 'public_cloud':
    default:
      return {
        label: 'Public cloud',
        description: 'Automatically blocks confidential knowledge documents'
      };
  }
}

export function formatTrustDomain(domain: ModelTrustDomain | undefined, locale: EffectiveLocale): string {
  const opt = formatTrustDomainOption(domain, locale);
  return locale === 'zh-CN' ? `${opt.label}（${opt.description}）` : `${opt.label} (${opt.description})`;
}

export function formatAccessTier(tier: AccessClearanceTier, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (tier) {
      case 'confidential':
        return '机密 · 仅本地模型';
      case 'internal':
        return '内部';
      case 'public':
      default:
        return '公开';
    }
  }
  switch (tier) {
    case 'confidential':
      return 'Confidential (local only)';
    case 'internal':
      return 'Internal';
    case 'public':
    default:
      return 'Public';
  }
}
