import type { KeyboardEvent, RefObject } from 'react';
import { isGenericEngineModelAlias } from '@fugue/client-core';
import { Check } from '@phosphor-icons/react';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import type { AgentEngineType, ReasoningEffortLevel } from '@fugue/protocol';
import { formatEffortLabel, type EffectiveLocale, type Messages } from '../../../i18n';
import { BUILT_IN_ACP_PRESETS } from '../../settings/shared';
import type {
  RemoteExecutionTarget,
  ResolvedThinkingCapability
} from '../../../state/workbench-store';
import type {
  SwitcherDirectModelGroup,
  SwitcherLocalAgentItem,
  SwitcherRemoteEngineItem
} from './engine-switcher-model';

export interface EngineSwitcherRightPaneProps {
  paneRef: RefObject<HTMLDivElement | null>;
  locale: EffectiveLocale;
  m: Messages;
  hoveredKey: Exclude<AgentEngineType, 'native'> | 'native' | 'remote';
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  previewLocalAgent?: SwitcherLocalAgentItem;
  activeAcpConfigOptions?: Readonly<Record<string, string>>;
  directGroups: readonly SwitcherDirectModelGroup[];
  remoteItems: readonly SwitcherRemoteEngineItem[];
  activeRemoteTarget?: RemoteExecutionTarget | null;
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  onKeyDown: (ev: KeyboardEvent<HTMLDivElement>) => void;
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
  onClose: () => void;
}

