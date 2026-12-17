/**
 * Pure TypeScript zero-dependency Markdown AST & LaTeX Unicode prettifier for Fugue Go v0.8 (§6.2).
 * Zero `react-native` / `expo-*` imports so FlatList renders natively at 120fps and Node Vitest can unit-test directly.
 */

export type InlineSpan =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string; children: InlineSpan[] }
  | { type: 'italic'; text: string; children: InlineSpan[] }
  | { type: 'strikethrough'; text: string; children: InlineSpan[] }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; url: string; children: InlineSpan[] }
  | { type: 'math_inline'; expression: string; text: string };

export type MarkdownTableAlignment = 'left' | 'center' | 'right';

export interface MarkdownHeadingNode {
  type: 'heading';
  level: 1 | 2 | 3;
  rawLevel: 1 | 2 | 3 | 4 | 5 | 6;
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownParagraphNode {
  type: 'paragraph';
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownCodeBlockNode {
  type: 'code_block';
  language: string;
  code: string;
  lineCount: number;
}

export interface MarkdownListItem {
  spans: InlineSpan[];
  text: string;
  checked?: boolean;
  depth: 1 | 2 | 3;
  items: MarkdownListItem[];
}

export interface MarkdownListNode {
  type: 'list';
  ordered: boolean;
  start: number;
  items: MarkdownListItem[];
}

export interface MarkdownBlockquoteNode {
  type: 'blockquote';
  lines: InlineSpan[][];
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownTableNode {
  type: 'table';
  headers: InlineSpan[][];
  alignments: MarkdownTableAlignment[];
  numericColumns: boolean[];
  rows: InlineSpan[][][];
}

export interface MarkdownMathBlockNode {
  type: 'math_block';
  expression: string;
  prettified: string;
}

export interface MarkdownThematicBreakNode {
  type: 'thematic_break';
}

export type MarkdownBlockNode =
  | MarkdownHeadingNode
  | MarkdownParagraphNode
  | MarkdownCodeBlockNode
  | MarkdownListNode
  | MarkdownBlockquoteNode
  | MarkdownTableNode
  | MarkdownMathBlockNode
  | MarkdownThematicBreakNode;

const LATEX_SYMBOL_MAP: Readonly<Record<string, string>> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'ϕ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  mp: '∓',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  sum: '∑',
  prod: '∏',
  int: '∫',
  oint: '∮',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  land: '∧',
  lor: '∨',
  oplus: '⊕',
  otimes: '⊗',
  perp: '⊥',
  parallel: '∥',
  angle: '∠',
  degree: '°',
  circ: '∘',
  bullet: '•',
  star: '⋆',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  gets: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  iff: '⇔',
  mapsto: '↦',
  uparrow: '↑',
  downarrow: '↓',
  dots: '…',
  ldots: '…',
  cdots: '⋯',
  vdots: '⋮',
  ell: 'ℓ',
  hbar: 'ℏ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ'
};

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  T: 'ᵀ'
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ'
};

function convertScriptChars(
  raw: string,
  table: Readonly<Record<string, string>>,
  prefix: '^' | '_'
): string {
  const clean = raw.trim();
  if (!clean) return '';
  let mapped = '';
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === undefined) continue;
    const sub = table[ch];
    if (!sub) {
      return clean.length === 1 ? `${prefix}${clean}` : `${prefix}(${clean})`;
    }
    mapped += sub;
  }
  return mapped;
}

/**
 * Converts common LaTeX inline/display formulas into crisp Unicode mathematical typography (§6.2).
 */
