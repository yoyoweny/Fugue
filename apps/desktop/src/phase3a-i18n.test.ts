import { describe, expect, it } from 'vitest';
import type {
  AccessClearanceTier,
  AgentEngineType,
  AgentLifecycleState,
  ModelTrustDomain,
  ReasoningEffortLevel
} from '@fugue/protocol';
import {
  formatAccessTier,
  formatEffortLabel,
  formatEngineLabel,
  formatLifecycleState,
  formatTrustDomain,
  formatTrustDomainOption,
  getMessages,
  modKeyLabel,
  resolveEffectiveLocale,
  type EffectiveLocale,
  type Messages
} from './i18n';

interface LeafEntry {
  path: string;
  kind: 'string' | 'function';
  value: string | ((...args: never[]) => string);
}

const FORBIDDEN_JARGON_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: '守护进程', regex: /守护进程/ },
  { label: 'Daemon', regex: /\bDaemon\b/i },
  { label: 'Harness', regex: /\bHarness\b/i },
  { label: '遥测', regex: /遥测/ },
  { label: 'Telemetry', regex: /\bTelemetry\b/i },
  { label: '甜蜜点', regex: /甜蜜点/ },
  { label: 'Sweet Spot', regex: /\bSweet Spot\b/i },
  { label: '投影压缩', regex: /投影压缩/ },
  { label: 'Git Worktree', regex: /Git Worktree/i },
  { label: 'Worktree', regex: /\bWorktree\b/i },
  { label: 'ACP 原厂智能体', regex: /ACP 原厂智能体/ },
  { label: 'Bridge', regex: /\bBridge\b/i },
  { label: '桥接', regex: /桥接/ },
  { label: 'MCP 服务器', regex: /MCP 服务器/ },
  { label: 'MCP Server', regex: /\bMCP Server/i },
  { label: '零知识加密', regex: /零知识加密/ },
  { label: '零知识', regex: /零知识/ },
  { label: 'zero-knowledge', regex: /zero-knowledge/i },
  { label: 'PBKDF2', regex: /\bPBKDF2\b/i },
  { label: '已降级', regex: /已降级/ },
  { label: '降级', regex: /降级/ },
  { label: 'Fallback', regex: /\bFallback\b/i },
  { label: '即将支持', regex: /即将支持/ },
  { label: 'Coming soon', regex: /\bComing soon\b/i }
];