export function EngineSwitcherRightPane({
  paneRef,
  locale,
  m,
  hoveredKey,
  effectiveEngineType,
  effectiveModelId,
  previewLocalAgent,
  activeAcpConfigOptions,
  directGroups,
  remoteItems,
  activeRemoteTarget,
  thinkingCapability,
  validEffortValue,
  availableEffortOptions,
  onKeyDown,
  onSelectEngineModel,
  onSelectRemoteTarget,
  onSelectAcpConfigOption,
  onEffortChange,
  onOpenSettings,
  onClose
}: EngineSwitcherRightPaneProps) {
  const zh = locale === 'zh-CN';
  const authHintCommand = previewLocalAgent
    ? (BUILT_IN_ACP_PRESETS.find((p) => p.id === previewLocalAgent.id || p.engineType === previewLocalAgent.key)?.authHint ??
        `${previewLocalAgent.command} login`)
    : '';
  const hasConcreteSelectedModel = Boolean(
    !activeRemoteTarget &&
      previewLocalAgent &&
      effectiveEngineType === previewLocalAgent.key &&
      effectiveModelId.trim().length > 0 &&
      !isGenericEngineModelAlias(previewLocalAgent.key, effectiveModelId)
  );
  const isThinkingOption = (opt: { id: string; category?: string }) =>
    opt.category === 'thought_level' || /thought|reason|effort/i.test(opt.id);
  const formatCompactEffortPill = (level: ReasoningEffortLevel): string => {
    if (level !== 'default') return formatEffortLabel(level, locale);
    const def = thinkingCapability.defaultEffort;
    if (!def) return zh ? '默认' : 'Auto';
    return zh ? `默认(${formatEffortLabel(def, locale)})` : `Auto (${formatEffortLabel(def, locale)})`;
  };
  const visibleConfigOptions = previewLocalAgent
    ? previewLocalAgent.configOptions.filter((opt) => !isThinkingOption(opt) || hasConcreteSelectedModel)
    : [];
  const hasVisibleThinkingConfig = visibleConfigOptions.some(isThinkingOption);

  return (
    <div
      ref={paneRef}
      data-testid="engine-switcher-right-col"
      onKeyDown={onKeyDown}
      className="flex max-h-[348px] flex-col overflow-y-auto p-2"
    >
      {previewLocalAgent ? (
        <>
          <div className="flex items-center justify-between gap-2 px-2 pt-1 pb-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[12px] font-semibold text-[var(--ink-primary)]">
              <EngineBrandIcon engine={previewLocalAgent.key} size={14} className="shrink-0" />
              <span className="truncate">{previewLocalAgent.displayName}</span>
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-medium ${
                previewLocalAgent.ready
                  ? 'text-[var(--tone-emerald)]'
                  : previewLocalAgent.status === 'auth_required'
                    ? 'text-[var(--tone-amber)]'
                    : 'text-[var(--ink-muted)]'
              }`}
            >
              {previewLocalAgent.ready && (
                <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--tone-emerald)]" />
              )}
              <span>
                {previewLocalAgent.ready
                  ? m.common.ready
                  : previewLocalAgent.status === 'auth_required'
                    ? zh
                      ? '需登录'
                      : 'Sign in'
                    : m.common.disabled}
              </span>
            </span>
          </div>

          {!previewLocalAgent.ready ? (
            <div className="flex flex-col gap-2 px-2 py-1.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              <p>
                {previewLocalAgent.status === 'auth_required'
                  ? zh
                    ? `请在终端运行 \`${authHintCommand}\` 完成登录授权。`
                    : `Run \`${authHintCommand}\` in your terminal to sign in.`
                  : zh
                    ? `尚未检测到可用的 ${previewLocalAgent.displayName}，可前往设置检测或配置命令。`
                    : `${previewLocalAgent.displayName} is not ready yet. Open Settings to scan or configure it.`}
              </p>
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettings(); }}
                className="self-start text-[11.5px] font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
              >
                {zh ? '前往模型与引擎设置' : 'Open Models & Engines'}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-0.5">
                {previewLocalAgent.models.length > 0 ? (
                  previewLocalAgent.models.map((modelItem) => {
                    const isCurrent =
                      !activeRemoteTarget &&
                      effectiveEngineType === previewLocalAgent.key &&
                      (effectiveModelId === modelItem.modelId ||
                        ((!effectiveModelId || isGenericEngineModelAlias(previewLocalAgent.key, effectiveModelId)) &&
                          previewLocalAgent.defaultModel === modelItem.modelId));
                    return (
                      <button
                        key={modelItem.modelId}
                        type="button"
                        data-testid={`switcher-model-${modelItem.modelId}`}
                        onClick={() => {
                          onSelectEngineModel(previewLocalAgent.key, modelItem.modelId);
                          onClose();
                        }}
                        className={`flex h-8 w-full items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-[12.5px] transition-colors duration-150 cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="min-w-0 truncate">{modelItem.name}</span>
                        {isCurrent && (
                          <Check size={12.5} weight="bold" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })
                ) : (
                  <button
                    type="button"
                    data-testid={`switcher-model-default-${previewLocalAgent.id}`}
                    onClick={() => {
                      onSelectEngineModel(
                        previewLocalAgent.key,
                        previewLocalAgent.defaultModel || previewLocalAgent.key
                      );
                      onClose();
                    }}
                    className={`flex h-7 w-full items-center justify-between gap-2 rounded-[7px] px-2 text-left text-[12px] transition-colors cursor-pointer ${
                      !activeRemoteTarget && effectiveEngineType === previewLocalAgent.key
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="truncate">{zh ? '默认模型' : 'Default model'}</span>
                    {!activeRemoteTarget && effectiveEngineType === previewLocalAgent.key && (
                      <Check size={12} weight="bold" className="shrink-0" aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>

              {visibleConfigOptions.length > 0 && (
                <>
                  <hr aria-hidden="true" className="my-2 border-0 border-t border-[var(--edge-whisper)]" />
                  <div className="flex flex-col gap-2 px-1.5 pb-1">
                    {visibleConfigOptions.map((opt) => {
                      const currentVal =
                        effectiveEngineType === previewLocalAgent.key
                          ? ((activeAcpConfigOptions && Object.hasOwn(activeAcpConfigOptions, opt.id) ? activeAcpConfigOptions[opt.id] : undefined) ?? opt.currentValue)
                          : opt.currentValue;
                      const targetModelId =
                        (hasConcreteSelectedModel ? effectiveModelId.trim() : undefined) ||
                        previewLocalAgent.defaultModel ||
                        previewLocalAgent.models[0]?.modelId ||
                        previewLocalAgent.key;
                      return (
                        <div key={opt.id} className="flex flex-col gap-1">
                          <span className="px-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">{opt.name}</span>
                          <div className="flex flex-wrap gap-1">
                            {opt.options.map((choice) => {
                              const active = currentVal === choice.value;
                              return (
                                <button
                                  key={choice.value}
                                  type="button"
                                  data-testid={`switcher-config-${opt.id}-${choice.value}`}
                                  aria-pressed={active}
                                  onClick={() => onSelectAcpConfigOption?.(previewLocalAgent.key, opt.id, choice.value, opt.category, targetModelId)}
                                  className={`rounded-[8px] px-2.5 py-1 text-[11.5px] transition-colors duration-150 cursor-pointer ${
                                    active
                                      ? 'bg-[var(--accent)] font-medium text-[var(--accent-contrast)]'
                                      : 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-field-nested)] hover:text-[var(--ink-primary)]'
                                  }`}
                                >
                                  {choice.name}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {!hasVisibleThinkingConfig &&
                hasConcreteSelectedModel &&
                thinkingCapability.mode === 'effort_levels' &&
                availableEffortOptions.length > 0 &&
                onEffortChange && (
                  <>
                    <hr aria-hidden="true" className="my-2 border-0 border-t border-[var(--edge-whisper)]" />
                    <div className="flex flex-col gap-1 px-1.5 pb-1">
                      <span className="px-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">{m.composer.effortPrefix}</span>
                      <div className="flex flex-wrap gap-1">
                        {availableEffortOptions.map((level) => {
                          const active = validEffortValue === level;
                          return (
                            <button
                              key={level}
                              type="button"
                              data-testid={`switcher-effort-${level}`}
                              aria-pressed={active}
                              onClick={() => onEffortChange(level)}
                              className={`rounded-[8px] px-2 py-1 text-[11px] whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent)] font-medium text-[var(--accent-contrast)]'
                                  : 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-field-nested)] hover:text-[var(--ink-primary)]'
                              }`}
                            >
                              {formatCompactEffortPill(level)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
            </>
          )}
        </>
      ) : hoveredKey === 'remote' ? (
        <div className="flex flex-col gap-0.5">
          <div className="px-2 pt-1 pb-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
            {m.composer.engineGroupRemoteDevices}
          </div>
          {remoteItems.map((rem) => {
            const isCurrent =
              activeRemoteTarget?.deviceId === rem.deviceId &&
              activeRemoteTarget.engineType === rem.engineType &&
              activeRemoteTarget.modelId === rem.modelId;
            return (
              <button
                key={rem.key}
                type="button"
                onClick={() => {
                  onSelectRemoteTarget?.(rem.key);
                  onClose();
                }}
                className={`flex h-7 w-full items-center justify-between gap-2 rounded-[7px] px-2 text-left text-[12px] transition-colors cursor-pointer ${
                  isCurrent
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="truncate">{`${rem.deviceName} · ${rem.displayName}`}</span>
                {isCurrent && <Check size={12} weight="bold" className="shrink-0" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      ) : (
        <>
          {directGroups.length === 0 ? (
            <div className="flex flex-col gap-2 px-2 py-2 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              <p>{zh ? '尚未添加直连 API 模型。' : 'No Direct API models enabled yet.'}</p>
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettings(); }}
                className="self-start text-[11.5px] font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
              >
                {zh ? '添加 API 密钥' : 'Add API Key'}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {directGroups.map((group) => (
                <div key={group.groupId} className="flex flex-col gap-0.5">
                  <div className="px-2 pt-0.5 pb-0.5 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
                    {group.label}
                  </div>
                  {group.models.map((item) => {
                    const isCurrent =
                      !activeRemoteTarget &&
                      effectiveEngineType === 'native' &&
                      effectiveModelId === item.modelId;
                    return (
                      <button
                        key={`${item.providerId ?? item.provider}:${item.modelId}`}
                        type="button"
                        data-testid={`switcher-direct-model-${item.modelId}`}
                        onClick={() => {
                          onSelectEngineModel('native', item.modelId, item.providerId);
                          onClose();
                        }}
                        className={`flex h-8 w-full items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-[12.5px] transition-colors duration-150 cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="min-w-0 truncate">{item.displayName}</span>
                        {isCurrent && <Check size={12.5} weight="bold" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          {effectiveEngineType === 'native' &&
            thinkingCapability.mode === 'effort_levels' &&
            availableEffortOptions.length > 0 &&
            onEffortChange && (
              <>
                <hr aria-hidden="true" className="my-2 border-0 border-t border-[var(--edge-whisper)]" />
                <div className="flex flex-col gap-1 px-1.5 pb-1">
                  <span className="px-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                    {m.composer.effortPrefix}
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {availableEffortOptions.map((level) => {
                      const active = validEffortValue === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          data-testid={`switcher-effort-${level}`}
                          aria-pressed={active}
                          onClick={() => onEffortChange(level)}
                          className={`rounded-[8px] px-2 py-1 text-[11px] whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                            active
                              ? 'bg-[var(--accent)] font-medium text-[var(--accent-contrast)]'
                              : 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-field-nested)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {formatCompactEffortPill(level)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
        </>
      )}
    </div>
  );
}