export function prettifyLatexMath(expr: string): string {
  let out = expr.trim();
  if (!out) return '';

  // Remove sizing modifiers & spacing commands
  out = out
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '')
    .replace(/\\(?:,|;|:|!|quad|qquad)\b/g, ' ')
    .replace(/\\(?:text|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\{([^{}]*)\}/g, '$1');

  // Fractions: \frac{a}{b} (iterate twice for shallow nesting)
  for (let pass = 0; pass < 2; pass += 1) {
    out = out.replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_m, num: string, den: string) => {
      const n = num.trim();
      const d = den.trim();
      const nWrap = /[+\-\s]/.test(n) && n.length > 1 ? `(${n})` : n;
      const dWrap = /[+\-*/\s]/.test(d) && d.length > 1 ? `(${d})` : d;
      return `${nWrap}/${dWrap}`;
    });
  }

  // Roots: \sqrt[n]{x} and \sqrt{x}
  out = out.replace(/\\sqrt\[([^\]]+)\]\{([^{}]*)\}/g, (_m, deg: string, body: string) => {
    const sup = convertScriptChars(deg, SUPERSCRIPT_MAP, '^');
    const b = body.trim();
    return b.length <= 2 ? `${sup}√${b}` : `${sup}√(${b})`;
  });
  out = out.replace(/\\sqrt\{([^{}]*)\}/g, (_m, body: string) => {
    const b = body.trim();
    return b.length <= 2 && !/[+\-\s]/.test(b) ? `√${b}` : `√(${b})`;
  });

  // Replace named LaTeX symbols (\alpha, \leq, \rightarrow, etc.)
  out = out.replace(/\\([A-Za-z]+)/g, (full, cmd: string) => {
    const mapped = LATEX_SYMBOL_MAP[cmd];
    return mapped ?? full;
  });

  // Escaped braces \{ \}
  out = out.replace(/\\([{}%_#$&])/g, '$1');

  // Superscripts & subscripts: ^{...}, ^x, _{...}, _x
  out = out.replace(/\^\{([^{}]*)\}/g, (_m, inner: string) =>
    convertScriptChars(inner, SUPERSCRIPT_MAP, '^')
  );
  out = out.replace(/\^([0-9+\-niT])/g, (_m, ch: string) =>
    convertScriptChars(ch, SUPERSCRIPT_MAP, '^')
  );
  out = out.replace(/_\{([^{}]*)\}/g, (_m, inner: string) =>
    convertScriptChars(inner, SUBSCRIPT_MAP, '_')
  );
  out = out.replace(/_([0-9+\-aehijklmnoprstuvx])/g, (_m, ch: string) =>
    convertScriptChars(ch, SUBSCRIPT_MAP, '_')
  );

  // Strip remaining grouping braces
  out = out.replace(/[{}]/g, '');

  return out.replace(/[ \t]+/g, ' ').trim();
}

export function flattenInlineSpans(spans: readonly InlineSpan[]): string {
  let out = '';
  for (const span of spans) {
    out += span.text;
  }
  return out;
}

function pushTextSpan(spans: InlineSpan[], text: string): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    spans.push({ type: 'text', text });
  }
}

function isAsciiWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9')
  );
}

function findBalancedLinkTarget(
  src: string,
  openParenIdx: number
): { url: string; nextIndex: number } | null {
  if (src[openParenIdx] !== '(') return null;
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const rawInner = src.slice(openParenIdx + 1, i).trim();
        // Strip optional title `[text](https://example.com "Title")`
        const titleSplit = /^(\S+)(?:\s+["'(].*["')])?$/.exec(rawInner);
        const url = (titleSplit?.[1] ?? rawInner).trim();
        return { url, nextIndex: i + 1 };
      }
    } else if (ch === '\n') {
      return null;
    }
    i += 1;
  }
  return null;
}

