import type {
  AccessClearanceTier,
  AgentEngineType,
  AgentLifecycleState,
  ExplicitReasoningEffort,
  ModelTrustDomain,
  ReasoningEffortLevel
} from '@fugue/protocol';
import type { EffectiveLocale, LocalePreference } from './types';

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
  const desktopPlatform = (globalThis as { fugueDesktop?: { platform?: string } }).fugueDesktop
    ?.platform;
  if (desktopPlatform === 'darwin') {
    return '⌘';
  }
  if (desktopPlatform) {
    return 'Ctrl+';
  }
  if (typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return '⌘';
  }
  return 'Ctrl+';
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
    return customId || (locale === 'zh-CN' ? '自定义引擎' : 'Custom Engine');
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
          label: '本地 CLI 引擎',
          description: '通过本地 CLI 引擎执行，默认屏蔽机密文档'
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
        label: 'Local CLI Engine',
        description: 'Routed through a local CLI engine; confidential blocked by default'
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