const FUNCTION_SAMPLE_INVOCATIONS: Record<string, ReadonlyArray<ReadonlyArray<unknown>>> = {
  'topbar.pendingApprovalCount': [[3]],
  'sidebar.teamBadge': [[2]],
  'sidebar.dirtyWorktreeDeleteDesc': [['feat/ui-refresh'], [undefined]],
  'sidebar.dirtyWorktreeFilesSummary': [[2, 1, 1]],
  'stage.projectDraftHeading': [['Fugue']],
  'stage.scanAuthRequiredHint': [['Codex']],
  'citation.titleFallback': [['doc-1']],
  'citation.versionLineage': [[3]],
  'updater.currentVersion': [['1.0.0']],
  'updater.upToDateToast': [['1.0.0'], [undefined]],
  'updater.available': [['1.1.0']],
  'updater.downloading': [['1.1.0', 45], ['1.1.0']],
  'updater.readyTitle': [['1.1.0']],
  'updater.readySidebarCta': [['1.1.0']],
  'updater.availableSidebarCta': [['1.1.0']],
  'updater.updateReadyInline': [['1.1.0']],
  'chat.viewTeam': [[2, 5]],
  'chat.isolatedBranch': [['feat/ui']],
  'chat.branchBadge': [['main']],
  'chat.thinkingSummary': [[420]],
  'chat.thoughtForSeconds': [[6]],
  'chat.statusRunningTool': [['read_file']],
  'chat.fallbackBanner': [['Claude Code', 'deepseek-chat', 'rate limit'], ['Claude Code', 'deepseek-chat']],
  'chat.changesTitle': [[4]],
  'chat.turnCount': [[1], [12]],
  'chat.jumpToTurn': [[3]],
  'chat.loadEarlierMessages': [[20]],
  'composer.maxAttachmentsHint': [[4]],
  'composer.contextRingTitle': [[62, '42K', '128K']],
  'composer.engineHandoffStatus': [['Codex']],
  'composer.handoffSwitchedEngine': [['Codex', 12], ['DSH', 0]],
  'composer.handoffSwitchedModel': [['Opus 4.6']],
  'composer.summaryHandoffStrip': [[12, 'Codex']],
  'composer.remoteDeviceStatus': [['Studio Mac']],
  'approval.requestedBy': [['Reviewer']],
  'approval.directoryGrantedHint': [['/workspace/project']],
  'approval.genericActionTitle': [['run_shell']],
  'tools.stepsSummary': [[4, 'Read 3 files', '1.2s'], [1, '', undefined]],
  'tools.verbs.generic': [['custom_tool']],
  'tools.matchesCount': [[1], [5]],
  'inspector.usedOfTrigger': [['42K', '100K']],
  'inspector.compactionGen': [[1, 2], [null, 1]],
  'inspector.tokensSaved': [['90K', '18K']],
  'inspector.expandFullJson': [['12 KB']],
  'inspector.turnLabel': [[3]],
  'inspector.inspectingTurnBadge': [[3]],
  'inspector.preservedCount': [[5]],
  'rightPanel.diffToggleBadge': [[3]],
  'rightPanel.swarmToggleWorking': [[2]],
  'rightPanel.swarmToggleMembers': [[1], [4]],
  'rightPanel.launcher.openUrlHint': [['http://localhost:3000']],
  'rightPanel.swarm.statsSummary': [[2, 4, 8, '12K']],
  'rightPanel.diff.filesChanged': [[1], [3]],
  'rightPanel.diff.expandFullPatch': [[120]],
  'rightPanel.files.linesCount': [[1], [88]],
  'rightPanel.terminal.exitCode': [[0], [null]],
  'rightPanel.terminal.exited': [[1], [null]],
  'kb.timelineTitle': [[4]],
  'kb.revisionsCount': [[3]],
  'settings.fetchSuccess': [[12, 'remote'], [6, 'catalog']],
  'settings.fetchSuccessAndSaved': [[12]],
  'settings.modelSettingsTitle': [['gpt-5']],
  'settings.contextSpecShort': [['128K']],
  'settings.advancedSpecSummary': [['128K', '16K']],
  'settings.triggerPreview': [['96K']],
  'settings.mcpConnected': [[1], [5]],
  'projectSettings.title': [['ConsumAgent']],
  'accountSync.devCodeLabel': [['123456']],
  'accountSync.lastSyncedAt': [['10:30']],
  'accountSync.deltaLiveCursor': [[42]],
  'accountSync.deltaOutboxPending': [[3]],
  'accountSync.clockOffsetLabel': [[15], [-12]],
  'accountSync.cloudQrPairingExpiresAt': [['12:00']],
  'accountSync.devicesSectionTitle': [[2], [0]],
  'accountSync.lastActiveMinutesAgo': [[5]],
  'accountSync.lastActiveHoursAgo': [[2]],
  'accountSync.lastActiveDaysAgo': [[3]],
  'accountSync.deviceRevokedNotice': [['Work Mac']]
};

function collectLeaves(node: unknown, prefix = ''): LeafEntry[] {
  if (typeof node === 'string') {
    return [{ path: prefix, kind: 'string', value: node }];
  }
  if (typeof node === 'function') {
    return [{ path: prefix, kind: 'function', value: node as (...args: never[]) => string }];
  }
  if (node !== null && typeof node === 'object') {
    const entries: LeafEntry[] = [];
    for (const key of Object.keys(node as Record<string, unknown>).sort()) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      entries.push(...collectLeaves((node as Record<string, unknown>)[key], nextPrefix));
    }
    return entries;
  }
  throw new Error(`Unexpected non-string/non-function leaf at ${prefix}`);
}

function renderAllStrings(messages: Messages): Array<{ path: string; text: string }> {
  const rendered: Array<{ path: string; text: string }> = [];
  for (const leaf of collectLeaves(messages)) {
    if (leaf.kind === 'string') {
      rendered.push({ path: leaf.path, text: leaf.value as string });
      continue;
    }
    const fn = leaf.value as (...args: unknown[]) => string;
    const invocations = FUNCTION_SAMPLE_INVOCATIONS[leaf.path];
    expect(invocations, `Missing sample invocation for formatter leaf ${leaf.path}`).toBeDefined();
    for (const args of invocations ?? []) {
      rendered.push({ path: `${leaf.path}(${args.map(String).join(', ')})`, text: fn(...args) });
    }
  }
  return rendered;
}

