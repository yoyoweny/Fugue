import type {
  GeneralUserPreferences,
  PreferencesUpdateRpcParams,
  ProviderVaultState,
  UpdateChannel
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import type { AppUpdateState } from '../../../services/updater-client';
import { DataDirDiagnosticsSection } from './DataDirDiagnosticsSection';
import { UpdatesSection } from './UpdatesSection';

export interface UpdatesAndDataSectionProps {
  locale: EffectiveLocale;
  resetNonce: number;
  generalPreferences?: GeneralUserPreferences;
  dataDirPath?: string | null;
  vaultState?: ProviderVaultState;
  updateState?: AppUpdateState;
  updateChannel?: UpdateChannel;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onRevealDataDir?: () => Promise<void>;
  onRestartDaemon?: () => Promise<void> | void;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function UpdatesAndDataSection({
  locale,
  resetNonce,
  generalPreferences,
  dataDirPath,
  vaultState,
  updateState,
  updateChannel,
  onUpdateGeneralPreferences,
  onRevealDataDir,
  onRestartDaemon,
  onCheckForUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onSetAutoDownloadUpdates,
  onChangeUpdateChannel,
  onError
}: UpdatesAndDataSectionProps) {
  return (
    <div className="flex flex-col gap-9">
      <UpdatesSection
        locale={locale}
        resetNonce={resetNonce}
        generalPreferences={generalPreferences}
        updateState={updateState}
        updateChannel={updateChannel}
        onUpdateGeneralPreferences={onUpdateGeneralPreferences}
        onCheckForUpdate={onCheckForUpdate}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
        onSetAutoDownloadUpdates={onSetAutoDownloadUpdates}
        onChangeUpdateChannel={onChangeUpdateChannel}
        onError={onError}
      />

      <DataDirDiagnosticsSection
        locale={locale}
        dataDirPath={dataDirPath}
        vaultState={vaultState}
        onRevealDataDir={onRevealDataDir}
        onRestartDaemon={onRestartDaemon}
        onError={onError}
      />
    </div>
  );
}
