import {
  useEffect,
  useId,
  useRef,
  useState,
  type DialogHTMLAttributes,
  type FormEvent
} from 'react';
import {
  computeOutputReserve,
  computeTriggerThreshold,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { formatTrustDomain, getMessages, type EffectiveLocale } from '../i18n';

export interface ModelConfigModalProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem | null;
  onClose: () => void;
  onSave: (params: ModelUpdateConfigRpcParams) => Promise<void>;
}

const TRUST_DOMAINS: readonly ModelTrustDomain[] = [
  'public_cloud',
  'enterprise_lan',
  'private_local',
  'external_bridge'
];

export function ModelConfigModal({
  locale,
  model,
  onClose,
  onSave
}: ModelConfigModalProps) {
  const m = getMessages(locale);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [maxContextWindow, setMaxContextWindow] = useState(128_000);
  const [effectiveContextLimit, setEffectiveContextLimit] = useState(96_000);
  const [maxOutputTokens, setMaxOutputTokens] = useState(8_192);
  const [trustDomain, setTrustDomain] = useState<ModelTrustDomain>('public_cloud');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (model) {
      setMaxContextWindow(model.maxContextWindow);
      setEffectiveContextLimit(model.effectiveContextLimit);
      setMaxOutputTokens(model.maxOutputTokens);
      setTrustDomain(model.trustDomain);
    }
  }, [model]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (model && !dialog.open) {
      dialog.showModal();
    } else if (!model && dialog.open) {
      dialog.close();
    }
  }, [model]);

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

  const safeMaxWindow = Math.max(8_192, maxContextWindow);
  const safeOutput = Math.max(1_024, Math.min(safeMaxWindow - 4_096, maxOutputTokens));
  const reserve = computeOutputReserve({ maxOutputTokens: safeOutput });
  const minSweetSpot = Math.min(safeMaxWindow, reserve + 4_096);
  const clampedSweetSpot = Math.max(minSweetSpot, Math.min(safeMaxWindow, effectiveContextLimit));
  const triggerThreshold = computeTriggerThreshold({
    maxContextWindow: safeMaxWindow,
    effectiveContextLimit: clampedSweetSpot,
    maxOutputTokens: safeOutput
  });

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!model) {
      return;
    }
    setSaving(true);
    try {
      await onSave({
        modelId: model.modelId,
        displayName: model.displayName,
        provider: model.provider,
        dialect: model.dialect,
        maxContextWindow: safeMaxWindow,
        effectiveContextLimit: clampedSweetSpot,
        maxOutputTokens: safeOutput,
        trustDomain,
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {})
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="fg-dialog"
      style={{ inlineSize: 'min(480px, calc(100vw - 32px))' }}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {model && (
        <>
          <div className="fg-dialog-header">
            <div className="fg-stack-sm" style={{ gap: '2px' }}>
              <h1 id={titleId} className="fg-dialog-title">
                {m.settings.modelSettingsTitle(model.displayName)}
              </h1>
              <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                {model.modelId}
              </span>
            </div>
            <form method="dialog">
              <button
                type="submit"
                className="fg-icon-btn"
                value="cancel"
                aria-label={m.common.close}
              >
                ✕
              </button>
            </form>
          </div>

          <form className="fg-dialog-body" onSubmit={handleSubmit}>
            <div className="fg-stack-sm">
              <label style={{ fontSize: '12.5px', fontWeight: 550 }}>
                {m.settings.maxContextLabel}
              </label>
              <input
                type="number"
                min={8192}
                step={4096}
                className="fg-input mono"
                value={maxContextWindow}
                onChange={(e) => setMaxContextWindow(Number(e.target.value) || 8192)}
              />
            </div>

            <div className="fg-stack-sm">
              <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                <label style={{ fontSize: '12.5px', fontWeight: 550 }}>
                  {m.settings.sweetSpotLabel}
                </label>
                <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                  {clampedSweetSpot.toLocaleString()}
                </span>
              </div>
              <input
                type="range"
                className="fg-slider"
                min={minSweetSpot}
                max={safeMaxWindow}
                step={4096}
                value={clampedSweetSpot}
                onChange={(e) => setEffectiveContextLimit(Number(e.target.value))}
              />
              <span className="fg-muted" style={{ fontSize: '11.5px' }}>
                {m.settings.triggerPreview(triggerThreshold.toLocaleString())}
              </span>
            </div>

            <div className="fg-stack-sm">
              <label style={{ fontSize: '12.5px', fontWeight: 550 }}>
                {m.settings.maxOutputLabel}
              </label>
              <input
                type="number"
                min={1024}
                step={1024}
                className="fg-input mono"
                value={maxOutputTokens}
                onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 4096)}
              />
            </div>

            <div className="fg-stack-sm">
              <label style={{ fontSize: '12.5px', fontWeight: 550 }}>
                {m.settings.trustDomainLabel}
              </label>
              <select
                className="fg-select"
                value={trustDomain}
                onChange={(e) => setTrustDomain(e.target.value as ModelTrustDomain)}
              >
                {TRUST_DOMAINS.map((td) => (
                  <option key={td} value={td}>
                    {formatTrustDomain(td, locale)}
                  </option>
                ))}
              </select>
            </div>

            <div className="fg-row" style={{ justifyContent: 'flex-end', marginTop: '4px' }}>
              <button type="button" className="fg-btn" onClick={onClose} disabled={saving}>
                {m.common.cancel}
              </button>
              <button type="submit" className="fg-btn fg-btn-primary" disabled={saving}>
                {saving ? m.common.saving : m.common.save}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}
