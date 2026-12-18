import { FileCode, FileText } from '@phosphor-icons/react';
import {
  SYNTAX_TOKEN_CLASS,
  tokenizeSingleLine,
  type SyntaxLanguage
} from '../../utils/syntax-highlight';
import { fileIconColorClass } from './workbench-utils';

export function renderFileGlyph(fileName: string, size = 13) {
  const color = fileIconColorClass(fileName);
  const lower = fileName.toLowerCase();
  const isDoc =
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.log');
  if (isDoc) {
    return (
      <FileText size={size} weight="regular" className={`shrink-0 ${color}`} aria-hidden="true" />
    );
  }
  return (
    <FileCode size={size} weight="regular" className={`shrink-0 ${color}`} aria-hidden="true" />
  );
}

export function renderSyntaxTokens(line: string, lang: SyntaxLanguage) {
  const tokens = tokenizeSingleLine(line, lang);
  if (tokens.length === 0) {
    return ' ';
  }
  return tokens.map((tok, idx) => (
    <span key={idx} className={SYNTAX_TOKEN_CLASS[tok.type]}>
      {tok.text}
    </span>
  ));
}
