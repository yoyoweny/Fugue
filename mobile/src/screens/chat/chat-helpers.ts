import {
  POCKET_DIRECT_NODE_ID,
  summarizeDiffCounts,
  type CloudDevicePlatform,
  type DirectVendorSlotId,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileStoreSnapshot,
  type PersistedToolStep
} from '../../core';
import {
  flattenInlineSpans,
  parseMarkdownAst,
  type MarkdownListItem
} from '../../utils/markdown-ast';

export interface OnlineHostQuickSummary {
  deviceId: string;
  name: string;
  platform: CloudDevicePlatform;
  pendingApprovals: number;
}

const VALID_VENDOR_SLOTS = new Set<string>([
  'deepseek',
  'openai',
  'anthropic',
  'gemini',
  'custom'
]);

export function asDirectVendorSlot(raw: string | undefined): DirectVendorSlotId | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase();
  return VALID_VENDOR_SLOTS.has(clean) ? (clean as DirectVendorSlotId) : undefined;
}

export function extractBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

export function extractToolTargetSummary(step: PersistedToolStep): string | undefined {
  if (step.filePath) {
    return extractBasename(step.filePath);
  }
  const args = step.args ?? {};
  const fileCandidate =
    args.Path ??
    args.path ??
    args.filePath ??
    args.file_path ??
    args.targetFile ??
    args.TargetFile;
  if (typeof fileCandidate === 'string' && fileCandidate.trim()) {
    return extractBasename(fileCandidate);
  }

  const cmdCandidate =
    args.CommandLine ?? args.command ?? args.cmd ?? args.script ?? args.url ?? args.Url;
  if (typeof cmdCandidate === 'string' && cmdCandidate.trim()) {
    const compact = cmdCandidate.trim().replace(/\s+/g, ' ');
    return compact.length > 36 ? `${compact.slice(0, 35)}…` : compact;
  }

  const queryCandidate =
    args.query ?? args.Query ?? args.pattern ?? args.Pattern ?? args.search;
  if (typeof queryCandidate === 'string' && queryCandidate.trim()) {
    const q = queryCandidate.trim();
    return q.length > 32 ? `${q.slice(0, 31)}…` : q;
  }

  return undefined;
}

export function formatStepDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return null;
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTurnDurationSeconds(
  item: MobileChatMessage,
  liveNowMs?: number
): string | null {
  const ms =
    item.durationMs !== undefined
      ? item.durationMs
      : item.completedAt !== undefined && item.startedAt !== undefined
        ? Math.max(0, item.completedAt - item.startedAt)
        : liveNowMs !== undefined && item.startedAt !== undefined
          ? Math.max(0, liveNowMs - item.startedAt)
          : undefined;

  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatThinkingSeconds(
  item: MobileChatMessage,
  liveNowMs: number,
  frozenMs: number | undefined
): string | undefined {
  if (item.thinkingDurationMs !== undefined && item.thinkingDurationMs > 0) {
    return `${(item.thinkingDurationMs / 1000).toFixed(1)}s`;
  }
  if (frozenMs !== undefined && frozenMs > 0) {
    return `${(frozenMs / 1000).toFixed(1)}s`;
  }
  const isPureLiveThinking = Boolean(
    item.streaming && item.thinking && !item.text && !(item.toolSteps?.length)
  );
  if (isPureLiveThinking && item.startedAt !== undefined) {
    const elapsed = Math.max(0.1, (liveNowMs - item.startedAt) / 1000);
    return `${elapsed.toFixed(1)}s`;
  }
  return undefined;
}

export function formatCompactTokens(totalTokens: number): string {
  if (totalTokens < 1000) {
    return `${Math.round(totalTokens)} tok`;
  }
  return `${(totalTokens / 1000).toFixed(1)}k tok`;
}

export function pickThinkingTailPreview(thinking: string, maxLines = 4): string {
  const lines = thinking
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= maxLines) {
    return lines.join('\n');
  }
  return lines.slice(-maxLines).join('\n');
}

function flattenListItemsPlainText(
  items: readonly MarkdownListItem[],
  ordered: boolean,
  startNum: number,
  indentPrefix = ''
): string[] {
  const out: string[] = [];
  items.forEach((item, idx) => {
    const marker =
      item.checked !== undefined
        ? item.checked
          ? '[x] '
          : '[ ] '
        : ordered
          ? `${startNum + idx}. `
          : '• ';
    out.push(`${indentPrefix}${marker}${item.text}`);
    if (item.items.length > 0) {
      out.push(...flattenListItemsPlainText(item.items, false, 1, `${indentPrefix}  `));
    }
  });
  return out;
}

