import { decodePdfHexString, decodePdfLiteralString } from './pdf-cmap.js';

type PdfToken =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'array'; items: PdfToken[] }
  | { kind: 'op'; value: string };

function tokenizePdfContentBlock(block: string, cmap: Map<string, string>): PdfToken[] {
  const tokens: PdfToken[] = [];
  let i = 0;
  const len = block.length;

  const readToken = (): PdfToken | undefined => {
    while (i < len) {
      const ch = block[i]!;
      // Whitespace
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
        i += 1;
        continue;
      }
      // Comment
      if (ch === '%') {
        while (i < len && block[i] !== '\n' && block[i] !== '\r') {
          i += 1;
        }
        continue;
      }
      break;
    }
    if (i >= len) {
      return undefined;
    }

    const ch = block[i]!;
    // Literal string (...)
    if (ch === '(') {
      i += 1;
      const start = i;
      let depth = 1;
      while (i < len && depth > 0) {
        const cur = block[i]!;
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === '(') {
          depth += 1;
        } else if (cur === ')') {
          depth -= 1;
          if (depth === 0) {
            const raw = block.slice(start, i);
            i += 1;
            return { kind: 'string', value: decodePdfLiteralString(raw, cmap) };
          }
        }
        i += 1;
      }
      return { kind: 'string', value: decodePdfLiteralString(block.slice(start, i), cmap) };
    }

    // Hex string <...> (skip dict delimiters << / >>)
    if (ch === '<') {
      if (block[i + 1] === '<') {
        i += 2;
        return { kind: 'op', value: '<<' };
      }
      i += 1;
      const start = i;
      while (i < len && block[i] !== '>') {
        i += 1;
      }
      const raw = block.slice(start, i);
      if (i < len && block[i] === '>') {
        i += 1;
      }
      return { kind: 'string', value: decodePdfHexString(raw, cmap) };
    }
    if (ch === '>' && block[i + 1] === '>') {
      i += 2;
      return { kind: 'op', value: '>>' };
    }

    // Array [...]
    if (ch === '[') {
      i += 1;
      const items: PdfToken[] = [];
      while (i < len) {
        while (
          i < len &&
          (block[i] === ' ' ||
            block[i] === '\t' ||
            block[i] === '\r' ||
            block[i] === '\n' ||
            block[i] === '\f')
        ) {
          i += 1;
        }
        if (i >= len) break;
        if (block[i] === ']') {
          i += 1;
          break;
        }
        const item = readToken();
        if (!item) break;
        items.push(item);
      }
      return { kind: 'array', items };
    }
    if (ch === ']') {
      i += 1;
      return { kind: 'op', value: ']' };
    }

    // Name /Foo
    if (ch === '/') {
      const start = i;
      i += 1;
      while (i < len && !/[\s()<>[\]{}/%]/.test(block[i]!)) {
        i += 1;
      }
      return { kind: 'op', value: block.slice(start, i) };
    }

    // Number or operator
    const start = i;
    while (i < len && !/[\s()<>[\]{}/%]/.test(block[i]!)) {
      i += 1;
    }
    const word = block.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { kind: 'number', value: Number.parseFloat(word) };
    }
    return { kind: 'op', value: word };
  };

  while (i < len) {
    const tok = readToken();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}

export function extractTextFromPdfContentStream(
  content: string,
  cmap: Map<string, string>
): string {
  const chunks: string[] = [];
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let match: RegExpExecArray | null = btRegex.exec(content);

  while (match !== null) {
    const block = match[1] ?? '';
    const tokens = tokenizePdfContentBlock(block, cmap);
    const operands: PdfToken[] = [];
    let currentLine = '';
    let lastTmY: number | undefined;

    const flushLine = (): void => {
      if (currentLine.trim().length > 0) {
        chunks.push(currentLine.trimEnd());
      }
      currentLine = '';
    };

    for (const tok of tokens) {
      if (tok.kind !== 'op') {
        operands.push(tok);
        continue;
      }

      switch (tok.value) {
        case 'Tj': {
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case 'TJ': {
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'array') {
            for (const item of arg.items) {
              if (item.kind === 'string') {
                currentLine += item.value;
              } else if (item.kind === 'number' && item.value <= -120) {
                if (currentLine.length > 0 && !/\s$/.test(currentLine)) {
                  currentLine += ' ';
                }
              }
            }
          }
          operands.length = 0;
          break;
        }
        case "'": {
          flushLine();
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case '"': {
          flushLine();
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case 'T*': {
          flushLine();
          operands.length = 0;
          break;
        }
        case 'Td':
        case 'TD': {
          const ty = operands[operands.length - 1];
          const tx = operands[operands.length - 2];
          if (ty?.kind === 'number' && Math.abs(ty.value) > 0.5) {
            flushLine();
          } else if (
            tx?.kind === 'number' &&
            tx.value > 0 &&
            currentLine.length > 0 &&
            !/\s$/.test(currentLine)
          ) {
            currentLine += ' ';
          }
          operands.length = 0;
          break;
        }
        case 'Tm': {
          const ty = operands[operands.length - 1];
          if (ty?.kind === 'number') {
            if (lastTmY !== undefined && Math.abs(ty.value - lastTmY) > 1) {
              flushLine();
            }
            lastTmY = ty.value;
          }
          operands.length = 0;
          break;
        }
        default: {
          // Clear operand stack on non-name operators (names like /F1 remain operands for Tf)
          if (!tok.value.startsWith('/')) {
            operands.length = 0;
          } else {
            operands.push(tok);
          }
          break;
        }
      }
    }

    flushLine();
    match = btRegex.exec(content);
  }

  return chunks.join('\n');
}
