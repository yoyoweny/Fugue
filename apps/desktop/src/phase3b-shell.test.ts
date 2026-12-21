import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentInstanceSummary,
  CloudConnectionStatus,
  CollabGroup,
  ProjectWorkspace,
  SessionSearchHit
} from '@fugue/protocol';
import { ColdEmptyStage } from './app/EmptyStageViews';
import { TopBar } from './app/TopBar';
import {
  deriveActiveDirectoryGrants,
  filterVisibleWorkbenchTabs
} from './app/useLabsPrefs';
import {
  AccountSyncDialog,
  getVisibleOAuthProviders
} from './components/AccountSyncDialog';
import {
  AccountComplianceFooter,
  FUGUE_PRIVACY_POLICY_URL,
  FUGUE_TERMS_OF_SERVICE_URL
} from './components/account-sync/AccountComplianceFooter';
import { GeneralSettingsPanel } from './components/settings/GeneralSettingsPanel';
import {
  DEFAULT_PRODUCTION_CLOUD_SERVER_URL,
  defaultCloudConnectionStatus
} from './state/helpers/provider-defaults';
import {
  CommandPalette,
  buildCommandPaletteItems,
  splitSnippetHighlight
} from './components/CommandPalette';
import { AgentContextMenuPanel, Sidebar } from './components/Sidebar';
import { QrCodeSvg, buildQrSvgPath, encodeQrMatrix } from './components/ui/QrCodeSvg';
import { getMessages } from './i18n';
import type { PendingToolApproval, WorkbenchPaneTab } from './state/workbench-types';

const SAMPLE_PROJECT: ProjectWorkspace = {
  projectId: 'proj-1',
  name: 'ConsumAgent',
  workspaceRoot: '/workspace/ConsumAgent',
  createdAt: 100
};

const SAMPLE_AGENT: AgentInstanceSummary = {
  agentId: 'agent-deadbeef-99887766',
  projectId: 'proj-1',
  displayName: 'Refactor Desktop Shell',
  engineType: 'native',
  modelId: 'gpt-5',
  lifecycleState: 'WAITING',
  isolationMode: 'shared_tree',
  baseBranch: 'main',
  createdAt: 200
};

const SAMPLE_STANDALONE_AGENT: AgentInstanceSummary = {
  agentId: 'agent-standalone-1234',
  projectId: '__general__',
  displayName: 'Quick Architecture Note',
  engineType: 'native',
  modelId: 'gpt-5',
  lifecycleState: 'WAITING',
  isolationMode: 'shared_tree',
  createdAt: 210
};

const SAMPLE_ARCHIVED_AGENT: AgentInstanceSummary = {
  agentId: 'agent-archived-5678',
  projectId: '__general__',
  displayName: 'Old Archived Thread',
  engineType: 'native',
  modelId: 'gpt-5',
  lifecycleState: 'WAITING',
  isolationMode: 'shared_tree',
  createdAt: 150,
  archivedAt: 180
};

const SAMPLE_COLLAB_GROUP: CollabGroup = {
  groupId: 'grp-1',
  projectId: 'proj-1',
  name: 'Phase 3B Team',
  sharedGoal: 'Rebuild desktop shell and 5-tab settings',
  leadAgentId: SAMPLE_AGENT.agentId,
  status: 'active',
  createdAt: 250
};

const SIGNED_OUT_CLOUD: CloudConnectionStatus = {
  loggedIn: false,
  serverUrl: 'https://fugue-cloud.ravokitor.com',
  deviceId: 'dev-win-1',
  deviceName: 'Windows Studio',
  hostRelayEnabled: false,
  relayConnected: false,
  e2eeUnlocked: false,
  availableOAuthProviders: ['github', 'google', 'apple'],
  devices: [],
  lanPairing: {
    lanUrl: 'http://198.51.100.42:55321',
    qrPayload: 'fugue://lan?host=198.51.100.42&port=55321&token=abcdef123456',
    host: '198.51.100.42',
    port: 55321,
    deviceName: 'Windows Studio'
  }
};

