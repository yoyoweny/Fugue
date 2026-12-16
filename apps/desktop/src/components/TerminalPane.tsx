import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowClockwise } from '@phosphor-icons/react';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import type { WorkspaceRunCommandRpcResult } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import {
  isNativePtySupported,
  listenPtyExit,
  listenPtyOutput,
  ptyResize,
  ptySpawn,
  ptyWrite
} from '../services/native-workbench-client';
import { openExternalUrl } from '../services/updater-client';

export interface TerminalPaneProps {
  locale: EffectiveLocale;
  sessionId: string;
  cwd: string;
  active: boolean;
  isResizing?: boolean;
  onRunFallbackCommand?: (command: string) => Promise<WorkspaceRunCommandRpcResult>;
}

function isDarkThemeActive(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') {
    return true;
  }
  if (explicit === 'light') {
    return false;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function buildXtermTheme(dark: boolean): ITheme {
  if (dark) {
    return {
      background: '#141414',
      foreground: '#ededed',
      cursor: '#f2f2f2',
      cursorAccent: '#141414',
      selectionBackground: 'rgba(142, 162, 255, 0.28)',
      black: '#1c1c1c',
      red: '#f87171',
      green: '#3ecf8e',
      yellow: '#f5b971',
      blue: '#7cc4fa',
      magenta: '#c49bff',
      cyan: '#67e8f9',
      white: '#e5e5e5',
      brightBlack: '#737373',
      brightRed: '#fca5a5',
      brightGreen: '#6ee7b7',
      brightYellow: '#fcd34d',
      brightBlue: '#93c5fd',
      brightMagenta: '#d8b4fe',
      brightCyan: '#a5f3fc',
      brightWhite: '#ffffff'
    };
  }
  return {
    background: '#f7f7f7',
    foreground: '#141414',
    cursor: '#141414',
    cursorAccent: '#f7f7f7',
    selectionBackground: 'rgba(59, 73, 200, 0.2)',
    black: '#141414',
    red: '#be123c',
    green: '#15803d',
    yellow: '#b45309',
    blue: '#1d4ed8',
    magenta: '#7c3aed',
    cyan: '#0e7490',
    white: '#d4d4d4',
    brightBlack: '#6b6b6b',
    brightRed: '#e11d48',
    brightGreen: '#16a34a',
    brightYellow: '#d97706',
    brightBlue: '#2563eb',
    brightMagenta: '#9333ea',
    brightCyan: '#0891b2',
    brightWhite: '#141414'
  };
}

function formatCwdShort(rawCwd: string): string {
  const normalized = rawCwd.replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) || '~' : normalized || '~';
}

