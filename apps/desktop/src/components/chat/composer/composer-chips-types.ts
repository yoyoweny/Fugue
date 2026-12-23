import type { AgentEngineType, PeerCollabCapability } from '@fugue/protocol';

export const FUGUE_PEER_DRAG_MIME = 'application/x-fugue-peer-agent';
export const FUGUE_WORKSPACE_FILE_DRAG_MIME = 'application/x-fugue-workspace-file';

export const LARGE_PASTE_LINE_THRESHOLD = 30;
export const LARGE_PASTE_CHAR_THRESHOLD = 2_400;

export interface PeerDragPayload {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  projectId?: string;
  lifecycleState?: string;
  peerCollabCapability?: PeerCollabCapability;
  latestPreview?: string;
}

export interface WorkspaceFileDragPayload {
  path: string;
  isDir?: boolean;
}

export interface PeerChipItem {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  lifecycleState?: string;
  peerCollabCapability?: PeerCollabCapability;
  latestPreview?: string;
}

export interface FilePathChipItem {
  path: string;
  isDir?: boolean;
}

export interface PastedSnippetChipItem {
  id: string;
  text: string;
  lineCount: number;
  charCount: number;
}

export interface QuoteChipItem {
  id: string;
  text: string;
  sourceMessageId?: string;
}

export interface ComposerChipState {
  peers: PeerChipItem[];
  filePaths: FilePathChipItem[];
  pastedSnippets: PastedSnippetChipItem[];
  quotes: QuoteChipItem[];
}

export const EMPTY_COMPOSER_CHIPS: ComposerChipState = {
  peers: [],
  filePaths: [],
  pastedSnippets: [],
  quotes: []
};

export interface ActiveDragPreview {
  kind: 'peer' | 'file';
  peer?: PeerDragPayload;
  file?: WorkspaceFileDragPayload;
}

let currentDragPreview: ActiveDragPreview | null = null;

export function setActiveDragPreview(preview: ActiveDragPreview | null): void {
  currentDragPreview = preview;
}

export function getActiveDragPreview(): ActiveDragPreview | null {
  return currentDragPreview;
}

export function shouldCollapseLargePaste(text: string): {
  collapse: boolean;
  lineCount: number;
  charCount: number;
} {
  const normalized = text.replace(/\r\n/g, '\n');
  const lineCount = normalized.length === 0 ? 0 : normalized.split('\n').length;
  const charCount = normalized.length;
  return {
    collapse: lineCount > LARGE_PASTE_LINE_THRESHOLD || charCount > LARGE_PASTE_CHAR_THRESHOLD,
    lineCount,
    charCount
  };
}

export function formatEngineShortLabel(engineType?: string | null): string {
  const raw = (engineType ?? '').trim().toLowerCase();
  if (!raw || raw === 'native') return 'Fugue Direct';
  if (raw === 'acp:dsh') return 'DSH';
  if (raw === 'acp:claude-code') return 'Claude Code';
  if (raw === 'acp:codex' || raw === 'bridge:codex') return 'Codex';
  if (raw === 'acp:gemini') return 'Gemini';
  if (raw === 'acp:opencode' || raw === 'bridge:opencode') return 'OpenCode';
  if (raw.startsWith('acp:custom:')) return raw.slice('acp:custom:'.length);
  return engineType ?? 'Agent';
}

export function hasAnyComposerChips(chips: ComposerChipState): boolean {
  return (
    chips.peers.length > 0 ||
    chips.filePaths.length > 0 ||
    chips.pastedSnippets.length > 0 ||
    chips.quotes.length > 0
  );
}

/**
 * Formats quoted text as a Markdown blockquote while tracking fenced code blocks
 * (` ``` ` or `~~~`) so unbalanced fences inside a quoted snippet are closed safely
 * and never swallow the user's prose below.
 */
export function formatFenceAwareBlockquote(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return '';
  }
  const lines = normalized.split('\n');
  let openFenceChar: '`' | '~' | null = null;
  let openFenceLen = 0;

  for (const line of lines) {
    const trimmedStart = line.trimStart();
    if (!openFenceChar) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
      if (openMatch) {
        const marker = openMatch[1]!;
        openFenceChar = marker[0] as '`' | '~';
        openFenceLen = marker.length;
      }
    } else {
      const closeMatch =
        openFenceChar === '`'
          ? /^(`{3,})\s*$/.exec(trimmedStart)
          : /^(~{3,})\s*$/.exec(trimmedStart);
      if (closeMatch && closeMatch[1]!.length >= openFenceLen) {
        openFenceChar = null;
        openFenceLen = 0;
      }
    }
  }

  const safeLines = openFenceChar
    ? [...lines, openFenceChar.repeat(Math.max(3, openFenceLen))]
    : lines;
  return safeLines.map((line) => (line.length > 0 ? `> ${line}` : '>')).join('\n');
}

/**
 * Formats draft text + structured chips into a clean prompt string & referenced peer ID list
 * without losing any quote, workspace path, or collapsed large paste content.
 */
export function assemblePromptWithChips(
  draft: string,
  chips: ComposerChipState
): { promptText: string; referencedPeerAgentIds: string[] } {
  const parts: string[] = [];

  for (const quote of chips.quotes) {
    const quotedLines = formatFenceAwareBlockquote(quote.text);
    if (!quotedLines) continue;
    parts.push(quotedLines);
  }

  if (chips.filePaths.length > 0) {
    const refs = chips.filePaths
      .map((item) => `@${item.path.trim().replace(/\\/g, '/')}`)
      .filter((ref) => ref.length > 1);
    if (refs.length > 0) {
      parts.push(refs.join(' '));
    }
  }

  const trimmedDraft = draft.trim();
  if (trimmedDraft.length > 0) {
    parts.push(trimmedDraft);
  }

  for (const snippet of chips.pastedSnippets) {
    const clean = snippet.text.trim();
    if (clean.length > 0) {
      parts.push(clean);
    }
  }

  const referencedPeerAgentIds = Array.from(
    new Set(chips.peers.map((peer) => peer.agentId.trim()).filter(Boolean))
  );

  const promptText = parts.join('\n\n').trim();
  return { promptText, referencedPeerAgentIds };
}
