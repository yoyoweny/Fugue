import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { isGenericEngineModelAlias } from '@fugue/client-core';
import { CaretDown, CaretRight, Laptop } from '@phosphor-icons/react';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import type {
  AcpAgentDescriptor,
  AcpSessionHandleState,
  AgentEngineType,
  BridgeStatusSummary,
  CloudConnectionStatus,
  ModelProfile,
  ProviderModelConfigItem,
  ReasoningEffortLevel
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import type {
  AcpPresetHealthView,
  RemoteExecutionTarget,
  ResolvedThinkingCapability
} from '../../../state/workbench-store';
import {
  buildOrderedLocalAgentItems,
  buildRemoteEngineItems,
  formatUnifiedSwitcherTriggerLabel,
  groupDirectModelsByProvider
} from './engine-switcher-model';
import { EngineSwitcherRightPane } from './EngineSwitcherRightPane';

export interface UnifiedEngineSwitcherProps {
  locale: EffectiveLocale;
  m: Messages;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  acpAgents: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpHandleState?: AcpSessionHandleState;
  activeAcpConfigOptions?: Readonly<Record<string, string>>;
  enabledBridges: readonly BridgeStatusSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  cloudStatus?: CloudConnectionStatus;
  activeRemoteTarget?: RemoteExecutionTarget | null;
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  onSelectEngineModel: (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => void;
  onSelectRemoteTarget?: (encodedRemoteKey: string) => void;
  onSelectAcpConfigOption?: (
    engineType: AgentEngineType,
    configId: string,
    value: string,
    category?: string,
    targetModelId?: string
  ) => void;
  onEffortChange?: (effort: ReasoningEffortLevel) => void;
  onOpenSettings: () => void;
  onOpenChange?: (open: boolean) => void;
}

type LeftHoverKey = Exclude<AgentEngineType, 'native'> | 'native' | 'remote';

/** Single unified `引擎 · 模型` pill trigger + 2-column flat cascading popover (`desktop-v1-spec` §6). */
export function UnifiedEngineSwitcher({
  locale,
  m,
  effectiveEngineType,
  effectiveModelId,
  acpAgents,
  acpHealthById,
  acpHandleState,
  activeAcpConfigOptions,
  enabledBridges,
  enabledModels,
  models,
  cloudStatus,
  activeRemoteTarget,
  thinkingCapability,
  validEffortValue,
  availableEffortOptions,
  onSelectEngineModel,
  onSelectRemoteTarget,
  onSelectAcpConfigOption,
  onEffortChange,
  onOpenSettings,
  onOpenChange
}: UnifiedEngineSwitcherProps) {
  const zh = locale === 'zh-CN';
  const [open, setOpen] = useState(false);
  useEffect(() => { onOpenChange?.(open); }, [onOpenChange, open]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();

  const localAgents = useMemo(
    () =>
      buildOrderedLocalAgentItems({
        locale,
        acpAgents,
        acpHealthById,
        enabledBridges,
        acpHandleState,
        activeEngineType: effectiveEngineType,
        activeModelId: effectiveModelId
      }),
    [acpAgents, acpHandleState, acpHealthById, effectiveEngineType, effectiveModelId, enabledBridges, locale]
  );

  const directGroups = useMemo(
    () => groupDirectModelsByProvider(enabledModels, locale),
    [enabledModels, locale]
  );

  const remoteItems = useMemo(
    () => buildRemoteEngineItems(cloudStatus, locale),
    [cloudStatus, locale]
  );

  const initialHoverKey: LeftHoverKey = activeRemoteTarget
    ? 'remote'
    : effectiveEngineType !== 'native'
      ? effectiveEngineType
      : 'native';
  const [hoveredKey, setHoveredKey] = useState<LeftHoverKey>(initialHoverKey);
  const [shiftX, setShiftX] = useState(0);

  useEffect(() => {
    if (!open) return;
    setHoveredKey(initialHoverKey);
    const updatePosition = () => {
      if (typeof window === 'undefined' || !triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const vw = window.innerWidth;
      const popoverW = Math.min(436, Math.max(0, vw - 24));
      setShiftX(Math.round(Math.min(Math.max(12, rect.left), Math.max(12, vw - popoverW - 12)) - rect.left));
    };
    updatePosition();
    if (typeof window === 'undefined') return undefined;
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [open, initialHoverKey]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('mousedown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [open]);

  const triggerMeta = useMemo(
    () =>
      formatUnifiedSwitcherTriggerLabel({
        locale,
        effectiveEngineType,
        effectiveModelId,
        localAgents,
        enabledModels,
        models,
        acpAgents,
        activeRemoteTarget
      }),
    [acpAgents, activeRemoteTarget, effectiveEngineType, effectiveModelId, enabledModels, localAgents, locale, models]
  );

  const previewLocalAgent =
    hoveredKey !== 'native' && hoveredKey !== 'remote'
      ? localAgents.find((item) => item.key === hoveredKey)
      : undefined;

  const handleLeftKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      ev.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-left-row="true"]')
    );
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (ev.key === 'ArrowDown' && items.length > 0) {
      ev.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (ev.key === 'ArrowUp' && items.length > 0) {
      ev.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      rightColRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }
  };

  const handleRightKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      ev.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    );
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (ev.key === 'ArrowDown' && buttons.length > 0) {
      ev.preventDefault();
      buttons[(idx + 1 + buttons.length) % buttons.length]?.focus();
    } else if (ev.key === 'ArrowUp' && buttons.length > 0) {
      ev.preventDefault();
      buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      rootRef.current
        ?.querySelector<HTMLButtonElement>(`button[data-left-key="${hoveredKey}"]`)
        ?.focus();
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        data-testid="unified-engine-switcher-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={m.composer.modelAndEffort}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-7 max-w-[248px] items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium ring-1 ring-inset transition-colors duration-150 cursor-pointer ${
          open
            ? 'bg-[var(--surface-active)] text-[var(--ink-primary)] ring-[var(--accent-focus-ring)]'
            : 'bg-[var(--surface-field)] text-[var(--ink-primary)] ring-[var(--edge-whisper)] hover:bg-[var(--surface-field-nested)]'
        }`}
      >
        <EngineBrandIcon
          engine={activeRemoteTarget?.engineType ?? effectiveEngineType}
          size={13.5}
          className="shrink-0 text-[var(--ink-primary)]"
        />
        <span className="truncate">{triggerMeta.label}</span>
        {triggerMeta.isLocalReady && triggerMeta.quotaExhausted && (
          <span aria-hidden="true" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-amber)]" />
        )}
        <CaretDown size={11} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label={m.composer.modelAndEffort}
          data-testid="unified-engine-switcher-popover"
          style={shiftX !== 0 ? { left: `${shiftX}px` } : undefined}
          className="fg-popover-menu absolute bottom-[calc(100%+10px)] left-0 z-40 grid w-[min(436px,calc(100vw-24px))] max-w-[calc(100vw-24px)] grid-cols-[minmax(148px,176px)_minmax(0,1fr)] overflow-hidden rounded-[18px] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)]"
        >
          {/* Left Column: Pinned Local Agents + Direct Models below */}
          <div
            data-testid="engine-switcher-left-col"
            onKeyDown={handleLeftKeyDown}
            className="flex max-h-[348px] flex-col overflow-y-auto border-r border-[var(--edge-whisper)] p-2"
          >
            <div className="px-2 pt-1 pb-1 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
              {m.composer.engineGroupLocalAcp}
            </div>
            {localAgents.map((agent) => {
              const isSelected = !activeRemoteTarget && effectiveEngineType === agent.key;
              const isPreviewed = hoveredKey === agent.key;
              return (
                <button
                  key={agent.key}
                  type="button"
                  data-left-row="true"
                  data-left-key={agent.key}
                  data-testid={`switcher-engine-${agent.id}`}
                  aria-current={isSelected ? 'true' : undefined}
                  onMouseEnter={() => setHoveredKey(agent.key)}
                  onFocus={() => setHoveredKey(agent.key)}
                  onClick={() => {
                    setHoveredKey(agent.key);
                    if (!agent.ready) return;
                    const preserved =
                      effectiveEngineType === agent.key &&
                      effectiveModelId.trim().length > 0 &&
                      !isGenericEngineModelAlias(agent.key, effectiveModelId)
                        ? effectiveModelId.trim()
                        : undefined;
                    if (agent.models.length > 0) {
                      if (activeRemoteTarget || effectiveEngineType !== agent.key) {
                        onSelectEngineModel(agent.key, preserved || agent.defaultModel || agent.models[0]!.modelId);
                      }
                      return;
                    }
                    onSelectEngineModel(agent.key, preserved || agent.defaultModel || agent.key);
                    setOpen(false);
                  }}
                  className={`flex h-8 w-full items-center justify-between gap-1.5 rounded-[10px] px-2 text-left text-[12.5px] transition-colors duration-150 cursor-pointer ${
                    isPreviewed || isSelected
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : agent.ready
                        ? 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <EngineBrandIcon engine={agent.key} size={14.5} className="shrink-0 opacity-85" />
                    <span className="min-w-0 truncate">{agent.displayName}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {agent.ready ? (
                      <span
                        aria-hidden="true"
                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                          agent.quotaExhausted ? 'bg-[var(--tone-amber)]' : 'bg-[var(--tone-emerald)]'
                        }`}
                      />
                    ) : agent.status === 'auth_required' ? (
                      <span className="text-[10.5px] font-medium text-[var(--tone-amber)]">
                        {zh ? '需登录' : 'Sign in'}
                      </span>
                    ) : null}
                    <CaretRight size={10} weight="bold" className="opacity-45" aria-hidden="true" />
                  </span>
                </button>
              );
            })}

            <hr aria-hidden="true" className="my-1.5 border-0 border-t border-[var(--edge-whisper)]" />

            <button
              type="button"
              data-left-row="true"
              data-left-key="native"
              data-testid="switcher-engine-native"
              aria-current={!activeRemoteTarget && effectiveEngineType === 'native' ? 'true' : undefined}
              onMouseEnter={() => setHoveredKey('native')}
              onFocus={() => setHoveredKey('native')}
              onClick={() => {
                setHoveredKey('native');
                const targetDirect = enabledModels.find((item) => item.modelId === effectiveModelId) ?? enabledModels[0];
                if (targetDirect && (effectiveEngineType !== 'native' || activeRemoteTarget)) {
                  onSelectEngineModel('native', targetDirect.modelId, targetDirect.providerId);
                }
              }}
              className={`flex h-8 w-full items-center justify-between gap-1.5 rounded-[10px] px-2 text-left text-[12.5px] transition-colors duration-150 cursor-pointer ${
                hoveredKey === 'native' || (!activeRemoteTarget && effectiveEngineType === 'native')
                  ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <EngineBrandIcon kind="direct" size={14.5} className="shrink-0 opacity-80" />
                <span className="min-w-0 truncate">{m.composer.engineGroupDirectApi}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                {enabledModels.length > 0 && <span>{enabledModels.length}</span>}
                <CaretRight size={10} weight="bold" className="opacity-45" aria-hidden="true" />
              </span>
            </button>

            {remoteItems.length > 0 && (
              <>
                <hr aria-hidden="true" className="my-1.5 border-0 border-t border-[var(--edge-whisper)]" />
                <button
                  type="button"
                  data-left-row="true"
                  data-left-key="remote"
                  data-testid="switcher-engine-remote"
                  onMouseEnter={() => setHoveredKey('remote')}
                  onFocus={() => setHoveredKey('remote')}
                  onClick={() => setHoveredKey('remote')}
                  className={`flex h-8 w-full items-center justify-between gap-1.5 rounded-[7px] px-2 text-left text-[12px] transition-colors cursor-pointer ${
                    hoveredKey === 'remote' || Boolean(activeRemoteTarget)
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                    <Laptop size={12} weight="regular" className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{m.composer.engineGroupRemoteDevices}</span>
                  </span>
                  <CaretRight size={10} weight="bold" className="shrink-0 opacity-45" aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          <EngineSwitcherRightPane
            paneRef={rightColRef}
            locale={locale}
            m={m}
            hoveredKey={hoveredKey}
            effectiveEngineType={effectiveEngineType}
            effectiveModelId={effectiveModelId}
            previewLocalAgent={previewLocalAgent}
            activeAcpConfigOptions={activeAcpConfigOptions}
            directGroups={directGroups}
            remoteItems={remoteItems}
            activeRemoteTarget={activeRemoteTarget}
            thinkingCapability={thinkingCapability}
            validEffortValue={validEffortValue}
            availableEffortOptions={availableEffortOptions}
            onKeyDown={handleRightKeyDown}
            onSelectEngineModel={onSelectEngineModel}
            onSelectRemoteTarget={onSelectRemoteTarget}
            onSelectAcpConfigOption={onSelectAcpConfigOption}
            onEffortChange={onEffortChange}
            onOpenSettings={onOpenSettings}
            onClose={() => setOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
