import type { CSSProperties } from 'react';
import {
  computeOutputReserve,
  computeTriggerThreshold,
  resolveAllowedClearanceTiers,
  type ModelProfile,
  type ModelTrustDomain
} from '@consumagent/protocol';

export interface ModelsSweetSpotViewProps {
  models: ModelProfile[];
  onChangeSweetSpot: (modelId: string, effectiveContextLimit: number) => void;
  onOpenSettings?: () => void;
}

function trustDomainMeta(domain: ModelTrustDomain | undefined): {
  label: string;
  pillClass: string;
} {
  switch (domain) {
    case 'private_local':
      return { label: 'private_local', pillClass: 'pill pill-emerald' };
    case 'enterprise_lan':
      return { label: 'enterprise_lan', pillClass: 'pill pill-cyan' };
    case 'external_bridge':
      return { label: 'external_bridge', pillClass: 'pill pill-amber' };
    case 'public_cloud':
    default:
      return { label: 'public_cloud', pillClass: 'pill pill-violet' };
  }
}

export function ModelsSweetSpotView({
  models,
  onChangeSweetSpot,
  onOpenSettings
}: ModelsSweetSpotViewProps) {
  return (
    <div className="stack-md">
      <section className="card">
        <div className="card-header">
          <div className="stack-sm" style={{ gap: '4px' }}>
            <h2 className="section-title">Model Registry &amp; Sweet-Spot Context Governance</h2>
            <p className="secondary">
              Tune each model&apos;s <code className="mono">effectiveContextLimit</code> strictly within
              its physical <code className="mono">maxContextWindow</code> and{' '}
              <code className="mono">outputReserve</code> bounds. Tier-2 incremental state-card merging
              triggers at <code className="mono">TriggerThreshold = effectiveContextLimit - outputReserve</code>.
            </p>
          </div>
          <div className="row-wrap">
            <span className="pill pill-cyan mono">{models.length} models</span>
            {onOpenSettings && (
              <button type="button" className="btn btn-primary" onClick={onOpenSettings}>
                API Keys &amp; Bridges
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="stack-sm">
        {models.map((model) => {
          const outputReserve = computeOutputReserve(model);
          const minLimit = Math.min(model.maxContextWindow, outputReserve + 4_096);
          const triggerThreshold = computeTriggerThreshold(model);
          const trustDomain = model.trustDomain ?? 'public_cloud';
          const trust = trustDomainMeta(trustDomain);
          const allowedTiers = resolveAllowedClearanceTiers(trustDomain);
          const sliderId = `sweet-spot-${model.id}`;
          const sweetSpotPct = Math.round(
            (model.effectiveContextLimit / model.maxContextWindow) * 100
          );

          const sliderVars = {
            '--attr-min': minLimit,
            '--attr-max': Math.max(minLimit + 1, model.maxContextWindow),
            '--control-value': model.effectiveContextLimit
          } as CSSProperties;

          return (
            <article key={model.id} className="card">
              <div className="card-header">
                <div className="stack-sm" style={{ gap: '4px' }}>
                  <div className="row-wrap">
                    <h3 className="subsection-title">{model.displayName}</h3>
                    <span className="pill mono">{model.id}</span>
                    <span className="pill mono">{model.dialect}</span>
                  </div>
                  <div className="row-wrap">
                    <span className={trust.pillClass}>ACL: {trust.label}</span>
                    {allowedTiers.map((tier) => (
                      <span
                        key={tier}
                        className={
                          tier === 'confidential' ? 'pill pill-emerald' : 'pill'
                        }
                      >
                        KB:{tier}
                      </span>
                    ))}
                    {!allowedTiers.includes('confidential') && (
                      <span className="pill pill-rose">confidential blocked</span>
                    )}
                  </div>
                </div>

                <div className="row-wrap">
                  {model.capabilities.thinking && <span className="pill pill-violet">Thinking</span>}
                  {model.capabilities.promptCaching && (
                    <span className="pill pill-emerald">Prefix Cache</span>
                  )}
                  {model.capabilities.vision && <span className="pill">Vision</span>}
                </div>
              </div>

              <div className="stack-sm" style={{ gap: '6px' }}>
                <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                  <label htmlFor={sliderId} className="secondary" style={{ fontWeight: 560 }}>
                    Effective Context Sweet-Spot
                  </label>
                  <span className="mono" style={{ fontWeight: 640 }}>
                    {model.effectiveContextLimit.toLocaleString()} /{' '}
                    {model.maxContextWindow.toLocaleString()} tokens ({sweetSpotPct}%)
                  </span>
                </div>

                <input
                  id={sliderId}
                  type="range"
                  className="sweet-spot-slider"
                  style={sliderVars}
                  min={minLimit}
                  max={model.maxContextWindow}
                  step={4_096}
                  value={model.effectiveContextLimit}
                  aria-valuetext={`${model.effectiveContextLimit.toLocaleString()} tokens, trigger threshold ${triggerThreshold.toLocaleString()} tokens`}
                  onChange={(e) => onChangeSweetSpot(model.id, Number(e.target.value))}
                />

                <div className="metric-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                  <div className="metric-tile">
                    <span className="metric-label">TriggerThreshold</span>
                    <span className="metric-value mono" style={{ color: 'var(--accent-cyan)' }}>
                      {triggerThreshold.toLocaleString()}
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Output Reserve</span>
                    <span className="metric-value mono">{outputReserve.toLocaleString()}</span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Physical Max Window</span>
                    <span className="metric-value mono">
                      {model.maxContextWindow.toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
