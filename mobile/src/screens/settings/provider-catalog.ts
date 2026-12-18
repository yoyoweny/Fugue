import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot
} from '../../core';
import type {
  MobileStrings,
  ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import type { StudioPalette } from '../../theme/monochrome-studio';

export interface SettingsSubScreenCommonProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
}

export interface VendorCatalogEntry {
  slotId: DirectVendorSlotId;
  nameZh: string;
  nameEn: string;
  modelsHintZh: string;
  modelsHintEn: string;
  alwaysShowBaseUrl?: boolean;
}

export const DIRECT_VENDOR_CATALOG: readonly VendorCatalogEntry[] = [
  {
    slotId: 'deepseek',
    nameZh: 'DeepSeek',
    nameEn: 'DeepSeek',
    modelsHintZh: 'DeepSeek R1 · DeepSeek V3',
    modelsHintEn: 'DeepSeek R1 · DeepSeek V3'
  },
  {
    slotId: 'anthropic',
    nameZh: 'Anthropic',
    nameEn: 'Anthropic',
    modelsHintZh: 'Claude Sonnet 4.5 · Opus 4.1',
    modelsHintEn: 'Claude Sonnet 4.5 · Opus 4.1'
  },
  {
    slotId: 'openai',
    nameZh: 'OpenAI',
    nameEn: 'OpenAI',
    modelsHintZh: 'GPT-4.1 · o4-mini · Whisper',
    modelsHintEn: 'GPT-4.1 · o4-mini · Whisper'
  },
  {
    slotId: 'gemini',
    nameZh: 'Google Gemini',
    nameEn: 'Google Gemini',
    modelsHintZh: 'Gemini 2.5 Pro · Flash',
    modelsHintEn: 'Gemini 2.5 Pro · Flash'
  },
  {
    slotId: 'custom',
    nameZh: '自定义',
    nameEn: 'Custom',
    modelsHintZh: 'OpenAI 兼容接口 · Ollama',
    modelsHintEn: 'OpenAI-compatible · Ollama',
    alwaysShowBaseUrl: true
  }
] as const;

export function getVendorDisplayTitle(
  slotId: DirectVendorSlotId,
  locale: ResolvedMobileLocale
): string {
  const found = DIRECT_VENDOR_CATALOG.find((item) => item.slotId === slotId);
  if (!found) {
    return slotId;
  }
  return locale === 'zh-CN' ? found.nameZh : found.nameEn;
}

export function formatRelativeTimestamp(
  timestampMs: number,
  locale: ResolvedMobileLocale,
  nowMs: number = Date.now()
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return locale === 'zh-CN' ? '未知' : 'unknown';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) {
    return locale === 'zh-CN' ? '刚刚' : 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return locale === 'zh-CN' ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return locale === 'zh-CN' ? `${diffHours} 小时前` : `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    return locale === 'zh-CN' ? `${diffDays} 天前` : `${diffDays}d ago`;
  }
  const date = new Date(timestampMs);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatClockTimestamp(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '--:--:--';
  }
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatApkMegabytes(bytes: number | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}
