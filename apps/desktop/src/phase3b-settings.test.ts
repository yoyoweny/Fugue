import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  AcpAgentDescriptor,
  BridgeStatusSummary,
  McpServerConfigItem,
  ProviderFetchModelsRpcResult,
  ProviderModelConfigItem,
  SkillSummary
} from '@fugue/protocol';
import {
  formatCompactTokens,
  ModelConfigModal,
  ModelConfigPanel,
  type ModelConfigModalProps,
  type ModelConfigPanelProps
} from './components/ModelConfigModal';
import {
  SettingsDialog,
  type SettingsDialogProps,
  type SettingsSection
} from './components/SettingsDialog';
import {
  GeneralSettingsPanel,
  type GeneralSettingsPanelProps
} from './components/settings/GeneralSettingsPanel';
import {
  ProvidersSettingsPanel,
  type ProvidersSettingsPanelProps
} from './components/settings/ProvidersSettingsPanel';
import {
  SkillsSettingsPanel,
  type SkillsSettingsPanelProps
} from './components/settings/SkillsSettingsPanel';
import type { AcpPresetHealthView } from './state/workbench-store';

const noop = () => undefined;
const asyncNoop = async () => undefined;

const sampleModel: ProviderModelConfigItem = {
  modelId: 'gpt-5',
  displayName: 'GPT-5',
  provider: 'openai-compat',
  providerId: 'openai',
  dialect: 'openai-standard',
  enabled: true,
  maxContextWindow: 200_000,
  effectiveContextLimit: 128_000,
  maxOutputTokens: 16_384,
  trustDomain: 'public_cloud',
  thinkingSupport: 'effort_levels',
  supportedReasoningEfforts: ['low', 'medium', 'high'],
  thinkingMetadataSource: 'catalog'
};

