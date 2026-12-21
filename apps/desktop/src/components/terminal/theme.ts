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
      background: '#171512',
      foreground: '#F3EDE4',
      cursor: '#D98254',
      cursorAccent: '#171512',
      selectionBackground: 'rgba(223, 142, 98, 0.28)',
      black: '#1D1A17',
      red: '#F07B82',
      green: '#59C892',
      yellow: '#E5AD5B',
      blue: '#82C8D5',
      magenta: '#E7A480',
      cyan: '#82C8D5',
      white: '#E7D5C0',
      brightBlack: '#8B8175',
      brightRed: '#F59CA1',
      brightGreen: '#96D1A4',
      brightYellow: '#F0BC72',
      brightBlue: '#A4D8E2',
      brightMagenta: '#F0BD9F',
      brightCyan: '#A4D8E2',
      brightWhite: '#F3EDE4'
    };
  }
  return {
    background: '#F5F1EA',
    foreground: '#1C1915',
    cursor: '#B2522B',
    cursorAccent: '#F5F1EA',
    selectionBackground: 'rgba(178, 82, 43, 0.18)',
    black: '#1C1915',
    red: '#B91C3B',
    green: '#1A7548',
    yellow: '#9A540E',
    blue: '#0F6B7A',
    magenta: '#9F3E24',
    cyan: '#0F6B7A',
    white: '#EAE3D8',
    brightBlack: '#6B6256',
    brightRed: '#D42E4E',
    brightGreen: '#216A43',
    brightYellow: '#9A4A08',
    brightBlue: '#188091',
    brightMagenta: '#B2522B',
    brightCyan: '#188091',
    brightWhite: '#1C1915'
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
