import { useEffect, useId, useRef, useState, type DialogHTMLAttributes } from 'react';
import {
  computeOutputReserve,
  computeTriggerThreshold,
  type BridgeStatusSummary,
  type ModelProfile,
  type ProviderCredentialStatus,
  type ProviderFamily
} from '@fugue/protocol';
import {
  formatTrustDomain,
  getMessages,
  type EffectiveLocale,
  type LocalePreference
} from '../i18n';
import type { SendShortcutPreference, ThemePreference } from '../state/workbench-store';

export interface SettingsDialogProps {
  open: boolean;
  locale: EffectiveLocale;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  credentials: ProviderCredentialStatus[];
  bridges: BridgeStatusSummary[];
  models: ModelProfile[];
  connectionMode: 'connecting' | 'live' | 'demo';
  onClose: () => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
  onSaveCredential: (provider: ProviderFamily, apiKey: string, baseUrl?: string) => Promise<void>;
  onClearCredential: (provider: ProviderFamily) => Promise<void>;
  onRefreshBridges: () => Promise<void>;
  onChangeSweetSpot: (modelId: string, effectiveContextLimit: number) => Promise<void>;
}

type SettingsSection = 'general' | 'models' | 'bridges' | 'budget';

const PROVIDER_META: ReadonlyArray<{
  provider: ProviderFamily;
  title: string;
  defaultBaseUrlHint: string;
}> = [
  {
    provider: 'openai-compat',
    title: 'OpenAI / DeepSeek / Qwen / Compatible',
    defaultBaseUrlHint: 'https://api.openai.com/v1'
  },
  {
    provider: 'anthropic',
    title: 'Anthropic Claude',
    defaultBaseUrlHint: 'https://api.anthropic.com/v1'
  },
  {
    provider: 'gemini',
    title: 'Google Gemini',
    defaultBaseUrlHint: 'https://generativelanguage.googleapis.com/v1beta'
  }
];

