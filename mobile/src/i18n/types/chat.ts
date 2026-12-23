export interface MobileChatStrings {
  // LiveActivityStrip & Human Tool Verbs
  liveThinking: string;
  thinkingLiveHeader: (durationText: string) => string;
  thinkingCollapsedLabel: (durationText?: string) => string;
  toolVerbReadFile: string;
  toolVerbEditCode: string;
  toolVerbRunTerminal: string;
  toolVerbSearchFiles: string;
  toolVerbBrowseWeb: string;
  toolVerbQueryKnowledge: string;
  toolVerbSwarmDispatch: string;
  toolVerbGeneric: string;
  toolRunningAction: (verb: string, target?: string) => string;
  toolCompletedStepsMicro: (doneCount: number) => string;
  toolCollapsedDone: (totalCount: number) => string;
  toolCollapsedWithErrors: (totalCount: number, failedCount: number) => string;
  toolDetailSheetTitle: string;
  toolDetailInputLabel: string;
  toolDetailOutputLabel: string;
  liveSwarmWorking: (activeCount: number, totalCount: number) => string;
  liveSwarmBoardCta: string;

  // QueuedPromptStrip
  queueBadgeSingle: string;
  queueBadgeMultiple: (index: number, total: number) => string;
  queueSendNow: string;
  queueConvertToSteer: string;
  queueRetract: string;

  // Docked Approval & Choice Tray
  approvalTrayTitle: string;
  approveOnceShort: string;
  approveSessionShort: string;
  rejectShort: string;
  confirmMultiSelection: (count: number) => string;

  // Connect Computer Sheet (2 primary tabs: Scan QR / Local Network)
  connectHostSheetTitle: string;
  connectTabQr: string;
  connectTabLan: string;
  connectTabCloud: string;
  connectQrEnableCameraCta: string;
  connectQrGuide: string;
  connectQrPasteToggle: string;
  connectQrPastePlaceholder: string;
  connectQrOpenCameraSettings: string;
  connectQrFlashlight: string;
  connectLanAddressLabel: string;
  connectLanAddressPlaceholder: string;
  connectLanTokenLabel: string;
  connectLanTokenPlaceholder: string;
  connectLanNameLabel: string;
  connectLanNamePlaceholder: string;
  connectLanTestAndConnect: string;
  connectLanTesting: string;
  connectLanConnectedLatency: (latencyMs: number) => string;
  connectLanHistorySection: string;
  connectCloudRelayDesc: string;
  connectCloudPrivateServerToggle: string;

  // Switch Computer Sheet & Left Drawer
  switchHostSheetTitle: string;
  switchHostFilterPlaceholder: string;
  switchHostComputersSection: string;
  switchHostEmptyTitle: string;
  switchHostEmptyConnectCta: string;
  switchHostTransportLan: (latencyMs?: number) => string;
  switchHostTransportCloud: string;
  switchHostProjectRow: (projectName: string) => string;
  switchHostOfflineCollapsed: (offlineCount: number) => string;
  switchHostAddComputerCta: string;
  drawerSearchPlaceholder: string;
  drawerHostsSection: string;
  drawerAddShort: string;
  drawerConnectShort: string;
  drawerRecentChatsSection: string;
  drawerGeneralSection: string;
  drawerSyncedBadge: string;
  drawerGroupToday: string;
  drawerGroupYesterday: string;
  drawerGroupRecent7Days: string;
  drawerGroupOlder: string;
  drawerRenameTitle: string;
  drawerRenamePlaceholder: string;
  drawerDeleteAction: string;
  drawerFooterAccountDevices: (deviceCount: number) => string;

  // Model & Engine Sheet
  modelEngineTitleDirect: string;
  modelEngineTitleHost: string;
  modelEngineConfigureMoreProviders: string;
  modelCapabilityVision: string;
  modelCapabilityReasoning: string;
  acpContinueCurrentChat: string;
  acpStartNewChat: string;

  // Deliverable Cards, Code Blocks & Turn Footer
  codeBlockLines: (lineCount: number) => string;
  codeBlockExpand: string;
  diffCardTitle: (fileCount: number) => string;
  diffCardMoreFiles: (moreCount: number) => string;
  diffViewerCopyPatch: string;
  artifactCardTitle: (fileCount: number) => string;
  artifactLivePreviewLabel: string;
  artifactDiagramLabel: string;
  swarmCardTitle: (agentCount: number) => string;
  swarmCardCompletedCount: (doneCount: number, totalCount: number) => string;
  swarmWorkerWorkingLabel: string;
  swarmHiveTabMembers: string;
  swarmHiveTabBoard: string;
  turnCopy: string;
  turnCopied: string;
  turnShare: string;
  turnSharePlainText: string;
  turnCopyMarkdown: string;
  turnExportImageCard: string;
  turnRegenerate: string;

  // Localized Inline Error Recovery
  errorMissingApiKeyTitle: (vendorName?: string) => string;
  errorMissingApiKeyDetail: string;
  errorMissingApiKeyPrimary: string;
  errorMissingApiKeySecondary: string;
  errorHostOfflineTitle: (hostName?: string) => string;
  errorHostOfflineDetail: string;
  errorHostOfflinePrimary: string;
  errorHostOfflineSecondary: string;
  errorAuthFailedTitle: string;
  errorAuthFailedDetail: string;
  errorAuthFailedPrimary: string;
  errorRateLimitTitle: string;
  errorRateLimitDetail: string;
  errorRateLimitPrimary: string;
  errorRateLimitSecondary: string;
  errorNetworkTitle: string;
  errorNetworkDetail: string;
  errorNetworkPrimary: string;
  errorE2eePassphraseTitle: string;
  errorE2eePassphraseDetail: string;
  errorE2eePassphrasePrimary: string;
  errorLanUnreachableTitle: (hostAddr?: string) => string;
  errorLanUnreachableDetail: string;
  errorLanUnreachablePrimary: string;
  errorLanUnreachableSecondary: string;
  errorRpcFailedTitle: string;
  errorRpcFailedDetail: string;
  errorRpcFailedPrimary: string;
  hostE2eeLockedBanner: string;
  hostE2eeMismatchBanner: string;
  hostE2eeUnlockAction: string;

  // Phase U5 Unified Cross-Engine Handoff & ACP-First Switcher
  pocketDirectFallbackBanner: string;
  diffOfflineReadonlyTag: string;
  modelEngineLocalAgentsSection: string;
  modelEngineDirectModelsSection: string;
  agentGoLoginBadge: string;
  agentGoLoginHint: (agentName: string) => string;
  agentReadyLabel: string;
  agentSubmodelHeading: string;
  agentThinkingDepthHeading: string;

  // v0.8.5 Adaptive Desktop Workbench & Wide Composer
  workbenchChangesTab: string;
  workbenchCanvasTab: string;
  workbenchActivityTab: string;
  workbenchToggleLabel: string;
  workbenchLeftSidebarToggleLabel: string;
  workbenchEmptyChangesTitle: string;
  workbenchEmptyChangesBody: string;
  workbenchEmptyCanvasTitle: string;
  workbenchEmptyCanvasBody: string;
  workbenchEmptyActivityTitle: string;
  workbenchEmptyActivityBody: string;
  workbenchPlanSectionTitle: string;
  workbenchToolsSectionTitle: string;
  workbenchSendShortcutHint: string;
  workbenchReasoningLabel: string;

  // v0.9.0 Quiet Power Interactions & Performance
  loadEarlierMessages: (remainingCount: number) => string;
  pastedSnippetChip: (lineCount: number) => string;
  pastedSnippetModalTitle: string;
  pastedSnippetMeta: (lines: number, chars: number) => string;
  pastedSnippetExpandInline: string;
  pastedSnippetRemove: string;
  commandPalettePlaceholder: string;
  commandPaletteRecentGroup: string;
  commandPaletteThreadsGroup: string;
  commandPaletteProjectsGroup: string;
  commandPaletteEnginesGroup: string;
  commandPaletteFilesGroup: string;
  commandPaletteActionsGroup: string;
  commandPaletteEmpty: string;
  commandPaletteMentionAction: string;
  commandPaletteToggleThemeAction: (isCurrentlyDark: boolean) => string;
  quoteActionLabel: string;
  forkFromTurnActionLabel: string;
  retryWithEngineActionLabel: string;
  retryWithEngineTitle: string;
  queueSteerNowAction: string;
  queueEditAction: string;
  queueOverflowChip: (extraCount: number) => string;
  liveRelayRunningText: (deviceName: string, taskTitle: string) => string;
  liveRelayApprovalText: (deviceName: string) => string;

  // Phase 2 Cross-Vendor ACP Peer Collaboration (§1.2 & §2)
  peerMentionReferenceAction: string;
  peerMentionReadOnlySuffix: string;
  peerMentionReadOnlyNotice: string;
  peerMentionStripTitle: string;
  peerMentionEmpty: string;
  peerHandoffDelegatedTo: (name: string, engine: string) => string;
  peerHandoffStatusPending: string;
  peerHandoffStatusReplied: string;
  peerHandoffStatusFailed: string;
  peerHandoffOpenLink: string;
  peerHandoffSentHeading: string;
  peerHandoffReplyHeading: string;
  peerOriginFrom: (name: string, engine: string) => string;
  retryBackToPreviousVersion: (versionNumber: number, total: number) => string;
  retryRetryAgain: string;
  retryCancelledNotice: string;
}