export function TerminalPane({
  locale,
  sessionId,
  cwd,
  active,
  isResizing = false,
  onRunFallbackCommand
}: TerminalPaneProps) {
  const m = getMessages(locale);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const isResizingRef = useRef(isResizing);
  isResizingRef.current = isResizing;
  const fallbackCmdRef = useRef(onRunFallbackCommand);
  fallbackCmdRef.current = onRunFallbackCommand;
  const webFallbackNoticeRef = useRef(m.rightPanel.terminal.webFallbackNotice);
  webFallbackNoticeRef.current = m.rightPanel.terminal.webFallbackNotice;

  const [spawnAttempt, setSpawnAttempt] = useState(0);
  const [exitedCode, setExitedCode] = useState<number | null | undefined>(undefined);
  const [spawnError, setSpawnError] = useState<string | null>(null);

  const nativeSupported = isNativePtySupported();

  const fitAndSyncPty = useCallback(() => {
    const fit = fitRef.current;
    const term = termRef.current;
    if (!fit || !term) {
      return;
    }
    try {
      fit.fit();
      if (nativeSupported) {
        void ptyResize(sessionId, term.cols, term.rows).catch(() => undefined);
      }
    } catch {
      // Ignore fit calls while pane is zero-sized or hidden
    }
  }, [nativeSupported, sessionId]);

  // Mount xterm.js + wire either real native PTY or interactive fallback shell
  useEffect(() => {
    const container = hostRef.current;
    if (!container) {
      return;
    }

    let disposed = false;
    setExitedCode(undefined);
    setSpawnError(null);

    const term = new Terminal({
      fontFamily: '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.45,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 5000,
      theme: buildXtermTheme(isDarkThemeActive())
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      void openExternalUrl(uri).catch(() => undefined);
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(container);

    termRef.current = term;
    fitRef.current = fitAddon;

    try {
      fitAddon.fit();
    } catch {
      // Container might be settling during grid transition
    }

    // Keep xterm theme synced dynamically with Fugue Light/Dark toggle & OS appearance
    const syncTheme = () => {
      if (!disposed) {
        term.options.theme = buildXtermTheme(isDarkThemeActive());
      }
    };
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
    const mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    mediaQuery?.addEventListener?.('change', syncTheme);

    // ResizeObserver keeps PTY cols/rows matched cleanly without layout thrashing during drag resize
    let resizeRaf = 0;
    const resizeObserver = new ResizeObserver(() => {
      if (isResizingRef.current) {
        return;
      }
      if (resizeRaf) {
        cancelAnimationFrame(resizeRaf);
      }
      resizeRaf = requestAnimationFrame(() => {
        if (!disposed && !isResizingRef.current) {
          fitAndSyncPty();
        }
      });
    });
    resizeObserver.observe(container);

    let unlistenOut: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;

    if (nativeSupported) {
      const dataDisposable = term.onData((data) => {
        void ptyWrite(sessionId, data).catch(() => undefined);
      });

      void (async () => {
        const offOut = await listenPtyOutput((ev) => {
          if (!disposed && ev.sessionId === sessionId) {
            term.write(ev.data);
          }
        });
        if (disposed) {
          offOut();
          return;
        }
        unlistenOut = offOut;

        const offExit = await listenPtyExit((ev) => {
          if (!disposed && ev.sessionId === sessionId) {
            setExitedCode(ev.code);
          }
        });
        if (disposed) {
          offExit();
          return;
        }
        unlistenExit = offExit;

        try {
          const attach = await ptySpawn({
            sessionId,
            cwd: cwd || '.',
            cols: term.cols,
            rows: term.rows,
            forceRestart: spawnAttempt > 0
          });
          if (!disposed) {
            if (attach.attached && attach.bufferedOutput) {
              term.write(attach.bufferedOutput);
            }
            if (attach.exitedCode !== null) {
              setExitedCode(attach.exitedCode);
            }
          }
        } catch (err) {
          if (!disposed) {
            const msg = err instanceof Error ? err.message : String(err);
            setSpawnError(msg);
            term.writeln(`\x1b[31m${msg}\x1b[0m`);
          }
        }
      })();

      return () => {
        disposed = true;
        if (resizeRaf) {
          cancelAnimationFrame(resizeRaf);
        }
        resizeObserver.disconnect();
        themeObserver.disconnect();
        mediaQuery?.removeEventListener?.('change', syncTheme);
        dataDisposable.dispose();
        unlistenOut?.();
        unlistenExit?.();
        term.dispose();
        termRef.current = null;
        fitRef.current = null;
      };
    }

    // Non-Tauri web preview interactive xterm fallback (no fake bottom input bar!)
    const promptDir = formatCwdShort(cwd);
    const writePrompt = () => {
      term.write(`\x1b[32m➜\x1b[0m \x1b[36m${promptDir}\x1b[0m $ `);
    };
    let lineBuffer = '';
    let busy = false;
    const history: string[] = [];
    let historyCursor = -1;

    term.writeln(`\x1b[90m${webFallbackNoticeRef.current}\x1b[0m`);
    writePrompt();

    const dataDisposable = term.onData((chunk) => {
      if (busy) {
        return;
      }
      if (chunk === '\r') {
        const cmd = lineBuffer.trim();
        term.write('\r\n');
        lineBuffer = '';
        historyCursor = -1;
        if (!cmd) {
          writePrompt();
          return;
        }
        history.unshift(cmd);
        if (cmd === 'clear') {
          term.clear();
          writePrompt();
          return;
        }
        const runner = fallbackCmdRef.current;
        if (!runner) {
          writePrompt();
          return;
        }
        busy = true;
        void runner(cmd)
          .then((res) => {
            if (disposed) {
              return;
            }
            if (res.stdout) {
              term.write(res.stdout.replace(/\r?\n/g, '\r\n'));
              if (!res.stdout.endsWith('\n')) {
                term.write('\r\n');
              }
            }
            if (res.stderr) {
              term.write(`\x1b[31m${res.stderr.replace(/\r?\n/g, '\r\n')}\x1b[0m`);
              if (!res.stderr.endsWith('\n')) {
                term.write('\r\n');
              }
            }
          })
          .catch((err) => {
            if (!disposed) {
              const msg = err instanceof Error ? err.message : String(err);
              term.writeln(`\x1b[31m${msg}\x1b[0m`);
            }
          })
          .finally(() => {
            busy = false;
            if (!disposed) {
              writePrompt();
            }
          });
        return;
      }

      if (chunk === '\x7f' || chunk === '\b') {
        if (lineBuffer.length > 0) {
          lineBuffer = lineBuffer.slice(0, -1);
          term.write('\b \b');
        }
        return;
      }

      if (chunk === '\x03') {
        lineBuffer = '';
        term.write('^C\r\n');
        writePrompt();
        return;
      }

      if (chunk === '\x1b[A') {
        if (history.length > 0) {
          const nextIdx = Math.min(history.length - 1, historyCursor + 1);
          historyCursor = nextIdx;
          const nextCmd = history[nextIdx] ?? '';
          term.write('\r\x1b[2K');
          writePrompt();
          lineBuffer = nextCmd;
          term.write(nextCmd);
        }
        return;
      }

      if (chunk === '\x1b[B') {
        if (historyCursor >= 0) {
          const nextIdx = historyCursor - 1;
          historyCursor = nextIdx;
          const nextCmd = nextIdx >= 0 ? (history[nextIdx] ?? '') : '';
          term.write('\r\x1b[2K');
          writePrompt();
          lineBuffer = nextCmd;
          term.write(nextCmd);
        }
        return;
      }

      if (chunk >= ' ' && !chunk.startsWith('\x1b')) {
        lineBuffer += chunk;
        term.write(chunk);
      }
    });

    return () => {
      disposed = true;
      if (resizeRaf) {
        cancelAnimationFrame(resizeRaf);
      }
      resizeObserver.disconnect();
      themeObserver.disconnect();
      mediaQuery?.removeEventListener?.('change', syncTheme);
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // Intentionally attach/respawn only on sessionId / cwd / explicit restart (never locale change!)
  }, [sessionId, cwd, nativeSupported, spawnAttempt, fitAndSyncPty]);

  // Pause per-pixel xterm FitAddon/ptyResize thrashing during live splitter drag; refit cleanly on release
  useEffect(() => {
    const onResizeStart = () => {
      isResizingRef.current = true;
    };
    const onResizeEnd = () => {
      isResizingRef.current = false;
      requestAnimationFrame(() => {
        if (active) {
          fitAndSyncPty();
        }
      });
    };
    window.addEventListener('fugue:workbench-resize-start', onResizeStart);
    window.addEventListener('fugue:workbench-resize-end', onResizeEnd);
    return () => {
      window.removeEventListener('fugue:workbench-resize-start', onResizeStart);
      window.removeEventListener('fugue:workbench-resize-end', onResizeEnd);
    };
  }, [active, fitAndSyncPty]);

  // Refit and focus cleanly whenever tab becomes visible or drag resize finishes
  useEffect(() => {
    if (!active || isResizing) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      fitAndSyncPty();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, isResizing, fitAndSyncPty]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-code)]">
      {(exitedCode !== undefined || spawnError) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-workbench)] px-3.5 py-1.5 text-[12px]">
          <span className="truncate text-[var(--ink-secondary)]">
            {spawnError ?? m.rightPanel.terminal.exited(exitedCode ?? null)}
          </span>
          <button
            type="button"
            onClick={() => setSpawnAttempt((prev) => prev + 1)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <ArrowClockwise size={12} weight="regular" aria-hidden="true" />
            <span>{m.rightPanel.terminal.restart}</span>
          </button>
        </div>
      )}

      <div
        ref={hostRef}
        onClick={() => termRef.current?.focus()}
        className="fg-xterm-host min-h-0 flex-1 overflow-hidden px-3 py-2"
      />
    </div>
  );
}
