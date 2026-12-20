import * as fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AcpContentBlock,
  AcpFsReadTextFileParams,
  AcpFsWriteTextFileParams
} from '@fugue/protocol';
import { formatErrorMessage, isRecord, truncatePreview } from '../bridge-utils.js';
import type { AcpRpcErrorObject } from './jsonrpc-transport.js';

export const MAX_ACP_FS_READ_BYTES = 1024 * 1024;

export type AcpRpcRespondFn = (
  id: string | number,
  result?: unknown,
  error?: AcpRpcErrorObject
) => void;

/**
 * Resolves a path requested by an ACP child process (`fs/read_text_file`, `fs/write_text_file`)
 * strictly inside `workspaceRoot`, following existing symlinks to prevent workspace escape.
 */
export async function resolveSandboxedAcpPath(
  workspaceRoot: string,
  rawPath: string
): Promise<string> {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new Error('SANDBOX_VIOLATION: Path must be non-empty.');
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.realpath(workspaceRoot);
  } catch {
    canonicalRoot = path.resolve(workspaceRoot);
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(canonicalRoot, trimmed);

  const isInside = (targetAbs: string): boolean => {
    const rel = path.relative(canonicalRoot, targetAbs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  // Walk upward to the deepest existing ancestor to defeat symlink escapes on not-yet-created files.
  let probe = candidate;
  const trailingParts: string[] = [];
  while (true) {
    try {
      const realAncestor = await fs.realpath(probe);
      const resolved =
        trailingParts.length > 0
          ? path.resolve(realAncestor, ...trailingParts.reverse())
          : realAncestor;
      if (!isInside(resolved)) {
        throw new Error(`SANDBOX_VIOLATION: Path "${rawPath}" escapes workspaceRoot.`);
      }
      return resolved;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        if (!isInside(candidate)) {
          throw new Error(`SANDBOX_VIOLATION: Path "${rawPath}" escapes workspaceRoot.`);
        }
        return candidate;
      }
      trailingParts.push(path.basename(probe));
      probe = parent;
    }
  }
}

export function extractAcpTextFromBlock(block: AcpContentBlock | unknown): string {
  if (!isRecord(block)) {
    return '';
  }
  if (block['type'] === 'text' && typeof block['text'] === 'string') {
    return block['text'];
  }
  if (
    block['type'] === 'resource' &&
    isRecord(block['resource']) &&
    typeof block['resource']['text'] === 'string'
  ) {
    return block['resource']['text'];
  }
  return '';
}

export const MAX_ACP_FULL_OUTPUT_CHARS = 2 * 1024 * 1024;

export interface ExtractedAcpFileDiff {
  path: string;
  diff: string;
}

export interface ExtractedAcpToolOutput {
  preview: string;
  fullOutput: string;
  filePath?: string;
  diffPreview?: string;
  fileDiffs: ExtractedAcpFileDiff[];
}

export interface AcpToolOutputAccumulator {
  textChunks: string[];
  totalTextChars: number;
  filePath?: string;
  fileDiffs: ExtractedAcpFileDiff[];
  seenDiffKeys: Set<string>;
  rawOutput?: unknown;
}

export function createAcpToolOutputAccumulator(): AcpToolOutputAccumulator {
  return {
    textChunks: [],
    totalTextChars: 0,
    fileDiffs: [],
    seenDiffKeys: new Set<string>()
  };
}

function appendCappedTextChunk(acc: AcpToolOutputAccumulator, text: string): void {
  if (!text || acc.totalTextChars >= MAX_ACP_FULL_OUTPUT_CHARS) {
    return;
  }
  const remaining = MAX_ACP_FULL_OUTPUT_CHARS - acc.totalTextChars;
  const slice = text.length > remaining ? text.slice(0, remaining) : text;
  acc.textChunks.push(slice);
  acc.totalTextChars += slice.length;
}

export function appendAcpToolUpdatePayload(
  acc: AcpToolOutputAccumulator,
  update: Record<string, unknown>
): void {
  if (Array.isArray(update['locations'])) {
    const firstLoc = update['locations'][0];
    if (isRecord(firstLoc) && typeof firstLoc['path'] === 'string' && !acc.filePath) {
      acc.filePath = firstLoc['path'];
    }
  }

  if (Array.isArray(update['content'])) {
    for (const item of update['content']) {
      if (!isRecord(item)) continue;
      if (item['type'] === 'diff' && typeof item['path'] === 'string') {
        const diffPath = item['path'];
        acc.filePath = acc.filePath ?? diffPath;
        const oldText = typeof item['oldText'] === 'string' ? item['oldText'] : '';
        const newText = typeof item['newText'] === 'string' ? item['newText'] : '';
        let diffText = '';
        if (oldText.length > 0 || newText.length > 0) {
          const oldLines = oldText.length > 0 ? oldText.split(/\r?\n/).map((l) => `-${l}`).join('\n') : '';
          const newLines = newText.length > 0 ? newText.split(/\r?\n/).map((l) => `+${l}`).join('\n') : '';
          const body = [oldLines, newLines].filter((s) => s.length > 0).join('\n');
          diffText = `--- ${diffPath}\n+++ ${diffPath}\n${body}`;
        }
        const dedupKey = `${diffPath}\0${diffText}`;
        if (!acc.seenDiffKeys.has(dedupKey)) {
          acc.seenDiffKeys.add(dedupKey);
          acc.fileDiffs.push({ path: diffPath, diff: diffText });
        }
      } else if (item['type'] === 'content' && item['content'] !== undefined) {
        const t = extractAcpTextFromBlock(item['content']);
        if (t.length > 0) appendCappedTextChunk(acc, t);
      } else if (typeof item['text'] === 'string' && item['text'].length > 0) {
        appendCappedTextChunk(acc, item['text']);
      }
    }
  }

  if (update['rawOutput'] !== undefined) {
    acc.rawOutput = update['rawOutput'];
  }
}

export function finalizeAcpToolOutput(acc: AcpToolOutputAccumulator): ExtractedAcpToolOutput {
  const parts = [...acc.textChunks];
  if (parts.length === 0 && acc.rawOutput !== undefined) {
    const raw = acc.rawOutput;
    if (typeof raw === 'string') {
      parts.push(raw);
    } else {
      try {
        parts.push(JSON.stringify(raw));
      } catch {
        parts.push(String(raw));
      }
    }
  }

  const joined = parts.join('\n');
  const fullOutput =
    joined.length > MAX_ACP_FULL_OUTPUT_CHARS
      ? joined.slice(0, MAX_ACP_FULL_OUTPUT_CHARS)
      : joined;
  const nonEmptyDiffs = acc.fileDiffs.map((d) => d.diff).filter((d) => d.length > 0);
  const diffPreview =
    nonEmptyDiffs.length > 0 ? truncatePreview(nonEmptyDiffs.join('\n\n'), 1_600) : undefined;

  return {
    preview: truncatePreview(fullOutput, 400),
    fullOutput,
    fileDiffs: [...acc.fileDiffs],
    ...(acc.filePath !== undefined ? { filePath: acc.filePath } : {}),
    ...(diffPreview !== undefined ? { diffPreview } : {})
  };
}

export function extractToolOutputPreview(update: Record<string, unknown>): ExtractedAcpToolOutput {
  const acc = createAcpToolOutputAccumulator();
  appendAcpToolUpdatePayload(acc, update);
  return finalizeAcpToolOutput(acc);
}

export async function handleAcpFsReadTextFile(
  workspaceRoot: string,
  msgId: string | number,
  fsParams: AcpFsReadTextFileParams,
  sendResponse: AcpRpcRespondFn
): Promise<void> {
  try {
    const safePath = await resolveSandboxedAcpPath(workspaceRoot, fsParams.path ?? '');
    const stat = await fs.stat(safePath);
    if (stat.size > MAX_ACP_FS_READ_BYTES) {
      sendResponse(msgId, undefined, {
        code: -32602,
        message: `File exceeds ${MAX_ACP_FS_READ_BYTES} byte ACP read limit.`
      });
      return;
    }
    let content = await fs.readFile(safePath, 'utf8');
    if (fsParams.line !== undefined || fsParams.limit !== undefined) {
      const lines = content.split(/\r?\n/);
      const startIdx = Math.max(0, (fsParams.line ?? 1) - 1);
      const endIdx =
        fsParams.limit !== undefined && fsParams.limit > 0
          ? startIdx + fsParams.limit
          : lines.length;
      content = lines.slice(startIdx, endIdx).join('\n');
    }
    sendResponse(msgId, { content });
  } catch (err) {
    sendResponse(msgId, undefined, {
      code: -32602,
      message: formatErrorMessage(err)
    });
  }
}

export async function handleAcpFsWriteTextFile(
  workspaceRoot: string,
  msgId: string | number,
  fsParams: AcpFsWriteTextFileParams,
  sendResponse: AcpRpcRespondFn
): Promise<void> {
  try {
    const safePath = await resolveSandboxedAcpPath(workspaceRoot, fsParams.path ?? '');
    await fs.mkdir(path.dirname(safePath), { recursive: true });
    await fs.writeFile(safePath, String(fsParams.content ?? ''), 'utf8');
    sendResponse(msgId, {});
  } catch (err) {
    sendResponse(msgId, undefined, {
      code: -32602,
      message: formatErrorMessage(err)
    });
  }
}
