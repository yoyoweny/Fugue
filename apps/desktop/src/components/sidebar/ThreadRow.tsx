import type { DragEvent, KeyboardEvent, MouseEvent as ReactMouseEvent, RefObject } from 'react';
import { Check, DotsThree, PushPinSimple, X } from '@phosphor-icons/react';
import type { AgentInstanceSummary } from '@fugue/protocol';
import { formatLifecycleState, type EffectiveLocale, type Messages } from '../../i18n';
import {
  FUGUE_PEER_DRAG_MIME,
  setActiveDragPreview,
  type PeerDragPayload
} from '../chat/composer/composer-chips-types';
import { CONTEXT_MENU_WIDTH } from './types';

export interface ThreadRowProps {
  agent: AgentInstanceSummary;
  locale: EffectiveLocale;
  m: Messages;
  isActive: boolean;
  isRenaming: boolean;
  renameDraft: string;
  isConfirmingDelete: boolean;
  deletingAgentId: string | null;
  isMenuOpen: boolean;
  isPinned: boolean;
  isUnread: boolean;
  needsApproval: boolean;
  badgeText?: string;
  confirmActionsRef: RefObject<HTMLDivElement | null>;
  onSelect: (agentId: string) => void;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: (agentId: string) => void;
  onCancelRename: () => void;
  onConfirmDelete: (agent: AgentInstanceSummary) => void;
  onCancelDelete: () => void;
  onOpenContextMenu: (agent: AgentInstanceSummary, x: number, y: number) => void;
  onCloseContextMenu: () => void;
}

export function ThreadRow({
  agent,
  locale,
  m,
  isActive,
  isRenaming,
  renameDraft,
  isConfirmingDelete,
  deletingAgentId,
  isMenuOpen,
  isPinned,
  isUnread,
  needsApproval,
  badgeText,
  confirmActionsRef,
  onSelect,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onConfirmDelete,
  onCancelDelete,
  onOpenContextMenu,
  onCloseContextMenu
}: ThreadRowProps) {
  const zh = locale === 'zh-CN';
  const visualState = needsApproval ? 'AWAITING_APPROVAL' : agent.lifecycleState;

  const handleRowContextMenu = (event: ReactMouseEvent<HTMLLIElement>) => {
    if (isRenaming) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onOpenContextMenu(agent, event.clientX, event.clientY);
  };

  const handleMoreClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (isMenuOpen) {
      onCloseContextMenu();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    onOpenContextMenu(agent, rect.right - CONTEXT_MENU_WIDTH, rect.bottom + 4);
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onCommitRename(agent.agentId);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onCancelRename();
    }
  };

  const canDragAsPeer =
    !isActive && !isRenaming && !isConfirmingDelete && agent.archivedAt === undefined;

  const handleDragStart = (event: DragEvent<HTMLLIElement>) => {
    if (!canDragAsPeer) {
      event.preventDefault();
      return;
    }
    const payload: PeerDragPayload = {
      agentId: agent.agentId,
      displayName: agent.displayName,
      engineType: agent.engineType,
      projectId: agent.projectId,
      lifecycleState: visualState,
      ...(agent.peerCollabCapability !== undefined
        ? { peerCollabCapability: agent.peerCollabCapability }
        : {})
    };
    setActiveDragPreview({ kind: 'peer', peer: payload });
    try {
      event.dataTransfer.setData(FUGUE_PEER_DRAG_MIME, JSON.stringify(payload));
      event.dataTransfer.setData('text/plain', `@${agent.displayName}`);
      event.dataTransfer.effectAllowed = 'copyLink';
    } catch {
      // Some webview test environments restrict custom drag dataTransfer writes.
    }
  };

  const handleDragEnd = () => {
    setActiveDragPreview(null);
  };

  return (
    <li
      data-sidebar-agent-id={agent.agentId}
      data-pinned={isPinned ? 'true' : 'false'}
      data-draggable-peer={canDragAsPeer ? 'true' : 'false'}
      draggable={canDragAsPeer}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onContextMenu={handleRowContextMenu}
      className={`group flex items-center gap-1 rounded-[9px] pr-1 transition-colors duration-150 ${
        isActive || isMenuOpen
          ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
      }`}
    >
      {isRenaming ? (
        <input
          type="text"
          aria-label={m.sidebar.renameChat}
          value={renameDraft}
          autoFocus
          onChange={(e) => onRenameDraftChange(e.target.value)}
          onBlur={() => onCommitRename(agent.agentId)}
          onKeyDown={handleRenameKeyDown}
          className="mx-1.5 my-0.5 flex-1 min-w-0 rounded-md bg-[var(--surface-elevated)] px-2 py-1 text-[12.5px] text-[var(--ink-primary)] outline-2 outline-[var(--accent-ink)]"
        />
      ) : (
        <>
          <button
            type="button"
            aria-current={isActive ? 'true' : undefined}
            onClick={() => onSelect(agent.agentId)}
            title={`${agent.displayName} · ${formatLifecycleState(visualState, locale)}`}
            className="flex flex-1 min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-[13px] cursor-pointer"
          >
            {visualState === 'WORKING' ? (
              <span className="fg-dot-pulse" data-tone="emerald" data-state="WORKING" aria-hidden="true" />
            ) : visualState === 'AWAITING_APPROVAL' || visualState === 'PAUSED' ? (
              <span className="fg-dot" data-state={visualState} aria-hidden="true" />
            ) : isActive ? (
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-ink)]"
                data-state={visualState}
                aria-hidden="true"
              />
            ) : (
              <span className="fg-dot opacity-0 group-hover:opacity-35 transition-opacity" data-state={visualState} aria-hidden="true" />
            )}
            <span
              className={`flex-1 truncate ${
                isActive || isUnread ? 'font-medium text-[var(--ink-primary)]' : 'font-normal'
              }`}
            >
              {agent.displayName}
            </span>
            {isUnread && (
              <span
                data-unread-dot="true"
                aria-label={zh ? '未读' : 'Unread'}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-ink)]"
              />
            )}
            {isPinned && (
              <PushPinSimple
                size={11.5}
                weight="fill"
                className="shrink-0 text-[var(--ink-muted)] opacity-75"
                aria-hidden="true"
              />
            )}
            {badgeText && (
              <span className="max-w-[72px] shrink-0 truncate text-[11px] text-[var(--ink-muted)]">
                {badgeText}
              </span>
            )}
          </button>

          <div
            ref={isConfirmingDelete ? confirmActionsRef : undefined}
            className={`shrink-0 items-center gap-0.5 ${
              isConfirmingDelete || isMenuOpen
                ? 'inline-flex'
                : 'hidden group-hover:inline-flex group-focus-within:inline-flex'
            }`}
          >
            {isConfirmingDelete ? (
              <>
                <button
                  type="button"
                  aria-label={m.common.delete}
                  title={m.common.delete}
                  disabled={deletingAgentId === agent.agentId}
                  onClick={() => onConfirmDelete(agent)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--tone-rose)] hover:bg-[var(--surface-elevated)] disabled:opacity-45 cursor-pointer"
                >
                  <Check size={13} weight="bold" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={m.common.cancel}
                  title={m.common.cancel}
                  onClick={onCancelDelete}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X size={13} weight="regular" aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label={m.sidebar.moreActions}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                title={m.sidebar.moreActions}
                onClick={handleMoreClick}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <DotsThree size={15} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        </>
      )}
    </li>
  );
}