export function stripMarkdownToPlainText(markdown: string): string {
  if (!markdown.trim()) return '';
  const blocks = parseMarkdownAst(markdown);
  if (blocks.length === 0) return markdown.trim();
  const chunks: string[] = [];
  for (const node of blocks) {
    switch (node.type) {
      case 'heading':
      case 'paragraph':
        chunks.push(node.text);
        break;
      case 'code_block':
        chunks.push(node.code);
        break;
      case 'list':
        chunks.push(flattenListItemsPlainText(node.items, node.ordered, node.start).join('\n'));
        break;
      case 'blockquote':
        chunks.push(node.lines.map((l) => flattenInlineSpans(l)).join('\n'));
        break;
      case 'table': {
        const headerLine = node.headers.map((cell) => flattenInlineSpans(cell)).join('\t');
        const bodyLines = node.rows.map((row) =>
          row.map((cell) => flattenInlineSpans(cell)).join('\t')
        );
        chunks.push([headerLine, ...bodyLines].join('\n'));
        break;
      }
      case 'math_block':
        chunks.push(node.prettified || node.expression);
        break;
      case 'thematic_break':
        chunks.push('---');
        break;
    }
  }
  return chunks.join('\n\n').trim() || markdown.trim();
}

export function resolveTurnDiffs(
  item: MobileChatMessage,
  diffByIdMap: ReadonlyMap<string, MobileDiffEntry>
): MobileDiffEntry[] {
  const byFilePath = new Map<string, MobileDiffEntry>();

  for (const id of item.diffIds ?? []) {
    const entry = diffByIdMap.get(id);
    if (!entry) continue;
    const existing = byFilePath.get(entry.filePath);
    byFilePath.set(
      entry.filePath,
      existing
        ? {
            ...entry,
            additions: existing.additions + entry.additions,
            deletions: existing.deletions + entry.deletions,
            diffPreview: `${existing.diffPreview}\n${entry.diffPreview}`
          }
        : entry
    );
  }

  for (const step of item.toolSteps ?? []) {
    if (!step.diffPreview || !step.filePath) continue;
    const stepDiffId = `diff-${step.callId}`;
    if ((item.diffIds ?? []).includes(stepDiffId) && diffByIdMap.has(stepDiffId)) {
      continue;
    }
    const counts = summarizeDiffCounts(step.diffPreview);
    const entry: MobileDiffEntry = {
      id: stepDiffId,
      projectId: item.projectId,
      agentId: item.agentId,
      filePath: step.filePath,
      toolName: step.toolName,
      additions: counts.additions,
      deletions: counts.deletions,
      diffPreview: step.diffPreview,
      updatedAt: step.finishedAt ?? item.createdAt
    };
    const existing = byFilePath.get(entry.filePath);
    byFilePath.set(
      entry.filePath,
      existing
        ? {
            ...entry,
            additions: existing.additions + entry.additions,
            deletions: existing.deletions + entry.deletions,
            diffPreview: `${existing.diffPreview}\n${entry.diffPreview}`
          }
        : entry
    );
  }

  return Array.from(byFilePath.values());
}

export function selectOnlineHosts(snapshot: MobileStoreSnapshot): OnlineHostQuickSummary[] {
  const byId = new Map<string, OnlineHostQuickSummary>();
  const addHost = (
    deviceId: string,
    name: string,
    platform: CloudDevicePlatform,
    online: boolean
  ) => {
    if (!online || deviceId === POCKET_DIRECT_NODE_ID || byId.has(deviceId)) return;
    const ws = snapshot.hostWorkspaces[deviceId];
    let pendingApprovals = 0;
    if (ws?.pendingApprovalsByAgent) {
      for (const list of Object.values(ws.pendingApprovalsByAgent)) {
        pendingApprovals += list.length;
      }
    }
    byId.set(deviceId, { deviceId, name, platform, pendingApprovals });
  };
  for (const h of snapshot.hostDevices) {
    addHost(h.deviceId, h.name, h.platform, h.online);
  }
  for (const h of snapshot.lanHosts) {
    addHost(h.deviceId, h.name, h.platform, h.online);
  }
  return Array.from(byId.values());
}
