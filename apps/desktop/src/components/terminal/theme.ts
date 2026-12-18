import type { ITheme } from '@xterm/xterm';

export function isDarkThemeActive(): boolean {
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

export function buildXtermTheme(dark: boolean): ITheme {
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

export function formatCwdShort(rawCwd: string): string {
  const normalized = rawCwd.trim().replace(/[\\/]+$/, '');
  if (!normalized || normalized === '.') {
    return '~';
  }
  const slashIdx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return slashIdx >= 0 ? normalized.slice(slashIdx + 1) || '~' : normalized;
}
