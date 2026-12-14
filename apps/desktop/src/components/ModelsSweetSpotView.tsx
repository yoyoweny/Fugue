import {
  computeOutputReserve,
  computeTriggerThreshold,
  type ModelProfile
} from '@fugue/protocol';
import { formatTrustDomain, getMessages, type EffectiveLocale } from '../i18n';

export interface ModelsSweetSpotViewProps {
  locale?: EffectiveLocale;
  models: ModelProfile[];
  onChangeSweetSpot: (modelId: string, effectiveContextLimit: number) => void;
}

export function ModelsSweetSpotView({
  locale = 'en',
  models,
  onChangeSweetSpot
}: ModelsSweetSpotViewProps) {
  const m = getMessages(locale);

  return (
    <div className="fg-stack-md">
      {models.map((model) => {
        const outputReserve = computeOutputReserve(model);
        const minLimit = Math.min(model.maxContextWindow, outputReserve + 4_096);
        const triggerThreshold = computeTriggerThreshold(model);
        const pct = Math.round((model.effectiveContextLimit / model.maxContextWindow) * 100);
        const sliderId = `sweet-spot-${model.id}`;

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
              onChange={(e) => onChangeSweetSpot(model.id, Number(e.target.value))}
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
  );
}
