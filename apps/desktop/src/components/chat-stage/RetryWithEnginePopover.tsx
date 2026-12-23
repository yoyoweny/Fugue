import { useEffect, useRef, useState } from 'react';
import { ArrowsClockwise, CaretLeft, CaretRight } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  AgentEngineType,
  ProviderModelConfigItem
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { TurnVersionGroup } from '../../state/workbench-types';
import { formatEngineShortLabel } from '../chat/composer/composer-chips-types';
import { EngineBrandIcon } from '../ui/EngineBrandIcon';

export interface RetryWithEnginePopoverProps {
  locale: EffectiveLocale;
  disabled?: boolean;
  acpAgents?: readonly AcpAgentDescriptor[];
  enabledModels?: readonly ProviderModelConfigItem[];
  currentEngineType?: AgentEngineType;
  currentModelId?: string;
  versionGroup?: TurnVersionGroup;
  versionKey?: string;
  onRetryWithEngine: (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => void;
  onSelectTurnVersion?: (versionKey: string, nextIndex: number) => void;
}

export function RetryWithEnginePopover({
  locale,
  disabled = false,
  acpAgents = [],
  enabledModels = [],
  currentEngineType,
  currentModelId,
  versionGroup,
  versionKey,
  onRetryWithEngine,
  onSelectTurnVersion
}: RetryWithEnginePopoverProps) {
  const zh = locale === 'zh-CN';
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const readyLocalAgents = acpAgents.filter((agent) => agent.enabled && agent.available);
  const directModels = enabledModels.filter((model) => model.enabled);
  const hasOptions = readyLocalAgents.length > 0 || directModels.length > 0;

  const totalVersions = versionGroup ? versionGroup.versions.length + 1 : 0;
  const activeVersionIdx = versionGroup ? versionGroup.activeIndex : 0;
  const activeSnapshot =
    versionGroup && activeVersionIdx < versionGroup.versions.length
      ? versionGroup.versions[activeVersionIdx]
      : undefined;
  const activeVersionEngineLabel = activeSnapshot
    ? formatEngineShortLabel(activeSnapshot.originEngineType ?? activeSnapshot.modelId)
    : formatEngineShortLabel(currentEngineType ?? currentModelId);

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-1">
      {hasOptions && (
        <button
          type="button"
          disabled={disabled}
          data-testid="retry-with-engine-btn"
          aria-label={zh ? '换个引擎重试' : 'Retry with another engine'}
          aria-haspopup="menu"
          aria-expanded={open}
          title={zh ? '换个引擎重试' : 'Retry with another engine'}
          onClick={() => setOpen((prev) => !prev)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ArrowsClockwise size={14} weight="regular" aria-hidden="true" />
        </button>
      )}

      {versionGroup && versionKey && totalVersions > 1 && onSelectTurnVersion && (
        <div
          data-testid="turn-version-switcher"
          className="inline-flex h-6 items-center gap-0.5 rounded-full bg-[var(--surface-field)] px-1.5 text-[11px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)]"
        >
          <button
            type="button"
            disabled={activeVersionIdx <= 0}
            aria-label={zh ? '上一版本' : 'Previous version'}
            onClick={() => onSelectTurnVersion(versionKey, activeVersionIdx - 1)}
            className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer"
          >
            <CaretLeft size={10} weight="bold" aria-hidden="true" />
          </button>
          <span className="px-0.5 tabular-nums font-medium">
            {activeVersionIdx + 1} / {totalVersions}
          </span>
          <span className="max-w-[84px] truncate text-[var(--ink-muted)]">
            · {activeVersionEngineLabel}
          </span>
          <button
            type="button"
            disabled={activeVersionIdx >= totalVersions - 1}
            aria-label={zh ? '下一版本' : 'Next version'}
            onClick={() => onSelectTurnVersion(versionKey, activeVersionIdx + 1)}
            className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer"
          >
            <CaretRight size={10} weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}

      {open && (
        <div
          role="menu"
          data-testid="retry-with-engine-popover"
          className="fg-quiet-enter absolute bottom-full left-0 z-30 mb-1.5 w-[236px] max-h-[280px] overflow-y-auto rounded-[14px] border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] p-1.5 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]"
        >
          <div className="px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
            {zh ? '换个引擎重新生成本轮' : 'Retry turn with another engine'}
          </div>

          {readyLocalAgents.length > 0 && (
            <div className="mt-0.5">
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)] opacity-80">
                {zh ? '本机智能体' : 'Local Agents'}
              </div>
              {readyLocalAgents.map((agent) => {
                const targetModel = agent.defaultModel || agent.engineType;
                const isCurrent = currentEngineType === agent.engineType;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onRetryWithEngine(agent.engineType, targetModel);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <EngineBrandIcon
                      engine={agent.engineType}
                      size={14}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="flex-1 truncate">{agent.displayName}</span>
                    {isCurrent && (
                      <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                        {zh ? '当前' : 'Current'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {directModels.length > 0 && (
            <div className={readyLocalAgents.length > 0 ? 'mt-1 border-t border-[var(--edge-whisper)] pt-1' : 'mt-0.5'}>
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)] opacity-80">
                {zh ? '直连模型' : 'Direct Models'}
              </div>
              {directModels.slice(0, 8).map((model) => {
                const isCurrent =
                  currentEngineType === 'native' && currentModelId === model.modelId;
                return (
                  <button
                    key={`${model.providerId ?? model.provider}:${model.modelId}`}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onRetryWithEngine('native', model.modelId, model.providerId);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <EngineBrandIcon
                      engine={model.provider}
                      size={14}
                      className="shrink-0 text-[var(--ink-secondary)]"
                    />
                    <span className="flex-1 truncate">{model.displayName || model.modelId}</span>
                    {isCurrent && (
                      <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                        {zh ? '当前' : 'Current'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
