import { createHash } from 'node:crypto';

export function computeSha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Splits UTF-8 text into logical lines without creating a phantom trailing line
 * when the file ends with a newline.
 */
export function splitFileLines(content: string): string[] {
  if (content.length === 0) {
    return [];
  }
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (normalized.endsWith('\n')) {
    lines.pop();
  }
  return lines;
}

export function formatNumberedLines(
  lines: readonly string[],
  startLineNumber: number
): string {
  return lines
    .map((line, index) => `${startLineNumber + index}: ${line}`)
    .join('\n');
}

export function sanitizePathSegment(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9._-]/g, '_');
  if (sanitized.length === 0 || sanitized === '.' || sanitized === '..') {
    return 'default';
  }
  return sanitized;
}
