import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  formatUsdCost,
  type CacheHitMetrics,
  type SessionEstimatedCost,
  type TurnEstimatedCost
} from '../../state/inspector-metrics';
import type { InspectorTurnTelemetry } from '../../state/workbench-types';
import { REQUEST_JSON_PREVIEW_MAX_CHARS } from './types';

export interface TokenUsageAndCostSectionProps {
  locale: EffectiveLocale;
  selectedTurn: InspectorTurnTelemetry;
  cacheMetrics?: CacheHitMetrics;
  turnCost: TurnEstimatedCost | null;
  sessionCost: SessionEstimatedCost | null;
  isVisible: boolean;
}

export function TokenUsageAndCostSection({
  locale,
  selectedTurn,
  cacheMetrics,
  turnCost,
  sessionCost,
  isVisible
}: TokenUsageAndCostSectionProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const [copiedJson, setCopiedJson] = useState(false);
  const [showFullRequestJson, setShowFullRequestJson] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setShowFullRequestJson(false);
  }, [selectedTurn.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Only serialize the raw request snapshot when the Request tab is actually visible.
  const requestJson = useMemo(() => {
    if (!isVisible || !selectedTurn.requestSnapshot) {
      return '';
    }
    return JSON.stringify(selectedTurn.requestSnapshot, null, 2);
  }, [isVisible, selectedTurn.requestSnapshot]);

  const isRequestTruncated = requestJson.length > REQUEST_JSON_PREVIEW_MAX_CHARS;
  const displayedRequestJson =
    isRequestTruncated && !showFullRequestJson
      ? `${requestJson.slice(0, REQUEST_JSON_PREVIEW_MAX_CHARS)}\n…`
      : requestJson;
  const requestSizeLabel = `${Math.max(1, Math.round(requestJson.length / 1024))} KB`;

  const handleCopyJson = () => {
    if (!requestJson || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(requestJson)
      .then(() => {
        setCopiedJson(true);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedJson(false);
        }, 1600);
      })
      .catch(() => {
        // Ignore clipboard errors in restricted WebViews.
      });
  };

  return (
    <div data-testid="inspector-token-cost-section" className="flex flex-col gap-5">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {m.inspector.cacheHit}
          </span>
          {cacheMetrics && (
            <span
              className={`rounded-md px-2 py-0.5 font-mono text-[11.5px] font-medium ${
                cacheMetrics.cacheHitPercent >= 75
                  ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                  : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
              }`}
            >
              {cacheMetrics.cacheHitPercent}%
            </span>
          )}
        </div>

        {cacheMetrics ? (
          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
              <span className="text-[11px] text-[var(--ink-muted)]">{m.inspector.cacheRead}</span>
              <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                {cacheMetrics.cacheReadTokens.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
              <span className="text-[11px] text-[var(--ink-muted)]">{m.inspector.cacheWrite}</span>
              <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                {cacheMetrics.cacheWriteTokens.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
              <span className="text-[11px] text-[var(--ink-muted)]">{m.inspector.ttft}</span>
              <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                {cacheMetrics.ttftMs !== null ? `${cacheMetrics.ttftMs} ms` : '—'}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
              <span className="text-[11px] text-[var(--ink-muted)]">
                {m.inspector.outputTokens}
              </span>
              <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                {cacheMetrics.outputTokens.toLocaleString()}
              </span>
            </div>
            {cacheMetrics.reasoningTokens > 0 && (
              <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {m.inspector.reasoningTokensLabel}
                </span>
                <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                  {cacheMetrics.reasoningTokens.toLocaleString()}
                </span>
              </div>
            )}
            {selectedTurn.totalLatencyMs !== undefined && (
              <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {m.inspector.latencyLabel}
                </span>
                <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                  {Math.round(selectedTurn.totalLatencyMs).toLocaleString()} ms
                </span>
              </div>
            )}
            {turnCost && (
              <div
                data-testid="inspector-turn-cost"
                className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2"
              >
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {isZh ? '本轮估算费用' : 'Est. turn cost'}
                </span>
                <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                  {formatUsdCost(turnCost.totalCostUsd)}
                </span>
                {turnCost.cacheSavingsUsd > 0 && (
                  <span className="font-mono text-[10.5px] text-[var(--tone-emerald)]">
                    {isZh
                      ? `缓存省 ${formatUsdCost(turnCost.cacheSavingsUsd)}`
                      : `-${formatUsdCost(turnCost.cacheSavingsUsd)} cache`}
                  </span>
                )}
              </div>
            )}
            {sessionCost && (
              <div
                data-testid="inspector-session-cost"
                className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2"
              >
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {isZh ? '会话累计估算' : 'Est. session cost'}
                </span>
                <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                  {formatUsdCost(sessionCost.totalCostUsd)}
                </span>
                <span
                  className={`font-mono text-[10.5px] ${
                    sessionCost.cacheSavingsUsd > 0
                      ? 'text-[var(--tone-emerald)]'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {sessionCost.cacheSavingsUsd > 0
                    ? isZh
                      ? `累计省 ${formatUsdCost(sessionCost.cacheSavingsUsd)}`
                      : `-${formatUsdCost(sessionCost.cacheSavingsUsd)} saved`
                    : isZh
                      ? `${sessionCost.pricedTurnCount} 轮累计`
                      : `${sessionCost.pricedTurnCount} ${sessionCost.pricedTurnCount === 1 ? 'turn' : 'turns'}`}
                </span>
              </div>
            )}
          </div>
        ) : (
          <span className="text-[12.5px] text-[var(--ink-muted)]">—</span>
        )}

        {selectedTurn.cacheBreakpoints.length > 0 && (
          <div className="flex flex-col gap-1.5 pt-1">
            <span className="text-[11px] text-[var(--ink-muted)]">{m.inspector.breakpoints}</span>
            <div className="flex flex-wrap gap-1.5">
              {selectedTurn.cacheBreakpoints.map((bp) => (
                <span
                  key={bp}
                  className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                >
                  BP-{bp + 1}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      <div className="h-px bg-[var(--edge-whisper)]" />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {m.inspector.rawRequest}
          </span>
          {requestJson && (
            <div className="flex items-center gap-1">
              {isRequestTruncated && (
                <button
                  type="button"
                  onClick={() => setShowFullRequestJson((prev) => !prev)}
                  className="rounded-md bg-[var(--surface-field)] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {showFullRequestJson
                    ? m.inspector.collapseJson
                    : m.inspector.expandFullJson(requestSizeLabel)}
                </button>
              )}
              <button
                type="button"
                onClick={handleCopyJson}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {copiedJson ? (
                  <Check size={12} weight="bold" aria-hidden="true" />
                ) : (
                  <Copy size={12} weight="regular" aria-hidden="true" />
                )}
                <span>
                  {copiedJson
                    ? m.inspector.copiedJson
                    : isRequestTruncated
                      ? m.inspector.copyFullJson
                      : m.inspector.copyJson}
                </span>
              </button>
            </div>
          )}
        </div>
        {requestJson ? (
          <pre className="max-h-[420px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
            {displayedRequestJson}
          </pre>
        ) : (
          <p className="text-[12.5px] text-[var(--ink-muted)]">{m.inspector.noRequestSnapshot}</p>
        )}
      </section>
    </div>
  );
}
