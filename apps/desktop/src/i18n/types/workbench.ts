export interface InspectorMessages {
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
}

export interface CollabMessages {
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
}

export interface RightPanelMessages {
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
  tabMenu: {
    newTerminalTab: string;
    newBrowserTab: string;
    refresh: string;
    closeCurrentTab: string;
    closeOtherTabs: string;
    closeWorkbench: string;
  };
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
    keepHunk: string;
    revertHunk: string;
    keepAllHunks: string;
    revertAllHunks: string;
    hunkRevertedToast: string;
    undoRevert: string;
    addLineComment: string;
    sendCommentsToAgent: string;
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
    annotateRegion: string;
    annotateRegionHint: string;
    attachAnnotationToChat: string;
    annotationNotePlaceholder: string;
  };
}

export interface WorkbenchDomainMessages {
  inspector: InspectorMessages;
  collab: CollabMessages;
  rightPanel: RightPanelMessages;
}
