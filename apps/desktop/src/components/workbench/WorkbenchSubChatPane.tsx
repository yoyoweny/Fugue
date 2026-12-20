import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowBendUpLeft,
  ArrowUp,
  CaretDown,
  CaretRight,
  ChatCircleDots,
  WarningCircle
} from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import { MarkdownContent, hasRichMarkdownOrMath } from '../MarkdownContent';
import type { RightWorkbenchSideChatTurn } from './types';

export interface WorkbenchSubChatPaneProps {
  locale: EffectiveLocale;
  agentId: string;
  messages: readonly RightWorkbenchSideChatTurn[];
  busy: boolean;
  onSendSideChat: (prompt: string) => Promise<void>;
  onInsertToMain: (text: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
}

export function WorkbenchSubChatPane({
  locale,
  agentId,
  messages,
  busy,
  onSendSideChat,
  onInsertToMain,
  onOpenCitation
}: WorkbenchSubChatPaneProps) {
  const m = getMessages(locale);
  const [sideInput, setSideInput] = useState('');
  const [sideError, setSideError] = useState<string | null>(null);
  const [openSideThinking, setOpenSideThinking] = useState<Record<string, boolean>>({});
  const sideEndRef = useRef<HTMLDivElement | null>(null);
  const sideComposingRef = useRef(false);

  useEffect(() => {
    setSideError(null);
  }, [agentId]);

  useEffect(() => {
    sideEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, busy]);

  const submitSideChat = async () => {
    const trimmed = sideInput.trim();
    if (!trimmed || busy) return;
    setSideInput('');
    setSideError(null);
    try {
      await onSendSideChat(trimmed);
    } catch (err) {
      setSideError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSideKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (sideComposingRef.current || native.isComposing || native.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      void submitSideChat();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {messages.length === 0 && !busy ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <ChatCircleDots size={22} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
            <p className="max-w-[280px] text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.rightPanel.sideChat.emptyHint}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[88%] rounded-xl rounded-br-sm border-0 bg-[var(--surface-user)] px-3 py-2 text-[13px] leading-relaxed text-[var(--ink-primary)]">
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
              const thinkingOpen = Boolean(ownRecordGet(openSideThinking, msg.id));
              return (
                <article key={msg.id} className="flex flex-col gap-1.5">
                  {msg.thinking && (
                    <div
                      className={
                        thinkingOpen ? 'rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5' : ''
                      }
                    >
                      <button
                        type="button"
                        aria-expanded={thinkingOpen}
                        onClick={() =>
                          setOpenSideThinking((prev) =>
                            withOwnRecordValue(prev, msg.id, !ownRecordGet(prev, msg.id))
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] cursor-pointer"
                      >
                        {thinkingOpen ? (
                          <CaretDown size={10} weight="bold" aria-hidden="true" />
                        ) : (
                          <CaretRight size={10} weight="bold" aria-hidden="true" />
                        )}
                        <span>{m.chat.thinkingSummary(msg.thinking.length)}</span>
                      </button>
                      {thinkingOpen && (
                        <pre className="mt-1 max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                          {msg.thinking}
                        </pre>
                      )}
                    </div>
                  )}

                  <div className="text-[13px]">
                    <MarkdownContent
                      text={msg.text}
                      onOpenCitation={onOpenCitation}
                      copyLabel={m.common.copy}
                      copiedLabel={m.common.copied}
                    />
                  </div>

                  <div className="mt-1 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => onInsertToMain(msg.text)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-selection)] transition-colors cursor-pointer"
                    >
                      <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
                      <span>{m.rightPanel.sideChat.insertToMain}</span>
                    </button>
                  </div>
                </article>
              );
            })}

            {busy && (
              <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
                <span className="fg-dot-pulse" aria-hidden="true" />
                <span>{m.rightPanel.sideChat.thinking}</span>
              </div>
            )}

            {sideError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
              >
                <WarningCircle size={14} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{sideError}</span>
              </div>
            )}

            <div ref={sideEndRef} />
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitSideChat();
        }}
        className="flex shrink-0 items-end gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-elevated)] px-3.5 py-2.5"
      >
        <textarea
          rows={2}
          value={sideInput}
          disabled={busy}
          onChange={(e) => setSideInput(e.target.value)}
          onCompositionStart={() => {
            sideComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            sideComposingRef.current = false;
          }}
          onKeyDown={handleSideKeyDown}
          placeholder={m.rightPanel.sideChat.placeholder}
          aria-label={m.rightPanel.sideChat.placeholder}
          className="max-h-[110px] min-h-[38px] flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!sideInput.trim() || busy}
          aria-label={m.rightPanel.sideChat.send}
          title={m.rightPanel.sideChat.send}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <ArrowUp size={14} weight="bold" aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
