import type {
  AgentEventPayload,
  SandboxedTool,
  ToolDefinition,
  ToolResultContentBlock
} from '@fugue/protocol';
import type { DoomLoopAction } from '../doom-loop.js';
import {
  DEFAULT_DIFF_PREVIEW_CHARS,
  type ParsedToolCall,
  type PendingToolCallAccumulator,
  type ToolCallExecutionOutcome
} from './types.js';

export function redactKeyFragments(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9*_.-]{8,}|AIza[A-Za-z0-9*_.-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9*_.-]{8,}/gi, '$1[REDACTED_KEY]');
}

export function formatRuntimeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactKeyFragments(raw);
}

function truncatePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const safeLimit = Math.max(16, maxChars);
  return `${text.slice(0, safeLimit - 3)}...`;
}

export function pickStringArg(
  args: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function splitDiffLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function truncateDiffPreview(diff: string, maxChars: number): string {
  if (diff.length <= maxChars) {
    return diff;
  }
  const suffix = '\n... [diff truncated]';
  const budget = Math.max(32, maxChars - suffix.length);
  return `${diff.slice(0, budget)}${suffix}`;
}

export function sortToolDefinitionsDeterministically(
  tools: readonly SandboxedTool[]
): ToolDefinition[] {
  return tools
    .map((tool) => tool.definition)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Generates bounded unified diff metadata (`filePath` and `diffPreview`) for successful
 * `edit_file` and `write_file` invocations to feed Layer 1 Diff Review panels directly.
 */
export function buildToolDiffMetadata(
  toolName: string,
  args: Record<string, unknown>,
  maxChars: number = DEFAULT_DIFF_PREVIEW_CHARS
): { filePath?: string; diffPreview?: string } {
  if (toolName !== 'edit_file' && toolName !== 'write_file') {
    return {};
  }

  const rawPath = pickStringArg(args, ['path', 'filePath', 'file_path']);
  if (rawPath === undefined || rawPath.trim().length === 0) {
    return {};
  }
  const filePath = rawPath.trim();

  if (toolName === 'edit_file') {
    const oldText = pickStringArg(args, ['oldString', 'old_string', 'target']);
    const newText = pickStringArg(args, ['newString', 'new_string', 'replacement']);
    if (oldText === undefined && newText === undefined) {
      return { filePath };
    }

    const oldLines = splitDiffLines(oldText ?? '');
    const newLines = splitDiffLines(newText ?? '');
    const diffLines: string[] = [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`)
    ];
    return {
      filePath,
      diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
    };
  }

  const content = pickStringArg(args, ['content', 'text']);
  if (content === undefined) {
    return { filePath };
  }

  const newLines = splitDiffLines(content);
  const diffLines: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${newLines.length} @@`,
    ...newLines.map((line) => `+${line}`)
  ];
  return {
    filePath,
    diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
  };
}

export function buildToolFinishedPayload(
  outcome: ToolCallExecutionOutcome,
  previewChars: number,
  diffPreviewChars: number
): Extract<AgentEventPayload, { type: 'tool.finished' }> {
  const ok = !outcome.toolResult.isError;
  const diffMeta = ok
    ? buildToolDiffMetadata(outcome.call.toolName, outcome.call.args, diffPreviewChars)
    : {};

  return {
    type: 'tool.finished',
    callId: outcome.call.callId,
    toolName: outcome.call.toolName,
    ok,
    outputPreview: truncatePreview(outcome.toolResult.content, previewChars),
    ...(outcome.toolResult.archivedArtifactPath !== undefined
      ? { archivedArtifactPath: outcome.toolResult.archivedArtifactPath }
      : {}),
    durationMs: outcome.durationMs,
    ...(diffMeta.filePath !== undefined ? { filePath: diffMeta.filePath } : {}),
    ...(diffMeta.diffPreview !== undefined ? { diffPreview: diffMeta.diffPreview } : {}),
    ...(outcome.peerHandoff !== undefined ? { peerHandoff: outcome.peerHandoff } : {})
  };
}

export function parseAccumulatedToolCall(acc: PendingToolCallAccumulator): ParsedToolCall {
  const rawArgumentsJson = acc.rawArgsChunks.join('');
  const trimmed = rawArgumentsJson.trim();

  if (trimmed.length === 0) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawArgumentsJson);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const actualType = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
      return {
        index: acc.index,
        callId: acc.callId,
        toolName: acc.toolName,
        args: {},
        rawArgumentsJson,
        schemaError: `TOOL_ARG_SCHEMA_ERROR: Arguments for tool "${acc.toolName}" must be a JSON object, but got ${actualType}. Please fix the arguments and retry.`
      };
    }

    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: parsed as Record<string, unknown>,
      rawArgumentsJson
    };
  } catch (err) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson,
      schemaError: `TOOL_ARG_SCHEMA_ERROR: Invalid JSON arguments for tool "${acc.toolName}" (${formatRuntimeErrorMessage(err)}). Please fix the JSON syntax/escaping and re-invoke the tool.`
    };
  }
}

export function appendDoomLoopReminder(block: ToolResultContentBlock): ToolResultContentBlock {
  const reminder = [
    '',
    `[SYSTEM REMINDER - DOOM LOOP WARNING]: Tool "${block.toolName}" has failed 3 consecutive times with identical arguments.`,
    'Stop repeating the same failing call. Re-examine the error output, change your hypothesis, or inspect different context before retrying.'
  ].join('\n');

  return {
    ...block,
    content: `${block.content}${reminder}`
  };
}

export function applyDoomLoopAction(
  action: DoomLoopAction,
  block: ToolResultContentBlock,
  toolName: string,
  fingerprint: string
): { block: ToolResultContentBlock; pauseDetail?: string } {
  if (action === 'inject_reminder') {
    return { block: appendDoomLoopReminder(block) };
  }
  if (action === 'pause') {
    return {
      block,
      pauseDetail: `Doom loop detected: tool "${toolName}" repeated identical failing call (fingerprint=${fingerprint.slice(0, 12)}...). Pausing run for guidance.`
    };
  }
  return { block };
}