export function SettingsDialog({
  open,
  locale,
  themePreference,
  localePreference,
  sendShortcut,
  credentials,
  bridges,
  models,
  connectionMode,
  onClose,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut,
  onSaveCredential,
  onClearCredential,
  onRefreshBridges,
  onChangeSweetSpot
}: SettingsDialogProps) {
  const m = getMessages(locale);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [section, setSection] = useState<SettingsSection>('general');
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<ProviderFamily, string>>>({});
  const [urlDrafts, setUrlDrafts] = useState<Partial<Record<ProviderFamily, string>>>({});
  const [busyProvider, setBusyProvider] = useState<ProviderFamily | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const handleSave = async (provider: ProviderFamily) => {
    const apiKey = (keyDrafts[provider] ?? '').trim();
    if (!apiKey) {
      return;
    }
    setError(null);
    setBusyProvider(provider);
    try {
      await onSaveCredential(provider, apiKey, urlDrafts[provider]);
      setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProvider(null);
    }
  };

  const handleClear = async (provider: ProviderFamily) => {
    setError(null);
    setBusyProvider(provider);
    try {
      await onClearCredential(provider);
      setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
      setUrlDrafts((prev) => ({ ...prev, [provider]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProvider(null);
    }
  };

  const handleRefresh = async () => {
    setError(null);
    setRefreshing(true);
    try {
      await onRefreshBridges();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="fg-dialog fg-dialog-wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {open && (
        <>
          <div className="fg-dialog-header">
            <h1 id={titleId} className="fg-dialog-title">
              {m.settings.title}
            </h1>
            <form method="dialog">
              <button
                type="submit"
                className="fg-icon-btn"
                value="close"
                aria-label={m.common.close}
                autoFocus
              >
                ✕
              </button>
            </form>
          </div>

          <div className="fg-settings-layout">
            <nav className="fg-settings-nav" role="tablist" aria-label={m.settings.title}>
              <button
                type="button"
                role="tab"
                className="fg-settings-nav-btn"
                aria-selected={section === 'general'}
                onClick={() => setSection('general')}
              >
                {m.settings.navGeneral}
              </button>
              <button
                type="button"
                role="tab"
                className="fg-settings-nav-btn"
                aria-selected={section === 'models'}
                onClick={() => setSection('models')}
              >
                {m.settings.navModels}
              </button>
              <button
                type="button"
                role="tab"
                className="fg-settings-nav-btn"
                aria-selected={section === 'bridges'}
                onClick={() => setSection('bridges')}
              >
                {m.settings.navBridges}
              </button>
              <button
                type="button"
                role="tab"
                className="fg-settings-nav-btn"
                aria-selected={section === 'budget'}
                onClick={() => setSection('budget')}
              >
                {m.settings.navBudget}
              </button>
            </nav>

            <div className="fg-settings-content">
              {error && (
                <div role="alert" className="fg-error-banner">
                  {error}
                </div>
              )}

              {section === 'general' && (
                <>
                  <div className="fg-setting-row">
                    <div className="fg-stack-sm" style={{ gap: '2px' }}>
                      <strong style={{ fontSize: '13.5px' }}>{m.settings.appearanceLabel}</strong>
                      <span className="fg-muted">{m.settings.appearanceHint}</span>
                    </div>
                    <div className="fg-segmented" role="group" aria-label={m.settings.appearanceLabel}>
                      {(
                        [
                          { id: 'system', label: m.settings.themeSystem },
                          { id: 'light', label: m.settings.themeLight },
                          { id: 'dark', label: m.settings.themeDark }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className="fg-seg-btn"
                          aria-selected={themePreference === opt.id}
                          onClick={() => onChangeTheme(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="fg-setting-row">
                    <div className="fg-stack-sm" style={{ gap: '2px' }}>
                      <strong style={{ fontSize: '13.5px' }}>{m.settings.languageLabel}</strong>
                      <span className="fg-muted">{m.settings.languageHint}</span>
                    </div>
                    <div className="fg-segmented" role="group" aria-label={m.settings.languageLabel}>
                      {(
                        [
                          { id: 'system', label: m.settings.langSystem },
                          { id: 'zh-CN', label: m.settings.langZh },
                          { id: 'en', label: m.settings.langEn }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className="fg-seg-btn"
                          aria-selected={localePreference === opt.id}
                          onClick={() => onChangeLocale(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="fg-setting-row" style={{ borderBlockEnd: 0 }}>
                    <div className="fg-stack-sm" style={{ gap: '2px' }}>
                      <strong style={{ fontSize: '13.5px' }}>{m.settings.sendKeyLabel}</strong>
                      <span className="fg-muted">{m.settings.sendKeyHint}</span>
                    </div>
                    <select
                      className="fg-select"
                      aria-label={m.settings.sendKeyLabel}
                      value={sendShortcut}
                      onChange={(e) => onChangeSendShortcut(e.target.value as SendShortcutPreference)}
                    >
                      <option value="enter">{m.settings.sendEnter}</option>
                      <option value="mod-enter">{m.settings.sendModEnter}</option>
                    </select>
                  </div>
                </>
              )}

              {section === 'models' && (
                <div className="fg-stack-md">
                  <div className="fg-stack-sm" style={{ gap: '2px' }}>
                    <strong style={{ fontSize: '14px' }}>{m.settings.credentialsTitle}</strong>
                    <span className="fg-muted">{m.settings.credentialsHint}</span>
                  </div>

                  {PROVIDER_META.map(({ provider, title, defaultBaseUrlHint }) => {
                    const status = credentials.find((c) => c.provider === provider) ?? {
                      provider,
                      configured: false,
                      source: 'none' as const
                    };
                    const isBusy = busyProvider === provider;
                    return (
                      <article key={provider} className="fg-panel-card">
                        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                          <strong style={{ fontSize: '13px' }}>{title}</strong>
                          <div className="fg-row" style={{ gap: '6px' }}>
                            {status.configured ? (
                              <>
                                <span className="fg-subtle-tag" data-tone="emerald">
                                  {m.settings.configured}
                                </span>
                                {status.maskedHint && (
                                  <span className="fg-subtle-tag mono">{status.maskedHint}</span>
                                )}
                              </>
                            ) : (
                              <span className="fg-subtle-tag">{m.settings.notConfigured}</span>
                            )}
                          </div>
                        </div>

                        <div className="fg-stack-sm" style={{ gap: '8px' }}>
                          <input
                            type="password"
                            autoComplete="off"
                            className="fg-input mono"
                            aria-label={`${title} ${m.settings.apiKeyLabel}`}
                            value={keyDrafts[provider] ?? ''}
                            onChange={(e) =>
                              setKeyDrafts((prev) => ({ ...prev, [provider]: e.target.value }))
                            }
                            placeholder={
                              status.configured
                                ? m.settings.apiKeyPlaceholderRotate
                                : m.settings.apiKeyPlaceholderNew
                            }
                          />
                          <input
                            type="url"
                            autoComplete="off"
                            className="fg-input mono"
                            aria-label={`${title} ${m.settings.baseUrlLabel}`}
                            value={urlDrafts[provider] ?? ''}
                            onChange={(e) =>
                              setUrlDrafts((prev) => ({ ...prev, [provider]: e.target.value }))
                            }
                            placeholder={`${m.settings.baseUrlLabel} · ${defaultBaseUrlHint}`}
                          />
                        </div>

                        <div className="fg-row" style={{ justifyContent: 'flex-end' }}>
                          {status.configured && (
                            <button
                              type="button"
                              className="fg-btn fg-btn-sm fg-btn-danger"
                              disabled={isBusy}
                              onClick={() => void handleClear(provider)}
                            >
                              {m.settings.clearKey}
                            </button>
                          )}
                          <button
                            type="button"
                            className="fg-btn fg-btn-sm fg-btn-primary"
                            disabled={isBusy || !(keyDrafts[provider] ?? '').trim()}
                            onClick={() => void handleSave(provider)}
                          >
                            {isBusy ? m.common.saving : m.settings.saveKey}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {section === 'bridges' && (
                <div className="fg-stack-md">
                  <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                    <div className="fg-stack-sm" style={{ gap: '2px' }}>
                      <strong style={{ fontSize: '14px' }}>{m.settings.bridgesTitle}</strong>
                      <span className="fg-muted">{m.settings.bridgesHint}</span>
                    </div>
                    <button
                      type="button"
                      className="fg-btn fg-btn-sm"
                      disabled={refreshing || connectionMode !== 'live'}
                      onClick={() => void handleRefresh()}
                    >
                      {refreshing ? m.common.refreshing : m.common.refresh}
                    </button>
                  </div>

                  {bridges.length === 0 ? (
                    <div className="fg-panel-card">
                      <p className="fg-muted">{m.settings.noBridges}</p>
                    </div>
                  ) : (
                    bridges.map((bridge) => (
                      <article key={bridge.engineType} className="fg-panel-card">
                        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                          <div className="fg-row">
                            <span
                              className="fg-dot"
                              data-state={
                                bridge.quotaExhausted
                                  ? 'AWAITING_APPROVAL'
                                  : bridge.available
                                    ? 'WORKING'
                                    : 'PAUSED'
                              }
                              aria-hidden="true"
                            />
                            <strong style={{ fontSize: '13.5px' }}>
                              {bridge.engineType === 'bridge:codex' ? 'Codex' : 'OpenCode'}
                            </strong>
                            {bridge.model && (
                              <span className="fg-subtle-tag mono">{bridge.model}</span>
                            )}
                          </div>
                          <span
                            className="fg-subtle-tag"
                            data-tone={
                              bridge.quotaExhausted
                                ? 'amber'
                                : bridge.available
                                  ? 'emerald'
                                  : 'rose'
                            }
                          >
                            {bridge.quotaExhausted
                              ? m.common.quotaExhausted
                              : bridge.available
                                ? m.common.ready
                                : m.common.unavailable}
                          </span>
                        </div>
                        {bridge.detail && <p className="fg-muted">{bridge.detail}</p>}
                      </article>
                    ))
                  )}
                </div>
              )}

              {section === 'budget' && (
                <div className="fg-stack-md">
                  <div className="fg-stack-sm" style={{ gap: '2px' }}>
                    <strong style={{ fontSize: '14px' }}>{m.settings.budgetTitle}</strong>
                    <span className="fg-muted">{m.settings.budgetHint}</span>
                  </div>

                  {models.map((model) => {
                    const outputReserve = computeOutputReserve(model);
                    const minLimit = Math.min(model.maxContextWindow, outputReserve + 4_096);
                    const triggerThreshold = computeTriggerThreshold(model);
                    const pct = Math.round(
                      (model.effectiveContextLimit / model.maxContextWindow) * 100
                    );
                    const sliderId = `settings-sweet-spot-${model.id}`;

                    return (
                      <article key={model.id} className="fg-panel-card">
                        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                          <div className="fg-stack-sm" style={{ gap: '2px' }}>
                            <strong style={{ fontSize: '13px' }}>{model.displayName}</strong>
                            <span className="fg-muted" style={{ fontSize: '11.5px' }}>
                              {formatTrustDomain(model.trustDomain, locale)}
                            </span>
                          </div>
                          <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                            {model.effectiveContextLimit.toLocaleString()} /{' '}
                            {model.maxContextWindow.toLocaleString()} ({pct}%)
                          </span>
                        </div>

                        <label htmlFor={sliderId} className="visually-hidden">
                          {model.displayName} {m.settings.sweetSpotLabel}
                        </label>
                        <input
                          id={sliderId}
                          type="range"
                          className="fg-slider"
                          min={minLimit}
                          max={model.maxContextWindow}
                          step={4_096}
                          value={model.effectiveContextLimit}
                          onChange={(e) =>
                            void onChangeSweetSpot(model.id, Number(e.target.value))
                          }
                        />

                        <div className="fg-row" style={{ justifyContent: 'space-between', fontSize: '11.5px' }}>
                          <span className="fg-muted mono">
                            {m.settings.triggerAt}: {triggerThreshold.toLocaleString()}
                          </span>
                          <span className="fg-muted mono">
                            {m.settings.outputReserve}: {outputReserve.toLocaleString()}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
