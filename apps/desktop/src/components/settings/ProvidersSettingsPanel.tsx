import { useMemo, useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import type { AcpAgentDescriptor, ProviderVaultState } from '@fugue/protocol';
import { getMessages } from '../../i18n';
import { ownRecordGet } from '../../state/helpers/preferences-storage';
import { Switch } from '../ui/Switch';
import { AcpEngineDetail } from './providers/AcpEngineDetail';
import { resolveAcpHealth } from './providers/acp-health';
import { ApiProviderDetail } from './providers/ApiProviderDetail';
import { CustomAcpForm } from './providers/CustomAcpModal';
import { LegacyBridgeDetail } from './providers/LegacyBridgeDetail';
import { ProviderListSidebar } from './providers/ProviderListSidebar';
import type { ProvidersSettingsPanelProps } from './providers/types';
import { useAcpEnginesController } from './providers/useAcpEnginesController';
import { useApiProviderController } from './providers/useApiProviderController';
import { VaultStatusBanner } from './providers/VaultStatusBanner';
import {
  API_PRESETS,
  BUILT_IN_ACP_PRESETS,
  isAcpSelectionId,
  type ProviderSelectionId
} from './shared';

export type { ProvidersSettingsPanelProps };

export function ProvidersSettingsPanel(props: ProvidersSettingsPanelProps) {
  const {
    locale,
    resetNonce,
    selectedProvider,
    onSelectProvider,
    credentials,
    providerAccounts,
    vaultState,
    vaultError,
    onRestartDaemon,
    bridges,
    acpAgents,
    acpHealthById,
    acpScanning = false,
    hideInlineScanButton = false,
    onScanLocalAcpAgents,
    generalPreferences,
    onUpdateGeneralPreferences,
    models,
    configuredModels,
    fetchedModelsByProvider,
    fetchedModelsByAccount,
    onSaveCredential,
    onUpdateBaseUrl,
    onClearCredential,
    onFetchProviderModels,
    onUpdateModelConfig,
    onRemoveModel,
    onConfigureBridge,
    onConfigureAcpAgent,
    onRemoveCustomAcpAgent,
    onInstallAcpAgent,
    onUpdateAcpAgent,
    onUninstallAcpAgent,
    onCancelAcpAgentTask,
    onSetAcpRegistryMirror,
    onEditModel,
    onModelRemoved,
    onError
  } = props;

  const normalizedSelected: ProviderSelectionId =
    selectedProvider === 'oauth' ? 'openai' : selectedProvider;
  const [restartingDaemon, setRestartingDaemon] = useState(false);

  const effectiveVaultState: ProviderVaultState | undefined = useMemo(() => {
    if (vaultState) return vaultState;
    const allCreds = [...(providerAccounts ?? []), ...credentials];
    return allCreds.find((item) => item.vaultState === 'corrupt' || item.vaultState === 'locked')
      ?.vaultState;
  }, [vaultState, providerAccounts, credentials]);

  const isVaultBlocked = effectiveVaultState === 'locked' || effectiveVaultState === 'corrupt';
  const activePreset = API_PRESETS.find((p) => p.id === normalizedSelected);

  const enabledNativeModels = useMemo(
    () => configuredModels.filter((item) => item.enabled),
    [configuredModels]
  );

  const acpAgentByEngine = useMemo(() => {
    const map = new Map<string, AcpAgentDescriptor>();
    for (const agent of acpAgents ?? []) {
      map.set(agent.engineType, agent);
    }
    return map;
  }, [acpAgents]);

  const customAcpAgents = useMemo(
    () =>
      (acpAgents ?? []).filter(
        (agent) => agent.presetId === 'custom' || agent.engineType.startsWith('acp:custom:')
      ),
    [acpAgents]
  );

  const activeBridgeType =
    normalizedSelected === 'bridge:codex' || normalizedSelected === 'bridge:opencode'
      ? normalizedSelected
      : null;
  const activeBridge = activeBridgeType
    ? bridges.find((b) => b.engineType === activeBridgeType)
    : undefined;
  const useLegacyBridgesOnly = Boolean(
    activeBridgeType &&
      !onConfigureAcpAgent &&
      !(acpAgents && acpAgents.length > 0) &&
      !(acpHealthById && Object.keys(acpHealthById).length > 0)
  );

  const activeAcpPreset = useMemo(
    () => BUILT_IN_ACP_PRESETS.find((preset) => preset.engineType === normalizedSelected),
    [normalizedSelected]
  );
  const activeAcpDescriptor =
    isAcpSelectionId(normalizedSelected) && normalizedSelected !== 'acp:new'
      ? acpAgentByEngine.get(normalizedSelected)
      : undefined;
  const isCreatingCustomAcp = normalizedSelected === 'acp:new';
  const showAcpAgentDetail = Boolean(
    activeAcpPreset || (normalizedSelected.startsWith('acp:custom:') && activeAcpDescriptor)
  );

  const apiCtrl = useApiProviderController({
    locale,
    resetNonce,
    activePreset,
    isVaultBlocked,
    credentials,
    providerAccounts,
    models,
    configuredModels,
    fetchedModelsByProvider,
    fetchedModelsByAccount,
    onSaveCredential,
    onUpdateBaseUrl,
    onClearCredential,
    onFetchProviderModels,
    onUpdateModelConfig,
    onRemoveModel,
    onModelRemoved,
    onError
  });

  const selectProviderTab = (nextId: ProviderSelectionId) => {
    onError(null);
    apiCtrl.resetTabTransientState();
    onSelectProvider(nextId === 'oauth' ? 'openai' : nextId);
  };

  const acpCtrl = useAcpEnginesController({
    resetNonce,
    normalizedSelected,
    acpAgents,
    activeAcpPreset,
    activeAcpDescriptor,
    activeBridgeType,
    activeBridge,
    onConfigureAcpAgent,
    onRemoveCustomAcpAgent,
    onInstallAcpAgent,
    onUpdateAcpAgent,
    onUninstallAcpAgent,
    onCancelAcpAgentTask,
    onSetAcpRegistryMirror,
    onConfigureBridge,
    onSelectProviderTab: selectProviderTab,
    onError
  });

  const handleRestartDaemonClick = async () => {
    if (!onRestartDaemon || restartingDaemon) return;
    setRestartingDaemon(true);
    try {
      await onRestartDaemon();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestartingDaemon(false);
    }
  };

  const activeAcpHealth = showAcpAgentDetail
    ? resolveAcpHealth({
        acpHealthById,
        id: activeAcpDescriptor?.id ?? activeAcpPreset?.id ?? '',
        presetId: activeAcpPreset?.id ?? 'custom',
        engineType:
          activeAcpDescriptor?.engineType ??
          activeAcpPreset?.engineType ??
          (normalizedSelected as AcpAgentDescriptor['engineType']),
        displayName:
          activeAcpDescriptor?.displayName ?? activeAcpPreset?.displayName ?? normalizedSelected,
        command: activeAcpDescriptor?.command ?? activeAcpPreset?.defaultCommand ?? '',
        descriptor: activeAcpDescriptor
      })
    : undefined;

  const runSafe = (action: () => Promise<unknown> | void) => {
    onError(null);
    void Promise.resolve(action()).catch((err) => onError(err instanceof Error ? err.message : String(err)));
  };
  const m = getMessages(locale);
  const autoProbeOnBoot = generalPreferences?.autoProbeLocalAcpOnBoot === true;
  const shareCrossEngineMemory = generalPreferences?.shareCrossEngineMemory !== false;

  return (
    <div className="flex flex-col gap-5" data-testid="providers-settings-panel">
      {effectiveVaultState && (
        <VaultStatusBanner
          locale={locale}
          vaultState={effectiveVaultState}
          vaultError={vaultError}
          restartingDaemon={restartingDaemon}
          onRestartDaemon={onRestartDaemon ? handleRestartDaemonClick : undefined}
        />
      )}

      {onScanLocalAcpAgents && !hideInlineScanButton && (
        <div className="flex items-center justify-end border-b border-[var(--edge-whisper)] pb-3.5">
          <button
            type="button"
            data-testid="settings-scan-local-agents-btn"
            disabled={acpScanning}
            onClick={() => runSafe(() => onScanLocalAcpAgents())}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-field)] disabled:opacity-50 transition-colors duration-150 cursor-pointer"
          >
            <ArrowsClockwise size={13} weight="regular" className={acpScanning ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{acpScanning ? m.settings.detecting : m.settings.scanLocalAgentsNow}</span>
          </button>
        </div>
      )}

      <div className="grid grid-cols-[224px_minmax(0,1fr)] items-start gap-7">
        <ProviderListSidebar
          locale={locale}
          selectedProvider={normalizedSelected}
          credentials={credentials}
          providerAccounts={providerAccounts}
          acpAgentByEngine={acpAgentByEngine}
          customAcpAgents={customAcpAgents}
          acpHealthById={acpHealthById}
          bridges={bridges}
          useLegacyBridgesOnly={useLegacyBridgesOnly}
          canAddCustomAcp={Boolean(onConfigureAcpAgent)}
          onSelectProvider={selectProviderTab}
        />

        <div className="flex min-w-0 flex-col gap-7 border-l border-[var(--edge-whisper)] pl-7">
          {activePreset && (
            <ApiProviderDetail
              locale={locale}
              activePreset={activePreset}
              activeCredential={apiCtrl.activeCredential}
              activeVisualState={apiCtrl.activeVisualState}
              activeBaseUrlValue={apiCtrl.activeBaseUrlValue}
              activeKeyDraft={apiCtrl.activeKeyDraft}
              isVaultBlocked={isVaultBlocked}
              busyKey={apiCtrl.busyKey}
              fetchingModels={apiCtrl.fetchingModels}
              canUpdateBaseUrlOnly={apiCtrl.canUpdateBaseUrlOnly}
              fetchStatusNote={apiCtrl.fetchStatusNote}
              providerModelsList={apiCtrl.providerModelsList}
              filteredProviderModels={apiCtrl.filteredProviderModels}
              configuredModelIds={apiCtrl.configuredModelIds}
              modelSearchQuery={apiCtrl.modelSearchQuery}
              manualModelDraft={apiCtrl.manualModelDraft}
              removingModelId={apiCtrl.removingModelId}
              canRemoveModels={Boolean(onRemoveModel)}
              onChangeBaseUrl={(val) => apiCtrl.setBaseUrlDraft(activePreset.id, val)}
              onChangeApiKey={(val) => apiCtrl.setApiKeyDraft(activePreset.id, val)}
              onFetchModels={apiCtrl.handleFetchModels}
              onSaveCredential={apiCtrl.handleSaveCredential}
              onClearCredential={apiCtrl.handleClearCredential}
              onChangeSearchQuery={apiCtrl.setModelSearchQuery}
              onChangeManualModelDraft={apiCtrl.setManualModelDraft}
              onAddManualModel={apiCtrl.handleAddManualModel}
              onToggleModel={apiCtrl.handleToggleModel}
              onRemoveModel={apiCtrl.handleRemoveModel}
              onEditModel={onEditModel}
            />
          )}

          {showAcpAgentDetail && activeAcpHealth && (
            <AcpEngineDetail
              locale={locale}
              engineKey={normalizedSelected}
              preset={activeAcpPreset}
              descriptor={activeAcpDescriptor}
              health={activeAcpHealth}
              enabledNativeModels={enabledNativeModels}
              registryMirror={generalPreferences?.acpRegistryMirror ?? activeAcpDescriptor?.registryMirror}
              nameValue={
                ownRecordGet(acpCtrl.acpNameDrafts, normalizedSelected) ??
                activeAcpDescriptor?.displayName ??
                activeAcpPreset?.displayName ??
                ''
              }
              commandValue={
                ownRecordGet(acpCtrl.acpCommandDrafts, normalizedSelected) ??
                activeAcpDescriptor?.command ??
                activeAcpPreset?.defaultCommand ??
                ''
              }
              argsValue={
                ownRecordGet(acpCtrl.acpArgsDrafts, normalizedSelected) ??
                (activeAcpDescriptor?.args ?? activeAcpPreset?.defaultArgs ?? []).join(' ')
              }
              modelValue={
                ownRecordGet(acpCtrl.acpModelDrafts, normalizedSelected) ??
                activeAcpDescriptor?.defaultModel ??
                ''
              }
              fallbackValue={
                ownRecordGet(acpCtrl.acpFallbackDrafts, normalizedSelected) ??
                activeAcpDescriptor?.fallbackModelId ??
                ''
              }
              advancedOpen={ownRecordGet(acpCtrl.acpAdvancedOpen, normalizedSelected) ?? !activeAcpPreset}
              busy={acpCtrl.busyAcpId === normalizedSelected}
              removing={Boolean(
                activeAcpDescriptor && acpCtrl.removingAcpId === activeAcpDescriptor.id
              )}
              canConfigure={Boolean(onConfigureAcpAgent)}
              canRemove={Boolean(onRemoveCustomAcpAgent)}
              onChangeName={(val) => acpCtrl.setAcpNameDraft(normalizedSelected, val)}
              onChangeCommand={(val) => acpCtrl.setAcpCommandDraft(normalizedSelected, val)}
              onChangeArgs={(val) => acpCtrl.setAcpArgsDraft(normalizedSelected, val)}
              onChangeModel={(val) => acpCtrl.setAcpModelDraft(normalizedSelected, val)}
              onChangeFallback={(val) => acpCtrl.setAcpFallbackDraft(normalizedSelected, val)}
              onToggleAdvanced={(open) => acpCtrl.setAcpAdvancedOpenState(normalizedSelected, open)}
              onConfigure={acpCtrl.handleConfigureAcp}
              onRemoveCustom={acpCtrl.handleRemoveCustomAcp}
              onInstallAgent={onInstallAcpAgent ? acpCtrl.handleInstallAcp : undefined}
              onUpdateAgent={onUpdateAcpAgent ? acpCtrl.handleUpdateAcp : undefined}
              onUninstallAgent={onUninstallAcpAgent ? acpCtrl.handleUninstallAcp : undefined}
              onCancelAgentTask={onCancelAcpAgentTask ? acpCtrl.handleCancelAcpTask : undefined}
              onChangeRegistryMirror={
                onSetAcpRegistryMirror ? acpCtrl.handleChangeRegistryMirror : undefined
              }
            />
          )}

          {isCreatingCustomAcp && (
            <CustomAcpForm
              locale={locale}
              name={acpCtrl.newAcpName}
              command={acpCtrl.newAcpCommand}
              args={acpCtrl.newAcpArgs}
              model={acpCtrl.newAcpModel}
              backupModel={acpCtrl.newAcpFallback}
              enabledNativeModels={enabledNativeModels}
              busy={acpCtrl.busyAcpId === 'acp:new'}
              canSubmit={Boolean(onConfigureAcpAgent)}
              onChangeName={acpCtrl.setNewAcpName}
              onChangeCommand={acpCtrl.setNewAcpCommand}
              onChangeArgs={acpCtrl.setNewAcpArgs}
              onChangeModel={acpCtrl.setNewAcpModel}
              onChangeBackupModel={acpCtrl.setNewAcpFallback}
              onCancel={() => selectProviderTab('acp:claude-code')}
              onSubmit={acpCtrl.handleCreateCustomAcpSubmit}
            />
          )}

          {activeBridgeType && (
            <LegacyBridgeDetail
              locale={locale}
              bridgeType={activeBridgeType}
              bridge={activeBridge}
              enabledNativeModels={enabledNativeModels}
              binaryPathDraft={ownRecordGet(acpCtrl.bridgeBinaryPathDrafts, activeBridgeType)}
              endpointDraft={ownRecordGet(acpCtrl.bridgeEndpointDrafts, activeBridgeType)}
              modelDraft={ownRecordGet(acpCtrl.bridgeModelDrafts, activeBridgeType)}
              effortDraft={ownRecordGet(acpCtrl.bridgeEffortDrafts, activeBridgeType)}
              backupModelDraft={ownRecordGet(acpCtrl.bridgeFallbackDrafts, activeBridgeType)}
              busy={acpCtrl.busyBridge}
              onChangeBinaryPath={(val) => acpCtrl.setBridgeBinaryPathDraft(activeBridgeType, val)}
              onChangeEndpoint={(val) => acpCtrl.setBridgeEndpointDraft(activeBridgeType, val)}
              onChangeModel={(val) => acpCtrl.setBridgeModelDraft(activeBridgeType, val)}
              onChangeEffort={(val) => acpCtrl.setBridgeEffortDraft(activeBridgeType, val)}
              onChangeBackupModel={(val) => acpCtrl.setBridgeFallbackDraft(activeBridgeType, val)}
              onConfigure={acpCtrl.handleConfigureBridge}
            />
          )}

          {/* Clean Hairline-Separated Local Agent Preferences (replicates Warm Atelier Settings) */}
          <div
            data-testid="acp-auto-probe-bar"
            className="flex flex-col divide-y divide-[var(--edge-whisper)] border-t border-[var(--edge-whisper)]"
          >
            <div className="flex items-center justify-between gap-4 py-4">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.settings.autoProbeOnBootLabel}
                </div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {m.settings.autoProbeOnBootDesc}
                </p>
              </div>
              <Switch
                testId="toggle-auto-probe-acp-boot"
                checked={autoProbeOnBoot}
                disabled={!onUpdateGeneralPreferences}
                onCheckedChange={(checked) =>
                  runSafe(() => onUpdateGeneralPreferences?.({ autoProbeLocalAcpOnBoot: checked }))
                }
                ariaLabel={m.settings.autoProbeOnBootLabel}
              />
            </div>

            <div className="flex items-center justify-between gap-4 py-4">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.settings.shareCrossEngineMemoryLabel}
                </div>
                <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {m.settings.shareCrossEngineMemoryDesc}
                </p>
              </div>
              <Switch
                testId="toggle-share-cross-engine-memory"
                checked={shareCrossEngineMemory}
                disabled={!onUpdateGeneralPreferences}
                onCheckedChange={(checked) =>
                  runSafe(() => onUpdateGeneralPreferences?.({ shareCrossEngineMemory: checked }))
                }
                ariaLabel={m.settings.shareCrossEngineMemoryLabel}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
