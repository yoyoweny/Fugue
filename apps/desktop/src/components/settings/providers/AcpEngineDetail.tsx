import { useState } from 'react';
import { Check } from '@phosphor-icons/react';
import { isGenericEngineModelAlias } from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AcpRegistryMirrorId,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
import { formatCompactModelLabel } from '../../chat/composer/engine-switcher-model';
import { SelectMenu } from '../../ui/SelectMenu';
import { Switch } from '../../ui/Switch';
import type { NativeAgentPreset } from '../shared';
import { AcpAdvancedCommandSection } from './AcpAdvancedCommandSection';
import {
  AcpAuthAndDiagnosticStrip,
  AcpEngineHeader
} from './AcpEngineHeaderAndAlerts';
import {
  AcpDownloadSourceRow,
  AcpLifecycleProgressStrip,
  AcpManagedUninstallFooter
} from './AcpLifecycleSections';
import {
  buildRunnableAcpLoginCommand,
  getAcpHealthBadgeMeta,
  getActionableAcpHint,
  getPresetNaturalDescription
} from './acp-health';
import {
  executeUninstallModalConfirm,
  UninstallManagedAgentModal
} from './UninstallManagedAgentModal';

export interface AcpEngineDetailProps {
  locale: EffectiveLocale;
  engineKey: string;
  preset?: NativeAgentPreset;
  descriptor?: AcpAgentDescriptor;
  health: AcpPresetHealthView;
  enabledNativeModels: readonly ProviderModelConfigItem[];
  registryMirror?: AcpRegistryMirrorId;
  nameValue: string;
  commandValue: string;
  argsValue: string;
  modelValue: string;
  fallbackValue: string;
  advancedOpen: boolean;
  busy: boolean;
  removing: boolean;
  canConfigure: boolean;
  canRemove: boolean;
  onChangeName: (value: string) => void;
  onChangeCommand: (value: string) => void;
  onChangeArgs: (value: string) => void;
  onChangeModel: (value: string) => void;
  onChangeFallback: (value: string) => void;
  onToggleAdvanced: (open: boolean) => void;
  onConfigure: (
    nextEnabled: boolean,
    probeNow: boolean,
    extra?: { defaultModelOverride?: string; fallbackModelOverride?: string; resetCommandDefaults?: boolean }
  ) => Promise<void>;
  onRemoveCustom: () => Promise<void>;
  onInstallAgent?: (overrideMirror?: AcpRegistryMirrorId) => Promise<void>;
  onUpdateAgent?: (overrideMirror?: AcpRegistryMirrorId) => Promise<void>;
  onUninstallAgent?: (purgeOfficialConfig: boolean) => Promise<void>;
  onCancelAgentTask?: () => Promise<void>;
  onChangeRegistryMirror?: (mirror: AcpRegistryMirrorId) => Promise<void>;
}

