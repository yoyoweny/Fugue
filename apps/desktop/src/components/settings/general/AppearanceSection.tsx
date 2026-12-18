import { getMessages, type EffectiveLocale, type LocalePreference } from '../../../i18n';
import type { SendShortcutPreference, ThemePreference } from '../../../state/workbench-store';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';

export interface AppearanceSectionProps {
  locale: EffectiveLocale;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
}

export function AppearanceSection({
  locale,
  themePreference,
  localePreference,
  sendShortcut,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut
}: AppearanceSectionProps) {
  const m = getMessages(locale);

  return (
    <div className="flex flex-col">
      <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.groupAppearance}</div>
      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.appearanceLabel}
            </span>
            <span className="text-[12px] text-[var(--ink-muted)]">
              {m.settings.appearanceHint}
            </span>
          </div>
          <SegmentedControl
            ariaLabel={m.settings.appearanceLabel}
            value={themePreference}
            options={[
              { value: 'system' as const, label: m.settings.themeSystem },
              { value: 'light' as const, label: m.settings.themeLight },
              { value: 'dark' as const, label: m.settings.themeDark }
            ]}
            onChange={onChangeTheme}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.languageLabel}
            </span>
            <span className="text-[12px] text-[var(--ink-muted)]">{m.settings.languageHint}</span>
          </div>
          <SegmentedControl
            ariaLabel={m.settings.languageLabel}
            value={localePreference}
            options={[
              { value: 'system' as const, label: m.settings.langSystem },
              { value: 'zh-CN' as const, label: m.settings.langZh },
              { value: 'en' as const, label: m.settings.langEn }
            ]}
            onChange={onChangeLocale}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.sendKeyLabel}
            </span>
            <span className="text-[12px] text-[var(--ink-muted)]">{m.settings.sendKeyHint}</span>
          </div>
          <SegmentedControl
            ariaLabel={m.settings.sendKeyLabel}
            value={sendShortcut}
            options={[
              { value: 'enter' as const, label: m.settings.sendEnterShort },
              { value: 'mod-enter' as const, label: m.settings.sendModEnterShort }
            ]}
            onChange={onChangeSendShortcut}
          />
        </div>
      </div>
    </div>
  );
}
