import { ArrowClockwise, Trash } from '@phosphor-icons/react';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import type {
  ProviderCredentialStatus,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import {
  FLAT_SECTION_HEADING_CLASS,
  INPUT_FIELD_CLASS,
  type ApiProviderPreset,
  type CredentialVisualState
} from '../shared';
import { ModelFetchAndList } from './ModelFetchAndList';

export interface ApiProviderDetailProps {
  locale: EffectiveLocale;
  activePreset: ApiProviderPreset;
  activeCredential?: ProviderCredentialStatus;
  activeVisualState: CredentialVisualState;
  activeBaseUrlValue: string;
  activeKeyDraft: string;
  isVaultBlocked: boolean;
  busyKey: boolean;
  fetchingModels: boolean;
  canUpdateBaseUrlOnly: boolean;
  fetchStatusNote: string | null;
  providerModelsList: readonly ProviderModelConfigItem[];
  filteredProviderModels: readonly ProviderModelConfigItem[];
  configuredModelIds: ReadonlySet<string>;
  modelSearchQuery: string;
  manualModelDraft: string;
  removingModelId: string | null;
  canRemoveModels: boolean;
  onChangeBaseUrl: (value: string) => void;
  onChangeApiKey: (value: string) => void;
  onFetchModels: () => Promise<void>;
  onSaveCredential: () => Promise<void>;
  onClearCredential: () => Promise<void>;
  onChangeSearchQuery: (query: string) => void;
  onChangeManualModelDraft: (draft: string) => void;
  onAddManualModel: () => Promise<void>;
  onToggleModel: (item: ProviderModelConfigItem, nextEnabled: boolean) => Promise<void>;
  onRemoveModel: (modelId: string) => Promise<void>;
  onEditModel: (model: ProviderModelConfigItem) => void;
}

export function ApiProviderDetail({
  locale,
  activePreset,
  activeCredential,
  activeVisualState,
  activeBaseUrlValue,
  activeKeyDraft,
  isVaultBlocked,
  busyKey,
  fetchingModels,
  canUpdateBaseUrlOnly,
  fetchStatusNote,
  providerModelsList,
  filteredProviderModels,
  configuredModelIds,
  modelSearchQuery,
  manualModelDraft,
  removingModelId,
  canRemoveModels,
  onChangeBaseUrl,
  onChangeApiKey,
  onFetchModels,
  onSaveCredential,
  onClearCredential,
  onChangeSearchQuery,
  onChangeManualModelDraft,
  onAddManualModel,
  onToggleModel,
  onRemoveModel,
  onEditModel
}: ApiProviderDetailProps) {
  const m = getMessages(locale);

  return (
    <>
      {/* Panel 1: Connection & Credentials */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.groupCredentials}</div>
        <section className="flex flex-col gap-4 pt-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)]">
                <EngineBrandIcon engine={activePreset.id} size={16} />
              </span>
              <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">
                {activePreset.id === 'custom' ? m.settings.providerCustomName : activePreset.label}
              </h3>
            </div>
            {activeVisualState === 'verified' ? (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-emerald)]">
                <span>{m.settings.verified}</span>
                {activeCredential?.source === 'env' && (
                  <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.fromEnv}
                  </span>
                )}
                {activeCredential?.maskedHint ? `· ${activeCredential.maskedHint}` : ''}
              </span>
            ) : activeVisualState === 'invalid' ? (
              <span className="text-[12px] font-medium text-[var(--tone-rose)]">
                {m.settings.invalid}
                {activeCredential?.maskedHint ? ` · ${activeCredential.maskedHint}` : ''}
              </span>
            ) : activeVisualState === 'unverified' ? (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-amber)]">
                {activeCredential?.source === 'env' && (
                  <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.fromEnv}
                  </span>
                )}
                <span>{m.settings.unverified}</span>
                {activeCredential?.maskedHint ? `· ${activeCredential.maskedHint}` : ''}
              </span>
            ) : (
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.settings.notConfigured}
              </span>
            )}
          </div>

          {activeVisualState === 'invalid' && activeCredential?.lastError && (
            <div
              role="alert"
              className="rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
            >
              {activeCredential.lastError}
            </div>
          )}

          {activeCredential?.isLegacy && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] text-[var(--tone-amber)]"
            >
              <span className="leading-relaxed">{m.settings.legacyHint}</span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={fetchingModels}
                  onClick={() => void onFetchModels()}
                  className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {m.settings.fetchModels}
                </button>
                <button
                  type="button"
                  disabled={busyKey || isVaultBlocked}
                  onClick={() => void onClearCredential()}
                  className="rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {m.settings.clearCredential}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.baseUrlLabel}
            </label>
            <input
              type="url"
              autoComplete="off"
              value={activeBaseUrlValue}
              onChange={(e) => onChangeBaseUrl(e.target.value)}
              placeholder={activePreset.defaultBaseUrl || 'https://...'}
              className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.apiKeyLabel}
            </label>
            <input
              type="password"
              autoComplete="off"
              disabled={isVaultBlocked}
              value={activeKeyDraft}
              onChange={(e) => onChangeApiKey(e.target.value)}
              placeholder={
                activeCredential?.configured
                  ? m.settings.apiKeyPlaceholderRotate
                  : m.settings.apiKeyPlaceholderNew
              }
              className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              disabled={fetchingModels}
              onClick={() => void onFetchModels()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={13}
                weight="regular"
                className={fetchingModels ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>{fetchingModels ? m.settings.fetchingModels : m.settings.fetchModels}</span>
            </button>

            <div className="flex items-center gap-2">
              {activeCredential?.configured && (
                <button
                  type="button"
                  disabled={busyKey || isVaultBlocked}
                  onClick={() => void onClearCredential()}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  <Trash size={13} weight="regular" aria-hidden="true" />
                  <span>{m.settings.clearCredential}</span>
                </button>
              )}
              <button
                type="button"
                disabled={
                  isVaultBlocked || busyKey || (!activeKeyDraft.trim() && !canUpdateBaseUrlOnly)
                }
                onClick={() => void onSaveCredential()}
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:bg-[var(--surface-field)] disabled:text-[var(--ink-muted)] disabled:hover:bg-[var(--surface-field)] disabled:opacity-100 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {busyKey
                  ? m.common.saving
                  : canUpdateBaseUrlOnly
                    ? m.settings.updateBaseUrl
                    : m.settings.saveCredential}
              </button>
            </div>
          </div>

          {fetchStatusNote && (
            <p className="text-[12px] text-[var(--ink-muted)]">{fetchStatusNote}</p>
          )}
        </section>
      </div>

      {/* Panel 2: Available Models */}
      <ModelFetchAndList
        locale={locale}
        activePreset={activePreset}
        providerModelsList={providerModelsList}
        filteredProviderModels={filteredProviderModels}
        configuredModelIds={configuredModelIds}
        modelSearchQuery={modelSearchQuery}
        manualModelDraft={manualModelDraft}
        removingModelId={removingModelId}
        canRemoveModels={canRemoveModels}
        onChangeSearchQuery={onChangeSearchQuery}
        onChangeManualModelDraft={onChangeManualModelDraft}
        onAddManualModel={onAddManualModel}
        onToggleModel={onToggleModel}
        onRemoveModel={onRemoveModel}
        onEditModel={onEditModel}
      />
    </>
  );
}
