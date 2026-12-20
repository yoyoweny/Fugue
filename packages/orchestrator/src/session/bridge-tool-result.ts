import { normalizeRepoRelativePosixPath } from '@fugue/client-core';
import {
  buildInlineTruncatedToolFallback,
  buildStructuredToolClueStub
} from '@fugue/core';
import type { ToolResultContentBlock } from '@fugue/protocol';
import type { BridgedAgentEngineType } from './types.js';

export type BridgeTerminalStatus = 'completed' | 'aborted' | 'failed' | 'paused';

export interface RecordedBridgeToolCall {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface RecordedBridgeFileDiff {
  path: string;
  diff: string;
}

export interface RecordedBridgeToolResult {
  callId: string;
  toolName: string;
  ok: boolean;
  outputPreview: string;
  fullOutput?: string;
  archivedArtifactPath?: string;
  filePath?: string;
  diffPreview?: string;
  fileDiffs?: RecordedBridgeFileDiff[];
}

export const BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD = 4 * 1024;

function summarizeDiffMarkerLine(normPath: string, diffText: string): string {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return `[file.diff | path=${normPath} | +${additions}/-${deletions}]`;
}

export function buildBridgeToolResultBlock(params: {
  call: RecordedBridgeToolCall;
  result?: RecordedBridgeToolResult;
  engineType: BridgedAgentEngineType;
  terminalStatus: BridgeTerminalStatus;
  workspaceRoot: string;
  artifactDir: string;
}): ToolResultContentBlock {
  const { call, result, engineType, terminalStatus, workspaceRoot, artifactDir } = params;
  if (!result) {
    return {
      type: 'tool_result',
      callId: call.callId,
      toolName: call.toolName,
      content: `[ACP tool call interrupted (${terminalStatus}): no completion result received from ${engineType}]`,
      isError: true
    };
  }

  const parts: string[] = [];
  const compactDiffTrailers: string[] = [];
  const textBody = result.fullOutput ?? result.outputPreview;
  if (textBody.length > 0) parts.push(textBody);

  if (result.fileDiffs && result.fileDiffs.length > 0) {
    for (const entry of result.fileDiffs) {
      const normPath = normalizeRepoRelativePosixPath(entry.path, workspaceRoot);
      const marker =
        normPath && normPath !== '.' ? summarizeDiffMarkerLine(normPath, entry.diff) : undefined;
      const header = marker ?? (normPath ? `[file.diff | path=${normPath}]` : '[file.diff]');
      parts.push(entry.diff ? `${header}\n${entry.diff}` : header);
      if (marker) {
        compactDiffTrailers.push(marker);
      }
    }
  } else if (result.filePath || result.diffPreview) {
    const normPath = result.filePath
      ? normalizeRepoRelativePosixPath(result.filePath, workspaceRoot)
      : undefined;
    const marker =
      normPath && normPath !== '.'
        ? summarizeDiffMarkerLine(normPath, result.diffPreview ?? '')
        : undefined;
    const header = marker ?? (normPath ? `[file.diff | path=${normPath}]` : '[file.diff]');
    parts.push(result.diffPreview ? `${header}\n${result.diffPreview}` : header);
    if (marker) {
      compactDiffTrailers.push(marker);
    }
  }

  const rawContent = parts.join('\n').trim() || (result.ok ? 'ok' : 'Tool failed');
  const baseBlock: ToolResultContentBlock = {
    type: 'tool_result',
    callId: call.callId,
    toolName: result.toolName || call.toolName,
    content: rawContent,
    isError: !result.ok,
    ...(result.archivedArtifactPath !== undefined
      ? { archivedArtifactPath: result.archivedArtifactPath }
      : {})
  };

  if (Buffer.byteLength(rawContent, 'utf8') > BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD) {
    const clue = buildStructuredToolClueStub({
      block: baseBlock,
      artifactDir,
      toolArgs: call.args
    });
    if (clue.persisted) {
      return {
        ...baseBlock,
        content:
          compactDiffTrailers.length > 0
            ? `${clue.stub}\n${compactDiffTrailers.join('\n')}`
            : clue.stub,
        archivedArtifactPath: clue.artifactPath
      };
    }
    const inlineFallback = buildInlineTruncatedToolFallback(
      baseBlock,
      BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD,
      clue.warning ?? 'artifact_write_failed'
    );
    return {
      ...baseBlock,
      content:
        compactDiffTrailers.length > 0
          ? `${inlineFallback}\n${compactDiffTrailers.join('\n')}`
          : inlineFallback
    };
  }

  return baseBlock;
}