function findClosingBracket(src: string, openBracketIdx: number): number {
  let depth = 1;
  let i = openBracketIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const closeTick = src.indexOf('`', i + 1);
      if (closeTick > i) {
        i = closeTick + 1;
        continue;
      }
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function findInlineMathDollarEnd(src: string, openDollarIdx: number): number {
  const afterOpen = src[openDollarIdx + 1];
  if (!afterOpen || afterOpen === '$' || afterOpen === ' ' || afterOpen === '\t' || afterOpen === '\n') {
    return -1;
  }
  let i = openDollarIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '`') {
      return -1;
    }
    if (ch === '$') {
      const beforeClose = src[i - 1];
      const afterClose = src[i + 1];
      if (beforeClose === ' ' || beforeClose === '\t') {
        return -1;
      }
      // Avoid currency range false positives like `$10 and $20` or `$100`
      if (afterClose && afterClose >= '0' && afterClose <= '9') {
        return -1;
      }
      const expr = src.slice(openDollarIdx + 1, i);
      if (/^\d+(?:[.,]\d+)*$/.test(expr)) {
        return -1;
      }
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Parses inline Markdown spans: `text`, `bold`, `italic`, `strikethrough`, `code`, `link`, `math_inline`.
 */
export function parseInlineMarkdown(source: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i] ?? '';

    // 1. Backslash escape (`\*`, `\_`, `\$`, `\[`, etc.) or `\( ... \)` inline LaTeX
    if (ch === '\\') {
      const next = source[i + 1];
      if (next === '(') {
        const closeMath = source.indexOf('\\)', i + 2);
        if (closeMath > i + 2) {
          const expression = source.slice(i + 2, closeMath).trim();
          if (expression) {
            spans.push({
              type: 'math_inline',
              expression,
              text: prettifyLatexMath(expression)
            });
            i = closeMath + 2;
            continue;
          }
        }
      }
      if (next !== undefined && '\\`*_{}[]()#+-.!|~$'.includes(next)) {
        pushTextSpan(spans, next);
        i += 2;
        continue;
      }
      pushTextSpan(spans, '\\');
      i += 1;
      continue;
    }

    // 2. Inline code span (`code` or `` `code` ``)
    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < len && source[i + tickCount] === '`') {
        tickCount += 1;
      }
      const fence = '`'.repeat(tickCount);
      const closeIdx = source.indexOf(fence, i + tickCount);
      if (closeIdx >= 0) {
        let rawCode = source.slice(i + tickCount, closeIdx);
        if (
          rawCode.length >= 2 &&
          rawCode.startsWith(' ') &&
          rawCode.endsWith(' ') &&
          rawCode.trim().length > 0
        ) {
          rawCode = rawCode.slice(1, -1);
        }
        spans.push({ type: 'code', text: rawCode });
        i = closeIdx + tickCount;
        continue;
      }
      pushTextSpan(spans, fence);
      i += tickCount;
      continue;
    }

    // 3. Inline math `$...$`
    if (ch === '$' && source[i + 1] !== '$' && !isAsciiWordChar(source[i - 1])) {
      const closeDollar = findInlineMathDollarEnd(source, i);
      if (closeDollar > i + 1) {
        const expression = source.slice(i + 1, closeDollar).trim();
        spans.push({
          type: 'math_inline',
          expression,
          text: prettifyLatexMath(expression)
        });
        i = closeDollar + 1;
        continue;
      }
    }

    // 4. Link `[label](url)` (or image `![alt](url)` degraded cleanly to link/alt)
    if (ch === '[' || (ch === '!' && source[i + 1] === '[')) {
      const isImage = ch === '!';
      const bracketStart = isImage ? i + 1 : i;
      const closeBracket = findClosingBracket(source, bracketStart);
      if (closeBracket > bracketStart && source[closeBracket + 1] === '(') {
        const target = findBalancedLinkTarget(source, closeBracket + 1);
        if (target && target.url) {
          const rawLabel = source.slice(bracketStart + 1, closeBracket);
          const children = parseInlineMarkdown(rawLabel || target.url);
          const text = flattenInlineSpans(children) || target.url;
          spans.push({
            type: 'link',
            text,
            url: target.url,
            children
          });
          i = target.nextIndex;
          continue;
        }
      }
    }

    // 5. Strikethrough `~~...~~`
    if (ch === '~' && source[i + 1] === '~' && source[i + 2] !== '~') {
      const closeStrike = source.indexOf('~~', i + 2);
      if (closeStrike > i + 2) {
        const inner = source.slice(i + 2, closeStrike);
        const children = parseInlineMarkdown(inner);
        spans.push({
          type: 'strikethrough',
          text: flattenInlineSpans(children),
          children
        });
        i = closeStrike + 2;
        continue;
      }
    }

    // 6. Bold `**...**` or `__...__`
    if (
      (ch === '*' && source[i + 1] === '*') ||
      (ch === '_' && source[i + 1] === '_' && !isAsciiWordChar(source[i - 1]))
    ) {
      const marker = ch === '*' ? '**' : '__';
      let searchFrom = i + 2;
      let closeBold = -1;
      while (searchFrom < len) {
        const candidate = source.indexOf(marker, searchFrom);
        if (candidate < 0) break;
        if (source[candidate - 1] !== '\\') {
          if (marker === '**' || !isAsciiWordChar(source[candidate + 2])) {
            closeBold = candidate;
            break;
          }
        }
        searchFrom = candidate + 2;
      }
      if (closeBold > i + 2) {
        const inner = source.slice(i + 2, closeBold);
        const children = parseInlineMarkdown(inner);
        spans.push({
          type: 'bold',
          text: flattenInlineSpans(children),
          children
        });
        i = closeBold + 2;
        continue;
      }
    }

    // 7. Italic `*...*` or `_..._` (respecting snake_case word boundaries for `_`)
    if (
      (ch === '*' && source[i + 1] !== '*' && source[i + 1] !== ' ') ||
      (ch === '_' &&
        source[i + 1] !== '_' &&
        source[i + 1] !== ' ' &&
        !isAsciiWordChar(source[i - 1]))
    ) {
      const marker = ch;
      let j = i + 1;
      let closeItalic = -1;
      while (j < len) {
        const c = source[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '`') {
          const closeTick = source.indexOf('`', j + 1);
          if (closeTick > j) {
            j = closeTick + 1;
            continue;
          }
        }
        if (c === marker && source[j - 1] !== ' ' && source[j + 1] !== marker) {
          if (marker === '*' || !isAsciiWordChar(source[j + 1])) {
            closeItalic = j;
            break;
          }
        }
        j += 1;
      }
      if (closeItalic > i + 1) {
        const inner = source.slice(i + 1, closeItalic);
        const children = parseInlineMarkdown(inner);
        spans.push({
          type: 'italic',
          text: flattenInlineSpans(children),
          children
        });
        i = closeItalic + 1;
        continue;
      }
    }

    pushTextSpan(spans, ch);
    i += 1;
  }

  return spans;
}