const sampleAcpCapabilities = {
  supportsInteractiveApproval: true,
  supportsSessionHistory: true,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

const sampleAcpAgents: AcpAgentDescriptor[] = [
  {
    engineType: 'acp:claude-code',
    presetId: 'claude-code',
    id: 'claude-code',
    displayName: 'Claude Code',
    enabled: true,
    available: true,
    command: 'claude',
    args: ['--acp'],
    detail: 'Claude Code detected and ready.',
    capabilities: sampleAcpCapabilities
  },
  {
    engineType: 'acp:codex',
    presetId: 'codex',
    id: 'codex',
    displayName: 'Codex',
    enabled: true,
    available: false,
    command: 'codex',
    args: ['--acp'],
    detail: 'codex command not found (ENOENT)',
    capabilities: sampleAcpCapabilities
  },
  {
    engineType: 'acp:gemini',
    presetId: 'gemini',
    id: 'gemini',
    displayName: 'Gemini CLI',
    enabled: true,
    available: false,
    command: 'gemini',
    args: ['--experimental-acp'],
    detail: 'Authentication required (401 unauthorized)',
    capabilities: sampleAcpCapabilities
  }
];

const sampleAcpHealthById: Record<string, AcpPresetHealthView> = {
  'claude-code': {
    id: 'claude-code',
    presetId: 'claude-code',
    engineType: 'acp:claude-code',
    displayName: 'Claude Code',
    command: 'claude',
    status: 'available',
    ready: true,
    detail: 'Claude Code v1.2 detected and ready.',
    quotaExhausted: false
  },
  codex: {
    id: 'codex',
    presetId: 'codex',
    engineType: 'acp:codex',
    displayName: 'Codex',
    command: 'codex',
    status: 'missing_binary',
    ready: false,
    detail: 'codex command not found',
    guidance: 'Install OpenAI Codex CLI (`npm i -g @openai/codex`) and verify `codex` is on PATH.',
    quotaExhausted: false
  },
  gemini: {
    id: 'gemini',
    presetId: 'gemini',
    engineType: 'acp:gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    status: 'auth_required',
    ready: false,
    detail: 'Not authenticated',
    guidance: 'Authenticate "gemini" in your terminal (e.g. run `gemini login`) and re-probe.',
    quotaExhausted: false
  },
  opencode: {
    id: 'opencode',
    presetId: 'opencode',
    engineType: 'acp:opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    status: 'disabled',
    ready: false,
    detail: 'Disabled by default.',
    quotaExhausted: false
  }
};

const sampleMcpServers: McpServerConfigItem[] = [
  {
    id: 'mcp-github',
    name: 'github',
    transport: 'stdio',
    enabled: true,
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github']
  }
];

const sampleSkills: SkillSummary[] = [
  {
    id: 'global:tdd',
    slug: 'tdd',
    name: 'TDD Discipline',
    description: 'Write focused unit tests before implementation.',
    scope: 'global',
    enabled: true,
    source: 'native',
    filePath: '/workspace/demo/.fugue/skills/tdd/SKILL.md',
    updatedAt: 1_700_000_000_000
  }
];

function createBaseSettingsProps(overrides?: Partial<SettingsDialogProps>): SettingsDialogProps {
  return {
    open: true,
    locale: 'zh-CN',
    themePreference: 'system',
    localePreference: 'zh-CN',
    sendShortcut: 'enter',
    credentials: [],
    providerAccounts: [],
    bridges: [],
    acpAgents: sampleAcpAgents,
    acpHealthById: sampleAcpHealthById,
    configuredModels: [sampleModel],
    fetchedModelsByProvider: {},
    collections: [],
    documents: [],
    mcpServers: sampleMcpServers,
    mcpStatuses: [],
    skills: sampleSkills,
    globalMemory: '- Keep diffs flat and readable.',
    dataDirPath: '/workspace/demo/.fugue',
    updateChannel: 'stable',
    updateState: {
      supported: true,
      currentVersion: '1.0.0',
      status: 'up-to-date',
      channel: 'stable',
      autoDownload: true
    },
    developerDiagnosticsEnabled: false,
    onToggleDeveloperDiagnostics: noop,
    labsSwarmEnabled: false,
    onToggleLabsSwarm: noop,
    directoryGrants: ['/workspace/fugue-app', '/workspace/shared-lib'],
    onRevokeDirectoryGrant: noop,
    onClose: noop,
    onChangeTheme: noop,
    onChangeLocale: noop,
    onChangeSendShortcut: noop,
    onSaveCredential: asyncNoop,
    onClearCredential: asyncNoop,
    onFetchProviderModels: async (): Promise<ProviderFetchModelsRpcResult> => ({
      provider: 'openai-compat',
      models: [],
      source: 'catalog'
    }),
    onUpdateModelConfig: asyncNoop,
    onConfigureBridge: async (params): Promise<BridgeStatusSummary> => ({
      engineType: params.engineType,
      enabled: params.enabled,
      available: false
    }),
    onInspectDocument: noop,
    ...overrides
  };
}

function extractNavTabIds(html: string): string[] {
  return Array.from(html.matchAll(/data-settings-tab="([^"]+)"/g), (match) => match[1] ?? '');
}

function isTabSelected(html: string, tabId: string): boolean {
  const regex = new RegExp(`data-settings-tab="${tabId}"[^>]*aria-selected="true"`);
  return regex.test(html);
}

describe('Phase 3B Settings IA, Providers, Permissions Grants, Advanced & ModelConfig', () => {
  it('renders strictly 5 navigation items in a 192px rail and maps all legacy section aliases accurately', () => {
    const zhHtml = renderToStaticMarkup(
      createElement(SettingsDialog, createBaseSettingsProps({ initialSection: 'general' }))
    );

    expect(zhHtml).toContain('grid-cols-[192px_minmax(0,1fr)]');
    expect(extractNavTabIds(zhHtml)).toEqual([
      'general',
      'models',
      'permissions',
      'skills-kb',
      'advanced'
    ]);
    expect(zhHtml).toContain('通用与外观');
    expect(zhHtml).toContain('模型与引擎');
    expect(zhHtml).toContain('权限与安全');
    expect(zhHtml).toContain('技能与知识库');
    expect(zhHtml).toContain('高级与实验室');
    expect(isTabSelected(zhHtml, 'general')).toBe(true);

    // Legacy section alias mappings
    const legacyCases: ReadonlyArray<{
      legacy: SettingsSection;
      canonical: string;
      marker: string;
    }> = [
      { legacy: 'providers', canonical: 'models', marker: 'data-testid="providers-settings-panel"' },
      { legacy: 'mcp', canonical: 'advanced', marker: 'data-testid="settings-mcp-section"' },
      { legacy: 'skills', canonical: 'skills-kb', marker: 'data-testid="skills-settings-panel"' },
      { legacy: 'global-kb', canonical: 'skills-kb', marker: 'data-testid="skills-knowledge-panel"' }
    ];

    for (const item of legacyCases) {
      const html = renderToStaticMarkup(
        createElement(SettingsDialog, createBaseSettingsProps({ initialSection: item.legacy }))
      );
      expect(extractNavTabIds(html)).toHaveLength(5);
      expect(isTabSelected(html, item.canonical)).toBe(true);
      expect(html).toContain(item.marker);
    }

    // Verify English locale renders strictly 5 nav items cleanly
    const enHtml = renderToStaticMarkup(
      createElement(
        SettingsDialog,
        createBaseSettingsProps({ locale: 'en', initialSection: 'general' })
      )
    );
    expect(extractNavTabIds(enHtml)).toHaveLength(5);
    expect(enHtml).toContain('General &amp; Appearance');
    expect(enHtml).toContain('Models &amp; Engines');
    expect(enHtml).toContain('Permissions &amp; Safety');
    expect(enHtml).toContain('Skills &amp; Knowledge');
    expect(enHtml).toContain('Advanced &amp; Labs');
  });

  it('removes OAuth Coming soon placeholder completely and renders structured ACP health badges & hints', () => {
    const baseProvidersProps: ProvidersSettingsPanelProps = {
      locale: 'zh-CN',
      resetNonce: 0,
      selectedProvider: 'openai',
      onSelectProvider: noop,
      credentials: [],
      providerAccounts: [],
      bridges: [],
      acpAgents: sampleAcpAgents,
      acpHealthById: sampleAcpHealthById,
      configuredModels: [sampleModel],
      fetchedModelsByProvider: {},
      onSaveCredential: asyncNoop,
      onClearCredential: asyncNoop,
      onFetchProviderModels: async () => ({
        provider: 'openai-compat',
        models: [],
        source: 'catalog'
      }),
      onUpdateModelConfig: asyncNoop,
      onConfigureBridge: async (params) => ({
        engineType: params.engineType,
        enabled: params.enabled,
        available: false
      }),
      onConfigureAcpAgent: asyncNoop,
      onEditModel: noop,
      onModelRemoved: noop,
      onError: noop
    };

    const zhHtml = renderToStaticMarkup(createElement(ProvidersSettingsPanel, baseProvidersProps));
    expect(zhHtml).not.toContain('即将支持');
    expect(zhHtml).not.toMatch(/coming soon/i);
    expect(zhHtml).not.toContain('账号授权');
    expect(zhHtml).not.toContain('官方账号授权');

    // Structured ACP health badges in unified directory
    expect(zhHtml).toContain('data-acp-id="claude-code" data-acp-health="available"');
    expect(zhHtml).toContain('data-acp-id="codex" data-acp-health="missing_binary"');
    expect(zhHtml).toContain('data-acp-id="gemini" data-acp-health="auth_required"');
    expect(zhHtml).toContain('data-acp-id="opencode" data-acp-health="disabled"');
    expect(zhHtml).toContain('已就绪');
    expect(zhHtml).toContain('未安装');
    expect(zhHtml).toContain('需登录');
    expect(zhHtml).toContain('已停用');

    // Even if a legacy caller passes selectedProvider="oauth", it normalizes cleanly without OAuth placeholder
    const legacyOauthHtml = renderToStaticMarkup(
      createElement(ProvidersSettingsPanel, {
        ...baseProvidersProps,
        locale: 'en',
        selectedProvider: 'oauth'
      })
    );
    expect(legacyOauthHtml).not.toMatch(/coming soon/i);
    expect(legacyOauthHtml).not.toContain('Official Account Sign-In');
    expect(legacyOauthHtml).toContain('OpenAI');

    // Actionable install hint for missing_binary (codex)
    const missingBinaryHtml = renderToStaticMarkup(
      createElement(ProvidersSettingsPanel, {
        ...baseProvidersProps,
        selectedProvider: 'acp:codex'
      })
    );
    expect(missingBinaryHtml).toContain('data-testid="acp-health-badge" data-acp-health="missing_binary"');
    expect(missingBinaryHtml).toContain('data-testid="acp-health-guidance"');
    expect(missingBinaryHtml).toContain('@openai/codex');

    // Actionable auth hint for auth_required (gemini)
    const authRequiredHtml = renderToStaticMarkup(
      createElement(ProvidersSettingsPanel, {
        ...baseProvidersProps,
        selectedProvider: 'acp:gemini'
      })
    );
    expect(authRequiredHtml).toContain('data-testid="acp-health-badge" data-acp-health="auth_required"');
    expect(authRequiredHtml).toContain('gemini login');
  });

  it('renders directory-scoped grants whitelist in permissions tab and Labs/MCP/updates in advanced tab', () => {
    const permissionsHtml = renderToStaticMarkup(
      createElement(
        SettingsDialog,
        createBaseSettingsProps({
          initialSection: 'permissions',
          directoryGrants: ['/workspace/fugue-app', '/workspace/shared-lib']
        })
      )
    );
    expect(permissionsHtml).toContain('data-testid="directory-grants-section"');
    expect(permissionsHtml).toContain('/workspace/fugue-app');
    expect(permissionsHtml).toContain('/workspace/shared-lib');
    expect(permissionsHtml).toContain('data-testid="revoke-directory-grant"');

    const advancedHtml = renderToStaticMarkup(
      createElement(
        SettingsDialog,
        createBaseSettingsProps({
          initialSection: 'advanced',
          developerDiagnosticsEnabled: true,
          labsSwarmEnabled: true,
          updateChannel: 'beta'
        })
      )
    );
    expect(advancedHtml).toContain('data-testid="settings-labs-section"');
    expect(advancedHtml).toContain('开发者诊断（运行详情）');
    expect(advancedHtml).toContain('蜂群多智能体控件');
    expect(advancedHtml).toContain('data-testid="settings-mcp-section"');
    expect(advancedHtml).toContain('扩展工具');
    expect(advancedHtml).toContain('github');
    expect(advancedHtml).toContain('data-testid="settings-updates-section"');
    expect(advancedHtml).toContain('更新频道');
    expect(advancedHtml).toContain('稳定版 (Stable)');
    expect(advancedHtml).toContain('尝鲜版 (Beta)');
    expect(advancedHtml).toContain('/workspace/demo/.fugue');
    expect(advancedHtml).not.toMatch(/守护进程|\bDaemon\b|\bHarness\b|甜蜜点|Sweet Spot|Worktree|即将支持|Coming soon/i);
  });

  it('preserves ModelConfigModal/ModelConfigPanel/formatCompactTokens exports with collapsed advanced disclosure and zero forbidden jargon', () => {
    expect(typeof ModelConfigModal).toBe('function');
    expect(typeof ModelConfigPanel).toBe('function');
    expect(formatCompactTokens(128_000)).toBe('128K');
    expect(formatCompactTokens(1_000_000)).toBe('1M');
    expect(formatCompactTokens(1_500_000)).toBe('1.5M');

    const modalProps: ModelConfigModalProps = {
      locale: 'zh-CN',
      model: sampleModel,
      onClose: noop,
      onSave: asyncNoop
    };
    expect(() => renderToStaticMarkup(createElement(ModelConfigModal, modalProps))).not.toThrow();

    // Collapsed by default: advanced tuning fields tucked behind disclosure
    const collapsedPanelProps: ModelConfigPanelProps = {
      locale: 'zh-CN',
      model: sampleModel,
      providerLabel: 'OpenAI',
      onBack: noop,
      onSave: asyncNoop
    };
    const collapsedZh = renderToStaticMarkup(createElement(ModelConfigPanel, collapsedPanelProps));
    expect(collapsedZh).toContain('data-testid="model-advanced-disclosure"');
    expect(collapsedZh).toContain('aria-expanded="false"');
    expect(collapsedZh).not.toContain('data-testid="model-advanced-fields"');
    expect(collapsedZh).not.toContain('甜蜜点');
    expect(collapsedZh).not.toMatch(/Sweet Spot/i);

    // Expanded state (zh-CN & en): renders Smart Context, thinking tiers, and privacy domain with zero forbidden jargon
    for (const locale of ['zh-CN', 'en'] as const) {
      const expandedHtml = renderToStaticMarkup(
        createElement(ModelConfigPanel, {
          ...collapsedPanelProps,
          locale,
          defaultAdvancedOpen: true
        })
      );
      expect(expandedHtml).toContain('data-testid="model-advanced-fields"');
      expect(expandedHtml).toContain('aria-expanded="true"');
      expect(expandedHtml).not.toContain('甜蜜点');
      expect(expandedHtml).not.toMatch(/Sweet Spot/i);
      expect(expandedHtml).not.toMatch(/守护进程|\bDaemon\b|\bHarness\b|Worktree|即将支持|Coming soon/i);
    }
  });

  it('preserves GeneralSettingsPanel and SkillsSettingsPanel exports and clean flat layouts', () => {
    const generalProps: GeneralSettingsPanelProps = {
      locale: 'zh-CN',
      resetNonce: 0,
      themePreference: 'dark',
      localePreference: 'zh-CN',
      sendShortcut: 'enter',
      dataDirPath: '/workspace/demo/.fugue',
      updateChannel: 'stable',
      onChangeTheme: noop,
      onChangeLocale: noop,
      onChangeSendShortcut: noop,
      onError: noop
    };
    const generalHtml = renderToStaticMarkup(createElement(GeneralSettingsPanel, generalProps));
    expect(generalHtml).toContain('data-testid="general-settings-panel"');
    expect(generalHtml).toContain('外观主题');
    expect(generalHtml).toContain('全局个人指令');
    expect(generalHtml).not.toContain('更新频道');

    const skillsProps: SkillsSettingsPanelProps = {
      locale: 'zh-CN',
      resetNonce: 0,
      skills: sampleSkills,
      globalMemory: '- Prefer flat layouts.',
      onImportExternal: asyncNoop,
      onError: noop
    };
    const skillsHtml = renderToStaticMarkup(createElement(SkillsSettingsPanel, skillsProps));
    expect(skillsHtml).toContain('data-testid="skills-settings-panel"');
    expect(skillsHtml).toContain('TDD Discipline');
    expect(skillsHtml).toContain('MEMORY.md');
    expect(skillsHtml).not.toMatch(/MCP 服务器|MCP Server|守护进程|\bDaemon\b/i);
  });
});
