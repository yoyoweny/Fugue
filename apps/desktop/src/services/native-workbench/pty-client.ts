import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc
} from '../desktop-bridge';
import {
  PTY_EXIT_EVENT,
  PTY_OUTPUT_EVENT,
  type NativeWorkbenchClientOptions,
  type PtyAttachResult,
  type PtyExitEvent,
  type PtyOutputEvent,
  type PtySpawnParams
} from './types';

function clampCols(cols?: number): number {
  if (typeof cols !== 'number' || !Number.isFinite(cols)) {
    return 80;
  }
  return Math.min(500, Math.max(20, Math.round(cols)));
}

function clampRows(rows?: number): number {
  if (typeof rows !== 'number' || !Number.isFinite(rows)) {
    return 24;
  }
  return Math.min(200, Math.max(5, Math.round(rows)));
}

function normalizePtyAttachResult(raw: unknown): PtyAttachResult {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return {
      attached: Boolean(rec.attached),
      bufferedOutput: typeof rec.bufferedOutput === 'string' ? rec.bufferedOutput : '',
      exitedCode: typeof rec.exitedCode === 'number' ? rec.exitedCode : null
    };
  }
  return { attached: false, bufferedOutput: '', exitedCode: null };
}

export function isNativePtySupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return (
    Boolean(bridge && typeof bridge.ptySpawn === 'function') ||
    Boolean(options.invokeTauri) ||
    hasLegacyTestIpcBridge()
  );
}

export async function ptySpawn(
  params: PtySpawnParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<PtyAttachResult> {
  const sessionId = params.sessionId.trim();
  const cwd = params.cwd.trim();
  if (!sessionId || !cwd) {
    throw new Error('ptySpawn requires non-empty sessionId and cwd.');
  }
  const payload = {
    sessionId,
    cwd,
    cols: clampCols(params.cols),
    rows: clampRows(params.rows),
    ...(params.forceRestart ? { forceRestart: true } : {})
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptySpawn === 'function') {
    return normalizePtyAttachResult(await bridge.ptySpawn(payload));
  }
  if (options.invokeTauri) {
    return normalizePtyAttachResult(await options.invokeTauri<PtyAttachResult | void>('pty_spawn', payload));
  }
  if (hasLegacyTestIpcBridge()) {
    return normalizePtyAttachResult(await invokeLegacyTestIpc<PtyAttachResult | void>('pty_spawn', payload));
  }
  return { attached: false, bufferedOutput: '', exitedCode: null };
}

export const ptyAttachOrSpawn = ptySpawn;

export async function ptyWrite(
  sessionId: string,
  data: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyWrite === 'function') {
    await bridge.ptyWrite(cleanSessionId, data);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_write', { sessionId: cleanSessionId, data });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_write', { sessionId: cleanSessionId, data });
  }
}

export async function ptyResize(
  sessionId: string,
  cols: number,
  rows: number,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const safeCols = clampCols(cols);
  const safeRows = clampRows(rows);
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyResize === 'function') {
    await bridge.ptyResize(cleanSessionId, safeCols, safeRows);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_resize', {
      sessionId: cleanSessionId,
      cols: safeCols,
      rows: safeRows
    });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_resize', {
      sessionId: cleanSessionId,
      cols: safeCols,
      rows: safeRows
    });
  }
}

export async function ptyKill(
  sessionId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKill === 'function') {
    await bridge.ptyKill(cleanSessionId);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_kill', { sessionId: cleanSessionId });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_kill', { sessionId: cleanSessionId });
  }
}

export async function ptyKillSessions(
  sessionIds: readonly string[],
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanIds = sessionIds.map((id) => id.trim()).filter((id) => id.length > 0);
  if (cleanIds.length === 0) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKillSessions === 'function') {
    await bridge.ptyKillSessions(cleanIds);
    return;
  }
  await Promise.all(cleanIds.map((id) => ptyKill(id, options).catch(() => undefined)));
}

export async function ptyKillPrefix(
  prefix: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanPrefix = prefix.trim();
  if (!cleanPrefix) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKillPrefix === 'function') {
    await bridge.ptyKillPrefix(cleanPrefix);
  }
}

export async function listenPtyOutput(
  listener: (event: PtyOutputEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const emit = (payload: PtyOutputEvent | undefined): void => {
    if (payload && typeof payload.sessionId === 'string' && typeof payload.data === 'string') {
      listener({ sessionId: payload.sessionId, data: payload.data });
    }
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onPtyOutput === 'function') {
    try {
      return bridge.onPtyOutput((payload) => emit(payload));
    } catch {
      return () => {};
    }
  }
  if (options.listenTauri) {
    try {
      return await options.listenTauri<PtyOutputEvent>(PTY_OUTPUT_EVENT, (event) =>
        emit(event?.payload)
      );
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function listenPtyExit(
  listener: (event: PtyExitEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const emit = (payload: PtyExitEvent | undefined): void => {
    if (payload && typeof payload.sessionId === 'string') {
      listener({
        sessionId: payload.sessionId,
        code: typeof payload.code === 'number' ? payload.code : null
      });
    }
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onPtyExit === 'function') {
    try {
      return bridge.onPtyExit((payload) => emit(payload));
    } catch {
      return () => {};
    }
  }
  if (options.listenTauri) {
    try {
      return await options.listenTauri<PtyExitEvent>(PTY_EXIT_EVENT, (event) =>
        emit(event?.payload)
      );
    } catch {
      return () => {};
    }
  }
  return () => {};
}
