import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react';
import type {
  AgentInstanceSummary,
  ExecutionMode,
  ProjectWorkspace,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import type { NewChatDraftState, SendShortcutPreference } from '../../../state/workbench-store';
import { filterSlashCommands, type SlashCommandItem } from './constants';
import type { PeerDragPayload } from './composer-chips-types';
import {
  applyAtMentionSelection,
  buildUnifiedMentionCandidates,
  extractAtMentionContext,
  flattenWorkspaceTreeEntries,
  type AtMentionContext,
  type UnifiedMentionCandidate
} from './mentions';

export interface UseComposerPopoversParams {
  locale: EffectiveLocale;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (next: string) => void;
  onSubmitErrorChange: (next: string | null) => void;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  onCompactSession?: () => void | Promise<void>;
  onNewStandaloneChat: () => void;
  onSubmit: (options?: { forceSteer?: boolean }) => void;
  onAddPeerChip?: (peer: PeerDragPayload) => void;
  onBackspaceEmpty?: () => void;
  isWorking?: boolean;
  sendShortcut: SendShortcutPreference;
  isSendBlocked: boolean;
  isDraftMode: boolean;
  isInProject: boolean;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft: NewChatDraftState | null;
  peerAgents: readonly AgentInstanceSummary[];
  projects: readonly ProjectWorkspace[];
  workspaceTree?: readonly WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
}

export function useComposerPopovers({
  locale,
  composerRef,
  draft,
  onDraftChange,
  onSubmitErrorChange,
  onChangeExecutionMode,
  onCompactSession,
  onNewStandaloneChat,
  onSubmit,
  onAddPeerChip,
  onBackspaceEmpty,
  isWorking = false,
  sendShortcut,
  isSendBlocked,
  isDraftMode,
  isInProject,
  activeAgent,
  newChatDraft,
  peerAgents,
  projects,
  workspaceTree,
  onRequestWorkspaceTree
}: UseComposerPopoversParams) {
  const isComposingRef = useRef(false);
  const [mentionCtx, setMentionCtx] = useState<AtMentionContext | null>(null);
  const [mentionCaret, setMentionCaret] = useState(0);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);

  const canUseFileMentions = Boolean(
    isInProject || (isDraftMode && Boolean(newChatDraft?.projectId))
  );
  const hasPeerAgents = useMemo(
    () => peerAgents.some((a) => a.agentId !== activeAgent?.agentId && a.archivedAt === undefined),
    [activeAgent?.agentId, peerAgents]
  );
  const canUseAtMentions = canUseFileMentions || hasPeerAgents;

  const flattenedTree = useMemo(
    () => (canUseFileMentions ? flattenWorkspaceTreeEntries(workspaceTree) : []),
    [canUseFileMentions, workspaceTree]
  );

  const mentionCandidates = useMemo(() => {
    if (!mentionCtx || !canUseAtMentions) {
      return [];
    }
    return buildUnifiedMentionCandidates({
      peerAgents,
      workspaceEntries: flattenedTree,
      query: mentionCtx.query,
      activeAgentId: activeAgent?.agentId,
      projects,
      limitPerSection: 8
    });
  }, [activeAgent?.agentId, canUseAtMentions, flattenedTree, mentionCtx, peerAgents, projects]);

  const showMentionPopover = Boolean(
    canUseAtMentions && mentionCtx && mentionDismissedAt !== mentionCtx.startIndex
  );
  const slashCommands = useMemo(() => filterSlashCommands(draft, locale), [draft, locale]);
  const showSlashPopover = Boolean(
    !showMentionPopover && !slashDismissed && slashCommands.length > 0
  );

  useEffect(() => {
    if (!draft.startsWith('/')) {
      setSlashDismissed(false);
    }
    setSlashActiveIdx(0);
  }, [draft]);

  useEffect(() => {
    if (showMentionPopover && canUseFileMentions && (!workspaceTree || workspaceTree.length === 0)) {
      onRequestWorkspaceTree?.();
    }
  }, [canUseFileMentions, onRequestWorkspaceTree, showMentionPopover, workspaceTree]);

  useEffect(() => {
    setMentionActiveIdx(0);
  }, [mentionCtx?.query, mentionCtx?.startIndex]);

  const syncMentionState = useCallback(
    (nextText: string, caret: number) => {
      if (!canUseAtMentions) {
        setMentionCtx(null);
        return;
      }
      const ctx = extractAtMentionContext(nextText, caret);
      setMentionCtx(ctx);
      setMentionCaret(caret);
      if (!ctx || ctx.startIndex !== mentionDismissedAt) {
        setMentionDismissedAt(null);
      }
    },
    [canUseAtMentions, mentionDismissedAt]
  );

  const handleSelectMention = useCallback(
    (candidate: UnifiedMentionCandidate) => {
      if (!mentionCtx) {
        return;
      }
      if (candidate.kind === 'agent' && onAddPeerChip) {
        const before = draft.slice(0, mentionCtx.startIndex);
        const after = draft.slice(mentionCaret);
        const nextText =
          before.endsWith(' ') && after.startsWith(' ')
            ? `${before}${after.slice(1)}`
            : `${before}${after}`;
        const nextCaret = before.length;
        onAddPeerChip({
          agentId: candidate.agentId,
          displayName: candidate.label,
          engineType: candidate.engineType,
          ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
          ...(candidate.lifecycleState ? { lifecycleState: candidate.lifecycleState } : {}),
          ...(candidate.peerCollabCapability !== undefined
            ? { peerCollabCapability: candidate.peerCollabCapability }
            : {})
        });
        onDraftChange(nextText);
        setMentionCtx(null);
        setMentionDismissedAt(null);
        window.requestAnimationFrame(() => {
          const el = composerRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(nextCaret, nextCaret);
          }
        });
        return;
      }
      const { nextText, nextCaret } = applyAtMentionSelection(
        draft,
        mentionCtx.startIndex,
        mentionCaret,
        candidate.insertText
      );
      onDraftChange(nextText);
      setMentionCtx(null);
      setMentionDismissedAt(null);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [composerRef, draft, mentionCaret, mentionCtx, onAddPeerChip, onDraftChange]
  );

  const handleSelectSlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      setSlashDismissed(true);
      onSubmitErrorChange(null);
      if (cmd.id === 'clear') {
        onDraftChange('');
        onNewStandaloneChat();
        return;
      }
      if (cmd.id === 'compact') {
        onDraftChange('');
        void onCompactSession?.();
        return;
      }
      if (cmd.id === 'plan') {
        onChangeExecutionMode?.('plan');
      }
      onDraftChange(`${cmd.command} `);
      window.requestAnimationFrame(() => {
        composerRef.current?.focus();
      });
    },
    [
      composerRef,
      onChangeExecutionMode,
      onCompactSession,
      onDraftChange,
      onNewStandaloneChat,
      onSubmitErrorChange
    ]
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (showSlashPopover) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashActiveIdx((prev) => (prev + 1) % slashCommands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashActiveIdx((prev) => (prev - 1 + slashCommands.length) % slashCommands.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && slashCommands.length > 0) {
        event.preventDefault();
        const chosen = slashCommands[slashActiveIdx] ?? slashCommands[0];
        if (chosen) {
          handleSelectSlashCommand(chosen);
        }
        return;
      }
    }
    if (showMentionPopover) {
      if (event.key === 'ArrowDown' && mentionCandidates.length > 0) {
        event.preventDefault();
        setMentionActiveIdx((prev) => (prev + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp' && mentionCandidates.length > 0) {
        event.preventDefault();
        setMentionActiveIdx(
          (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length
        );
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (mentionCtx) {
          setMentionDismissedAt(mentionCtx.startIndex);
        }
        setMentionCtx(null);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && mentionCandidates.length > 0) {
        event.preventDefault();
        const chosen = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
        if (chosen) {
          handleSelectMention(chosen);
        }
        return;
      }
    }
    if (
      event.key === 'Backspace' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      onBackspaceEmpty
    ) {
      const el = event.currentTarget;
      if (el.selectionStart === 0 && el.selectionEnd === 0) {
        onBackspaceEmpty();
        return;
      }
    }
    if (event.key !== 'Enter') {
      return;
    }
    if (event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey && isWorking) {
      event.preventDefault();
      if (!isSendBlocked) {
        onSubmit({ forceSteer: true });
      }
      return;
    }
    const shouldSend =
      sendShortcut === 'enter'
        ? !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
        : (event.metaKey || event.ctrlKey) && !event.shiftKey;
    if (shouldSend) {
      event.preventDefault();
      if (!isSendBlocked) {
        onSubmit();
      }
    }
  };

  return {
    isComposingRef,
    showSlashPopover,
    slashCommands,
    slashActiveIdx,
    setSlashActiveIdx,
    handleSelectSlashCommand,
    showMentionPopover,
    mentionCandidates,
    mentionActiveIdx,
    setMentionActiveIdx,
    handleSelectMention,
    syncMentionState,
    handleKeyDown
  };
}
