import { EN } from './en';
import type { EffectiveLocale, Messages } from './types';
import { ZH_CN } from './zh-CN';

export type { EffectiveLocale, LocalePreference, Messages } from './types';
export {
  formatAccessTier,
  formatEffortLabel,
  formatEngineLabel,
  formatLifecycleState,
  formatTrustDomain,
  formatTrustDomainOption,
  modKeyLabel,
  resolveEffectiveLocale
} from './formatters';

export function getMessages(locale: EffectiveLocale): Messages {
  return locale === 'zh-CN' ? ZH_CN : EN;
}
