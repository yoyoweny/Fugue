import { ArrowClockwise, ArrowLeft, CircleNotch } from '@phosphor-icons/react';
import type { SwarmWorkerStatus } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { ChatTurnMessage } from '../../state/workbench-types';
import { MarkdownContent, hasRichMarkdownOrMath } from '../MarkdownContent';
import {
  formatBoardTimestamp,
  formatWorkerStateLabel,
  renderWorkerStateGlyph
} from './helpers';

export interface WorkerTranscriptViewProps {
  locale: EffectiveLocale;
  worker: SwarmWorkerStatus;
  messages: readonly ChatTurnMessage[];
  loading: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
}

export function WorkerTranscriptView({
  locale,
  worker,
  messages,
  loading,
  onBack,
  onRefresh,
  onOpenCitation
}: WorkerTranscriptViewProps) {
  const m = getMessages(locale);
  const workerStateLabel = formatWorkerStateLabel(worker.state, m);

  return (
    <div
      data-testid="swarm-worker-transcript"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Sticky Drill-In Bar */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <ArrowLeft size={13} weight="regular" aria-hidden="true" />
            <span>{m.rightPanel.swarm.backToSwarm}</span>
          </button>
          <span aria-hidden="true" className="text-[11px] text-[var(--ink-muted)] opacity-60">
            /
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {renderWorkerStateGlyph(worker.state, workerStateLabel)}
            <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
              {worker.name}
            </span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            title={worker.modelId}
            className="max-w-[116px] truncate rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]"
          >
            {worker.modelId}
          </span>
          <button
            type="button"
            disabled={loading}
            aria-label={m.rightPanel.refresh}
            title={m.rightPanel.refresh}
            onClick={onRefresh}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <ArrowClockwise
              size={13}
              weight="regular"
              className={loading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* Read-Only Worker Transcript */}
      <div className="fg-scroll-contain flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3">
        {worker.roleDirective && (
          <div className="rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
            <span className="mr-1.5 font-medium text-[var(--ink-primary)]">
              {m.rightPanel.swarm.roleLabel}:
            </span>
            <span>{worker.roleDirective}</span>
          </div>
        )}

        {loading && messages.length === 0 ? (
          <div className="flex flex-1 items-center justify-center gap-2 py-8 text-[12.5px] text-[var(--ink-muted)]">
            <CircleNotch
              size={14}
              weight="bold"
              className="animate-spin text-[var(--accent-ink)]"
              aria-hidden="true"
            />
            <span>{m.rightPanel.swarm.loadingTranscript}</span>
          </div>
        ) : messages.length === 0 ? (
          <p className="py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
            {m.rightPanel.swarm.emptyTranscript}
          </p>
        ) : (
          <div className="flex flex-col gap-3.5">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[90%] rounded-xl rounded-br-sm border-0 bg-[var(--surface-user)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink-primary)]">
                      {hasRichMarkdownOrMath(msg.text) ? (
                        <MarkdownContent
                          compact
                          text={msg.text}
                          onOpenCitation={onOpenCitation}
                          copyLabel={m.common.copy}
                          copiedLabel={m.common.copied}
                        />
                      ) : (
                        <span className="whitespace-pre-wrap break-words">{msg.text}</span>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <article key={msg.id} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                    <span className="font-medium text-[var(--ink-secondary)]">{worker.name}</span>
                    <span className="font-mono tabular-nums">
                      {formatBoardTimestamp(msg.createdAt)}
                    </span>
                  </div>
                  {msg.text.length > 0 && (
                    <MarkdownContent
                      compact
                      text={msg.text}
                      onOpenCitation={onOpenCitation}
                      copyLabel={m.common.copy}
                      copiedLabel={m.common.copied}
                    />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
