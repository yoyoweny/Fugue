import type { ReactNode } from 'react';
import { Check } from '@phosphor-icons/react';
import type { SwarmWorkerState, SwarmWorkerStatus } from '@fugue/protocol';
import type { getMessages } from '../../i18n';

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return '0';
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`;
  }
  return `${Math.round(tokens)}`;
}

export function formatBoardTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

export function renderMentionHighlightedText(text: string): ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9_-]+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={idx} className="font-medium text-[var(--accent-ink)]">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

export function formatWorkerStateLabel(
  state: SwarmWorkerState,
  m: ReturnType<typeof getMessages>
): string {
  switch (state) {
    case 'working':
      return m.rightPanel.swarm.workerStateWorking;
    case 'waiting':
      return m.rightPanel.swarm.workerStateWaiting;
    case 'done':
      return m.rightPanel.swarm.workerStateDone;
    case 'error':
      return m.rightPanel.swarm.workerStateError;
    case 'stopped':
    default:
      return m.rightPanel.swarm.workerStateStopped;
  }
}

export function renderWorkerStateGlyph(state: SwarmWorkerState, label: string): ReactNode {
  if (state === 'working') {
    return (
      <span
        className="fg-dot-pulse"
        data-tone="emerald"
        title={label}
        aria-label={label}
      />
    );
  }
  if (state === 'done') {
    return (
      <Check
        size={12}
        weight="bold"
        className="shrink-0 text-[var(--tone-emerald)]"
        aria-label={label}
      />
    );
  }
  if (state === 'stopped' || state === 'error') {
    return (
      <span
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-rose)]"
        title={label}
        aria-label={label}
      />
    );
  }
  return (
    <span
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-muted)] opacity-55"
      title={label}
      aria-label={label}
    />
  );
}

export interface SwarmWorkerMetricsSummary {
  activeCount: number;
  doneCount: number;
  totalTurns: number;
  totalTokens: number;
}

export function summarizeSwarmWorkers(
  workers: readonly SwarmWorkerStatus[]
): SwarmWorkerMetricsSummary {
  let activeCount = 0;
  let doneCount = 0;
  let totalTurns = 0;
  let totalTokens = 0;
  for (const w of workers) {
    if (w.state === 'working') {
      activeCount += 1;
    } else if (w.state === 'done') {
      doneCount += 1;
    }
    totalTurns += w.turnsCompleted || 0;
    totalTokens += w.tokensUsed || 0;
  }
  return { activeCount, doneCount, totalTurns, totalTokens };
}