function expandLeadingTabs(line: string): string {
  let i = 0;
  let prefix = '';
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ') {
      prefix += ' ';
      i += 1;
    } else if (ch === '\t') {
      prefix += '  ';
      i += 1;
    } else {
      break;
    }
  }
  return prefix + line.slice(i);
}

function isThematicBreakLine(line: string): boolean {
  return /^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/.test(line);
}

function matchFenceOpen(line: string): { fenceChar: '`' | '~'; fenceLen: number; language: string } | null {
  const m = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const seq = m[1] ?? '';
  const info = (m[2] ?? '').trim();
  const firstChar = seq[0];
  if (firstChar !== '`' && firstChar !== '~') return null;
  // CommonMark: backtick fence info string cannot contain backticks
  if (firstChar === '`' && info.includes('`')) return null;
  const langToken = info.split(/\s+/)[0] ?? '';
  return {
    fenceChar: firstChar,
    fenceLen: seq.length,
    language: langToken
  };
}

function isFenceClose(line: string, fenceChar: '`' | '~', minLen: number): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!m) return false;
  const seq = m[1] ?? '';
  return seq[0] === fenceChar && seq.length >= minLen;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableDelimiterRow(line: string | undefined): MarkdownTableAlignment[] | null {
  if (!line || !line.includes('|')) return null;
  const cells = splitTableCells(line);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlignment[] = [];
  for (const raw of cells) {
    const c = raw.trim();
    if (!/^:?-{1,}:?$/.test(c)) {
      return null;
    }
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) {
      alignments.push('center');
    } else if (right) {
      alignments.push('right');
    } else {
      alignments.push('left');
    }
  }
  return alignments;
}

function isTableStartAt(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine || !delimLine || !headerLine.includes('|')) {
    return false;
  }
  const alignments = parseTableDelimiterRow(delimLine);
  if (!alignments) return false;
  const headerCells = splitTableCells(headerLine);
  return headerCells.length === alignments.length && headerCells.length >= 1;
}

