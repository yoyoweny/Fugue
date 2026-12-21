import type { MobileStrings, ResolvedMobileLocale } from './types';
import { ZH_CN } from './zh-CN';
import { EN_US } from './en';

export * from './error-formatters';

export function detectSystemMobileLocale(): ResolvedMobileLocale {
  try {
    const sys = Intl.DateTimeFormat().resolvedOptions().locale ?? 'en';
    return sys.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  } catch {
    return 'zh-CN';
  }
}

export function resolveMobileStrings(
  preference: 'system' | 'zh-CN' | 'en'
): { locale: ResolvedMobileLocale; t: MobileStrings } {
  const locale: ResolvedMobileLocale =
    preference === 'system' ? detectSystemMobileLocale() : preference;
  return {
    locale,
    t: locale === 'zh-CN' ? ZH_CN : EN_US
  };
}

/**
 * Maps raw MCP/harness tool identifiers (`read_file`, `edit_file`, `run_command`, etc.)
 * into plain human action verbs for `LiveActivityStrip` and `ToolTimeline`.
 */
export function translateToolActionVerb(rawToolName: string, t: MobileStrings): string {
  const lower = rawToolName.trim().toLowerCase();
  if (
    lower.includes('read') ||
    lower.includes('cat') ||
    lower.includes('view_file') ||
    lower.includes('open_file')
  ) {
    return t.toolVerbReadFile;
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('patch') ||
    lower.includes('replace') ||
    lower.includes('create_file')
  ) {
    return t.toolVerbEditCode;
  }
  if (
    lower.includes('run') ||
    lower.includes('bash') ||
    lower.includes('shell') ||
    lower.includes('exec') ||
    lower.includes('command') ||
    lower.includes('terminal')
  ) {
    return t.toolVerbRunTerminal;
  }
  if (
    lower.includes('grep') ||
    lower.includes('glob') ||
    lower.includes('find') ||
    lower.includes('list_dir') ||
    lower.includes('search_file')
  ) {
    return t.toolVerbSearchFiles;
  }
  if (
    lower.includes('web') ||
    lower.includes('fetch') ||
    lower.includes('browser') ||
    lower.includes('http') ||
    lower.includes('url')
  ) {
    return t.toolVerbBrowseWeb;
  }
  if (
    lower.includes('rag') ||
    lower.includes('knowledge') ||
    lower.includes('memory') ||
    lower.includes('embed') ||
    lower.includes('vector')
  ) {
    return t.toolVerbQueryKnowledge;
  }
  if (
    lower.includes('swarm') ||
    lower.includes('subagent') ||
    lower.includes('worker') ||
    lower.includes('delegate')
  ) {
    return t.toolVerbSwarmDispatch;
  }
  if (lower === 'search') {
    return t.toolVerbSearchFiles;
  }
  return t.toolVerbGeneric;
}

export function formatShortReasoningEffort(
  effort: string | undefined,
  t: MobileStrings
): string | null {
  switch (effort) {
    case 'low':
      return t.effortShortLow;
    case 'medium':
      return t.effortShortMedium;
    case 'high':
      return t.effortShortHigh;
    case 'max':
      return t.effortShortMax;
    default:
      return null;
  }
}

export function formatCompactModelShortName(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return 'Model';
  const lower = trimmed.toLowerCase();
  if (lower === 'deepseek-chat') return 'DeepSeek V3.2';
  if (lower === 'deepseek-reasoner') return 'DeepSeek R1';
  if (lower === 'gemini-2.5-pro') return 'Gemini 2.5 Pro';
  if (lower === 'gemini-2.5-flash') return 'Gemini 2.5 Flash';
  if (lower === 'qwen3-coder') return 'Qwen3 Coder';
  if (lower.includes('deepseek') && lower.includes('r1')) return 'R1';
  if (lower.includes('deepseek') && lower.includes('v3')) return 'V3';
  if (lower.includes('sonnet 4.6') || lower.includes('sonnet-4-6')) return 'Sonnet 4.6';
  if (lower.includes('sonnet 4.5') || lower.includes('sonnet-4-5')) return 'Sonnet 4.5';
  if (lower.includes('opus 4.6') || lower.includes('opus-4-6')) return 'Opus 4.6';
  if (lower.includes('opus 4.5') || lower.includes('opus-4-5')) return 'Opus 4.5';
  if (lower.includes('opus 4') || lower.includes('opus-4')) return 'Opus 4';
  if (lower.includes('haiku 4.5') || lower.includes('haiku-4-5')) return 'Haiku 4.5';
  if (lower.includes('haiku')) return 'Haiku';
  if (lower === 'gpt-5.3-codex') return 'GPT-5.3 Codex';
  if (lower === 'gpt-5.4') return 'GPT-5.4';
  if (lower.includes('gpt-4.1')) return 'GPT-4.1';
  if (lower.includes('o4-mini')) return 'o4-mini';
  if (lower.includes('o3')) return 'o3';
  if (lower.includes('gemini 2.5 pro')) return 'Gemini 2.5';
  if (lower.includes('gemini 2.5 flash')) return 'Flash 2.5';
  return trimmed.length > 14 ? `${trimmed.slice(0, 13)}…` : trimmed;
}

export function formatRelayStateLabel(
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting',
  t: MobileStrings
): string {
  switch (state) {
    case 'connected':
      return t.relayStateConnected;
    case 'connecting':
      return t.relayStateConnecting;
    case 'reconnecting':
      return t.relayStateReconnecting;
    case 'disconnected':
    default:
      return t.relayStateDisconnected;
  }
}

export function formatDevicePlatformLabel(platform: string, t: MobileStrings): string {
  switch (platform.toLowerCase()) {
    case 'macos':
      return t.platformMacos;
    case 'windows':
      return t.platformWindows;
    case 'linux':
      return t.platformLinux;
    case 'ios':
      return t.platformIos;
    case 'android':
      return t.platformAndroid;
    case 'harmonyos':
    case 'harmonyos_mobile':
      return t.platformHarmonyMobile;
    case 'harmonyos-pc':
    case 'harmonyos_desktop':
      return t.platformHarmonyDesktop;
    case 'web':
    default:
      return t.platformWeb;
  }
}
