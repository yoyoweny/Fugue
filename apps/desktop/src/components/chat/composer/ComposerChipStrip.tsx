import { useEffect, useRef, useState } from 'react';
import {
  ArrowsOutSimple,
  FileCode,
  FolderSimple,
  Quotes,
  TextAlignLeft,
  X
} from '@phosphor-icons/react';
import {
  resolveEnginePeerCollabCapability,
  type AgentEngineType
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import {
  formatEngineShortLabel,
  hasAnyComposerChips,
  type ComposerChipState,
  type PastedSnippetChipItem,
  type PeerChipItem,
  type QuoteChipItem
} from './composer-chips-types';

export interface ComposerChipStripProps {
  locale: EffectiveLocale;
  chips: ComposerChipState;
  activeEngineType: AgentEngineType;
  highlightedPeerId?: string | null;
  onRemovePeer: (agentId: string) => void;
  onRemoveFilePath: (path: string) => void;
  onRemoveQuote: (id: string) => void;
  onRemovePastedSnippet: (id: string) => void;
  onExpandPastedSnippet: (snippet: PastedSnippetChipItem) => void;
}

function getBaseName(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = clean.split('/');
  return parts[parts.length - 1] || relPath;
}

export function ComposerChipStrip({
  locale,
  chips,
  activeEngineType,
  highlightedPeerId,
  onRemovePeer,
  onRemoveFilePath,
  onRemoveQuote,
  onRemovePastedSnippet,
  onExpandPastedSnippet
}: ComposerChipStripProps) {
  const zh = locale === 'zh-CN';
  const [hoveredPeerId, setHoveredPeerId] = useState<string | null>(null);
  const [openSnippetId, setOpenSnippetId] = useState<string | null>(null);
  const [openQuoteId, setOpenQuoteId] = useState<string | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  if (!hasAnyComposerChips(chips)) {
    return null;
  }

  const activeEngineCap = resolveEnginePeerCollabCapability(activeEngineType);

  const scheduleHoverPeer = (agentId: string) => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHoveredPeerId(agentId);
    }, 200);
  };

  const clearHoverPeer = () => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoveredPeerId(null);
  };

  const renderPeerChip = (peer: PeerChipItem) => {
    const isReadOnly =
      activeEngineCap === 'context_only' || peer.peerCollabCapability === 'context_only';
    const isHighlighted = highlightedPeerId === peer.agentId;
    const showPreview = hoveredPeerId === peer.agentId;
    const engineLabel = formatEngineShortLabel(peer.engineType);

    return (
      <div
        key={`peer-${peer.agentId}`}
        className="relative inline-flex"
        onMouseEnter={() => scheduleHoverPeer(peer.agentId)}
        onMouseLeave={clearHoverPeer}
      >
        <span
          data-testid={`peer-chip-${peer.agentId}`}
          data-collab-capability={isReadOnly ? 'context_only' : 'bidirectional'}
          tabIndex={0}
          onFocus={() => setHoveredPeerId(peer.agentId)}
          onBlur={clearHoverPeer}
          className={`inline-flex h-[26px] max-w-[260px] items-center gap-1.5 rounded-full px-2.5 text-[12px] transition-[box-shadow,background-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isReadOnly
              ? 'bg-[var(--surface-field)] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-subtle)]'
              : 'bg-[var(--accent-soft)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--accent-border)]'
          } ${isHighlighted ? 'ring-[var(--accent-ink)] shadow-[0_0_0_2px_var(--accent-focus-ring)]' : ''}`}
        >
          <EngineBrandIcon
            engine={peer.engineType}
            size={14}
            className="shrink-0 text-[var(--ink-secondary)]"
          />
          <span className="truncate font-medium">@{peer.displayName}</span>
          {isReadOnly && (
            <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
              {zh ? '只读引用' : 'Read-only'}
            </span>
          )}
          <button
            type="button"
            aria-label={zh ? `移除 @${peer.displayName}` : `Remove @${peer.displayName}`}
            onClick={(e) => {
              e.stopPropagation();
              onRemovePeer(peer.agentId);
            }}
            className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <X size={10.5} weight="bold" aria-hidden="true" />
          </button>
        </span>

        {showPreview && (
          <div
            role="tooltip"
            data-testid={`peer-chip-preview-${peer.agentId}`}
            className="fg-quiet-enter pointer-events-none absolute bottom-full left-0 z-30 mb-2 w-[260px] max-w-[260px] rounded-[12px] border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] p-2.5 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-primary)]">
              <EngineBrandIcon engine={peer.engineType} size={13} className="shrink-0" />
              <span className="truncate">{peer.displayName}</span>
              <span className="ml-auto shrink-0 text-[11px] font-normal text-[var(--ink-muted)]">
                {engineLabel}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    peer.lifecycleState === 'WORKING'
                      ? 'var(--tone-emerald)'
                      : peer.lifecycleState === 'AWAITING_APPROVAL'
                        ? 'var(--tone-amber)'
                        : 'var(--ink-muted)'
                }}
              />
              <span className="truncate">
                {peer.latestPreview ||
                  (zh ? '可共享最近对话与上下文摘要' : 'Shares recent thread context summary')}
              </span>
            </div>
            {isReadOnly && (
              <p className="mt-1.5 border-t border-[var(--edge-whisper)] pt-1.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                {zh
                  ? '当前引擎不支持自动双向协作，发送时将注入该对话的只读上下文摘要。'
                  : 'Current engine does not support bidirectional MCP; a read-only context summary will be injected.'}
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderQuoteChip = (quote: QuoteChipItem) => {
    const clean = quote.text.replace(/\s+/g, ' ').trim();
    const preview = clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
    const isOpen = openQuoteId === quote.id;
    return (
      <div key={`quote-${quote.id}`} className="relative inline-flex">
        <span
          data-testid={`quote-chip-${quote.id}`}
          className="inline-flex h-[26px] max-w-[290px] items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-subtle)]"
        >
          <Quotes size={12} weight="fill" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setOpenQuoteId((prev) => (prev === quote.id ? null : quote.id))}
            className="truncate text-left hover:text-[var(--ink-primary)] cursor-pointer"
          >
            “{preview}”
          </button>
          <button
            type="button"
            aria-label={zh ? '移除引用' : 'Remove quote'}
            onClick={() => {
              if (isOpen) setOpenQuoteId(null);
              onRemoveQuote(quote.id);
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X size={10.5} weight="bold" aria-hidden="true" />
          </button>
        </span>

        {isOpen && (
          <div className="fg-quiet-enter absolute bottom-full left-0 z-30 mb-2 w-[320px] max-w-[320px] rounded-[12px] border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] p-3 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]">
            <div className="max-h-[140px] overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              {quote.text}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderPastedChip = (snippet: PastedSnippetChipItem) => {
    const isOpen = openSnippetId === snippet.id;
    const label = zh
      ? `粘贴片段 · ${snippet.lineCount} 行`
      : `Pasted snippet · ${snippet.lineCount} lines`;
    return (
      <div key={`paste-${snippet.id}`} className="relative inline-flex">
        <span
          data-testid={`large-paste-chip-${snippet.id}`}
          className="inline-flex h-[26px] max-w-[240px] items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-subtle)]"
        >
          <TextAlignLeft size={12.5} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setOpenSnippetId((prev) => (prev === snippet.id ? null : snippet.id))}
            className="truncate text-left font-medium hover:text-[var(--ink-primary)] cursor-pointer"
          >
            {label}
          </button>
          <button
            type="button"
            aria-label={zh ? '移除粘贴片段' : 'Remove pasted snippet'}
            onClick={() => {
              if (isOpen) setOpenSnippetId(null);
              onRemovePastedSnippet(snippet.id);
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X size={10.5} weight="bold" aria-hidden="true" />
          </button>
        </span>

        {isOpen && (
          <div
            data-testid={`large-paste-preview-${snippet.id}`}
            className="fg-quiet-enter absolute bottom-full left-0 z-30 mb-2 w-[360px] max-w-[min(360px,85vw)] rounded-[12px] border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] p-3 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                {label} · {snippet.charCount.toLocaleString()} {zh ? '字符' : 'chars'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpenSnippetId(null);
                  onExpandPastedSnippet(snippet);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
              >
                <ArrowsOutSimple size={11.5} aria-hidden="true" />
                <span>{zh ? '展开为正文' : 'Expand inline'}</span>
              </button>
            </div>
            <pre className="max-h-[160px] overflow-auto rounded-lg bg-[var(--surface-field)] p-2 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap break-all">
              {snippet.text.slice(0, 1200)}
              {snippet.text.length > 1200 ? '\n…' : ''}
            </pre>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="composer-chip-strip"
      className="flex flex-wrap items-center gap-1.5 px-3.5 pt-2.5 pb-0.5"
    >
      {chips.peers.map(renderPeerChip)}
      {chips.filePaths.map((fileChip) => (
        <span
          key={`file-${fileChip.path}`}
          data-testid={`file-path-chip-${fileChip.path}`}
          title={fileChip.path}
          className="inline-flex h-[26px] max-w-[240px] items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)]"
        >
          {fileChip.isDir ? (
            <FolderSimple size={13} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          ) : (
            <FileCode size={13} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          )}
          <span className="truncate font-mono text-[11.5px]">@{getBaseName(fileChip.path)}</span>
          <button
            type="button"
            aria-label={zh ? `移除 ${fileChip.path}` : `Remove ${fileChip.path}`}
            onClick={() => onRemoveFilePath(fileChip.path)}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X size={10.5} weight="bold" aria-hidden="true" />
          </button>
        </span>
      ))}
      {chips.quotes.map(renderQuoteChip)}
      {chips.pastedSnippets.map(renderPastedChip)}
    </div>
  );
}
