import { useState } from 'react';
import {
  clampSwarmMaxWorkers,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_SWARM_MAX_WORKERS,
  type GeneralUserPreferences,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpUpsertServerRpcParams,
  type PreferencesUpdateRpcParams,
  type ProviderVaultState,
  type SystemClearCachesRpcResult,
  type SystemStorageStatsRpcResult,
  type UpdateChannel
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AppUpdateState } from '../../../services/updater-client';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Switch } from '../../ui/Switch';
import { McpSettingsPanel } from '../McpSettingsPanel';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';
import { StorageCacheSection } from './StorageCacheSection';
import { UpdatesAndDataSection } from './UpdatesAndDataSection';

export interface AdvancedLabsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  developerDiagnosticsEnabled?: boolean;
  onToggleDeveloperDiagnostics?: (enabled: boolean) => void;
  labsSwarmEnabled?: boolean;
  onToggleLabsSwarm?: (enabled: boolean) => void;
  generalPreferences?: GeneralUserPreferences;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  mcpServers?: McpServerConfigItem[];
  mcpStatuses?: McpServerRuntimeStatus[];
  onUpsertMcpServer?: (server: McpUpsertServerRpcParams) => Promise<void>;
  onRemoveMcpServer?: (id: string) => Promise<void>;
  onTestMcpServer?: (id: string) => Promise<void | McpServerRuntimeStatus | undefined>;
  dataDirPath?: string | null;
  vaultState?: ProviderVaultState;
  updateState?: AppUpdateState;
  updateChannel?: UpdateChannel;
  onRevealDataDir?: () => Promise<void>;
  onGetStorageStats?: () => Promise<SystemStorageStatsRpcResult>;
  onClearSafeCaches?: () => Promise<SystemClearCachesRpcResult>;
  onRestartDaemon?: () => Promise<void> | void;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function AdvancedLabsPanel({
  locale,
  resetNonce,
  developerDiagnosticsEnabled = false,
  onToggleDeveloperDiagnostics,
  labsSwarmEnabled = false,
  onToggleLabsSwarm,
  generalPreferences,
  onUpdateGeneralPreferences,
  mcpServers,
  mcpStatuses,
  onUpsertMcpServer,
  onRemoveMcpServer,
  onTestMcpServer,
  dataDirPath,
  vaultState,
  updateState,
  updateChannel,
  onRevealDataDir,
  onGetStorageStats,
  onClearSafeCaches,
  onRestartDaemon,
  onCheckForUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onSetAutoDownloadUpdates,
  onChangeUpdateChannel,
  onError
}: AdvancedLabsPanelProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const effectivePrefs = generalPreferences ?? DEFAULT_GENERAL_USER_PREFERENCES;
  const [busyWorkers, setBusyWorkers] = useState(false);

  const swarmMaxWorkersValue = String(
    clampSwarmMaxWorkers(effectivePrefs.swarmMaxWorkers, DEFAULT_SWARM_MAX_WORKERS)
  ) as '3' | '4' | '5' | '6' | '7' | '8';

  const handleChangeSwarmMaxWorkers = async (nextVal: string) => {
    if (!onUpdateGeneralPreferences || busyWorkers) return;
    onError(null);
    setBusyWorkers(true);
    try {
      await onUpdateGeneralPreferences({ swarmMaxWorkers: Number(nextVal) });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyWorkers(false);
    }
  };

  return (
    <div className="flex flex-col gap-10" data-testid="advanced-labs-panel">
      {/* Section 1: Labs Toggles */}
      <div className="flex flex-col" data-testid="settings-labs-section">
        <div className={FLAT_SECTION_HEADING_CLASS}>{zh ? '实验室开关' : 'Labs'}</div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          <div className="flex items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.developerDiagnosticsLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.developerDiagnosticsDesc}
              </span>
            </div>
            <Switch
              checked={developerDiagnosticsEnabled}
              disabled={!onToggleDeveloperDiagnostics}
              ariaLabel={m.settings.developerDiagnosticsLabel}
              onCheckedChange={(checked) => onToggleDeveloperDiagnostics?.(checked)}
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {zh ? '蜂群多智能体控件' : 'Swarm Multi-Agent Controls'}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {zh
                  ? '开启后在右侧工作台显示蜂群协作与调度视图（未开启时仍可随时通过 /swarm 指令按需触发）'
                  : 'Show multi-agent Swarm controls in the workbench (always available on demand via /swarm).'}
              </span>
            </div>
            <Switch
              checked={labsSwarmEnabled}
              disabled={!onToggleLabsSwarm}
              ariaLabel={zh ? '蜂群多智能体控件' : 'Swarm Multi-Agent Controls'}
              onCheckedChange={(checked) => onToggleLabsSwarm?.(checked)}
            />
          </div>

          {onUpdateGeneralPreferences && (
            <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
              <div className="min-w-0 flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {zh ? '蜂群并行上限' : 'Swarm Max Workers'}
                </span>
                <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {zh
                    ? '按需派生并行子智能体的数量上限，仅在复杂任务需要时启用'
                    : 'Maximum parallel sub-agents spawned on demand for complex tasks.'}
                </span>
              </div>
              <SegmentedControl
                ariaLabel={zh ? '蜂群并行上限' : 'Swarm Max Workers'}
                value={swarmMaxWorkersValue}
                options={[
                  { value: '3' as const, label: '3' },
                  { value: '4' as const, label: '4' },
                  { value: '5' as const, label: '5' },
                  { value: '6' as const, label: '6' },
                  { value: '7' as const, label: '7' },
                  { value: '8' as const, label: '8' }
                ]}
                onChange={(nextVal) => void handleChangeSwarmMaxWorkers(nextVal)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Extensions (MCP) */}
      <div className="flex flex-col gap-4" data-testid="settings-mcp-section">
        <div className="flex flex-col gap-1 border-b border-[var(--edge-whisper)] pb-2.5">
          <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
            {m.settings.mcpTitle}
          </span>
          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
            {m.settings.mcpSubtitle}
          </span>
        </div>

        <McpSettingsPanel
          locale={locale}
          resetNonce={resetNonce}
          mcpServers={mcpServers}
          mcpStatuses={mcpStatuses}
          onUpsertMcpServer={onUpsertMcpServer}
          onRemoveMcpServer={onRemoveMcpServer}
          onTestMcpServer={onTestMcpServer}
          onError={onError}
        />
      </div>

      {/* Section 3: Storage & Cache */}
      <StorageCacheSection
        locale={locale}
        resetNonce={resetNonce}
        onGetStorageStats={onGetStorageStats}
        onClearSafeCaches={onClearSafeCaches}
        onError={onError}
      />

      {/* Section 4: Updates & Data Directory */}
      <UpdatesAndDataSection
        locale={locale}
        resetNonce={resetNonce}
        generalPreferences={generalPreferences}
        dataDirPath={dataDirPath}
        vaultState={vaultState}
        updateState={updateState}
        updateChannel={updateChannel}
        onUpdateGeneralPreferences={onUpdateGeneralPreferences}
        onRevealDataDir={onRevealDataDir}
        onRestartDaemon={onRestartDaemon}
        onCheckForUpdate={onCheckForUpdate}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
        onSetAutoDownloadUpdates={onSetAutoDownloadUpdates}
        onChangeUpdateChannel={onChangeUpdateChannel}
        onError={onError}
      />
    </div>
  );
}
