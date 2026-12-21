import type { CommonDomainMessages } from '../types';

export const EN_COMMON: CommonDomainMessages = {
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
    quotaExhausted: 'Weekly quota reached (switched model automatically)',
    untitledChat: 'New Chat',
    expand: 'Expand',
    collapse: 'Collapse',
    comingSoon: 'Not yet available'
  },
  topbar: {
    toggleSidebar: 'Toggle sidebar',
    pendingApprovalCount: (count) => `${count} pending`,
    viewSwitcherLabel: 'Conversation or Team View'
  },
  daemon: {
    daemonErrorTitle: 'Local Engine unavailable',
    daemonErrorDetail:
      'Fugue could not connect to the Local Engine. Review the diagnostics below and restart.',
    daemonRestart: 'Restart Local Engine',
    daemonRetrying: 'Restarting Local Engine…'
  },
  sidebar: {
    newChat: 'New Chat',
    chatsSection: 'Chats',
    projectsSection: 'Projects',
    addProject: 'Add local project',
    newProjectAgent: 'New Chat in this project',
    draftAgent: 'New Chat (draft)',
    emptyProjectHint: 'New Chat',
    projectSettings: 'Project settings & knowledge',
    noProjects: 'Add a local project',
    emptyChats: 'No chats yet',
    teamBadge: (count) => `${count} in team`,
    leadRole: 'Lead',
    settings: 'Settings',
    noModelStatus: 'No model configured',
    connectionLost: 'Connection lost',
    retryConnection: 'Retry',
    daemonOffline: 'Local Engine offline',
    restartDaemon: 'Restart',
    renameChat: 'Rename',
    deleteChat: 'Delete',
    moreActions: 'More actions',
    pinChat: 'Pin Conversation',
    unpinChat: 'Unpin Conversation',
    copyAgentId: 'Copy Session ID',
    agentIdCopied: 'Session ID copied',
    copyChatTitle: 'Copy Title',
    chatTitleCopied: 'Title copied',
    forkChat: 'Fork Conversation',
    filterChatsPlaceholder: 'Filter conversations…',
    clearFilter: 'Clear filter',
    noFilteredChats: 'No matching conversations',
    dirtyWorktreeDeleteTitle: 'Uncommitted Isolated Branch Changes Detected',
    dirtyWorktreeDeleteDesc: (branch) =>
      branch
        ? `The isolated branch workspace on ${branch} has uncommitted or unmerged local code. Choose how to proceed:`
        : 'This conversation’s isolated branch workspace contains uncommitted or unmerged local code. Choose how to proceed:',
    dirtyWorktreeFilesSummary: (dirtyCount, untrackedCount, unmergedCount) => {
      const parts: string[] = [];
      if (dirtyCount > 0) parts.push(`${dirtyCount} modified ${dirtyCount === 1 ? 'file' : 'files'}`);
      if (untrackedCount > 0) {
        parts.push(`${untrackedCount} untracked ${untrackedCount === 1 ? 'file' : 'files'}`);
      }
      if (unmergedCount > 0) {
        parts.push(`${unmergedCount} unmerged ${unmergedCount === 1 ? 'commit' : 'commits'}`);
      }
      return parts.join(' · ');
    },
    dirtyWorktreeUninspectable:
      'Unable to inspect Git status for this isolated branch workspace; treating it as containing unsaved changes.',
    keepWorktreeDeleteChat: 'Delete Chat Only (Keep Code)',
    discardWorktreeDeleteChat: 'Delete & Discard Changes'
  },
  stage: {
    setupTitle: 'Connect a model to begin',
    setupDesc: 'Add an API key or enable a Local CLI Engine in Settings to start chatting.',
    setupCta: 'Configure Model or Local Engine',
    idleTitle: 'Select a conversation, or start a new one',
    startNewWork: 'Start a new session',
    idleNewChat: 'New Chat',
    idleAddProject: 'Open Local Project',
    needModelBanner: 'Enable at least one model to start chatting.',
    draftReadyTitle: 'New Chat',
    draftReadySubtitle: 'Pick a project and branch if needed, then send your first message.',
    projectDraftHeading: (projectName) => `Start a task in ${projectName}`,
    createsAgentOnFirstMessage: 'Creates a new session on first message',
    localFolderTag: 'Local folder',
    standaloneDraftTitle: 'New Chat',
    standaloneDraftSubtitle:
      'Quick Q&A, design exploration, or drafting — bind a local project below anytime.',
    projectDraftBreadcrumb: 'New project draft',
    standaloneDraftBreadcrumb: 'New chat draft',
    sidebarDraftAgent: 'New Chat (draft)',
    connectModelToStart: 'Connect a local agent or model',
    scanLocalAgents: 'Scan Local CLI Agents',
    scanningLocalAgents: 'Scanning local CLI agents…',
    addApiKeyOrSignIn: 'Add API Key or Sign In',
    scanNoneFoundHint: 'No ready local CLI agents were found. Add an API key or sign in to get started.',
    scanAuthRequiredHint: (agents) => `${agents} detected but needs sign-in in your terminal, or add an API key to start.`,
    configureModelOrEngine: 'Configure Model or Local Engine',
    signInToSyncConfig: 'Sign in to Sync Config',
    howCanIHelp: 'How can I help?',
    backToBottom: 'Scroll to bottom',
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
  citation: {
    titleFallback: (docId) => `Source · ${docId}`,
    sourceExcerpt: 'Cited Excerpt',
    noLocalExcerpt: 'Excerpt not cached locally; full text loads when connected.',
    versionLineage: (count) => `Revision History (${count})`,
    citedBadge: 'Cited'
  },
  dialogs: {
    openProjectTitle: 'Add Local Project',
    openProjectSubtitle:
      'Link a local directory with isolated conversations, permissions, and project knowledge.',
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
    upToDateToast: (version) => (version ? `You’re up to date (v${version})` : 'You’re up to date'),
    checkFailedToast: 'Update check failed',
    toastOk: 'OK',
    toastRetry: 'Retry',
    available: (version) => `Update v${version} available`,
    downloading: (version, percent) =>
      percent !== undefined ? `Downloading v${version} (${percent}%)` : `Downloading v${version}…`,
    readyTitle: (version) => `v${version} is ready to install`,
    readySidebarCta: (version) => `v${version} ready · Restart`,
    availableSidebarCta: (version) => `Update v${version}`,
    updateReadyInline: (version) => `Version v${version} ready · Restart to update`,
    downloadNow: 'Download Update',
    downloadFromGithub: 'Download from GitHub',
    restartToUpdate: 'Restart & Update',
    restarting: 'Installing & restarting…',
    autoDownloadLabel: 'Download updates automatically',
    autoDownloadDesc:
      'Quietly downloads new releases in the background so you can restart whenever convenient',
    releaseNotes: 'Release notes',
    readOnlyVolumeHint:
      'Fugue is running from a read-only disk image. Move Fugue.app into /Applications before installing in-app updates.',
    manualInstallHint:
      'This macOS preview build is not signed with an Apple Developer ID certificate, so in-app auto-install is unavailable. Download the latest DMG from GitHub Releases and drag Fugue.app into /Applications.',
    unavailableInWeb: 'In-app updates are only available in the desktop app.'
  }
};
