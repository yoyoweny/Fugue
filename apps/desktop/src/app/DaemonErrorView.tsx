import { ArrowClockwise, WarningCircle } from '@phosphor-icons/react';
import { WindowTitlebarControls } from '../components/WindowTitlebarControls';
import type { EffectiveLocale, Messages } from '../i18n';

export interface DaemonErrorViewProps {
  locale: EffectiveLocale;
  m: Messages;
  connectionNote: string;
  restarting: boolean;
  onRestart: () => void;
}

export function DaemonErrorView({
  locale,
  m,
  connectionNote,
  restarting,
  onRestart
}: DaemonErrorViewProps) {
  return (
    <div className="flex h-[100dvh] w-full flex-col bg-[var(--surface-canvas)]">
      <WindowTitlebarControls locale={locale} />
      <div className="fg-drag-region h-[40px] w-full shrink-0" />
      <main className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
        <div className="flex max-w-[520px] flex-col items-center gap-4">
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]">
            <WarningCircle size={22} weight="fill" aria-hidden="true" />
          </div>
          <h1 className="text-balance text-[19px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            {m.daemon.daemonErrorTitle}
          </h1>
          <p className="text-balance text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
            {m.daemon.daemonErrorDetail}
          </p>
          {connectionNote && (
            <pre
              role="alert"
              className="max-h-[200px] w-full overflow-auto rounded-xl bg-[var(--surface-code)] p-3.5 text-left font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap break-words"
            >
              {connectionNote
                .replace(/\bdaemon\b/gi, (match) =>
                  match[0] === 'D' ? 'Local engine' : 'local engine'
                )
                .replace(/守护进程/g, '本地引擎')
                .replace(/\bbridge\b/gi, (match) => (match[0] === 'B' ? 'Connector' : 'connector'))
                .replace(/\bworktree\b/gi, (match) => (match[0] === 'W' ? 'Workspace' : 'workspace'))
                .replace(/\bfallback\b/gi, (match) => (match[0] === 'F' ? 'Backup' : 'backup'))}
            </pre>
          )}
          <button
            type="button"
            disabled={restarting}
            onClick={onRestart}
            className="mt-1 inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <ArrowClockwise
              size={14}
              weight="bold"
              className={restarting ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            <span>{restarting ? m.daemon.daemonRetrying : m.daemon.daemonRestart}</span>
          </button>
        </div>
      </main>
    </div>
  );
}
