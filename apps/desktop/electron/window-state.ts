import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { screen, type BrowserWindow, type Rectangle } from 'electron';
import { resolvePersistentDataDir } from './paths';

const WINDOW_STATE_FILE = 'window-state.json';
const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 1024;
const MIN_HEIGHT = 680;
const MIN_VISIBLE_OVERLAP_W = 120;
const MIN_VISIBLE_OVERLAP_H = 80;
const SAVE_DEBOUNCE_MS = 250;

export interface PersistedWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
  isFullScreen: boolean;
}

function resolveWindowStatePath(): string {
  return path.join(resolvePersistentDataDir(), WINDOW_STATE_FILE);
}

function intersectsDisplayWorkArea(bounds: Rectangle, workArea: Rectangle): boolean {
  const overlapX =
    Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
    Math.max(bounds.x, workArea.x);
  const overlapY =
    Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
    Math.max(bounds.y, workArea.y);
  return overlapX >= MIN_VISIBLE_OVERLAP_W && overlapY >= MIN_VISIBLE_OVERLAP_H;
}

function clampBoundsToWorkArea(bounds: Rectangle, workArea: Rectangle): Rectangle {
  const width = Math.max(MIN_WIDTH, Math.min(bounds.width, workArea.width));
  const height = Math.max(MIN_HEIGHT, Math.min(bounds.height, workArea.height));
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  const x = Math.max(workArea.x, Math.min(bounds.x, maxX));
  const y = Math.max(workArea.y, Math.min(bounds.y, maxY));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/**
 * Loads the last persisted Electron main window bounds and validates them against currently
 * connected displays (`screen.getAllDisplays()`) so unplugging external monitors never strands
 * the window off-screen.
 */
export function loadValidatedWindowState(): PersistedWindowState {
  const fallback: PersistedWindowState = {
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    isMaximized: false,
    isFullScreen: false
  };

  try {
    const filePath = resolveWindowStatePath();
    if (!existsSync(filePath)) {
      return fallback;
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedWindowState>;
    if (!raw || typeof raw !== 'object') {
      return fallback;
    }

    const width =
      typeof raw.width === 'number' && Number.isFinite(raw.width)
        ? Math.max(MIN_WIDTH, Math.round(raw.width))
        : DEFAULT_WIDTH;
    const height =
      typeof raw.height === 'number' && Number.isFinite(raw.height)
        ? Math.max(MIN_HEIGHT, Math.round(raw.height))
        : DEFAULT_HEIGHT;
    const isMaximized = Boolean(raw.isMaximized);
    const isFullScreen = Boolean(raw.isFullScreen);

    const hasPos =
      typeof raw.x === 'number' &&
      Number.isFinite(raw.x) &&
      typeof raw.y === 'number' &&
      Number.isFinite(raw.y);

    const displays = screen.getAllDisplays();
    if (!hasPos || displays.length === 0) {
      const primaryWork = displays[0]?.workArea;
      return {
        width: primaryWork ? Math.max(MIN_WIDTH, Math.min(width, primaryWork.width)) : width,
        height: primaryWork ? Math.max(MIN_HEIGHT, Math.min(height, primaryWork.height)) : height,
        isMaximized,
        isFullScreen
      };
    }

    const candidate: Rectangle = {
      x: Math.round(raw.x as number),
      y: Math.round(raw.y as number),
      width,
      height
    };

    const matchingDisplay = displays.find((d) =>
      intersectsDisplayWorkArea(candidate, d.workArea)
    );
    if (!matchingDisplay) {
      const primary = screen.getPrimaryDisplay().workArea;
      return {
        width: Math.max(MIN_WIDTH, Math.min(width, primary.width)),
        height: Math.max(MIN_HEIGHT, Math.min(height, primary.height)),
        isMaximized,
        isFullScreen
      };
    }

    const clamped = clampBoundsToWorkArea(candidate, matchingDisplay.workArea);
    return {
      x: clamped.x,
      y: clamped.y,
      width: clamped.width,
      height: clamped.height,
      isMaximized,
      isFullScreen
    };
  } catch {
    return fallback;
  }
}

function writeWindowStateSync(state: PersistedWindowState): void {
  try {
    const filePath = resolveWindowStatePath();
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal: never block window lifecycle on disk persistence errors.
  }
}

/**
 * Tracks window move/resize/maximize/fullscreen changes (debounced 250ms) and flushes
 * synchronously on close so the next app launch restores exact screen geometry.
 */
export function trackWindowState(win: BrowserWindow, initial: PersistedWindowState): () => void {
  let normalBounds: Rectangle = {
    x: initial.x ?? 0,
    y: initial.y ?? 0,
    width: initial.width,
    height: initial.height
  };
  let hasNormalPosition = initial.x !== undefined && initial.y !== undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const captureCurrentState = (): PersistedWindowState => {
    const isFullScreen = !win.isDestroyed() && win.isFullScreen();
    const isMaximized = !win.isDestroyed() && !isFullScreen && win.isMaximized();
    if (!win.isDestroyed() && !isMaximized && !isFullScreen && !win.isMinimized()) {
      const bounds = win.getBounds();
      if (bounds.width >= MIN_WIDTH && bounds.height >= MIN_HEIGHT) {
        normalBounds = bounds;
        hasNormalPosition = true;
      }
    }
    return {
      ...(hasNormalPosition ? { x: normalBounds.x, y: normalBounds.y } : {}),
      width: Math.max(MIN_WIDTH, normalBounds.width),
      height: Math.max(MIN_HEIGHT, normalBounds.height),
      isMaximized,
      isFullScreen
    };
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (win.isDestroyed()) {
      return;
    }
    writeWindowStateSync(captureCurrentState());
  };

  const scheduleSave = () => {
    if (win.isDestroyed()) {
      return;
    }
    captureCurrentState();
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (!win.isDestroyed()) {
        writeWindowStateSync(captureCurrentState());
      }
    }, SAVE_DEBOUNCE_MS);
  };

  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', scheduleSave);
  win.on('unmaximize', scheduleSave);
  win.on('enter-full-screen', scheduleSave);
  win.on('leave-full-screen', scheduleSave);
  win.on('close', flush);

  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!win.isDestroyed()) {
      win.removeListener('resize', scheduleSave);
      win.removeListener('move', scheduleSave);
      win.removeListener('maximize', scheduleSave);
      win.removeListener('unmaximize', scheduleSave);
      win.removeListener('enter-full-screen', scheduleSave);
      win.removeListener('leave-full-screen', scheduleSave);
      win.removeListener('close', flush);
    }
  };
}