function detectNumericTableColumns(
  colCount: number,
  rows: readonly InlineSpan[][][]
): boolean[] {
  const numericPattern =
    /^[+-]?[$€£¥]?\d[\d,.]*(?:\s*(?:%|k|M|B|G|TB|MB|KB|ms|s|pt|px|dp|tok|x))?$/i;
  const result: boolean[] = [];

  for (let col = 0; col < colCount; col += 1) {
    let nonEmptyCount = 0;
    let allNumeric = true;
    for (const row of rows) {
      const cell = row[col];
      if (!cell) continue;
      const plain = flattenInlineSpans(cell).trim();
      if (!plain || plain === '-' || plain === '—' || plain.toLowerCase() === 'n/a') {
        continue;
      }
      nonEmptyCount += 1;
      if (!numericPattern.test(plain)) {
        allNumeric = false;
        break;
      }
    }
    result.push(nonEmptyCount > 0 && allNumeric);
  }
  return result;
}

interface ParsedRawListLine {
  indent: number;
  ordered: boolean;
  orderNumber: number;
  content: string;
}

function matchListLine(rawLine: string): ParsedRawListLine | null {
  if (isThematicBreakLine(rawLine)) return null;
  const expanded = expandLeadingTabs(rawLine);
  const unordered = /^(\s*)([-*+])\s+(.*)$/.exec(expanded);
  if (unordered) {
    return {
      indent: (unordered[1] ?? '').length,
      ordered: false,
      orderNumber: 1,
      content: unordered[3] ?? ''
    };
  }
  const ordered = /^(\s*)(\d{1,9})[.)]\s+(.*)$/.exec(expanded);
  if (ordered) {
    const parsedNum = Number.parseInt(ordered[2] ?? '1', 10);
    return {
      indent: (ordered[1] ?? '').length,
      ordered: true,
      orderNumber: Number.isFinite(parsedNum) ? parsedNum : 1,
      content: ordered[3] ?? ''
    };
  }
  return null;
}

function extractTaskCheckbox(content: string): { checked?: boolean; cleanContent: string } {
  const taskMatch = /^\[([ xX])\](\s+.*|$)/.exec(content);
  if (!taskMatch) {
    return { cleanContent: content };
  }
  const box = (taskMatch[1] ?? ' ').toLowerCase();
  const rest = (taskMatch[2] ?? '').replace(/^\s+/, '');
  return {
    checked: box === 'x',
    cleanContent: rest
  };
}

function isSpecialBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined) return false;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceOpen(line)) return true;
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) return true;
  if (/^ {0,3}#{1,6}(?:\s|$)/.test(line)) return true;
  if (isThematicBreakLine(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (isTableStartAt(lines, index)) return true;
  if (matchListLine(line)) return true;
  return false;
}

/**
 * Parses a full or live-streaming Markdown document into a flat-list friendly AST (§6.2).
 */
export function parseMarkdownAst(markdown: string): MarkdownBlockNode[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    // 1. Blank lines
    if (!trimmed) {
      i += 1;
      continue;
    }

    // 2. Fenced Code Block (``` or ~~~, streaming-tolerant unclosed fences)
    const fence = matchFenceOpen(line);
    if (fence) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        if (isFenceClose(cur, fence.fenceChar, fence.fenceLen)) {
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }
      const code = codeLines.join('\n');
      blocks.push({
        type: 'code_block',
        language: fence.language,
        code,
        lineCount: codeLines.length
      });
      continue;
    }

    // 3. Display Math Block (`$$...$$` or `\[...\]`, single-line or multi-line, streaming-tolerant)
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const openSeq = trimmed.startsWith('$$') ? '$$' : '\\[';
      const closeSeq = openSeq === '$$' ? '$$' : '\\]';
      if (
        trimmed.length >= openSeq.length + closeSeq.length &&
        trimmed.endsWith(closeSeq) &&
        trimmed !== openSeq
      ) {
        const expression = trimmed.slice(openSeq.length, -closeSeq.length).trim();
        blocks.push({
          type: 'math_block',
          expression,
          prettified: prettifyLatexMath(expression)
        });
        i += 1;
        continue;
      }
      const mathLines: string[] = [];
      const firstLineRemainder = trimmed.slice(openSeq.length).trim();
      if (firstLineRemainder) {
        mathLines.push(firstLineRemainder);
      }
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        const curTrim = cur.trim();
        if (curTrim === closeSeq) {
          i += 1;
          break;
        }
        if (curTrim.endsWith(closeSeq)) {
          const beforeClose = curTrim.slice(0, -closeSeq.length).trim();
          if (beforeClose) {
            mathLines.push(beforeClose);
          }
          i += 1;
          break;
        }
        mathLines.push(cur);
        i += 1;
      }
      const expression = mathLines.join('\n').trim();
      blocks.push({
        type: 'math_block',
        expression,
        prettified: prettifyLatexMath(expression)
      });
      continue;
    }

    // 4. ATX Heading (`#` .. `######`, mapped to visual levels 1 | 2 | 3)
    const headingMatch = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(line);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? '#';
      const rawLevel = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      const level: 1 | 2 | 3 = rawLevel === 1 ? 1 : rawLevel === 2 ? 2 : 3;
      const rawHeadingText = (headingMatch[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      const spans = parseInlineMarkdown(rawHeadingText);
      blocks.push({
        type: 'heading',
        level,
        rawLevel,
        spans,
        text: flattenInlineSpans(spans)
      });
      i += 1;
      continue;
    }

    // 5. Thematic Break (`---`, `***`, `___`)
    if (isThematicBreakLine(line)) {
      blocks.push({ type: 'thematic_break' });
      i += 1;
      continue;
    }

    // 6. GFM Table
    if (isTableStartAt(lines, i)) {
      const headerLine = lines[i] ?? '';
      const delimLine = lines[i + 1] ?? '';
      const alignments = parseTableDelimiterRow(delimLine) ?? [];
      const colCount = alignments.length;
      const rawHeaders = splitTableCells(headerLine);
      const headers: InlineSpan[][] = [];
      for (let c = 0; c < colCount; c += 1) {
        headers.push(parseInlineMarkdown(rawHeaders[c] ?? ''));
      }
      i += 2;

      const rows: InlineSpan[][][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        const rowTrim = rowLine.trim();
        if (
          !rowTrim ||
          !rowTrim.includes('|') ||
          matchFenceOpen(rowLine) !== null ||
          /^ {0,3}#{1,6}(?:\s|$)/.test(rowLine) ||
          isThematicBreakLine(rowLine) ||
          /^ {0,3}>/.test(rowLine)
        ) {
          break;
        }
        const rawCells = splitTableCells(rowLine);
        const parsedRow: InlineSpan[][] = [];
        for (let c = 0; c < colCount; c += 1) {
          parsedRow.push(parseInlineMarkdown(rawCells[c] ?? ''));
        }
        rows.push(parsedRow);
        i += 1;
      }

      blocks.push({
        type: 'table',
        headers,
        alignments,
        numericColumns: detectNumericTableColumns(colCount, rows),
        rows
      });
      continue;
    }

    // 7. Blockquote (`> ...`)
    if (/^ {0,3}>/.test(line)) {
      const quoteRawLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        const qMatch = /^ {0,3}>\s?(.*)$/.exec(cur);
        if (!qMatch) break;
        quoteRawLines.push(qMatch[1] ?? '');
        i += 1;
      }
      const parsedLines = quoteRawLines.map((ql) => parseInlineMarkdown(ql));
      const combinedSpans: InlineSpan[] = [];
      parsedLines.forEach((lineSpans, idx) => {
        if (idx > 0) {
          pushTextSpan(combinedSpans, '\n');
        }
        for (const sp of lineSpans) {
          if (sp.type === 'text') {
            pushTextSpan(combinedSpans, sp.text);
          } else {
            combinedSpans.push(sp);
          }
        }
      });
      blocks.push({
        type: 'blockquote',
        lines: parsedLines,
        spans: combinedSpans,
        text: flattenInlineSpans(combinedSpans)
      });
      continue;
    }

    // 8. List (Ordered, Unordered, Task `[x]/[ ]`, up to 3 nesting levels)
    const firstListItem = matchListLine(line);
    if (firstListItem) {
      const rootOrdered = firstListItem.ordered;
      const rootStart = firstListItem.ordered ? firstListItem.orderNumber : 1;
      const baseIndent = firstListItem.indent;
      let level2Indent: number | null = null;
      const rootItems: MarkdownListItem[] = [];
      let lastCreatedItem: MarkdownListItem | null = null;

      while (i < lines.length) {
        const curLine = lines[i] ?? '';
        const curTrim = curLine.trim();

        if (!curTrim) {
          const peekNext = lines[i + 1];
          const nextMatch = peekNext !== undefined ? matchListLine(peekNext) : null;
          if (
            nextMatch &&
            (nextMatch.indent > baseIndent || nextMatch.ordered === rootOrdered)
          ) {
            i += 1;
            continue;
          }
          break;
        }

        const matched = matchListLine(curLine);
        if (matched) {
          // If a new root-level list of opposite ordered/unordered type starts, close current list
          if (
            matched.indent <= baseIndent &&
            rootItems.length > 0 &&
            matched.ordered !== rootOrdered
          ) {
            break;
          }

          let depth: 1 | 2 | 3 = 1;
          if (matched.indent >= baseIndent + 2) {
            if (level2Indent === null || matched.indent < level2Indent) {
              level2Indent = matched.indent;
            }
            depth = matched.indent >= level2Indent + 2 ? 3 : 2;
          }

          const { checked, cleanContent } = extractTaskCheckbox(matched.content);
          const spans = parseInlineMarkdown(cleanContent);
          const item: MarkdownListItem = {
            spans,
            text: flattenInlineSpans(spans),
            ...(checked !== undefined ? { checked } : {}),
            depth,
            items: []
          };

          if (depth === 1 || rootItems.length === 0) {
            item.depth = 1;
            rootItems.push(item);
          } else if (depth === 2) {
            const parentRoot = rootItems[rootItems.length - 1];
            if (parentRoot) {
              parentRoot.items.push(item);
            } else {
              item.depth = 1;
              rootItems.push(item);
            }
          } else {
            const parentRoot = rootItems[rootItems.length - 1];
            const parentLevel2 = parentRoot?.items[parentRoot.items.length - 1];
            if (parentLevel2) {
              parentLevel2.items.push(item);
            } else if (parentRoot) {
              item.depth = 2;
              parentRoot.items.push(item);
            } else {
              item.depth = 1;
              rootItems.push(item);
            }
          }

          lastCreatedItem = item;
          i += 1;
          continue;
        }

        // Indented continuation line belonging to the most recent list item
        const expandedCur = expandLeadingTabs(curLine);
        const leadingSpaces = expandedCur.length - expandedCur.trimStart().length;
        if (
          leadingSpaces >= baseIndent + 2 &&
          lastCreatedItem !== null &&
          !isSpecialBlockStart(lines, i)
        ) {
          const extraSpans = parseInlineMarkdown(curTrim);
          pushTextSpan(lastCreatedItem.spans, ' ');
          for (const sp of extraSpans) {
            if (sp.type === 'text') {
              pushTextSpan(lastCreatedItem.spans, sp.text);
            } else {
              lastCreatedItem.spans.push(sp);
            }
          }
          lastCreatedItem.text = flattenInlineSpans(lastCreatedItem.spans);
          i += 1;
          continue;
        }

        break;
      }

      blocks.push({
        type: 'list',
        ordered: rootOrdered,
        start: rootStart,
        items: rootItems
      });
      continue;
    }

    // 9. Paragraph
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length && !isSpecialBlockStart(lines, i)) {
      const nextLine = (lines[i] ?? '').trim();
      if (!nextLine) break;
      paraLines.push(nextLine);
      i += 1;
    }
    const paraSource = paraLines.join('\n');
    const spans = parseInlineMarkdown(paraSource);
    blocks.push({
      type: 'paragraph',
      spans,
      text: flattenInlineSpans(spans)
    });
  }

  return blocks;
}
