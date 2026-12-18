import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { WorkspaceRunCommandRpcResult } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { splitTerminalLineIntoSegments } from './path-link-parser';
import { formatCwdShort } from './theme';

export interface TerminalFallbackLine {
  id: string;
  text: string;
  tone: 'notice' | 'command' | 'stdout' | 'stderr';
}

export interface TerminalFallbackViewProps {
  locale: EffectiveLocale;
  cwd: string;
  clearNonce: number;
  initialLines?: readonly TerminalFallbackLine[];
  onRunFallbackCommand?: (command: string) => Promise<WorkspaceRunCommandRpcResult>;
  onOpenFileAtLine?: (filePath: string, line?: number) => void;
}

export interface TerminalFallbackLineRowProps {
  entry: TerminalFallbackLine;
  cwd: string;
  onOpenFileAtLine?: (filePath: string, line?: number) => void;
}

export function TerminalFallbackLineRow({
  entry,
  cwd,
  onOpenFileAtLine
}: TerminalFallbackLineRowProps) {
  const segments = splitTerminalLineIntoSegments(entry.text, cwd);
  const toneClass =
    entry.tone === 'stderr'
      ? 'text-[var(--tone-rose)]'
      : entry.tone === 'notice'
        ? 'text-[var(--ink-muted)]'
        : entry.tone === 'command'
          ? 'text-[var(--ink-secondary)]'
          : 'text-[var(--ink-primary)]';

  return (
    <div className={`whitespace-pre-wrap break-all ${toneClass}`}>
      {segments.map((seg, idx) =>
        seg.kind === 'link' ? (
          <button
            key={`${entry.id}-link-${idx}`}
            type="button"
            data-testid="terminal-path-link"
            data-file-path={seg.filePath}
            data-file-line={seg.line}
            onClick={(e) => {
              e.stopPropagation();
              onOpenFileAtLine?.(seg.filePath, seg.line);
            }}
            className="inline cursor-pointer rounded-sm text-[var(--accent-ink)] underline decoration-[var(--accent-ink)]/45 underline-offset-2 hover:decoration-[var(--accent-ink)] focus-visible:outline-1"
          >
            {seg.text}
          </button>
        ) : (
          <span key={`${entry.id}-txt-${idx}`}>{seg.text}</span>
        )
      )}
    </div>
  );
}

function createLineId(prefix: string, seq: number): string {
  return `${prefix}-${seq}`;
}

export function TerminalFallbackView({
  locale,
  cwd,
  clearNonce,
  initialLines,
  onRunFallbackCommand,
  onOpenFileAtLine
}: TerminalFallbackViewProps) {
  const m = getMessages(locale);
  const shortCwd = formatCwdShort(cwd);
  const seqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastClearNonceRef = useRef(clearNonce);

  const [lines, setLines] = useState<TerminalFallbackLine[]>(() => {
    if (initialLines && initialLines.length > 0) {
      return [...initialLines];
    }
    return [{ id: 'notice-0', text: m.rightPanel.terminal.webFallbackNotice, tone: 'notice' }];
  });
  const [commandInput, setCommandInput] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);

  useEffect(() => {
    if (clearNonce !== lastClearNonceRef.current) {
      lastClearNonceRef.current = clearNonce;
      setLines([]);
    }
  }, [clearNonce]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lines]);

  const appendTextBlock = (raw: string, tone: 'stdout' | 'stderr') => {
    const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    const nextEntries: TerminalFallbackLine[] = rawLines.map((text) => {
      seqRef.current += 1;
      return { id: createLineId(tone, seqRef.current), text, tone };
    });
    if (nextEntries.length > 0) {
      setLines((prev) => [...prev, ...nextEntries]);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (running) {
      return;
    }
    const cmd = commandInput.trim();
    setCommandInput('');
    setHistoryCursor(-1);

    if (!cmd) {
      return;
    }
    setHistory((prev) => [cmd, ...prev]);

    if (cmd === 'clear') {
      setLines([]);
      return;
    }

    seqRef.current += 1;
    setLines((prev) => [
      ...prev,
      { id: createLineId('cmd', seqRef.current), text: `➜ ${shortCwd} $ ${cmd}`, tone: 'command' }
    ]);

    if (!onRunFallbackCommand) {
      return;
    }

    setRunning(true);
    try {
      const res = await onRunFallbackCommand(cmd);
      if (res.stdout) {
        appendTextBlock(res.stdout, 'stdout');
      }
      if (res.stderr) {
        appendTextBlock(res.stderr, 'stderr');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendTextBlock(message, 'stderr');
    } finally {
      setRunning(false);
      inputRef.current?.focus();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp' && history.length > 0) {
      event.preventDefault();
      const nextIdx = Math.min(history.length - 1, historyCursor + 1);
      setHistoryCursor(nextIdx);
      setCommandInput(history[nextIdx] ?? '');
      return;
    }
    if (event.key === 'ArrowDown' && historyCursor >= 0) {
      event.preventDefault();
      const nextIdx = historyCursor - 1;
      setHistoryCursor(nextIdx);
      setCommandInput(nextIdx >= 0 ? (history[nextIdx] ?? '') : '');
    }
  };

  return (
    <div
      data-testid="terminal-fallback-view"
      onClick={() => inputRef.current?.focus()}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-code)] font-mono text-[12.5px] leading-[1.55] text-[var(--ink-primary)]"
    >
      <div
        ref={scrollRef}
        data-testid="terminal-fallback-output"
        className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5"
      >
        {lines.map((entry) => (
          <TerminalFallbackLineRow
            key={entry.id}
            entry={entry}
            cwd={cwd}
            onOpenFileAtLine={onOpenFileAtLine}
          />
        ))}
      </div>

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex shrink-0 items-center gap-2 border-t border-[var(--edge-whisper)] px-3.5 py-2"
      >
        <span className="shrink-0 select-none text-[var(--tone-emerald)]" aria-hidden="true">
          ➜
        </span>
        <span className="shrink-0 select-none text-[var(--syn-type)]">{shortCwd}</span>
        <span className="shrink-0 select-none text-[var(--ink-muted)]" aria-hidden="true">
          $
        </span>
        <input
          ref={inputRef}
          type="text"
          value={commandInput}
          disabled={running}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={m.rightPanel.terminal.placeholder}
          aria-label={m.rightPanel.terminal.placeholder}
          className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
        />
      </form>
    </div>
  );
}
