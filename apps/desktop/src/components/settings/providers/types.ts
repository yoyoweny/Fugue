import type {
  AcpAgentDescriptor,
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpInstallAgentRpcParams,
  AcpRegistryMirrorId,
  AcpUninstallAgentRpcParams,
  AcpUpdateAgentRpcParams,
  BridgeConfigureRpcParams,
  BridgeStatusSummary,
  GeneralUserPreferences,
  ModelProfile,
  ModelUpdateConfigRpcParams,
  PreferencesUpdateRpcParams,
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderFetchedModelItem,
  ProviderFetchModelsRpcResult,
  ProviderModelConfigItem,
  ProviderVaultState
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
import type { ProviderSelectionId } from '../shared';

export interface ProvidersSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  selectedProvider: ProviderSelectionId;
  onSelectProvider: (nextId: ProviderSelectionId) => void;
  credentials: ProviderCredentialStatus[];
  providerAccounts?: ProviderCredentialStatus[];
  vaultState?: ProviderVaultState;
  vaultError?: string | null;
  onRestartDaemon?: () => Promise<void> | void;
  bridges: BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpScanning?: boolean;
  hideInlineScanButton?: boolean;
  onScanLocalAcpAgents?: () => Promise<void> | void;
  generalPreferences?: GeneralUserPreferences;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  models?: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount?: Record<string, ProviderFetchedModelItem[]>;
  onSaveCredential: (
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
    providerId?: string
  ) => Promise<void>;
  onUpdateBaseUrl?: (
    provider: ProviderFamily,
    baseUrl: string,
    providerId?: string
  ) => Promise<void>;
  onClearCredential: (provider: ProviderFamily, providerId?: string) => Promise<void>;
  onFetchProviderModels: (
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string,
    providerId?: string
  ) => Promise<ProviderFetchModelsRpcResult>;
  onUpdateModelConfig: (params: ModelUpdateConfigRpcParams) => Promise<void>;
  onRemoveModel?: (modelId: string) => Promise<void>;
  onConfigureBridge: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  onConfigureAcpAgent?: (
    params: AcpConfigureAgentRpcParams
  ) => Promise<AcpAgentDescriptor | AcpConfigureAgentRpcResult | void>;
  onRemoveCustomAcpAgent?: (id: string) => Promise<boolean | void>;
  onInstallAcpAgent?: (params: AcpInstallAgentRpcParams) => Promise<unknown>;
  onUpdateAcpAgent?: (params: AcpUpdateAgentRpcParams) => Promise<unknown>;
  onUninstallAcpAgent?: (params: AcpUninstallAgentRpcParams) => Promise<unknown>;
  onCancelAcpAgentTask?: (id: string) => Promise<unknown>;
  onCheckAcpAgentUpdates?: () => Promise<unknown>;
  onSetAcpRegistryMirror?: (mirror: AcpRegistryMirrorId) => Promise<unknown>;
  onEditModel: (model: ProviderModelConfigItem) => void;
  onModelRemoved: (modelId: string) => void;
  onError: (message: string | null) => void;
}
