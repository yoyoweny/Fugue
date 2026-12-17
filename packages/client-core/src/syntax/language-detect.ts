import type { SyntaxLanguage } from './types.js';

const KNOWN_SYNTAX_LANGUAGES = new Set<string>([
  'typescript',
  'javascript',
  'python',
  'rust',
  'go',
  'json',
  'css',
  'html',
  'yaml',
  'toml',
  'markdown',
  'shell',
  'sql',
  'plain'
]);

export function detectSyntaxLanguage(filePathOrLang?: string): SyntaxLanguage {
  if (!filePathOrLang) return 'plain';
  const clean = filePathOrLang.trim().toLowerCase();
  if (!clean) return 'plain';
  if (KNOWN_SYNTAX_LANGUAGES.has(clean)) return clean as SyntaxLanguage;

  const base = clean.split('/').pop() ?? clean;
  if (base === 'dockerfile' || base === 'makefile') return 'shell';
  if (base === '.env' || base.startsWith('.env.')) return 'shell';

  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1) : base;

  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
    case 'typescript':
    case 'kt':
    case 'kts':
    case 'kotlin':
    case 'swift':
    case 'java':
    case 'dart':
    case 'c':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'h':
    case 'hpp':
    case 'cs':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'javascript':
      return 'javascript';
    case 'py':
    case 'pyi':
    case 'python':
      return 'python';
    case 'rs':
    case 'rust':
      return 'rust';
    case 'go':
    case 'golang':
      return 'go';
    case 'json':
    case 'jsonc':
    case 'json5':
      return 'json';
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
    case 'vue':
    case 'svelte':
      return 'html';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
      return 'toml';
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'shell':
    case 'console':
      return 'shell';
    case 'sql':
      return 'sql';
    default:
      return 'plain';
  }
}

export function formatSyntaxLanguageLabel(langOrHint?: SyntaxLanguage | string): string {
  const raw = (langOrHint ?? '').trim().toLowerCase();
  switch (raw) {
    case 'tsx':
      return 'TSX';
    case 'jsx':
      return 'JSX';
    case 'kt':
    case 'kts':
    case 'kotlin':
      return 'Kotlin';
    case 'swift':
      return 'Swift';
    case 'java':
      return 'Java';
    case 'dart':
      return 'Dart';
    case 'c':
      return 'C';
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return 'C++';
    case 'cs':
      return 'C#';
    case 'mermaid':
      return 'Mermaid';
    case 'svg':
      return 'SVG';
    case 'diff':
    case 'patch':
      return 'Diff';
  }

  const lang = detectSyntaxLanguage(langOrHint);
  switch (lang) {
    case 'typescript':
      return 'TypeScript';
    case 'javascript':
      return 'JavaScript';
    case 'python':
      return 'Python';
    case 'rust':
      return 'Rust';
    case 'go':
      return 'Go';
    case 'json':
      return 'JSON';
    case 'css':
      return 'CSS';
    case 'html':
      return 'HTML';
    case 'yaml':
      return 'YAML';
    case 'toml':
      return 'TOML';
    case 'markdown':
      return 'Markdown';
    case 'shell':
      return 'Shell';
    case 'sql':
      return 'SQL';
    case 'plain':
    default:
      return raw ? raw : 'Plain Text';
  }
}
