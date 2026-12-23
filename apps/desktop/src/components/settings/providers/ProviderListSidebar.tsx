import { CircleNotch, Plus } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  BridgeStatusSummary,
  ProviderCredentialStatus
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
import { formatCompactModelLabel } from '../../chat/composer/engine-switcher-model';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import {
  API_PRESETS,
  BUILT_IN_ACP_PRESETS,
  resolveCredentialForPreset,
  resolveCredentialVisualState,
  type ProviderSelectionId
} from '../shared';
import { getAcpHealthBadgeMeta, resolveAcpHealth } from './acp-health';

export interface ProviderListSidebarProps {
  locale: EffectiveLocale;
  selectedProvider: ProviderSelectionId;
  credentials: ProviderCredentialStatus[];
  providerAccounts?: ProviderCredentialStatus[];
  acpAgentByEngine: ReadonlyMap<string, AcpAgentDescriptor>;
  customAcpAgents: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  bridges: BridgeStatusSummary[];
  useLegacyBridgesOnly: boolean;
  canAddCustomAcp: boolean;
  onSelectProvider: (nextId: ProviderSelectionId) => void;
}

export function ProviderListSidebar({
  locale,
  selectedProvider,
  credentials,
  providerAccounts,
  acpAgentByEngine,
  customAcpAgents,
  acpHealthById,
  bridges,
  useLegacyBridgesOnly,
  canAddCustomAcp,
  onSelectProvider
}: ProviderListSidebarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const isCreatingCustomAcp = selectedProvider === 'acp:new';

  return (
    <div className="flex flex-col gap-5" data-testid="provider-directory">
      {/* Group 1 (Pinned First): Local Agents (No API Key) */}
      <div className="flex flex-col gap-1" data-testid="provider-group-local-agents">
        <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
          {m.settings.providersGroupCli}
        </div>
        {useLegacyBridgesOnly ? (
          (['bridge:codex', 'bridge:opencode'] as const).map((engineType) => {
            const bridge = bridges.find((b) => b.engineType === engineType);
            const label = engineType === 'bridge:codex' ? 'Codex' : 'OpenCode';
            const selected = selectedProvider === engineType;
            return (
              <button
                key={engineType}
                type="button"
                aria-selected={selected}
                onClick={() => onSelectProvider(engineType)}
                className={`flex w-full items-center justify-between gap-2 rounded-[12px] px-2.5 py-2 text-left text-[13px] transition-all duration-150 cursor-pointer ${
                  selected
                    ? 'bg-[var(--surface-elevated)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  <EngineBrandIcon engine={engineType} size={16} className="shrink-0 opacity-85" />
                  <span className="truncate">{label}</span>
                </span>
                {bridge?.enabled && (
                  <span
                    className="fg-dot shrink-0"
                    data-state={
                      bridge.quotaExhausted
                        ? 'AWAITING_APPROVAL'
                        : bridge.available
                          ? 'WORKING'
                          : 'PAUSED'
                    }
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })
        ) : (
          <>
            {BUILT_IN_ACP_PRESETS.map((preset) => {
              const descriptor = acpAgentByEngine.get(preset.engineType);
              const selected = selectedProvider === preset.engineType;
              const rawDisplay =
                preset.id === 'dsh'
                  ? 'DSH'
                  : descriptor?.displayName || preset.displayName;
              const displayLabel =
                preset.id === 'gemini' && /^gemini\s+cli$/i.test(rawDisplay.trim())
                  ? 'Gemini'
                  : rawDisplay;
              const health = resolveAcpHealth({
                acpHealthById,
                id: descriptor?.id ?? preset.id,
                presetId: preset.id,
                engineType: preset.engineType,
                displayName: displayLabel,
                command: descriptor?.command || preset.defaultCommand,
                descriptor
              });
              const badge = getAcpHealthBadgeMeta(health, locale);
              const installState = descriptor?.installState;
              const isTaskBusy =
                installState === 'installing' ||
                installState === 'updating' ||
                installState === 'uninstalling';
              const busyLabel =
                installState === 'installing'
                  ? zh
                    ? '安装中'
                    : 'Installing'
                  : installState === 'updating'
                    ? zh
                      ? '更新中'
                      : 'Updating'
                    : zh
                      ? '卸载中'
                      : 'Uninstalling';
              const showStatus =
                isTaskBusy ||
                installState !== undefined ||
                health.status !== 'disabled' ||
                Boolean(
                  (acpHealthById && Object.hasOwn(acpHealthById, preset.id) && acpHealthById[preset.id]) ||
                    (acpHealthById && Object.hasOwn(acpHealthById, preset.engineType) && acpHealthById[preset.engineType])
                );
              const modelHint =
                descriptor?.discoveredModels?.[0]?.name ||
                (descriptor?.defaultModel ? formatCompactModelLabel(descriptor.defaultModel) : '');
              const updateTooltip = descriptor?.latestVersion
                ? zh
                  ? `可更新至 v${descriptor.latestVersion}`
                  : `Update available: v${descriptor.latestVersion}`
                : zh
                  ? '有可用更新'
                  : 'Update available';

              const renderStatusSlot = () => {
                if (!showStatus) return null;
                if (isTaskBusy) {
                  return (
                    <span
                      data-testid={`acp-sidebar-status-${preset.id}`}
                      className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-[var(--accent-ink)]"
                    >
                      <CircleNotch size={12} weight="bold" className="animate-spin" aria-hidden="true" />
                      <span>{busyLabel}</span>
                    </span>
                  );
                }
                if (health.status === 'available' && !health.quotaExhausted) {
                  return (
                    <span
                      data-testid={`acp-sidebar-status-${preset.id}`}
                      className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]"
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                      <span>{badge.compactLabel}</span>
                      {descriptor?.updateAvailable && (
                        <span
                          data-testid={`acp-update-dot-${preset.id}`}
                          title={updateTooltip}
                          aria-label={updateTooltip}
                          className="inline-block h-[5px] w-[5px] rounded-full bg-[var(--accent-ink)]"
                        />
                      )}
                    </span>
                  );
                }
                if (health.status === 'auth_required') {
                  return (
                    <span
                      data-testid={`acp-sidebar-status-${preset.id}`}
                      className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--tone-amber)]"
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--tone-amber)]"
                        aria-hidden="true"
                      />
                      <span>{badge.compactLabel}</span>
                    </span>
                  );
                }
                if (installState === 'not_installed' || health.status === 'missing_binary') {
                  return (
                    <span
                      data-testid={`acp-sidebar-status-${preset.id}`}
                      className="shrink-0 text-[11.5px] font-medium text-[var(--ink-muted)]"
                    >
                      {zh ? '未安装' : 'Not installed'}
                    </span>
                  );
                }
                if (installState === 'installed_external' && !descriptor?.enabled) {
                  return (
                    <span
                      data-testid={`acp-sidebar-status-${preset.id}`}
                      className="shrink-0 text-[11.5px] font-medium text-[var(--ink-muted)]"
                    >
                      {zh ? '未启用' : 'Not enabled'}
                    </span>
                  );
                }
                return (
                  <span
                    data-testid={`acp-sidebar-status-${preset.id}`}
                    className={`shrink-0 text-[11.5px] font-medium ${badge.textClass}`}
                  >
                    {badge.compactLabel}
                  </span>
                );
              };

              return (
                <button
                  key={preset.engineType}
                  type="button"
                  aria-selected={selected}
                  data-acp-id={preset.id}
                  data-acp-health={health.status}
                  data-acp-install-state={installState ?? ''}
                  onClick={() => onSelectProvider(preset.engineType)}
                  className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-[12px] px-2.5 py-2 text-left transition-all duration-150 cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-2.5">
                    <EngineBrandIcon
                      engine={preset.engineType}
                      size={16}
                      className={`shrink-0 ${selected ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-secondary)]'}`}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className={`truncate text-[13px] leading-snug ${selected ? 'font-semibold' : 'font-medium'}`}>
                        {displayLabel}
                      </span>
                      {modelHint && descriptor?.enabled && (
                        <span className="truncate text-[11px] leading-tight text-[var(--ink-muted)]">
                          {modelHint}
                        </span>
                      )}
                    </span>
                  </span>
                  {renderStatusSlot()}
                </button>
              );
            })}

            {customAcpAgents.map((agent) => {
              const selected = selectedProvider === agent.engineType;
              const health = resolveAcpHealth({
                acpHealthById,
                id: agent.id,
                presetId: 'custom',
                engineType: agent.engineType,
                displayName: agent.displayName,
                command: agent.command,
                descriptor: agent
              });
              const badge = getAcpHealthBadgeMeta(health, locale);
              return (
                <button
                  key={agent.engineType}
                  type="button"
                  aria-selected={selected}
                  data-acp-id={agent.id}
                  data-acp-health={health.status}
                  onClick={() => onSelectProvider(agent.engineType)}
                  className={`flex w-full items-center justify-between gap-2 rounded-[12px] px-2.5 py-2 text-left text-[13px] transition-all duration-150 cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-elevated)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-2.5">
                    <EngineBrandIcon engine={agent.engineType} size={15} className="shrink-0 opacity-80" />
                    <span className="min-w-0 truncate">{agent.displayName}</span>
                  </span>
                  {health.status !== 'disabled' && (
                    health.status === 'available' && !health.quotaExhausted ? (
                      <span
                        title={badge.label}
                        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <span className={`shrink-0 text-[11px] font-medium ${badge.textClass}`}>
                        {badge.compactLabel}
                      </span>
                    )
                  )}
                </button>
              );
            })}

            {canAddCustomAcp && (
              <button
                type="button"
                aria-selected={isCreatingCustomAcp}
                data-testid="add-custom-native-agent-btn"
                onClick={() => onSelectProvider('acp:new')}
                className={`mt-0.5 flex h-8 w-full items-center gap-2 rounded-[10px] px-2.5 text-left text-[12px] transition-colors duration-150 cursor-pointer ${
                  isCreatingCustomAcp
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Plus size={12} weight="bold" className="shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {zh ? '添加自定义智能体' : 'Add custom local agent'}
                </span>
              </button>
            )}
          </>
        )}
      </div>

      {/* Group 2: API Providers */}
      <div className="flex flex-col gap-1" data-testid="provider-group-api">
        <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
          {m.settings.providersGroupApi}
        </div>
        {API_PRESETS.map((preset) => {
          const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
          const visualState = resolveCredentialVisualState(cred);
          const display = preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
          const selected = selectedProvider === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-selected={selected}
              onClick={() => onSelectProvider(preset.id)}
              className={`flex w-full items-center justify-between gap-2 rounded-[12px] px-2.5 py-2 text-left text-[13px] transition-all duration-150 cursor-pointer ${
                selected
                  ? 'bg-[var(--surface-elevated)] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span className="inline-flex min-w-0 items-center gap-2.5">
                <EngineBrandIcon engine={preset.id} size={15.5} className="shrink-0 opacity-80" />
                <span className="truncate">{display}</span>
              </span>
              {visualState !== 'none' && (
                <span
                  className="fg-dot shrink-0"
                  data-state={
                    visualState === 'verified'
                      ? 'WORKING'
                      : visualState === 'invalid'
                        ? 'PAUSED'
                        : 'AWAITING_APPROVAL'
                  }
                  title={
                    visualState === 'verified'
                      ? m.settings.verified
                      : visualState === 'invalid'
                        ? m.settings.invalid
                        : cred?.source === 'env'
                          ? m.settings.fromEnv
                          : m.settings.unverified
                  }
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
