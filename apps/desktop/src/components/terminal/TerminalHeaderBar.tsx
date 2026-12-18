import { ArrowClockwise, Eraser } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { formatCwdShort } from './theme';

export interface TerminalHeaderBarProps {
  locale: EffectiveLocale;
  cwd: string;
  exitedCode?: number | null;
  spawnError?: string | null;
  onClear: () => void;
  onRestart: () => void;
}

const ACTION_BTN_CLASS =
  'inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer';

export function TerminalHeaderBar({
  locale,
  cwd,
  exitedCode,
  spawnError,
  onClear,
  onRestart
}: TerminalHeaderBarProps) {
  const m = getMessages(locale);
  const shortCwd = formatCwdShort(cwd);
  const hasExited = exitedCode !== undefined;
  const hasError = Boolean(spawnError) || (hasExited && exitedCode !== 0);

  const statusToneClass = hasError
    ? 'bg-[var(--tone-rose)]'
    : hasExited
      ? 'bg-[var(--ink-muted)]'
      : 'bg-[var(--tone-emerald)]';

  const statusState = hasError ? 'error' : hasExited ? 'exited' : 'live';
  const statusDetail = spawnError
    ? spawnError
    : hasExited
      ? m.rightPanel.terminal.exited(exitedCode ?? null)
      : null;

  return (
    <div
      data-testid="terminal-header-bar"
      className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-workbench)] px-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          data-testid="terminal-status-dot"
          data-state={statusState}
          aria-hidden="true"
          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${statusToneClass}`}
        />
        <span
          title={cwd}
          className="truncate font-mono text-[11.5px] font-medium text-[var(--ink-secondary)]"
        >
          {shortCwd}
        </span>
        {statusDetail && (
          <span
            title={statusDetail}
            className="truncate text-[11.5px] text-[var(--ink-muted)]"
          >
            · {statusDetail}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          data-testid="terminal-clear-btn"
          aria-label={m.rightPanel.clear}
          title={m.rightPanel.clear}
          onClick={onClear}
          className={ACTION_BTN_CLASS}
        >
          <Eraser size={13} weight="regular" aria-hidden="true" />
          <span>{m.rightPanel.clear}</span>
        </button>

        <button
          type="button"
          data-testid="terminal-restart-btn"
          aria-label={m.rightPanel.terminal.restart}
          title={m.rightPanel.terminal.restart}
          onClick={onRestart}
          className={ACTION_BTN_CLASS}
        >
          <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
          <span className={hasExited || spawnError ? '' : 'sr-only'}>
            {m.rightPanel.terminal.restart}
          </span>
        </button>
      </div>
    </div>
  );
}
