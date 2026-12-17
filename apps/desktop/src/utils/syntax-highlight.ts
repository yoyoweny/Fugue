import type { SyntaxTokenType } from '@fugue/client-core';

export {
  detectSyntaxLanguage,
  formatSyntaxLanguageLabel,
  tokenizeCodeBlock,
  tokenizeCodeLine,
  tokenizeCodeLineStateful,
  tokenizeCodeLines,
  tokenizeSingleLine,
  type MultilineSyntaxState,
  type SyntaxLanguage,
  type SyntaxToken,
  type SyntaxTokenType
} from '@fugue/client-core';

export const SYNTAX_TOKEN_CLASS: Record<SyntaxTokenType, string> = {
  keyword: 'text-[var(--syn-keyword)]',
  string: 'text-[var(--syn-string)]',
  number: 'text-[var(--syn-number)]',
  comment: 'text-[var(--syn-comment)]',
  fn: 'text-[var(--syn-fn)]',
  type: 'text-[var(--syn-type)]',
  prop: 'text-[var(--syn-prop)]',
  op: 'text-[var(--syn-op)]',
  plain: 'text-[var(--ink-primary)]'
};
