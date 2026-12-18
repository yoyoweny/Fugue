import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Copy,
  EnvelopeSimple,
  GitFork,
  PencilSimple,
  PushPinSimple,
  TextT,
  Trash
} from '@phosphor-icons/react';
import type { AgentInstanceSummary } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import type { AgentContextMenuState } from './types';

export function shortenAgentId(agentId: string): string {
  const clean = agentId.trim();
  if (clean.length <= 10) {
    return clean;
  }
  return `${clean.slice(0, 8)}…`;
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand below
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
    } catch {
      // Ignore fallback failure
    }
    document.body.removeChild(textarea);
  }
}

export interface AgentContextMenuPanelProps {
  menu: AgentContextMenuState;
  locale: EffectiveLocale;
  m: Messages;
  isPinned: boolean;
  menuRef?: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onBeginRename: (agent: AgentInstanceSummary) => void;
  onTogglePin?: (agentId: string) => void;
  onMarkUnread?: (agentId: string) => void;
  onToggleArchive?: (agentId: string, archived: boolean) => Promise<void> | void;
  onCopyAgentId: (agent: AgentInstanceSummary) => void;
  onCopyTitle: (agent: AgentInstanceSummary) => void;
  onForkAgent?: (agentId: string) => Promise<void> | void;
  onRequestDelete: (agentId: string) => void;
}

export function AgentContextMenuPanel({
  menu,
  locale,
  m,
  isPinned,
  menuRef,
  onClose,
  onBeginRename,
  onTogglePin,
  onMarkUnread,
  onToggleArchive,
  onCopyAgentId,
  onCopyTitle,
  onForkAgent,
  onRequestDelete
}: AgentContextMenuPanelProps) {
  const zh = locale === 'zh-CN';
  const targetAgent = menu.agent;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={targetAgent.displayName}
      data-agent-context-menu={targetAgent.agentId}
      style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
      className="fg-popover-menu fixed z-50 flex w-[212px] flex-col rounded-xl p-1.5 ring-1 ring-inset ring-[var(--edge-subtle)] select-none"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onBeginRename(targetAgent);
        }}
        className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        <PencilSimple size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="flex-1 truncate">{m.sidebar.renameChat}</span>
      </button>

      {onTogglePin && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onTogglePin(targetAgent.agentId);
          }}
          className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <PushPinSimple
            size={14}
            weight={isPinned ? 'fill' : 'regular'}
            className="shrink-0 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <span className="flex-1 truncate">
            {isPinned ? m.sidebar.unpinChat : m.sidebar.pinChat}
          </span>
        </button>
      )}

      {onMarkUnread && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onMarkUnread(targetAgent.agentId);
          }}
          className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <EnvelopeSimple size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <span className="flex-1 truncate">{zh ? '标为未读' : 'Mark as unread'}</span>
        </button>
      )}

      {onToggleArchive && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            const nextArchived = !Boolean(targetAgent.archivedAt);
            void Promise.resolve(onToggleArchive(targetAgent.agentId, nextArchived)).catch(
              () => undefined
            );
          }}
          className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <Archive size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <span className="flex-1 truncate">
            {targetAgent.archivedAt
              ? zh
                ? '取消归档'
                : 'Unarchive'
              : zh
                ? '归档对话'
                : 'Archive'}
          </span>
        </button>
      )}

      <div role="separator" className="my-1 h-px bg-[var(--edge-whisper)]" />

      <button
        type="button"
        role="menuitem"
        data-testid="sidebar-copy-session-id"
        onClick={() => {
          onClose();
          onCopyAgentId(targetAgent);
        }}
        className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        <Copy size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="flex-1 truncate">{m.sidebar.copyAgentId}</span>
        <span className="shrink-0 font-mono text-[10.5px] font-normal text-[var(--ink-muted)]">
          {shortenAgentId(targetAgent.agentId)}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onCopyTitle(targetAgent);
        }}
        className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        <TextT size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="flex-1 truncate">{m.sidebar.copyChatTitle}</span>
      </button>

      {onForkAgent && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            void Promise.resolve(onForkAgent(targetAgent.agentId)).catch(() => undefined);
          }}
          className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <GitFork size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <span className="flex-1 truncate">{m.sidebar.forkChat}</span>
        </button>
      )}

      <div role="separator" className="my-1 h-px bg-[var(--edge-whisper)]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onRequestDelete(targetAgent.agentId);
        }}
        className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
      >
        <Trash size={14} weight="regular" className="shrink-0" aria-hidden="true" />
        <span className="flex-1 truncate">{m.sidebar.deleteChat}</span>
      </button>
    </div>
  );
}

export function AgentContextMenuPortal(props: AgentContextMenuPanelProps) {
  if (typeof document === 'undefined') {
    return null;
  }
  return createPortal(<AgentContextMenuPanel {...props} />, document.body);
}
