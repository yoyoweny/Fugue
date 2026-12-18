import { useCallback, useEffect, useRef, useState } from 'react';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import type { WorkspaceRunCommandRpcResult } from '@fugue/protocol';
import type { EffectiveLocale } from '../i18n';
import {
  isNativePtySupported,
  listenPtyExit,
  listenPtyOutput,
  ptyAttachOrSpawn,
  ptyResize,
  ptyWrite
} from '../services/native-workbench-client';
import { openExternalUrl } from '../services/updater-client';
import { TerminalFallbackView } from './terminal/TerminalFallbackView';
import { TerminalHeaderBar } from './terminal/TerminalHeaderBar';
import { createTerminalPathLinkProvider } from './terminal/path-link-parser';
import { buildXtermTheme, isDarkThemeActive } from './terminal/theme';

export interface TerminalPaneProps {
  locale: EffectiveLocale;
  sessionId: string;
  cwd: string;
  active: boolean;
  isResizing?: boolean;
  onRunFallbackCommand?: (command: string) => Promise<WorkspaceRunCommandRpcResult>;
  onOpenFileAtLine?: (filePath: string, line?: number) => void;
}

export function TerminalPane({
  locale,
  sessionId,
  cwd,
  active,
  isResizing = false,
  onRunFallbackCommand,
  onOpenFileAtLine
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const isResizingRef = useRef(isResizing);
  isResizingRef.current = isResizing;
  const onOpenFileAtLineRef = useRef(onOpenFileAtLine);
  onOpenFileAtLineRef.current = onOpenFileAtLine;

  const [spawnAttempt, setSpawnAttempt] = useState(0);
  const [clearNonce, setClearNonce] = useState(0);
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
      // Ignore fit calls while pane is zero-sized or hidden.
    }
  }, [nativeSupported, sessionId]);

  // Mount xterm.js and attach/spawn the persistent native PTY session.
  // Never calls ptyKill on unmount so sessions stay alive across drawer collapse & tab switches.
  useEffect(() => {
    if (!nativeSupported) {
      return;
    }
    const container = hostRef.current;
    if (!container) {
      return;
    }

    let disposed = false;
    let resizeRaf = 0;
    const cleanups: Array<() => void> = [];
    setExitedCode(undefined);
    setSpawnError(null);

    void (async () => {
      const [{ Terminal: XtermTerminal }, { FitAddon: XtermFitAddon }, { WebLinksAddon: XtermWebLinksAddon }] =
        await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/addon-web-links')
        ]);
      if (disposed) {
        return;
      }

      const term = new XtermTerminal({
        fontFamily: '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace',
        fontSize: 12.5,
        lineHeight: 1.45,
        cursorBlink: true,
        cursorStyle: 'bar',
        scrollback: 5000,
        theme: buildXtermTheme(isDarkThemeActive())
      });

      const fitAddon = new XtermFitAddon();
      const webLinksAddon = new XtermWebLinksAddon((_event, uri) => {
        void openExternalUrl(uri).catch(() => undefined);
      });
      term.loadAddon(fitAddon);
      term.loadAddon(webLinksAddon);
      term.open(container);

      const pathLinkDisposable = term.registerLinkProvider(
        createTerminalPathLinkProvider(
          term,
          cwd,
          (filePath, line) => {
            onOpenFileAtLineRef.current?.(filePath, line);
          },
          (hint) => {
            if (disposed) {
              return;
            }
            if (hint) {
              container.title = `Cmd/Ctrl+Click: ${hint}`;
            } else {
              container.removeAttribute('title');
            }
          }
        )
      );

      termRef.current = term;
      fitRef.current = fitAddon;
      cleanups.push(() => {
        pathLinkDisposable.dispose();
        container.removeAttribute('title');
        term.dispose();
        if (termRef.current === term) {
          termRef.current = null;
        }
        if (fitRef.current === fitAddon) {
          fitRef.current = null;
        }
      });

      try {
        fitAddon.fit();
      } catch {
        // Container might still be settling during CSS grid transition.
      }

      // Keep xterm theme synced dynamically with Light/Dark toggle & OS appearance.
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
      cleanups.push(() => {
        themeObserver.disconnect();
        mediaQuery?.removeEventListener?.('change', syncTheme);
      });

      // ResizeObserver keeps PTY cols/rows matched without layout thrashing during drag resize.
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
      cleanups.push(() => resizeObserver.disconnect());

      const dataDisposable = term.onData((data) => {
        void ptyWrite(sessionId, data).catch(() => undefined);
      });
      cleanups.push(() => dataDisposable.dispose());

      const offOut = await listenPtyOutput((ev) => {
        if (!disposed && ev.sessionId === sessionId) {
          term.write(ev.data);
        }
      });
      if (disposed) {
        offOut();
        return;
      }
      cleanups.push(offOut);

      const offExit = await listenPtyExit((ev) => {
        if (!disposed && ev.sessionId === sessionId) {
          setExitedCode(ev.code);
        }
      });
      if (disposed) {
        offExit();
        return;
      }
      cleanups.push(offExit);

      try {
        const attach = await ptyAttachOrSpawn({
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
      for (let idx = cleanups.length - 1; idx >= 0; idx -= 1) {
        cleanups[idx]!();
      }
    };
    // Intentionally attach/respawn only on sessionId / cwd / explicit restart (never active or locale).
  }, [sessionId, cwd, nativeSupported, spawnAttempt, fitAndSyncPty]);

  // Pause per-pixel xterm FitAddon/ptyResize thrashing during live splitter drag; refit on release.
  useEffect(() => {
    if (!nativeSupported) {
      return;
    }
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
  }, [active, fitAndSyncPty, nativeSupported]);

  // Refit and focus cleanly whenever tab becomes visible or drag resize finishes.
  useEffect(() => {
    if (!nativeSupported || !active || isResizing) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      fitAndSyncPty();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, isResizing, fitAndSyncPty, nativeSupported]);

  const handleClear = useCallback(() => {
    if (nativeSupported) {
      termRef.current?.clear();
      termRef.current?.focus();
      return;
    }
    setClearNonce((prev) => prev + 1);
  }, [nativeSupported]);

  const handleRestart = useCallback(() => {
    if (nativeSupported) {
      setSpawnAttempt((prev) => prev + 1);
      return;
    }
    setExitedCode(undefined);
    setSpawnError(null);
    setClearNonce((prev) => prev + 1);
  }, [nativeSupported]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-code)]">
      <TerminalHeaderBar
        locale={locale}
        cwd={cwd}
        exitedCode={exitedCode}
        spawnError={spawnError}
        onClear={handleClear}
        onRestart={handleRestart}
      />

      {nativeSupported ? (
        <div
          ref={hostRef}
          data-testid="terminal-xterm-host"
          onClick={() => termRef.current?.focus()}
          className="fg-xterm-host min-h-0 flex-1 overflow-hidden px-3 py-2"
        />
      ) : (
        <TerminalFallbackView
          locale={locale}
          cwd={cwd}
          clearNonce={clearNonce}
          onRunFallbackCommand={onRunFallbackCommand}
          onOpenFileAtLine={onOpenFileAtLine}
        />
      )}
    </div>
  );
}
