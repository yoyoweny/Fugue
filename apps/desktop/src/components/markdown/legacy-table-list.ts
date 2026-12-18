export type TableAlign = 'left' | 'center' | 'right';

export interface MarkdownListItem {
  text: string;
  children?: MarkdownListBlock;
}

export interface MarkdownListBlock {
  type: 'list';
  ordered: boolean;
  items: MarkdownListItem[];
}

export interface RawListEntry {
  indent: number;
  ordered: boolean;
  text: string;
}

const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

export function parseTableAlignments(delimiterLine: string): TableAlign[] {
  return splitTableRow(delimiterLine).map((raw) => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      return 'center';
    }
    if (right) {
      return 'right';
    }
    return 'left';
  });
}

export function isTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine || !delimLine || !headerLine.includes('|')) {
    return false;
  }
  if (!TABLE_DELIM_RE.test(delimLine)) {
    return false;
  }
  if (!delimLine.includes('|') && !headerLine.trim().startsWith('|')) {
    return false;
  }
  const headerCells = splitTableRow(headerLine);
  const delimCells = splitTableRow(delimLine);
  return headerCells.length > 0 && headerCells.length === delimCells.length;
}

export function measureIndent(rawWhitespace: string): number {
  let width = 0;
  for (let i = 0; i < rawWhitespace.length; i += 1) {
    width += rawWhitespace[i] === '\t' ? 2 : 1;
  }
  return width;
}

export function buildNestedList(entries: readonly RawListEntry[]): MarkdownListBlock {
  const first = entries[0]!;
  const root: MarkdownListBlock = { type: 'list', ordered: first.ordered, items: [] };
  const stack: Array<{ indent: number; list: MarkdownListBlock }> = [
    { indent: first.indent, list: root }
  ];

  for (const entry of entries) {
    while (stack.length > 1 && entry.indent < stack[stack.length - 1]!.indent) {
      stack.pop();
    }
    const top = stack[stack.length - 1]!;
    if (entry.indent > top.indent && top.list.items.length > 0) {
      const parentItem = top.list.items[top.list.items.length - 1]!;
      if (!parentItem.children) {
        parentItem.children = { type: 'list', ordered: entry.ordered, items: [] };
      }
      stack.push({ indent: entry.indent, list: parentItem.children });
      parentItem.children.items.push({ text: entry.text });
    } else {
      top.list.items.push({ text: entry.text });
    }
  }
  return root;
}
