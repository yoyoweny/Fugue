import {
  normalizeReasoningEffort,
  type BridgeStatusSummary,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { formatEffortLabel, getMessages, type EffectiveLocale } from '../../../i18n';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import { SelectMenu } from '../../ui/SelectMenu';
import { EFFORT_LEVELS, INPUT_FIELD_CLASS } from '../shared';

export interface LegacyBridgeDetailProps {
  locale: EffectiveLocale;
  bridgeType: 'bridge:codex' | 'bridge:opencode';
  bridge?: BridgeStatusSummary;
  enabledNativeModels: readonly ProviderModelConfigItem[];
  binaryPathDraft?: string;
  endpointDraft?: string;
  modelDraft?: string;
  effortDraft?: ReasoningEffortLevel;
  backupModelDraft?: string;
  busy: boolean;
  onChangeBinaryPath: (value: string) => void;
  onChangeEndpoint: (value: string) => void;
  onChangeModel: (value: string) => void;
  onChangeEffort: (value: ReasoningEffortLevel) => void;
  onChangeBackupModel: (value: string) => void;
  onConfigure: (enabled: boolean, probeNow: boolean) => Promise<void>;
}

export function LegacyBridgeDetail({
  locale,
  bridgeType,
  bridge,
  enabledNativeModels,
  binaryPathDraft,
  endpointDraft,
  modelDraft,
  effortDraft,
  backupModelDraft,
  busy,
  onChangeBinaryPath,
  onChangeEndpoint,
  onChangeModel,
  onChangeEffort,
  onChangeBackupModel,
  onConfigure
}: LegacyBridgeDetailProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--edge-whisper)] pb-2.5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)]">
            <EngineBrandIcon engine={bridgeType} size={16} />
          </span>
          <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">
            {bridgeType === 'bridge:codex' ? 'Codex' : 'OpenCode'}
          </h3>
        </div>
        {bridge?.enabled ? (
          <span
            className={`text-[12px] font-medium ${
              bridge.quotaExhausted
                ? 'text-[var(--tone-amber)]'
                : bridge.available
                  ? 'text-[var(--tone-emerald)]'
                  : 'text-[var(--tone-rose)]'
            }`}
          >
            {bridge.quotaExhausted
              ? m.common.quotaExhausted
              : bridge.available
                ? m.common.ready
                : m.common.unavailable}
          </span>
        ) : (
          <span className="text-[12px] text-[var(--ink-muted)]">{m.common.disabled}</span>
        )}
      </div>

      {!bridge?.enabled ? (
        <>
          <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
            {m.settings.bridgeOptInDesc}
          </p>
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onConfigure(true, true)}
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {busy ? m.settings.detecting : m.settings.detectAndEnable}
            </button>
          </div>
        </>
      ) : (
        <>
          {bridge.detail && (
            <p className="font-mono text-[12px] text-[var(--ink-muted)]">{bridge.detail}</p>
          )}

          {bridgeType === 'bridge:codex' ? (
            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '启动命令路径' : 'Executable Path'}
              </label>
              <input
                type="text"
                autoComplete="off"
                value={binaryPathDraft ?? bridge.binaryOrEndpoint ?? 'codex'}
                onChange={(e) => onChangeBinaryPath(e.target.value)}
                placeholder="codex"
                className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {m.settings.baseUrlLabel}
              </label>
              <input
                type="url"
                autoComplete="off"
                value={endpointDraft ?? bridge.binaryOrEndpoint ?? 'http://127.0.0.1:4096'}
                onChange={(e) => onChangeEndpoint(e.target.value)}
                placeholder="http://127.0.0.1:4096"
                className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.bridgeModelLabel}
            </label>
            <input
              type="text"
              value={modelDraft ?? bridge.model ?? (bridgeType === 'bridge:codex' ? 'gpt-6.3-astra' : '')}
              onChange={(e) => onChangeModel(e.target.value)}
              className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.bridgeEffortLabel}
            </label>
            <SelectMenu
              ariaLabel={m.settings.bridgeEffortLabel}
              value={effortDraft ?? normalizeReasoningEffort(bridge.reasoningEffort) ?? 'default'}
              options={EFFORT_LEVELS.map((lvl) => ({
                value: lvl,
                label: formatEffortLabel(lvl, locale)
              }))}
              onChange={onChangeEffort}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.bridgeFallbackLabel}
            </label>
            <SelectMenu
              ariaLabel={m.settings.bridgeFallbackLabel}
              value={backupModelDraft ?? bridge.fallbackModelId ?? ''}
              options={[
                { value: '', label: m.settings.clearFallback },
                ...enabledNativeModels.map((item) => ({
                  value: item.modelId,
                  label: item.displayName,
                  description: item.modelId
                }))
              ]}
              onChange={onChangeBackupModel}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConfigure(true, true)}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {busy ? m.settings.detecting : m.settings.recheckBridge}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConfigure(false, false)}
                className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {m.common.disable}
              </button>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void onConfigure(true, false)}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {m.settings.bridgeSaveConfig}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