const SIGNED_IN_CLOUD: CloudConnectionStatus = {
  ...SIGNED_OUT_CLOUD,
  loggedIn: true,
  e2eeUnlocked: true,
  relayConnected: true,
  user: {
    userId: 'usr-1',
    email: 'dev@fugue.app',
    displayName: 'Fugue Dev',
    providers: ['github'],
    createdAt: 100
  }
};

const noop = () => {};
const asyncNoop = async () => {};

describe('Phase 3B Shell & Sidebar UI discipline', () => {
  it('TopBar hides Chat/Team switcher when no collab group exists and renders zero raw agentId hashes', () => {
    const m = getMessages('zh-CN');
    const singleThreadHtml = renderToStaticMarkup(
      createElement(TopBar, {
        m,
        modKey: '⌘',
        sidebarOpen: true,
        macOverlay: true,
        windowsOverlay: false,
        showRightWorkbench: false,
        activeAgent: SAMPLE_AGENT,
        activeProject: SAMPLE_PROJECT,
        isStandaloneActive: false,
        isDraftMode: false,
        draftProject: null,
        draftProjectGit: undefined,
        draftBranchName: null,
        isDraftWorktree: false,
        activeMainView: 'chat',
        projectGroups: [],
        teamCompletedCount: 0,
        teamTotalTasks: 0,
        pendingApprovalCount: 0,
        activeDiffCount: 2,
        activeDiffTotals: { additions: 14, deletions: 3 },
        activeSwarmSession: undefined,
        activeSwarmWorkingCount: 0,
        isSwarmLive: false,
        onJumpToPendingApproval: noop,
        onSelectMainView: noop,
        onToggleWorkbench: noop
      })
    );

    expect(singleThreadHtml).not.toContain('data-testid="topbar-collab-switcher"');
    expect(singleThreadHtml).not.toContain('role="tablist"');
    expect(singleThreadHtml).not.toContain(SAMPLE_AGENT.agentId);
    expect(singleThreadHtml).not.toContain('agent-de');
    expect(singleThreadHtml).not.toContain('data-copy-agent-id-btn');
    expect(singleThreadHtml).toContain('Refactor Desktop Shell');
    expect(singleThreadHtml).toContain('data-testid="topbar-project-chip"');
    expect(singleThreadHtml).toContain('ConsumAgent');
    expect(singleThreadHtml).toContain('+14');
    expect(singleThreadHtml).toContain('-3');

    const withGroupHtml = renderToStaticMarkup(
      createElement(TopBar, {
        m,
        modKey: '⌘',
        sidebarOpen: true,
        macOverlay: true,
        windowsOverlay: false,
        showRightWorkbench: false,
        activeAgent: SAMPLE_AGENT,
        activeProject: SAMPLE_PROJECT,
        isStandaloneActive: false,
        isDraftMode: false,
        draftProject: null,
        draftProjectGit: undefined,
        draftBranchName: null,
        isDraftWorktree: false,
        activeMainView: 'chat',
        projectGroups: [SAMPLE_COLLAB_GROUP],
        teamCompletedCount: 1,
        teamTotalTasks: 3,
        pendingApprovalCount: 0,
        activeDiffCount: 0,
        activeDiffTotals: { additions: 0, deletions: 0 },
        activeSwarmSession: undefined,
        activeSwarmWorkingCount: 0,
        isSwarmLive: false,
        onJumpToPendingApproval: noop,
        onSelectMainView: noop,
        onToggleWorkbench: noop
      })
    );

    expect(withGroupHtml).toContain('data-testid="topbar-collab-switcher"');
    expect(withGroupHtml).toContain('role="tablist"');
  });

  it('Sidebar renders 2 top buttons (no search box), flat 2-item footer, quiet updateReadyInline only when ready, and context menu Copy Session ID', () => {
    const m = getMessages('zh-CN');
    const baseSidebarProps = {
      locale: 'zh-CN' as const,
      isOpen: true,
      macOverlay: true,
      projects: [SAMPLE_PROJECT],
      standaloneChats: [SAMPLE_STANDALONE_AGENT],
      getProjectAgents: (projectId: string) =>
        projectId === SAMPLE_PROJECT.projectId ? [SAMPLE_AGENT] : [],
      activeProjectId: SAMPLE_PROJECT.projectId,
      activeAgentId: SAMPLE_AGENT.agentId,
      collabGroups: [],
      collabMembers: [],
      pendingApprovalAgentIds: new Set<string>(),
      hasAnyActiveModel: true,
      connectionMode: 'live' as const,
      streamStatus: 'connected' as const,
      pinnedAgentIds: [SAMPLE_STANDALONE_AGENT.agentId],
      archivedAgents: [SAMPLE_ARCHIVED_AGENT],
      cloudStatus: SIGNED_IN_CLOUD,
      onSelectProject: noop,
      onSelectAgent: noop,
      onNewStandaloneChat: noop,
      onAddProject: noop,
      onCreateProjectAgent: noop,
      onOpenProjectSettings: noop,
      onRenameAgent: asyncNoop,
      onDeleteAgent: asyncNoop,
      onOpenCommandPalette: noop,
      onOpenCollab: noop,
      onOpenSettings: noop,
      onOpenProviders: noop,
      onRetryConnection: noop,
      onOpenAccountSync: noop
    };

    // Downloading / checking should NOT render any bulky update box
    const downloadingHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        ...baseSidebarProps,
        updateState: {
          supported: true,
          currentVersion: '1.0.0',
          status: 'downloading',
          latestVersion: '1.1.0',
          autoDownload: true
        }
      })
    );
    expect(downloadingHtml).not.toContain('<input');
    expect(downloadingHtml).toContain('data-testid="sidebar-new-chat-btn"');
    expect(downloadingHtml).toContain('data-testid="sidebar-cmdk-trigger"');
    expect(downloadingHtml).toContain('data-testid="sidebar-pinned-section"');
    expect(downloadingHtml).toContain('data-testid="sidebar-projects-section"');
    expect(downloadingHtml).toContain('data-testid="sidebar-standalone-section"');
    expect(downloadingHtml).toContain('data-testid="sidebar-archived-toggle"');
    expect(downloadingHtml).toContain('data-testid="sidebar-account-sync-btn"');
    expect(downloadingHtml).toContain('data-sync-status-dot="synced"');
    expect(downloadingHtml).toContain('data-testid="sidebar-settings-btn"');
    expect(downloadingHtml).not.toContain('data-testid="sidebar-update-ready-hint"');

    // Ready state renders ONLY quiet single-line updateReadyInline corner hint
    const readyHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        ...baseSidebarProps,
        updateState: {
          supported: true,
          currentVersion: '1.0.0',
          status: 'ready',
          latestVersion: '1.1.0',
          autoDownload: true
        }
      })
    );
    expect(readyHtml).toContain('data-testid="sidebar-update-ready-hint"');
    expect(readyHtml).toContain(m.updater.updateReadyInline('1.1.0'));

    // Ordering: Pinned -> Projects -> Standalone -> Archived
    expect(readyHtml.indexOf('sidebar-pinned-section')).toBeLessThan(
      readyHtml.indexOf('sidebar-projects-section')
    );
    expect(readyHtml.indexOf('sidebar-projects-section')).toBeLessThan(
      readyHtml.indexOf('sidebar-standalone-section')
    );
    expect(readyHtml.indexOf('sidebar-standalone-section')).toBeLessThan(
      readyHtml.indexOf('sidebar-archived-toggle')
    );

    // Session context menu retains Copy Session ID moved from TopBar
    const contextMenuHtml = renderToStaticMarkup(
      createElement(AgentContextMenuPanel, {
        menu: { agent: SAMPLE_AGENT, x: 100, y: 120 },
        locale: 'zh-CN',
        m,
        isPinned: false,
        onClose: noop,
        onBeginRename: noop,
        onCopyAgentId: noop,
        onCopyTitle: noop,
        onRequestDelete: noop
      })
    );
    expect(contextMenuHtml).toContain('data-testid="sidebar-copy-session-id"');
    expect(contextMenuHtml).toContain(m.sidebar.copyAgentId);
  });

  it('AccountSyncDialog hides Apple login on Windows and collapses custom server & LAN URL behind advanced toggle by default', () => {
    expect(getVisibleOAuthProviders('windows').map((p) => p.id)).toEqual(['github', 'google']);
    expect(getVisibleOAuthProviders('macos').map((p) => p.id)).toEqual([
      'github',
      'google',
      'apple'
    ]);

    const winHtml = renderToStaticMarkup(
      createElement(AccountSyncDialog, {
        open: true,
        onClose: noop,
        locale: 'zh-CN',
        status: SIGNED_OUT_CLOUD,
        platform: 'windows',
        onStartOAuth: async () => ({ authorizeUrl: 'https://fugue-cloud.ravokitor.com/oauth', state: 'st' }),
        onVerifyEmail: asyncNoop
      })
    );

    expect(winHtml).toContain('data-oauth-provider="github"');
    expect(winHtml).toContain('data-oauth-provider="google"');
    expect(winHtml).not.toContain('data-oauth-provider="apple"');
    expect(winHtml).toContain('data-testid="advanced-server-options-toggle"');
    expect(winHtml).toContain('aria-expanded="false"');
    expect(winHtml).not.toContain('data-testid="custom-server-url-input"');
    expect(winHtml).not.toContain('198.51.100.42');
    expect(winHtml).toContain('端到端加密同步');
    expect(winHtml).not.toContain('零知识加密');
    expect(winHtml).not.toContain('PBKDF2');

    const macHtml = renderToStaticMarkup(
      createElement(AccountSyncDialog, {
        open: true,
        onClose: noop,
        locale: 'en',
        status: SIGNED_OUT_CLOUD,
        platform: 'macos',
        onStartOAuth: async () => ({ authorizeUrl: 'https://fugue-cloud.ravokitor.com/oauth', state: 'st' }),
        onVerifyEmail: asyncNoop
      })
    );
    expect(macHtml).toContain('data-oauth-provider="apple"');
    expect(winHtml).toContain(`href="${FUGUE_PRIVACY_POLICY_URL}"`);
    expect(winHtml).toContain(`href="${FUGUE_TERMS_OF_SERVICE_URL}"`);
    expect(winHtml).toContain('隐私政策');
    expect(winHtml).toContain('服务条款');
    expect(winHtml).not.toContain('data-testid="account-delete-section"');
    expect(defaultCloudConnectionStatus().serverUrl).toBe('https://fugue-cloud.ravokitor.com');
    expect(DEFAULT_PRODUCTION_CLOUD_SERVER_URL).toBe('https://fugue-cloud.ravokitor.com');

    // Signed-in state surfaces permanent delete account trigger + 2-step confirmation + legal links
    const signedInStatus: CloudConnectionStatus = {
      ...SIGNED_OUT_CLOUD,
      loggedIn: true,
      user: {
        userId: 'usr-1',
        email: 'founder@example.test',
        displayName: 'Founder',
        providers: ['email'],
        createdAt: 100
      }
    };
    const signedInHtml = renderToStaticMarkup(
      createElement(AccountSyncDialog, {
        open: true,
        onClose: noop,
        locale: 'zh-CN',
        status: signedInStatus,
        onLogout: asyncNoop,
        onDeleteAccount: asyncNoop
      })
    );
    expect(signedInHtml).toContain('data-testid="account-delete-section"');
    expect(signedInHtml).toContain('data-testid="account-delete-trigger-btn"');
    expect(signedInHtml).toContain('永久注销账号');
    expect(signedInHtml).toContain(`href="${FUGUE_PRIVACY_POLICY_URL}"`);
    expect(signedInHtml).toContain(`href="${FUGUE_TERMS_OF_SERVICE_URL}"`);

    const onConfirmDelete = vi.fn();
    const confirmFooterHtml = renderToStaticMarkup(
      createElement(AccountComplianceFooter, {
        locale: 'en',
        m: getMessages('en'),
        isSignedIn: true,
        hasDeleteAccount: true,
        confirmDeleteOpen: true,
        deletingAccount: false,
        onRequestDeleteConfirm: noop,
        onCancelDeleteConfirm: noop,
        onConfirmDeleteAccount: onConfirmDelete
      })
    );
    expect(confirmFooterHtml).toContain('data-testid="account-delete-confirm-panel"');
    expect(confirmFooterHtml).toContain('data-testid="account-delete-confirm-btn"');
    expect(confirmFooterHtml).toContain('Confirm Permanent Deletion');
    expect(confirmFooterHtml).toContain('Privacy Policy');
    expect(confirmFooterHtml).toContain('Terms of Service');

    // GeneralSettingsPanel also exposes soft Privacy Policy & Terms of Service links
    const generalSettingsHtml = renderToStaticMarkup(
      createElement(GeneralSettingsPanel, {
        locale: 'zh-CN',
        resetNonce: 0,
        themePreference: 'dark',
        localePreference: 'zh-CN',
        sendShortcut: 'enter',
        onChangeTheme: noop,
        onChangeLocale: noop,
        onChangeSendShortcut: noop,
        onError: noop
      })
    );
    expect(generalSettingsHtml).toContain('data-testid="legal-compliance-links"');
    expect(generalSettingsHtml).toContain(`href="${FUGUE_PRIVACY_POLICY_URL}"`);
    expect(generalSettingsHtml).toContain(`href="${FUGUE_TERMS_OF_SERVICE_URL}"`);
  });

  it('ColdEmptyStage and Labs prefs helpers enforce §2.2 & §3.2 rules cleanly', () => {
    const m = getMessages('zh-CN');
    const coldHtml = renderToStaticMarkup(
      createElement(ColdEmptyStage, {
        m,
        onConfigureModel: noop,
        onOpenAccountSync: noop
      })
    );
    expect(coldHtml).toContain('data-testid="stage-cold-empty"');
    expect(coldHtml).toContain(m.stage.connectModelToStart);
    expect(coldHtml).toContain('data-testid="cold-empty-scan-btn"');
    expect(coldHtml).toContain('data-testid="cold-empty-configure-btn"');

    const sampleTabs: WorkbenchPaneTab[] = [
      { id: 't-diff', kind: 'diff', title: 'Diff', createdAt: 1 },
      { id: 't-files', kind: 'files', title: 'Files', createdAt: 2 },
      { id: 't-swarm', kind: 'swarm', title: 'Swarm', createdAt: 3 },
      { id: 't-insp', kind: 'inspector', title: 'Inspector', createdAt: 4 }
    ];
    expect(
      filterVisibleWorkbenchTabs(sampleTabs, {
        developerDiagnosticsEnabled: false,
        labsSwarmEnabled: false,
        hasActiveSwarmSession: false
      }).map((t) => t.kind)
    ).toEqual(['diff', 'files']);
    expect(
      filterVisibleWorkbenchTabs(sampleTabs, {
        developerDiagnosticsEnabled: true,
        labsSwarmEnabled: false,
        hasActiveSwarmSession: true
      }).map((t) => t.kind)
    ).toEqual(['diff', 'files', 'swarm', 'inspector']);

    const sampleApprovals: PendingToolApproval[] = [
      {
        callId: 'c1',
        projectId: 'proj-1',
        agentId: SAMPLE_AGENT.agentId,
        runId: 'r1',
        toolName: 'fs_write',
        args: {},
        requestedAt: 1,
        status: 'approved',
        allowDirectoryScope: '/workspace/ConsumAgent/apps'
      },
      {
        callId: 'c2',
        projectId: 'proj-1',
        agentId: SAMPLE_AGENT.agentId,
        runId: 'r1',
        toolName: 'fs_write',
        args: {},
        requestedAt: 2,
        status: 'approved',
        allowDirectoryScope: '/workspace/ConsumAgent/packages'
      }
    ];
    expect(
      deriveActiveDirectoryGrants(
        sampleApprovals,
        new Set(['/workspace/ConsumAgent/packages'])
      )
    ).toEqual(['/workspace/ConsumAgent/apps']);
  });

  it('CommandPalette and QrCodeSvg preserve all exports and behavior after modular split', () => {
    const hits: SessionSearchHit[] = [
      {
        messageId: 'msg-1',
        projectId: 'proj-1',
        projectName: 'ConsumAgent',
        agentId: SAMPLE_AGENT.agentId,
        agentName: SAMPLE_AGENT.displayName,
        role: 'assistant',
        snippet: 'Refactored sidebar flat footer cleanly',
        createdAt: 300
      }
    ];
    expect(splitSnippetHighlight('Refactored sidebar flat footer', 'Sidebar')).toEqual([
      { text: 'Refactored ', match: false },
      { text: 'sidebar', match: true },
      { text: ' flat footer', match: false }
    ]);

    const t0 = performance.now();
    const items = buildCommandPaletteItems({
      query: 'rds',
      locale: 'zh-CN',
      projects: [SAMPLE_PROJECT],
      agents: [SAMPLE_AGENT, SAMPLE_STANDALONE_AGENT],
      activeAgent: SAMPLE_AGENT,
      enabledModels: [],
      themePreference: 'dark',
      messageHits: hits
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(50);
    expect(items.some((i) => i.group === 'agents' && i.agentId === SAMPLE_AGENT.agentId)).toBe(true);
    expect(items.some((i) => i.group === 'messages' && i.hit.messageId === 'msg-1')).toBe(true);

    const paletteHtml = renderToStaticMarkup(
      createElement(CommandPalette, {
        open: true,
        locale: 'zh-CN',
        projects: [SAMPLE_PROJECT],
        agents: [SAMPLE_AGENT],
        activeAgent: SAMPLE_AGENT,
        enabledModels: [],
        themePreference: 'dark',
        onClose: noop,
        onSearchMessages: async () => hits,
        onSelectAgent: noop,
        onSelectProject: noop,
        onOpenFile: noop,
        onSwitchModel: noop,
        onNewChat: noop,
        onToggleTheme: noop,
        onCheckUpdates: noop,
        onToggleArchiveActive: noop,
        onOpenSkills: noop,
        onOpenSettings: noop
      })
    );
    expect(paletteHtml).toContain('data-testid="command-palette"');
    expect(paletteHtml).toContain('Refactor Desktop Shell');

    const payload = 'fugue://pair?server=https%3A%2F%2Ffugue-cloud.ravokitor.com&token=tok-123&deviceId=d1';
    const matrix = encodeQrMatrix(payload);
    expect(matrix).not.toBeNull();
    expect(buildQrSvgPath(matrix!).length).toBeGreaterThan(150);
    expect(encodeQrMatrix('z'.repeat(600))).toBeNull();

    const qrHtml = renderToStaticMarkup(
      createElement(QrCodeSvg, {
        value: payload,
        sizePx: 120,
        ariaLabel: 'Cloud Pair QR',
        testId: 'phase3b-qr-svg'
      })
    );
    expect(qrHtml).toContain('data-testid="phase3b-qr-svg"');
    expect(qrHtml).toContain('fill="#ffffff"');
    expect(qrHtml).toContain('fill="#111111"');
  });
});