function findForbiddenJargonHits(
  items: ReadonlyArray<{ path: string; text: string }>
): string[] {
  const hits: string[] = [];
  for (const { path, text } of items) {
    for (const { label, regex } of FORBIDDEN_JARGON_PATTERNS) {
      if (regex.test(text)) {
        hits.push(`${path} matched forbidden term "${label}": ${JSON.stringify(text)}`);
      }
    }
  }
  return hits;
}

describe('Phase 3A desktop i18n decomposition, terminology audit & new copy coverage', () => {
  it('enforces exact recursive key & type parity between en and zh-CN with zero empty strings', () => {
    const enLeaves = collectLeaves(getMessages('en'));
    const zhLeaves = collectLeaves(getMessages('zh-CN'));

    expect(enLeaves.map((entry) => `${entry.path}:${entry.kind}`)).toEqual(
      zhLeaves.map((entry) => `${entry.path}:${entry.kind}`)
    );

    for (const locale of ['en', 'zh-CN'] as const) {
      const rendered = renderAllStrings(getMessages(locale));
      expect(rendered.length).toBeGreaterThan(300);
      for (const { path, text } of rendered) {
        expect(text.trim().length, `${locale}.${path} must be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it('contains zero forbidden engineering jargon across all zh-CN and en messages and formatters', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const rendered = renderAllStrings(getMessages(locale));
      const hits = findForbiddenJargonHits(rendered);
      expect(hits, `Forbidden jargon found in ${locale} dictionary`).toEqual([]);
    }

    const locales: EffectiveLocale[] = ['zh-CN', 'en'];
    const states: AgentLifecycleState[] = ['WORKING', 'AWAITING_APPROVAL', 'PAUSED', 'WAITING'];
    const trustDomains: Array<ModelTrustDomain | undefined> = [
      'private_local',
      'enterprise_lan',
      'external_bridge',
      'public_cloud',
      undefined
    ];
    const accessTiers: AccessClearanceTier[] = ['confidential', 'internal', 'public'];
    const efforts: ReasoningEffortLevel[] = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const engines: AgentEngineType[] = [
      'native',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:opencode',
      'acp:custom:my-agent',
      'bridge:codex',
      'bridge:opencode'
    ];

    const formatterOutputs: Array<{ path: string; text: string }> = [];
    for (const locale of locales) {
      for (const state of states) {
        formatterOutputs.push({
          path: `formatLifecycleState(${state}, ${locale})`,
          text: formatLifecycleState(state, locale)
        });
      }
      for (const engine of engines) {
        formatterOutputs.push({
          path: `formatEngineLabel(${engine}, ${locale})`,
          text: formatEngineLabel(engine, locale)
        });
      }
      for (const domain of trustDomains) {
        const option = formatTrustDomainOption(domain, locale);
        formatterOutputs.push({
          path: `formatTrustDomainOption(${String(domain)}, ${locale}).label`,
          text: option.label
        });
        formatterOutputs.push({
          path: `formatTrustDomainOption(${String(domain)}, ${locale}).description`,
          text: option.description
        });
        formatterOutputs.push({
          path: `formatTrustDomain(${String(domain)}, ${locale})`,
          text: formatTrustDomain(domain, locale)
        });
      }
      for (const tier of accessTiers) {
        formatterOutputs.push({
          path: `formatAccessTier(${tier}, ${locale})`,
          text: formatAccessTier(tier, locale)
        });
      }
      for (const effort of efforts) {
        formatterOutputs.push({
          path: `formatEffortLabel(${effort}, ${locale})`,
          text: formatEffortLabel(effort, locale)
        });
      }
    }

    expect(findForbiddenJargonHits(formatterOutputs)).toEqual([]);
    // Phase U4 v1.1: never expose raw `Harness` engineering term for acp:dsh
    expect(formatEngineLabel('acp:dsh', 'en')).toBe('DSH');
    expect(formatEngineLabel('acp:dsh', 'zh-CN')).toBe('DSH');
  });

  it('exposes all Phase 3B/3C natural-language keys in both zh-CN and en', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const m = getMessages(locale);

      // Plan / Build mode
      expect(m.composer.planMode.trim()).not.toBe('');
      expect(m.composer.buildMode.trim()).not.toBe('');
      expect(m.composer.planModeHint.trim()).not.toBe('');
      expect(m.chat.confirmPlanAndBuild.trim()).not.toBe('');
      expect(m.chat.revisePlan.trim()).not.toBe('');
      expect(m.chat.thoughtForSeconds(4)).toContain('4');

      // Directory-scoped approval
      expect(m.approval.allowOnce.trim()).not.toBe('');
      expect(m.approval.allowForDirectory.trim()).not.toBe('');
      expect(m.approval.denyAction.trim()).not.toBe('');
      expect(m.approval.directoryGrantedHint('/repo/app')).toContain('/repo/app');

      // Block-level Diff Keep / Revert + Undo toast + line comments
      expect(m.rightPanel.diff.keepHunk.trim()).not.toBe('');
      expect(m.rightPanel.diff.revertHunk.trim()).not.toBe('');
      expect(m.rightPanel.diff.keepAllHunks.trim()).not.toBe('');
      expect(m.rightPanel.diff.revertAllHunks.trim()).not.toBe('');
      expect(m.rightPanel.diff.hunkRevertedToast.trim()).not.toBe('');
      expect(m.rightPanel.diff.undoRevert.trim()).not.toBe('');
      expect(m.rightPanel.diff.addLineComment.trim()).not.toBe('');
      expect(m.rightPanel.diff.sendCommentsToAgent.trim()).not.toBe('');

      // Browser region annotation
      expect(m.rightPanel.browser.annotateRegion.trim()).not.toBe('');
      expect(m.rightPanel.browser.annotateRegionHint.trim()).not.toBe('');
      expect(m.rightPanel.browser.attachAnnotationToChat.trim()).not.toBe('');
      expect(m.rightPanel.browser.annotationNotePlaceholder.trim()).not.toBe('');

      // 3-state stage empty & ready states
      expect(m.stage.connectModelToStart.trim()).not.toBe('');
      expect(m.stage.configureModelOrEngine.trim()).not.toBe('');
      expect(m.stage.signInToSyncConfig.trim()).not.toBe('');
      expect(m.stage.howCanIHelp.trim()).not.toBe('');
      expect(m.stage.backToBottom.trim()).not.toBe('');

      // Silent update inline pill
      expect(m.updater.updateReadyInline('1.2.3')).toContain('1.2.3');

      // Streamlined 5-tab settings & developer diagnostics
      expect(m.settings.navModelsEngines.trim()).not.toBe('');
      expect(m.settings.navSkillsKnowledge.trim()).not.toBe('');
      expect(m.settings.navAdvancedLabs.trim()).not.toBe('');
      expect(m.settings.developerDiagnosticsLabel.trim()).not.toBe('');
      expect(m.settings.developerDiagnosticsDesc.trim()).not.toBe('');
    }
  });

  it('preserves 100% backward compatibility for exported helpers and legacy desktop.test.ts expectations', () => {
    expect(resolveEffectiveLocale('zh-CN')).toBe('zh-CN');
    expect(resolveEffectiveLocale('en')).toBe('en');
    expect(['⌘', 'Ctrl+']).toContain(modKeyLabel());

    const zh = getMessages('zh-CN');
    const en = getMessages('en');

    expect(zh.accountSync.cloudQrPairingTitle).toBe('扫码关联移动设备');
    expect(zh.composer.engineGroupLocalAcp).toBe('本机智能体');
    expect(zh.composer.quotaFallbackBadge).toBe('配额已满 · 已自动切换模型');
    expect(zh.approval.composerBlockedPlaceholder).toBe('直接输入新指令可插话改向，或处理上方确认…');
    expect(en.approval.composerBlockedPlaceholder).toBe(
      'Type a new instruction to steer directly, or resolve the confirmation above…'
    );
    expect(zh.composer.choiceBlockedPlaceholder).toBe('直接在下方输入你的回答或新指令，或在上方点选…');
    expect(en.composer.choiceBlockedPlaceholder).toBe(
      'Type your answer or instruction directly here, or pick an option above…'
    );

    // §2.3 natural-language replacements verified explicitly
    expect(zh.daemon.daemonErrorTitle).toContain('本地引擎');
    expect(en.daemon.daemonErrorTitle).toContain('Local Engine');
    expect(zh.inspector.title).toBe('运行详情');
    expect(en.inspector.title).toBe('Run Details');
    expect(zh.settings.mcpTitle).toBe('扩展工具');
    expect(en.settings.mcpTitle).toBe('Extensions (MCP)');
    expect(zh.rightPanel.swarm.worktreeBadge).toBe('独立分支工作区');
    expect(en.rightPanel.swarm.worktreeBadge).toBe('Isolated Branch');
    expect(formatTrustDomainOption('external_bridge', 'zh-CN').label).toBe('本机智能体');
    expect(formatTrustDomainOption('external_bridge', 'en').label).toBe('Local CLI Engine');
  });
});
