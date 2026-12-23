import { useState } from 'react';
import { ArrowUpRight, CaretDown, CaretRight } from '@phosphor-icons/react';
import type { PeerHandoffMetadata, PersistedToolStep } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { formatEngineShortLabel } from '../chat/composer/composer-chips-types';
import { MarkdownContent } from '../MarkdownContent';
import { EngineBrandIcon } from '../ui/EngineBrandIcon';

export interface PeerCollabCardProps {
  locale: EffectiveLocale;
  handoff: PeerHandoffMetadata;
  toolStep?: PersistedToolStep;
  onJumpToPeerAgent?: (peerAgentId: string) => void;
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void;
  copyLabel?: string;
  copiedLabel?: string;
}

function extractSentPrompt(step?: PersistedToolStep): string {
  if (!step) return '';
  const args = step.args ?? {};
  const candidates = [args.message, args.prompt, args.task, args.content, args.query];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function extractReplyPreview(handoff: PeerHandoffMetadata, step?: PersistedToolStep): string {
  const fromHandoff = handoff.summary?.trim();
  if (fromHandoff) return fromHandoff;
  const fromStep = step?.outputPreview?.trim();
  if (fromStep) return fromStep;
  return '';
}

/**
 * Single-layer flat cross-agent collaboration round-trip card (`quiet-power-interactions.md` §2).
 * Zero nested bordered cards: collapsed row + single `1px --edge-whisper` hairline divider when expanded.
 */
export function PeerCollabCard({
  locale,
  handoff,
  toolStep,
  onJumpToPeerAgent,
  onOpenCitation,
  copyLabel,
  copiedLabel
}: PeerCollabCardProps) {
  const zh = locale === 'zh-CN';
  const [expanded, setExpanded] = useState(false);
  const [sentExpanded, setSentExpanded] = useState(false);

  const engineLabel = formatEngineShortLabel(handoff.peerEngineType);
  const sentPrompt = extractSentPrompt(toolStep);
  const replyText = extractReplyPreview(handoff, toolStep);
  const hasDetails = sentPrompt.length > 0 || replyText.length > 0;

  const isPending = handoff.status === 'pending' || toolStep?.status === 'running';
  const isFailed = handoff.status === 'failed' || toolStep?.status === 'failed';
  const isReadOnly =
    toolStep?.toolName === 'read_peer_context' || toolStep?.toolName === 'fugue_read_peer_context';

  const statusText = isPending
    ? zh
      ? '处理中'
      : 'Working'
    : isFailed
      ? zh
        ? '调用失败'
        : 'Failed'
      : isReadOnly
        ? zh
          ? '已注入只读摘要'
          : 'Read-only summary injected'
        : zh
          ? '已回复'
          : 'Replied';

  const headline = isReadOnly
    ? zh
      ? `→ 已读取 ${handoff.peerDisplayName} (${engineLabel})`
      : `→ Read context from ${handoff.peerDisplayName} (${engineLabel})`
    : zh
      ? `→ 已交办给 ${handoff.peerDisplayName} (${engineLabel})`
      : `→ Delegated to ${handoff.peerDisplayName} (${engineLabel})`;

  return (
    <section
      data-testid="peer-collab-card"
      data-peer-agent-id={handoff.peerAgentId}
      data-peer-status={handoff.status}
      className="rounded-[14px] bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--edge-whisper)] transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
    >
      <div className="flex min-h-[40px] items-center gap-2 px-3.5 py-2.5">
        <button
          type="button"
          aria-expanded={hasDetails ? expanded : undefined}
          onClick={() => {
            if (hasDetails) setExpanded((prev) => !prev);
          }}
          className={`flex min-w-0 flex-1 items-center gap-2 text-left text-[12.5px] ${
            hasDetails ? 'cursor-pointer' : 'cursor-default'
          }`}
        >
          <EngineBrandIcon
            engine={handoff.peerEngineType}
            size={14}
            className="shrink-0 text-[var(--ink-secondary)]"
          />
          <span className="truncate font-medium text-[var(--ink-primary)]">{headline}</span>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
            {isPending ? (
              <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
            ) : (
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: isFailed
                    ? 'var(--tone-rose)'
                    : isReadOnly
                      ? 'var(--ink-muted)'
                      : 'var(--tone-emerald)'
                }}
                aria-hidden="true"
              />
            )}
            <span>{statusText}</span>
          </span>
          {hasDetails && (
            <span className="ml-auto inline-flex shrink-0 text-[var(--ink-muted)]">
              {expanded ? (
                <CaretDown size={12.5} weight="bold" aria-hidden="true" />
              ) : (
                <CaretRight size={12.5} weight="bold" aria-hidden="true" />
              )}
            </span>
          )}
        </button>

        {onJumpToPeerAgent && (
          <button
            type="button"
            data-testid={`peer-collab-jump-${handoff.peerAgentId}`}
            onClick={() => onJumpToPeerAgent(handoff.peerAgentId)}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
          >
            <span>{zh ? '查看对话' : 'Open'}</span>
            <ArrowUpRight size={12} weight="bold" aria-hidden="true" />
          </button>
        )}
      </div>

      {expanded && hasDetails && (
        <div
          data-testid="peer-collab-card-body"
          className="border-t border-[var(--edge-whisper)] px-3.5 py-2.5 text-[12.5px] leading-relaxed"
        >
          {sentPrompt.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--ink-muted)]">
                {zh ? '已发送' : 'Sent'}
              </div>
              <div
                className={`whitespace-pre-wrap break-words text-[var(--ink-secondary)] ${
                  sentExpanded ? '' : 'line-clamp-3'
                }`}
              >
                {sentPrompt}
              </div>
              {sentPrompt.length > 180 && (
                <button
                  type="button"
                  onClick={() => setSentExpanded((prev) => !prev)}
                  className="self-start text-[11px] text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  {sentExpanded
                    ? zh
                      ? '收起'
                      : 'Show less'
                    : zh
                      ? '展开全部'
                      : 'Expand'}
                </button>
              )}
            </div>
          )}

          {replyText.length > 0 && (
            <div
              className={
                sentPrompt.length > 0
                  ? 'mt-2.5 border-t border-[var(--edge-whisper)] pt-2.5'
                  : ''
              }
            >
              <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--ink-muted)]">
                {zh ? '回复' : 'Reply'}
              </div>
              <MarkdownContent
                compact
                text={replyText}
                onOpenCitation={onOpenCitation}
                copyLabel={copyLabel}
                copiedLabel={copiedLabel}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
