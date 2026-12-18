import type { ReactNode } from 'react';
import type { PersistedToolStep, ToolGroupItem } from '@fugue/protocol';

export const MAX_COLLAPSED_TOOL_OUTPUT_LINES = 12;

export interface TruncatedToolOutput {
  text: string;
  truncated: boolean;
  hiddenLines: number;
  totalLines: number;
}

export function shortenHomePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

export function getStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function getNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }
  const sec = durationMs / 1000;
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

export function countDiffChanges(diffPreview: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffPreview.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

export function matchesDeniedCommandPattern(
  command: string,
  patterns: readonly string[]
): string | undefined {
  const normCommand = command.replace(/\s+/g, ' ').toLowerCase();
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    const normPattern = trimmed.replace(/\s+/g, ' ').toLowerCase();
    const rawLower = rawPattern.toLowerCase();
    if (rawLower.endsWith(' ')) {
      if (normCommand.includes(`${normPattern} `) || normCommand === normPattern) {
        return rawPattern;
      }
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

export function renderUnifiedDiff(diffText: string): ReactNode {
  return diffText.split('\n').map((line, idx) => {
    let className = '';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      className = 'diff-line-add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      className = 'diff-line-del';
    } else if (line.startsWith('@@')) {
      className = 'diff-line-hunk';
    }
    return (
      <span key={idx} className={className}>
        {line}
        {'\n'}
      </span>
    );
  });
}

/**
 * Truncates terminal/tool output exceeding `maxLines` (default 12 per desktop-v1-spec §4)
 * so long logs never flood the chat reading stream.
 */
export function truncateToolOutput(
  output: string,
  maxLines = MAX_COLLAPSED_TOOL_OUTPUT_LINES
): TruncatedToolOutput {
  const normalized = output.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length <= maxLines) {
    return {
      text: normalized,
      truncated: false,
      hiddenLines: 0,
      totalLines: lines.length
    };
  }
  return {
    text: lines.slice(0, maxLines).join('\n'),
    truncated: true,
    hiddenLines: lines.length - maxLines,
    totalLines: lines.length
  };
}

/**
 * Extracts a concise single-line root-cause reason for a failed tool call.
 */
export function extractToolFailureReason(step: PersistedToolStep, fallback: string): string {
  const preview = step.outputPreview?.trim();
  if (!preview) {
    return fallback;
  }
  const lines = preview
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return fallback;
  }
  const errorLine =
    lines.find((line) =>
      /(?:error|failed|exception|denied|enoent|eacces|exit code|not found|syntaxerror|typeerror)/i.test(
        line
      )
    ) ?? lines[0]!;
  return errorLine.length > 140 ? `${errorLine.slice(0, 139)}…` : errorLine;
}

export function isToolStepFailed(step: PersistedToolStep): boolean {
  return step.status === 'failed' || step.ok === false;
}

export function toToolGroupItems(steps: readonly PersistedToolStep[]): ToolGroupItem[] {
  return steps.map((step, index) => {
    const filePath =
      step.filePath ?? getStringArg(step.args, 'path') ?? getStringArg(step.args, 'filePath');
    const cmd = getStringArg(step.args, 'command')?.replace(/\s+/g, ' ').trim();
    const durationMs =
      typeof step.durationMs === 'number'
        ? step.durationMs
        : typeof step.finishedAt === 'number' && step.finishedAt >= step.startedAt
          ? step.finishedAt - step.startedAt
          : undefined;
    return {
      callId: `${step.callId}__${index}`,
      toolName: step.toolName,
      status: isToolStepFailed(step)
        ? 'failed'
        : step.status === 'running'
          ? 'running'
          : 'completed',
      ...(cmd ? { summary: cmd } : {}),
      ...(filePath ? { filePath } : {}),
      ...(step.outputPreview ? { outputPreview: step.outputPreview } : {}),
      ...(step.diffPreview ? { diffPreview: step.diffPreview } : {}),
      ...(durationMs !== undefined ? { durationMs } : {})
    };
  });
}
