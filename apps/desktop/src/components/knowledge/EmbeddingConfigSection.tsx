import { useEffect, useMemo, useState } from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import type {
  EmbeddingProviderConfig,
  EmbeddingProviderMode,
  KbEmbeddingActiveStatus,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  ProviderCredentialStatus
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { SelectMenu } from '../ui/SelectMenu';
import {
  buildEmbeddingCredentialOptions,
  formatEmbeddingStatusBadge,
  isEmbeddingFallbackActive
} from './helpers';

export interface EmbeddingConfigSectionProps {
  locale: EffectiveLocale;
  embeddingConfig?: EmbeddingProviderConfig;
  embeddingStatus?: KbEmbeddingActiveStatus;
  providerAccounts?: ProviderCredentialStatus[];
  onUpdateEmbeddingConfig?: (
    params: KbUpdateEmbeddingConfigRpcParams
  ) => Promise<KbUpdateEmbeddingConfigRpcResult | void>;
}

export function EmbeddingConfigSection({
  locale,
  embeddingConfig,
  embeddingStatus,
  providerAccounts,
  onUpdateEmbeddingConfig
}: EmbeddingConfigSectionProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';

  const [embedMode, setEmbedMode] = useState<EmbeddingProviderMode>(
    embeddingConfig?.mode ?? 'auto'
  );
  const [embedBaseUrl, setEmbedBaseUrl] = useState(embeddingConfig?.baseUrl ?? '');
  const [embedModel, setEmbedModel] = useState(embeddingConfig?.model ?? '');
  const [embedCredentialId, setEmbedCredentialId] = useState(
    embeddingConfig?.credentialProviderId ?? ''
  );
  const [embedSaving, setEmbedSaving] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [embedSaved, setEmbedSaved] = useState(false);

  useEffect(() => {
    setEmbedMode(embeddingConfig?.mode ?? 'auto');
    setEmbedBaseUrl(embeddingConfig?.baseUrl ?? '');
    setEmbedModel(embeddingConfig?.model ?? '');
    setEmbedCredentialId(embeddingConfig?.credentialProviderId ?? '');
  }, [
    embeddingConfig?.mode,
    embeddingConfig?.baseUrl,
    embeddingConfig?.model,
    embeddingConfig?.credentialProviderId
  ]);

  const embedDirty =
    embedMode !== (embeddingConfig?.mode ?? 'auto') ||
    embedBaseUrl.trim() !== (embeddingConfig?.baseUrl ?? '').trim() ||
    embedModel.trim() !== (embeddingConfig?.model ?? '').trim() ||
    embedCredentialId.trim() !== (embeddingConfig?.credentialProviderId ?? '').trim();

  const embedCredentialOptions = useMemo(
    () => buildEmbeddingCredentialOptions(providerAccounts, isZh),
    [providerAccounts, isZh]
  );

  const modeOptions: ReadonlyArray<{ value: EmbeddingProviderMode; label: string }> = [
    { value: 'auto', label: isZh ? '自动检测' : 'Auto' },
    { value: 'openai-compat', label: isZh ? 'OpenAI 兼容接口' : 'OpenAI-Compatible' },
    { value: 'gemini', label: 'Google Gemini' },
    { value: 'hash', label: isZh ? '本地关键词索引' : 'Local Keyword Index' }
  ];

  const showFallbackWarning = isEmbeddingFallbackActive(embedMode, embeddingStatus);

  const handleSave = async () => {
    if (!onUpdateEmbeddingConfig || embedSaving || !embedDirty) {
      return;
    }
    setEmbedSaving(true);
    setEmbedError(null);
    setEmbedSaved(false);
    try {
      const needsRemoteFields = embedMode === 'openai-compat' || embedMode === 'gemini';
      await onUpdateEmbeddingConfig({
        mode: embedMode,
        baseUrl: needsRemoteFields ? embedBaseUrl.trim() || null : null,
        model: needsRemoteFields ? embedModel.trim() || null : null,
        credentialProviderId: needsRemoteFields ? embedCredentialId.trim() || null : null
      });
      setEmbedSaved(true);
    } catch (err) {
      setEmbedError(err instanceof Error ? err.message : String(err));
    } finally {
      setEmbedSaving(false);
    }
  };

  return (
    <section
      data-testid="kb-embedding-config-section"
      data-embedding-mode={embedMode}
      className="flex flex-col gap-3 border-b border-[var(--edge-whisper)] pb-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
            {isZh ? '向量索引模型' : 'Embedding Model'}
          </span>
          <span
            data-testid="kb-embedding-status-pill"
            className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
          >
            {formatEmbeddingStatusBadge(embeddingStatus, isZh)}
          </span>
          {showFallbackWarning && (
            <span
              data-testid="kb-embedding-fallback-warning"
              className="inline-flex items-center gap-1 rounded-md bg-[var(--tone-amber-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-amber)]"
            >
              <WarningCircle size={12} weight="fill" aria-hidden="true" />
              <span>{isZh ? '当前使用本地哈希' : 'Using Local Hash'}</span>
            </span>
          )}
        </div>

        {onUpdateEmbeddingConfig && (
          <button
            type="button"
            disabled={!embedDirty || embedSaving}
            onClick={() => void handleSave()}
            className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {embedSaving ? m.common.saving : isZh ? '保存配置' : 'Save'}
          </button>
        )}
      </div>

      <div
        role="radiogroup"
        aria-label={isZh ? '向量索引模型模式' : 'Embedding provider mode'}
        className="inline-flex w-fit flex-wrap items-center gap-0.5 rounded-lg bg-[var(--surface-field)] p-0.5"
      >
        {modeOptions.map((opt) => {
          const active = embedMode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              data-embedding-mode-option={opt.value}
              onClick={() => {
                setEmbedMode(opt.value);
                setEmbedSaved(false);
                setEmbedError(null);
              }}
              className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {(embedMode === 'openai-compat' || embedMode === 'gemini') && (
        <div
          data-testid="kb-embedding-remote-fields"
          className="grid grid-cols-1 gap-3 sm:grid-cols-3"
        >
          <div className="flex flex-col gap-1">
            <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
              Base URL
            </label>
            <input
              type="url"
              value={embedBaseUrl}
              onChange={(e) => {
                setEmbedBaseUrl(e.target.value);
                setEmbedSaved(false);
              }}
              placeholder={
                embedMode === 'gemini'
                  ? 'https://generativelanguage.googleapis.com/v1beta'
                  : 'https://api.openai.com/v1'
              }
              className="w-full rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
              {isZh ? '模型 ID' : 'Model ID'}
            </label>
            <input
              type="text"
              value={embedModel}
              onChange={(e) => {
                setEmbedModel(e.target.value);
                setEmbedSaved(false);
              }}
              placeholder={
                embedMode === 'gemini' ? 'text-embedding-004' : 'text-embedding-3-small'
              }
              className="w-full rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
              {isZh ? '复用模型凭证' : 'Provider Credential'}
            </span>
            <SelectMenu
              ariaLabel={isZh ? '复用模型凭证' : 'Provider Credential'}
              value={embedCredentialId}
              options={embedCredentialOptions}
              onChange={(val) => {
                setEmbedCredentialId(val);
                setEmbedSaved(false);
              }}
            />
          </div>
        </div>
      )}

      <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
        {embedError ? (
          <span className="text-[var(--tone-rose)]">{embedError}</span>
        ) : embedSaved ? (
          <span className="text-[var(--tone-emerald)]">
            {isZh
              ? '向量索引配置已实时生效，后续导入与检索将使用新引擎。'
              : 'Embedding configuration applied live for upcoming ingests and searches.'}
          </span>
        ) : embeddingStatus?.detail ? (
          embeddingStatus.detail
        ) : embedMode === 'hash' ? (
          isZh
            ? '本地零依赖轻量哈希向量（256 维），与 FTS5 词法索引共同运行且无需网络。'
            : 'Zero-dependency local 256-dim hash vectors paired with SQLite FTS5 offline.'
        ) : (
          isZh
            ? '自动检测模式优先复用已配置的 OpenAI / Gemini 凭证执行语义向量化，未配置时自动使用本地哈希。'
            : 'Auto mode reuses configured OpenAI or Gemini credentials for semantic vectors, using local hash when unconfigured.'
        )}
      </p>
    </section>
  );
}
