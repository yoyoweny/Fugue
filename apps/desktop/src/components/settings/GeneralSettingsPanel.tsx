import { useState } from 'react';
import {
  DEFAULT_GENERAL_USER_PREFERENCES,
  type DiagnosticsExportBundleRpcResult,
  type GeneralUserPreferences,
  type PreferencesUpdateRpcParams,
  type UpdateChannel
} from '@fugue/protocol';
import type { EffectiveLocale, LocalePreference } from '../../i18n';
import type { AppUpdateState } from '../../services/updater-client';
import type { SendShortcutPreference, ThemePreference } from '../../state/workbench-store';
import { LegalComplianceLinks } from '../account-sync/AccountComplianceFooter';
import { AppearanceSection } from './general/AppearanceSection';
import { ConversationSection } from './general/ConversationSection';
import { DiagnosticsSection } from './general/DiagnosticsSection';

export interface GeneralSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  generalPreferences?: GeneralUserPreferences;
  dataDirPath?: string | null;
  updateState?: AppUpdateState;
  updateChannel?: UpdateChannel;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onExportDiagnosticsBundle?: () => Promise<DiagnosticsExportBundleRpcResult>;
  onRevealDataDir?: () => Promise<void>;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function GeneralSettingsPanel({
  locale,
  resetNonce,
  themePreference,
  localePreference,
  sendShortcut,
  generalPreferences,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut,
  onUpdateGeneralPreferences,
  onExportDiagnosticsBundle,
  onError
}: GeneralSettingsPanelProps) {
  const effectiveGeneralPrefs: GeneralUserPreferences =
    generalPreferences ?? DEFAULT_GENERAL_USER_PREFERENCES;
  const [busyPreferences, setBusyPreferences] = useState(false);

  const applyGeneralPreferencesPatch = async (
    patch: PreferencesUpdateRpcParams
  ): Promise<boolean> => {
    if (!onUpdateGeneralPreferences) {
      return false;
    }
    onError(null);
    setBusyPreferences(true);
    try {
      await onUpdateGeneralPreferences(patch);
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusyPreferences(false);
    }
  };

  return (
    <div className="flex flex-col gap-9" data-testid="general-settings-panel">
      <AppearanceSection
        locale={locale}
        themePreference={themePreference}
        localePreference={localePreference}
        sendShortcut={sendShortcut}
        onChangeTheme={onChangeTheme}
        onChangeLocale={onChangeLocale}
        onChangeSendShortcut={onChangeSendShortcut}
      />

      <ConversationSection
        locale={locale}
        resetNonce={resetNonce}
        preferences={effectiveGeneralPrefs}
        busyPreferences={busyPreferences}
        canUpdate={Boolean(onUpdateGeneralPreferences)}
        onPatchPreferences={applyGeneralPreferencesPatch}
      />

      <DiagnosticsSection
        locale={locale}
        preferences={effectiveGeneralPrefs}
        busyPreferences={busyPreferences}
        canUpdate={Boolean(onUpdateGeneralPreferences)}
        onPatchPreferences={applyGeneralPreferencesPatch}
        onExportDiagnosticsBundle={onExportDiagnosticsBundle}
        onError={onError}
      />

      <div className="border-t border-[var(--edge-whisper)] pt-4">
        <LegalComplianceLinks locale={locale} />
      </div>
    </div>
  );
}
