import {
  ArrowUp,
  ListChecks,
  Microphone,
  Plus,
  Sparkle,
  Stop,
  UsersThree,
  Wrench
} from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  AcpSessionHandleState,
  AgentEngineType,
  AgentInstanceSummary,
  BridgeStatusSummary,
  CloudConnectionStatus,
  ExecutionMode,
  ExecutionPermissionMode,
  ModelProfile,
  ProviderModelConfigItem,
  ReasoningEffortLevel
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import type { SweetSpotGaugeMetrics } from '../../../state/inspector-metrics';
import type {
  AcpPresetHealthView,
  RemoteExecutionTarget,
  ResolvedThinkingCapability
} from '../../../state/workbench-store';
import { SelectMenu, type SelectMenuOption } from '../../ui/SelectMenu';
import { MAX_IMAGE_ATTACHMENTS } from './constants';
import { PermissionModeSelector } from './PermissionModeSelector';
import { UnifiedEngineSwitcher } from './UnifiedEngineSwitcher';

export interface ComposerToolbarProps {
  locale: EffectiveLocale;
  m: Messages;
  activeAgent: AgentInstanceSummary | null;
  draft: string;
  executionMode: ExecutionMode;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  isAttachmentLimitReached: boolean;
  onTriggerAttach: () => void;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  acpAgents: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpHandleState?: AcpSessionHandleState;
  draftAcpConfigOptions?: Readonly<Record<string, string>>;
  enabledBridges: readonly BridgeStatusSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  cloudStatus?: CloudConnectionStatus;
  activeRemoteTarget?: RemoteExecutionTarget | null;
  currentSelectorValue: string;
  modelSelectorOptions: readonly SelectMenuOption<string>[];
  onModelSelectionChange: (encoded: string) => void;
  onSelectEngineModel: (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => void;
  onSelectAcpConfigOption?: (
    engineType: AgentEngineType,
    configId: string,
    value: string,
    category?: string,
    targetModelId?: string
  ) => void;
  onOpenSettings: () => void;
  onSwitcherOpenChange?: (open: boolean) => void;
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  effortSelectorOptions: readonly SelectMenuOption<ReasoningEffortLevel>[];
  onEffortChange: (effort: ReasoningEffortLevel) => void;
  effectivePermissionMode?: ExecutionPermissionMode;
  defaultPolicyMode?: ExecutionPermissionMode;
  onPermissionModeChange?: (mode: ExecutionPermissionMode) => void;
  onOpenPermissionSettings?: () => void;
  swarmMode: boolean;
  labsSwarmEnabled: boolean;
  onToggleSwarmMode?: () => void;
  developerDiagnosticsEnabled: boolean;
  latestGauge?: SweetSpotGaugeMetrics;
  fillPct: number;
  horizonColor: string;
  onOpenInspector: () => void;
  speechSupported: boolean;
  isRecordingVoice: boolean;
  onToggleVoiceDictation: () => void;
  isWorking: boolean;
  isAwaitingApproval: boolean;
  activeAgentPendingApprovalsCount: number;
  pendingChoicesCount: number;
  canSendPayload: boolean;
  isSendBlocked: boolean;
  onAbortRun?: (agentId: string) => void;
}

export function ComposerToolbar({
  locale,
  m,
  activeAgent,
  draft,
  executionMode,
  onChangeExecutionMode,
  isAttachmentLimitReached,
  onTriggerAttach,
  effectiveEngineType,
  effectiveModelId,
  acpAgents,
  acpHealthById,
  acpHandleState,
  draftAcpConfigOptions,
  enabledBridges,
  enabledModels,
  models,
  cloudStatus,
  activeRemoteTarget,
  onModelSelectionChange,
  onSelectEngineModel,
  onSelectAcpConfigOption,
  onOpenSettings,
  onSwitcherOpenChange,
  thinkingCapability,
  validEffortValue,
  availableEffortOptions,
  effortSelectorOptions,
  onEffortChange,
  effectivePermissionMode,
  defaultPolicyMode,
  onPermissionModeChange,
  onOpenPermissionSettings,
  swarmMode,
  labsSwarmEnabled,
  onToggleSwarmMode,
  developerDiagnosticsEnabled,
  latestGauge,
  fillPct,
  horizonColor,
  onOpenInspector,
  speechSupported,
  isRecordingVoice,
  onToggleVoiceDictation,
  isWorking,
  isAwaitingApproval,
  activeAgentPendingApprovalsCount,
  pendingChoicesCount,
  canSendPayload,
  isSendBlocked,
  onAbortRun
}: ComposerToolbarProps) {
  const isPlanMode = executionMode === 'plan';
  const showSwarmIndicator = Boolean(
    onToggleSwarmMode &&
      (swarmMode || labsSwarmEnabled || draft.trimStart().startsWith('/swarm '))
  );

  return (
    <div className="mt-1.5 flex items-center justify-between gap-2">
      {/* Left control bar strictly capped (<= 5 items per desktop-v1-spec §6) */}
      <div
        data-testid="composer-left-controls"
        className="flex min-w-0 flex-wrap items-center gap-1"
      >
        {/* 1. + Attach */}
        <button
          type="button"
          data-testid="composer-attach-btn"
          disabled={isAttachmentLimitReached}
          aria-label={locale === 'zh-CN' ? '添加附件' : 'Add attachment'}
          title={
            isAttachmentLimitReached
              ? m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS)
              : locale === 'zh-CN'
                ? '添加图片、代码、Markdown、PDF 或 DOCX'
                : 'Attach images, code, Markdown, PDF, or DOCX'
          }
          onClick={onTriggerAttach}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Plus size={15} weight="bold" aria-hidden="true" />
        </button>

        {/* 2. Plan / Build lightweight pill toggle */}
        <button
          type="button"
          data-testid="composer-execution-mode-toggle"
          data-execution-mode={executionMode}
          aria-pressed={isPlanMode}
          title={m.composer.planModeHint}
          onClick={() => onChangeExecutionMode?.(isPlanMode ? 'build' : 'plan')}
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
            isPlanMode
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-ink)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
          }`}
        >
          {isPlanMode ? (
            <ListChecks size={13} weight="bold" aria-hidden="true" />
          ) : (
            <Wrench size={13} weight="regular" aria-hidden="true" />
          )}
          <span>{isPlanMode ? m.composer.planMode : m.composer.buildMode}</span>
        </button>

        {/* 3. Single Unified Engine · Model Cascading Pill Switcher (zero dual dropdowns) */}
        <UnifiedEngineSwitcher
          locale={locale}
          m={m}
          effectiveEngineType={effectiveEngineType}
          effectiveModelId={effectiveModelId}
          acpAgents={acpAgents}
          acpHealthById={acpHealthById}
          acpHandleState={acpHandleState}
          activeAcpConfigOptions={
            !activeAgent
              ? draftAcpConfigOptions
              : acpHandleState?.engineType === effectiveEngineType && acpHandleState.configOptions
                ? Object.fromEntries(
                    acpHandleState.configOptions
                      .filter((opt) => Boolean(opt.currentValue))
                      .map((opt) => [opt.id, opt.currentValue!])
                  )
                : undefined
          }
          enabledBridges={enabledBridges}
          enabledModels={enabledModels}
          models={models}
          cloudStatus={cloudStatus}
          activeRemoteTarget={activeRemoteTarget}
          thinkingCapability={thinkingCapability}
          validEffortValue={validEffortValue}
          availableEffortOptions={availableEffortOptions}
          onSelectEngineModel={onSelectEngineModel}
          onSelectRemoteTarget={onModelSelectionChange}
          onSelectAcpConfigOption={onSelectAcpConfigOption}
          onEffortChange={onEffortChange}
          onOpenSettings={onOpenSettings}
          onOpenChange={onSwitcherOpenChange}
        />

        {/* 4. Per-conversation execution permission mode quick switcher */}
        {effectivePermissionMode && onPermissionModeChange && (
          <PermissionModeSelector
            locale={locale}
            m={m}
            value={effectivePermissionMode}
            defaultPolicyMode={defaultPolicyMode}
            onChange={onPermissionModeChange}
            onOpenSettings={onOpenPermissionSettings}
          />
        )}

        {/* 5. Reasoning effort (shown ONLY when active model supports reasoning) */}
        {thinkingCapability.mode === 'always_on' && (
          <span
            data-testid="composer-reasoning-indicator"
            title={m.composer.alwaysThinkingTooltip}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[12px] text-[var(--ink-muted)] select-none"
          >
            <Sparkle size={12} weight="fill" aria-hidden="true" />
            <span>{m.composer.alwaysThinkingBadge}</span>
          </span>
        )}

        {thinkingCapability.mode === 'effort_levels' && availableEffortOptions.length > 0 && (
          <div data-testid="composer-effort-selector" className="max-w-[180px]">
            <SelectMenu
              compact
              variant="ghost"
              ariaLabel={m.composer.effortPrefix}
              value={validEffortValue}
              options={effortSelectorOptions as SelectMenuOption<ReasoningEffortLevel>[]}
              onChange={(next) => onEffortChange(next as ReasoningEffortLevel)}
            />
          </div>
        )}

        {/* 5. Swarm indicator ONLY when actively running or Labs enabled (Kill List default hidden) */}
        {showSwarmIndicator && onToggleSwarmMode && (
          <button
            type="button"
            data-testid="composer-swarm-toggle"
            aria-pressed={Boolean(swarmMode || draft.trimStart().startsWith('/swarm '))}
            title={m.composer.swarmTooltip}
            onClick={onToggleSwarmMode}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
              swarmMode || draft.trimStart().startsWith('/swarm ')
                ? 'bg-[var(--surface-hover)] font-medium text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <UsersThree
              size={13}
              weight={swarmMode || draft.trimStart().startsWith('/swarm ') ? 'fill' : 'regular'}
              aria-hidden="true"
            />
            <span>{m.composer.swarmToggle}</span>
            {(swarmMode || draft.trimStart().startsWith('/swarm ')) && (
              <span
                aria-hidden="true"
                className="inline-block h-[5px] w-[5px] rounded-full bg-[var(--tone-emerald)]"
              />
            )}
          </button>
        )}
      </div>

      {/* Right side: optional Voice + circular Send / Stop primary button */}
      <div data-testid="composer-right-controls" className="flex shrink-0 items-center gap-1.5">
        {developerDiagnosticsEnabled && latestGauge && (
          <button
            type="button"
            title={m.composer.contextRingTitle(
              fillPct,
              latestGauge.estimatedInputTokens.toLocaleString(),
              latestGauge.triggerThreshold.toLocaleString()
            )}
            onClick={onOpenInspector}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-mono text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: horizonColor }}
              aria-hidden="true"
            />
            <span>{fillPct}%</span>
          </button>
        )}

        {speechSupported && (
          <button
            type="button"
            data-testid="voice-dictation-btn"
            aria-pressed={isRecordingVoice}
            aria-label={
              isRecordingVoice
                ? locale === 'zh-CN'
                  ? '停止语音听写'
                  : 'Stop voice dictation'
                : locale === 'zh-CN'
                  ? '语音听写输入'
                  : 'Voice dictation'
            }
            title={
              isRecordingVoice
                ? locale === 'zh-CN'
                  ? '停止语音听写'
                  : 'Stop voice dictation'
                : locale === 'zh-CN'
                  ? '语音听写输入'
                  : 'Voice dictation'
            }
            onClick={onToggleVoiceDictation}
            className={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer ${
              isRecordingVoice
                ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <Microphone
              size={15}
              weight={isRecordingVoice ? 'fill' : 'regular'}
              aria-hidden="true"
            />
            {isRecordingVoice && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--tone-rose)]"
              />
            )}
          </button>
        )}

        {isWorking && activeAgent ? (
          <div className="flex items-center gap-1.5">
            {canSendPayload && !isSendBlocked && (
              <button
                type="submit"
                data-testid="composer-submit-btn"
                aria-label={pendingChoicesCount > 0 ? m.composer.send : m.composer.steer}
                title={pendingChoicesCount > 0 ? m.composer.send : m.composer.steer}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_2px_8px_rgba(178,82,43,0.28)] hover:bg-[var(--accent-hover)] transition-colors duration-150 cursor-pointer"
              >
                <ArrowUp size={15} weight="bold" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              data-testid="composer-stop-btn"
              onClick={() => onAbortRun?.(activeAgent.agentId)}
              aria-label={m.composer.stop}
              title={m.composer.stop}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-active)] text-[var(--ink-primary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
            >
              <Stop size={14} weight="fill" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="submit"
            data-testid="composer-submit-btn"
            disabled={!canSendPayload || isSendBlocked}
            aria-label={
              isAwaitingApproval || activeAgentPendingApprovalsCount > 0
                ? m.composer.steer
                : m.composer.send
            }
            title={
              isAwaitingApproval || activeAgentPendingApprovalsCount > 0
                ? m.composer.steer
                : m.composer.send
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_2px_8px_rgba(178,82,43,0.28)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:shadow-none disabled:cursor-not-allowed transition-colors duration-150 cursor-pointer"
          >
            <ArrowUp size={15} weight="bold" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
