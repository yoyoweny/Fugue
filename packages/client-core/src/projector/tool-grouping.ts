import type { MessagePart, ToolGroupItem, ToolGroupPart } from '@fugue/protocol';
import type { ToolGroupingOptions } from './types.js';

const DEFAULT_COLLAPSE_THRESHOLD = 2;

function classifyToolAction(toolName: string): 'read' | 'edit' | 'search' | 'shell' | 'other' {
  const name = toolName.toLowerCase();
  if (name.includes('read') || name.includes('view') || name.includes('get_file')) return 'read';
  if (name.includes('edit') || name.includes('write') || name.includes('patch') || name.includes('apply')) {
    return 'edit';
  }
  if (name.includes('search') || name.includes('grep') || name.includes('find') || name.includes('list')) {
    return 'search';
  }
  if (name.includes('shell') || name.includes('exec') || name.includes('run') || name.includes('bash')) {
    return 'shell';
  }
  return 'other';
}

/**
 * Formats a concise human-readable single-line summary for a tool group
 * (matching `desktop-v1-spec.zh-CN.md` section 4 folding discipline).
 */
export function formatToolGroupSummary(
  items: readonly ToolGroupItem[],
  locale: 'zh' | 'en' = 'zh'
): string {
  if (items.length === 0) {
    return locale === 'zh' ? '0 项操作' : '0 actions';
  }

  const first = items[0];
  if (items.length === 1 && first) {
    const label = first.summary || first.filePath || first.toolName;
    if (first.status === 'failed') {
      return locale === 'zh' ? `操作失败 · ${label}` : `Failed · ${label}`;
    }
    if (first.status === 'running') {
      return locale === 'zh' ? `正在执行 · ${label}` : `Running · ${label}`;
    }
    return locale === 'zh' ? `已完成 · ${label}` : `Completed · ${label}`;
  }

  const counts = { read: 0, edit: 0, search: 0, shell: 0, other: 0 };
  let runningCount = 0;
  let failedCount = 0;
  for (const item of items) {
    counts[classifyToolAction(item.toolName)] += 1;
    if (item.status === 'running') runningCount += 1;
    if (item.status === 'failed') failedCount += 1;
  }

  const fragments: string[] = [];
  if (locale === 'zh') {
    if (counts.read > 0) fragments.push(`读取 ${counts.read} 个文件`);
    if (counts.edit > 0) fragments.push(`修改 ${counts.edit} 个文件`);
    if (counts.search > 0) fragments.push(`检索 ${counts.search} 次`);
    if (counts.shell > 0) fragments.push(`运行 ${counts.shell} 条命令`);
    if (counts.other > 0) fragments.push(`执行 ${counts.other} 项工具`);

    const prefix =
      failedCount > 0
        ? `${failedCount} 项操作失败`
        : runningCount > 0
          ? `正在执行 ${items.length} 项操作`
          : `已完成 ${items.length} 项操作`;
    return fragments.length > 0 ? `${prefix} · ${fragments.join('，')}` : prefix;
  }

  if (counts.read > 0) fragments.push(`read ${counts.read} file(s)`);
  if (counts.edit > 0) fragments.push(`edited ${counts.edit} file(s)`);
  if (counts.search > 0) fragments.push(`searched ${counts.search} time(s)`);
  if (counts.shell > 0) fragments.push(`ran ${counts.shell} command(s)`);
  if (counts.other > 0) fragments.push(`ran ${counts.other} tool(s)`);

  const prefix =
    failedCount > 0
      ? `${failedCount} action(s) failed`
      : runningCount > 0
        ? `Running ${items.length} actions`
        : `Completed ${items.length} actions`;
  return fragments.length > 0 ? `${prefix} · ${fragments.join(', ')}` : prefix;
}

/**
 * Groups consecutive non-failed tool calls (`>= collapseThreshold`, default 2) into collapsed
 * `ToolGroupPart` entries while keeping every failed tool call automatically expanded.
 */
export function groupToolItems(
  items: readonly ToolGroupItem[],
  options?: ToolGroupingOptions & { idPrefix?: string }
): ToolGroupPart[] {
  const threshold = Math.max(2, options?.collapseThreshold ?? DEFAULT_COLLAPSE_THRESHOLD);
  const locale = options?.locale ?? 'zh';
  const idPrefix = options?.idPrefix ?? 'tool-group';
  const groups: ToolGroupPart[] = [];
  let buffer: ToolGroupItem[] = [];

  const flushBuffer = (): void => {
    if (buffer.length === 0) return;
    const hasRunning = buffer.some((item) => item.status === 'running');
    const firstCallId = buffer[0]?.callId ?? String(groups.length);
    groups.push({
      id: `${idPrefix}:${firstCallId}`,
      kind: 'tool_group',
      summary: formatToolGroupSummary(buffer, locale),
      collapsedByDefault: buffer.length >= threshold,
      status: hasRunning ? 'running' : 'completed',
      items: buffer
    });
    buffer = [];
  };

  for (const item of items) {
    if (item.status === 'failed') {
      flushBuffer();
      groups.push({
        id: `${idPrefix}:${item.callId}`,
        kind: 'tool_group',
        summary: formatToolGroupSummary([item], locale),
        collapsedByDefault: false,
        status: 'failed',
        items: [item]
      });
    } else {
      buffer.push(item);
    }
  }
  flushBuffer();

  return groups;
}

/**
 * Re-normalizes adjacent `ToolGroupPart` blocks inside a `MessagePart[]` list so live streaming
 * transitions (`running -> completed` or `running -> failed`) always obey folding invariants.
 */
export function normalizeMessageToolParts(
  parts: readonly MessagePart[],
  options?: ToolGroupingOptions
): MessagePart[] {
  const result: MessagePart[] = [];
  let pendingItems: ToolGroupItem[] = [];

  const flushPending = (): void => {
    if (pendingItems.length === 0) return;
    result.push(...groupToolItems(pendingItems, options));
    pendingItems = [];
  };

  for (const part of parts) {
    if (part.kind === 'tool_group') {
      pendingItems.push(...part.items);
    } else {
      flushPending();
      result.push(part);
    }
  }
  flushPending();

  return result;
}