export function AcpEngineDetail({
  locale,
  engineKey,
  preset,
  descriptor,
  health,
  enabledNativeModels,
  registryMirror,
  nameValue,
  commandValue,
  argsValue,
  modelValue,
  fallbackValue,
  advancedOpen,
  busy,
  removing,
  canConfigure,
  canRemove,
  onChangeName,
  onChangeCommand,
  onChangeArgs,
  onChangeModel,
  onChangeFallback,
  onToggleAdvanced,
  onConfigure,
  onRemoveCustom,
  onInstallAgent,
  onUpdateAgent,
  onUninstallAgent,
  onCancelAgentTask,
  onChangeRegistryMirror
}: AcpEngineDetailProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const isCustom = !preset;
  const [uninstallModalOpen, setUninstallModalOpen] = useState(false);
  const [uninstallingModal, setUninstallingModal] = useState(false);

  const agentId = descriptor?.id ?? preset?.id ?? '';
  const rawDisplayName =
    preset?.id === 'dsh' ? 'DSH' : (descriptor?.displayName ?? preset?.displayName ?? agentId);
  const displayName =
    preset?.id === 'gemini' && /^gemini\s+cli$/i.test(rawDisplayName.trim())
      ? 'Gemini'
      : rawDisplayName;
  const defaultCommand = preset?.defaultCommand ?? descriptor?.command ?? '';
  const defaultArgs = preset?.defaultArgs ?? descriptor?.args ?? [];
  const loginCommand = buildRunnableAcpLoginCommand({
    descriptor,
    authHint: preset?.authHint,
    defaultCommand,
    agentId
  });
  const description = preset
    ? getPresetNaturalDescription(preset.id, locale)
    : descriptor?.description ||
      (zh
        ? '本机自定义智能体，可在对话与多智能体任务中统一调度。'
        : 'Custom local agent available across chat and multi-agent tasks.');
  const enabled = Boolean(descriptor?.enabled);
  const installState = descriptor?.installState;
  const hasLifecycleState = installState !== undefined;
  const installable = descriptor?.installable === true;
  const isTaskBusy =
    installState === 'installing' ||
    installState === 'updating' ||
    installState === 'uninstalling';
  const effectiveMirror: AcpRegistryMirrorId =
    registryMirror ?? descriptor?.registryMirror ?? 'official';
  const badge = getAcpHealthBadgeMeta(health, locale);
  const actionableHint = getActionableAcpHint(health, locale);

  const showDownloadSource =
    hasLifecycleState &&
    installable &&
    installState !== 'installed_external' &&
    Boolean(onChangeRegistryMirror);
  const activeProgress = descriptor?.installProgress;
  const showProgressStrip = Boolean(
    activeProgress && (isTaskBusy || activeProgress.phase === 'failed')
  );
  const showManagedUninstallFooter =
    installState === 'installed_managed' && Boolean(onUninstallAgent);

  const discoveredModels = (descriptor?.discoveredModels ?? []).filter(
    (item) => item.modelId.trim().length > 0 && !isGenericEngineModelAlias(health.engineType, item.modelId)
  );
  const activeDefaultModel =
    modelValue.trim() || descriptor?.defaultModel?.trim() || discoveredModels[0]?.modelId || '';
  const chipModels =
    discoveredModels.length > 0
      ? discoveredModels
      : activeDefaultModel && !isGenericEngineModelAlias(health.engineType, activeDefaultModel)
        ? [{ modelId: activeDefaultModel, name: formatCompactModelLabel(activeDefaultModel) }]
        : [];

  return (
    <section
      key={engineKey}
      data-testid={`native-agent-panel-${agentId}`}
      className="flex flex-col gap-5"
    >
      <AcpEngineHeader
        locale={locale}
        engineKey={engineKey}
        displayName={displayName}
        descriptor={descriptor}
        health={health}
        badge={badge}
        installState={installState}
        installable={installable}
        isTaskBusy={isTaskBusy}
        isCustom={isCustom}
        enabled={enabled}
        busy={busy}
        removing={removing}
        canConfigure={canConfigure}
        canRemove={canRemove}
        onConfigure={(nextEnabled, probeNow) => onConfigure(nextEnabled, probeNow)}
        onRemoveCustom={onRemoveCustom}
        onInstallAgent={onInstallAgent ? () => onInstallAgent() : undefined}
        onUpdateAgent={onUpdateAgent ? () => onUpdateAgent() : undefined}
        onCancelAgentTask={onCancelAgentTask}
      />

      <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">{description}</p>

      {showProgressStrip && activeProgress && (
        <AcpLifecycleProgressStrip
          locale={locale}
          progress={activeProgress}
          mirror={effectiveMirror}
          onRetry={(overrideMirror) => {
            if (activeProgress.operation === 'uninstall') {
              setUninstallModalOpen(true);
            } else if (activeProgress.operation === 'update' && onUpdateAgent) {
              void onUpdateAgent(overrideMirror);
            } else if (onInstallAgent) {
              void onInstallAgent(overrideMirror);
            }
          }}
        />
      )}

      <AcpAuthAndDiagnosticStrip
        locale={locale}
        displayName={displayName}
        health={health}
        actionableHint={actionableHint}
        loginCommand={loginCommand}
        hasLifecycleState={hasLifecycleState}
        enabled={enabled}
        busy={busy}
        canConfigure={canConfigure}
        onRecheck={() => onConfigure(true, true)}
      />

      {showDownloadSource && onChangeRegistryMirror && (
        <AcpDownloadSourceRow
          locale={locale}
          mirror={effectiveMirror}
          disabled={isTaskBusy}
          onChangeMirror={(next) => void onChangeRegistryMirror(next)}
        />
      )}

      {installState === 'installed_external' && (
        <p data-testid="acp-external-note" className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
          {zh
            ? '本机已有安装，Fugue 仅按需调用，不会修改或卸载你的原有程序。'
            : 'Already installed on this machine. Fugue uses it on demand and will never modify or uninstall your copy.'}
        </p>
      )}

      {chipModels.length > 0 && (
        <div
          className={`flex flex-col gap-2 ${!enabled ? 'opacity-65' : ''}`}
          data-testid="acp-available-models-section"
        >
          <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
            {m.settings.modelsListTitle}
          </div>
          <p className="text-[12px] text-[var(--ink-muted)]">
            {!enabled
              ? zh
                ? '启用后可在对话中选用'
                : 'Enable to use these models in conversations.'
              : zh
                ? '选择该引擎默认调度的模型，对话中随时可在底部级联切换器热切。'
                : 'Pick the default model for this engine. You can switch anytime from the composer.'}
          </p>
          <div className="mt-0.5 flex flex-wrap gap-2">
            {chipModels.map((item) => {
              const selected = activeDefaultModel === item.modelId;
              return (
                <button
                  key={item.modelId}
                  type="button"
                  data-testid={`acp-model-chip-${item.modelId}`}
                  aria-pressed={selected}
                  disabled={busy || isTaskBusy}
                  onClick={() => {
                    onChangeModel(item.modelId);
                    if (enabled && canConfigure) {
                      void onConfigure(true, false, { defaultModelOverride: item.modelId });
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] ring-1 ring-inset ring-[var(--accent-focus-ring)]'
                      : 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-field-nested)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {selected && <Check size={12.5} weight="bold" aria-hidden="true" />}
                  <span>{item.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {(!hasLifecycleState || (installState === 'not_installed' && !installable)) && (
        !enabled ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--edge-whisper)] pt-4">
            <p className="text-[12.5px] text-[var(--ink-secondary)]">
              {zh
                ? '默认静默，不会在启动时扫描本机环境。点击下方按钮立即检测并启用。'
                : 'Opt-in only — Fugue never probes your environment on startup. Click to detect and enable.'}
            </p>
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onConfigure(true, true)}
              className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
            >
              {busy ? m.settings.detecting : m.settings.detectAndEnable}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4 border-t border-[var(--edge-whisper)] pt-4">
            <span className="text-[13px] font-medium text-[var(--ink-primary)]">
              {zh ? '已在工作台中启用' : 'Enabled in workbench'}
            </span>
            <Switch
              checked={enabled}
              disabled={busy || !canConfigure}
              onCheckedChange={(checked) => void onConfigure(checked, false)}
              ariaLabel={`${displayName} ${enabled ? m.common.enabled : m.common.disabled}`}
            />
          </div>
        )
      )}

      {health.quotaExhausted && (
        <div className="flex flex-col gap-2 border-t border-[var(--edge-whisper)] pt-4">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {m.settings.bridgeFallbackLabel}
          </label>
          <SelectMenu
            ariaLabel={m.settings.bridgeFallbackLabel}
            value={fallbackValue}
            options={[
              { value: '', label: m.settings.clearFallback },
              ...enabledNativeModels.map((item) => ({
                value: item.modelId,
                label: item.displayName,
                description: item.modelId
              }))
            ]}
            onChange={(nextBackup) => {
              onChangeFallback(nextBackup);
              if (enabled && canConfigure) {
                void onConfigure(true, false, { fallbackModelOverride: nextBackup });
              }
            }}
          />
        </div>
      )}

      <AcpAdvancedCommandSection
        locale={locale}
        isCustom={isCustom}
        enabled={enabled}
        defaultCommand={defaultCommand}
        defaultArgs={defaultArgs}
        nameValue={nameValue}
        commandValue={commandValue}
        argsValue={argsValue}
        modelValue={modelValue}
        fallbackValue={fallbackValue}
        enabledNativeModels={enabledNativeModels}
        advancedOpen={advancedOpen}
        busy={busy || isTaskBusy}
        canConfigure={canConfigure}
        onChangeName={onChangeName}
        onChangeCommand={onChangeCommand}
        onChangeArgs={onChangeArgs}
        onChangeModel={onChangeModel}
        onChangeFallback={onChangeFallback}
        onToggleAdvanced={onToggleAdvanced}
        onConfigure={onConfigure}
      />

      {showManagedUninstallFooter && (
        <AcpManagedUninstallFooter
          locale={locale}
          managedSizeBytes={descriptor?.managedSizeBytes}
          disabled={busy || isTaskBusy}
          onClickUninstall={() => setUninstallModalOpen(true)}
        />
      )}

      <UninstallManagedAgentModal
        open={uninstallModalOpen}
        locale={locale}
        displayName={displayName}
        managedSizeBytes={descriptor?.managedSizeBytes}
        externalBinaryPath={descriptor?.externalBinaryPath}
        removableConfigPaths={descriptor?.removableConfigPaths}
        busy={uninstallingModal || installState === 'uninstalling'}
        onCancel={() => {
          if (!uninstallingModal) setUninstallModalOpen(false);
        }}
        onConfirm={(purgeOfficialConfig) =>
          executeUninstallModalConfirm({
            onUninstallAgent,
            purgeOfficialConfig,
            busy: uninstallingModal,
            setBusy: setUninstallingModal,
            setOpen: setUninstallModalOpen
          })
        }
      />
    </section>
  );
}
