import { Plus } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  BridgeStatusSummary,
  ProviderCredentialStatus
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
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
      {/* Group 1 (Pinned First · ACP-First §3.3): Local CLI Agents (No API Key) */}
      <div className="flex flex-col gap-0.5" data-testid="provider-group-local-agents">
        <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
          {m.settings.providersGroupCli}
        </div>
        {useLegacyBridgesOnly ? (
          (['bridge:codex', 'bridge:opencode'] as const).map((engineType) => {
            const bridge = bridges.find((b) => b.engineType === engineType);
            const label = engineType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode';
            const selected = selectedProvider === engineType;
            return (
              <button
                key={engineType}
                type="button"
                aria-selected={selected}
                onClick={() => onSelectProvider(engineType)}
                className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="truncate">{label}</span>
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
              const displayLabel =
                preset.id === 'dsh'
                  ? 'DSH'
                  : descriptor?.displayName || preset.displayName;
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
              const showBadge =
                health.status !== 'disabled' ||
                Boolean(
                  (acpHealthById && Object.hasOwn(acpHealthById, preset.id) && acpHealthById[preset.id]) ||
                    (acpHealthById && Object.hasOwn(acpHealthById, preset.engineType) && acpHealthById[preset.engineType])
                );

              return (
                <button
                  key={preset.engineType}
                  type="button"
                  aria-selected={selected}
                  data-acp-id={preset.id}
                  data-acp-health={health.status}
                  onClick={() => onSelectProvider(preset.engineType)}
                  className={`flex h-8 w-full items-center justify-between gap-1.5 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="min-w-0 truncate">{displayLabel}</span>
                  {showBadge && (
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${badge.pillClass}`}
                    >
                      {badge.compactLabel}
                    </span>
                  )}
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
                  className={`flex h-8 w-full items-center justify-between gap-1.5 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="min-w-0 truncate">{agent.displayName}</span>
                  {health.status !== 'disabled' && (
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${badge.pillClass}`}
                    >
                      {badge.compactLabel}
                    </span>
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
                className={`mt-0.5 flex h-8 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[12px] transition-colors cursor-pointer ${
                  isCreatingCustomAcp
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Plus size={12} weight="bold" className="shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {zh ? '添加自定义智能体' : 'Add custom CLI agent'}
                </span>
              </button>
            )}
          </>
        )}
      </div>

      {/* Group 2: API Providers */}
      <div className="flex flex-col gap-0.5" data-testid="provider-group-api">
        <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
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
              className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                selected
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span className="truncate">{display}</span>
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
