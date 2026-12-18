import { CaretRight, MagnifyingGlass, SlidersHorizontal, Trash } from '@phosphor-icons/react';
import type { ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { formatCompactTokens } from '../../model-config/helpers';
import { Switch } from '../../ui/Switch';
import {
  FLAT_SECTION_HEADING_CLASS,
  INPUT_FIELD_CLASS,
  type ApiProviderPreset
} from '../shared';

export interface ModelFetchAndListProps {
  locale: EffectiveLocale;
  activePreset: ApiProviderPreset;
  providerModelsList: readonly ProviderModelConfigItem[];
  filteredProviderModels: readonly ProviderModelConfigItem[];
  configuredModelIds: ReadonlySet<string>;
  modelSearchQuery: string;
  manualModelDraft: string;
  removingModelId: string | null;
  canRemoveModels: boolean;
  onChangeSearchQuery: (query: string) => void;
  onChangeManualModelDraft: (draft: string) => void;
  onAddManualModel: () => Promise<void>;
  onToggleModel: (item: ProviderModelConfigItem, nextEnabled: boolean) => Promise<void>;
  onRemoveModel: (modelId: string) => Promise<void>;
  onEditModel: (model: ProviderModelConfigItem) => void;
}

export function ModelFetchAndList({
  locale,
  activePreset,
  providerModelsList,
  filteredProviderModels,
  configuredModelIds,
  modelSearchQuery,
  manualModelDraft,
  removingModelId,
  canRemoveModels,
  onChangeSearchQuery,
  onChangeManualModelDraft,
  onAddManualModel,
  onToggleModel,
  onRemoveModel,
  onEditModel
}: ModelFetchAndListProps) {
  const m = getMessages(locale);

  return (
    <div className="flex flex-col">
      <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.modelsListTitle}</div>
      <section className="flex flex-col gap-3 pt-3">
        {providerModelsList.length === 0 ? (
          <p className="text-[12.5px] text-[var(--ink-muted)]">{m.settings.noModelsYet}</p>
        ) : (
          <>
            {providerModelsList.length > 6 && (
              <div className="relative flex items-center">
                <MagnifyingGlass
                  size={13}
                  weight="regular"
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 text-[var(--ink-muted)]"
                />
                <input
                  type="search"
                  value={modelSearchQuery}
                  onChange={(e) => onChangeSearchQuery(e.target.value)}
                  placeholder={m.settings.searchModelsPlaceholder}
                  className={`w-full py-1.5 pl-8 pr-3 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                />
              </div>
            )}
            <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
              {filteredProviderModels.map((item) => {
                const canRemove = Boolean(canRemoveModels && configuredModelIds.has(item.modelId));
                return (
                  <div
                    key={item.modelId}
                    className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <div className="min-w-0 flex-1 flex flex-col">
                      <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {item.displayName}
                      </span>
                      <span className="truncate font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {item.modelId}
                        {(item.effectiveContextLimit ?? 0) > 0 && (item.maxContextWindow ?? 0) > 0
                          ? ` · ${formatCompactTokens(item.effectiveContextLimit)} / ${formatCompactTokens(item.maxContextWindow)}`
                          : (item.maxContextWindow ?? 0) > 0
                            ? ` · ${formatCompactTokens(item.maxContextWindow)}`
                            : ''}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {canRemove && (
                        <button
                          type="button"
                          disabled={removingModelId === item.modelId}
                          aria-label={m.settings.removeModel}
                          title={m.settings.removeModel}
                          onClick={() => void onRemoveModel(item.modelId)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                        >
                          <Trash size={13} weight="regular" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={m.settings.modelSettingsTitle(item.displayName)}
                        title={m.settings.modelSettingsTitle(item.displayName)}
                        onClick={() =>
                          onEditModel({
                            ...item,
                            providerId: item.providerId ?? activePreset.id
                          })
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        <SlidersHorizontal size={13} weight="regular" aria-hidden="true" />
                        <CaretRight size={11} weight="bold" aria-hidden="true" />
                      </button>
                      <Switch
                        checked={item.enabled}
                        onCheckedChange={(checked) => void onToggleModel(item, checked)}
                        ariaLabel={`${item.displayName} ${item.enabled ? m.common.enabled : m.common.disabled}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        <div className="flex items-center gap-2 border-t border-[var(--edge-whisper)] pt-3">
          <input
            type="text"
            value={manualModelDraft}
            onChange={(e) => onChangeManualModelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && manualModelDraft.trim()) {
                e.preventDefault();
                void onAddManualModel();
              }
            }}
            placeholder={m.settings.manualModelPlaceholder}
            className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
          />
          <button
            type="button"
            disabled={!manualModelDraft.trim()}
            onClick={() => void onAddManualModel()}
            className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:bg-[var(--surface-field)] disabled:text-[var(--ink-muted)] disabled:opacity-100 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {m.settings.addManualModel}
          </button>
        </div>
      </section>
    </div>
  );
}
