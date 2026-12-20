import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DiffHunkStateMachine,
  parseUnifiedDiff,
  type ParsedDiffHunk,
  type ParsedFileDiff
} from '@fugue/client-core';
import type {
  DiffHunkDecision,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceRevertDiffHunkInput,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { ownRecordGet } from '../../state/helpers/preferences-storage';
import { DIFF_UNDO_TOAST_DURATION_MS, type DiffUndoToastState } from '../../state/slices/types';
import type { DiffCommentTarget, DiffInlineReviewComment } from './types';
import { useDiffGitActions } from './useDiffGitActions';
import { buildDiffHunkRevertInput, formatDiffInlineCommentsPrompt } from './workbench-utils';

export interface ParsedDiffFileEntry {
  file: WorkspaceGitDiffRpcResult['files'][number];
  cacheKey: string;
  parsed: ParsedFileDiff | null;
  totalLines: number;
}

export interface UseDiffReviewStateOptions {
  locale: EffectiveLocale;
  agentId: string;
  gitDiff?: WorkspaceGitDiffRpcResult;
  diffUndoToast?: DiffUndoToastState | null;
  onRefreshDiff: () => void | Promise<void>;
  onRevertDiffHunk?: (
    filePath: string,
    hunk: WorkspaceRevertDiffHunkInput
  ) => Promise<WorkspaceRevertDiffHunkRpcResult>;
  onUndoLastDiffRevert?: () => Promise<WorkspaceRevertDiffHunkRpcResult | null>;
  onDismissDiffUndoToast?: () => void;
  onDiscardGitFile?: (filePath: string) => Promise<void>;
  onCommitGitChanges?: (
    message: string,
    paths?: string[]
  ) => Promise<WorkspaceGitCommitRpcResult | void>;
  onGenerateCommitMessage?: (
    paths?: string[]
  ) => Promise<WorkspaceGitGenerateCommitMessageRpcResult | string | void>;
  onSendDiffCommentsToAgent?: (formattedPrompt: string) => void | Promise<void>;
  onInsertToMain: (text: string) => void;
}

export function useDiffReviewState({
  locale,
  agentId,
  gitDiff,
  diffUndoToast,
  onRefreshDiff,
  onRevertDiffHunk,
  onUndoLastDiffRevert,
  onDismissDiffUndoToast,
  onDiscardGitFile,
  onCommitGitChanges,
  onGenerateCommitMessage,
  onSendDiffCommentsToAgent,
  onInsertToMain
}: UseDiffReviewStateOptions) {
  const zh = locale === 'zh-CN';

  const [selectedFileFilter, setSelectedFileFilter] = useState<string>('__all__');
  const [expandedLargeDiffs, setExpandedLargeDiffs] = useState<Record<string, boolean>>({});
  const [gitFeedback, setGitFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [confirmRevertAll, setConfirmRevertAll] = useState(false);
  const [revertingAll, setRevertingAll] = useState(false);
  const [revertingHunkId, setRevertingHunkId] = useState<string | null>(null);
  const [undoingRevert, setUndoingRevert] = useState(false);
  const [decisionsByKey, setDecisionsByKey] = useState<
    Record<string, Record<string, DiffHunkDecision>>
  >({});
  const [localUndoToast, setLocalUndoToast] = useState<DiffUndoToastState | null>(null);
  const [reviewComments, setReviewComments] = useState<DiffInlineReviewComment[]>([]);
  const [commentTarget, setCommentTarget] = useState<DiffCommentTarget | null>(null);
  const [commentDraft, setCommentDraft] = useState('');

  const machinesRef = useRef<Map<string, DiffHunkStateMachine>>(new Map());
  const lastRevertedKeyRef = useRef<string | null>(null);
  const localToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const gitActions = useDiffGitActions({
    locale,
    agentId,
    onRefreshDiff,
    onDiscardGitFile,
    onCommitGitChanges,
    onGenerateCommitMessage,
    onSetFeedback: setGitFeedback,
    onClearCommentsForFile: (filePath) =>
      setReviewComments((prev) => prev.filter((item) => item.filePath !== filePath))
  });

  useEffect(() => {
    setSelectedFileFilter('__all__');
    setGitFeedback(null);
    setConfirmRevertAll(false);
    setReviewComments([]);
    setCommentTarget(null);
    setCommentDraft('');
    setLocalUndoToast(null);
    machinesRef.current.clear();
    setDecisionsByKey({});
  }, [agentId]);

  useEffect(() => {
    return () => {
      if (localToastTimerRef.current !== null) clearTimeout(localToastTimerRef.current);
    };
  }, []);

  const parsedEntries = useMemo<ParsedDiffFileEntry[]>(() => {
    return (gitDiff?.files ?? []).map((file) => {
      const parsed = parseUnifiedDiff(file.diff || '', file.path)[0] ?? null;
      const totalLines = parsed
        ? parsed.hunks.reduce((sum, h) => sum + h.lines.length + 1, 0)
        : 0;
      const cacheKey = `${file.path}::${file.additions}:${file.deletions}:${file.diff.length}`;
      return { file, cacheKey, parsed, totalLines };
    });
  }, [gitDiff]);

  useEffect(() => {
    if (
      selectedFileFilter !== '__all__' &&
      !parsedEntries.some((entry) => entry.file.path === selectedFileFilter)
    ) {
      setSelectedFileFilter('__all__');
    }
  }, [parsedEntries, selectedFileFilter]);

  const visibleEntries = useMemo(
    () =>
      selectedFileFilter === '__all__'
        ? parsedEntries
        : parsedEntries.filter((e) => e.file.path === selectedFileFilter),
    [parsedEntries, selectedFileFilter]
  );

  const getOrCreateMachine = (entry: ParsedDiffFileEntry): DiffHunkStateMachine | null => {
    if (!entry.parsed) return null;
    const existing = machinesRef.current.get(entry.cacheKey);
    if (existing) return existing;
    const machine = new DiffHunkStateMachine(entry.parsed);
    machinesRef.current.set(entry.cacheKey, machine);
    return machine;
  };

  const syncDecisions = (cacheKey: string, machine: DiffHunkStateMachine) => {
    setDecisionsByKey((prev) => ({ ...prev, [cacheKey]: machine.getSnapshot().decisions }));
  };

  const scheduleLocalToast = (filePath: string, undoToken?: string, undoText?: string) => {
    if (diffUndoToast !== undefined) return;
    if (localToastTimerRef.current !== null) clearTimeout(localToastTimerRef.current);
    const createdAt = Date.now();
    setLocalUndoToast({
      projectId: 'local',
      agentId,
      filePath,
      ...(undoToken ? { undoToken } : {}),
      ...(undoText !== undefined ? { undoText } : {}),
      createdAt,
      expiresAt: createdAt + DIFF_UNDO_TOAST_DURATION_MS
    });
    localToastTimerRef.current = setTimeout(() => {
      localToastTimerRef.current = null;
      setLocalUndoToast(null);
    }, DIFF_UNDO_TOAST_DURATION_MS);
  };

  const handleKeepHunk = (entry: ParsedDiffFileEntry, hunk: ParsedDiffHunk) => {
    const machine = getOrCreateMachine(entry);
    if (!machine) return;
    machine.keepHunk(hunk.id);
    syncDecisions(entry.cacheKey, machine);
  };

  const handleKeepAllHunks = () => {
    const next: Record<string, Record<string, DiffHunkDecision>> = {};
    for (const entry of visibleEntries) {
      const machine = getOrCreateMachine(entry);
      if (machine) next[entry.cacheKey] = machine.keepAll().decisions;
    }
    setDecisionsByKey((prev) => ({ ...prev, ...next }));
  };

  const handleRevertHunk = async (entry: ParsedDiffFileEntry, hunk: ParsedDiffHunk) => {
    if (revertingHunkId) return;
    setRevertingHunkId(hunk.id);
    setGitFeedback(null);
    try {
      const input = buildDiffHunkRevertInput(hunk);
      const res: WorkspaceRevertDiffHunkRpcResult = onRevertDiffHunk
        ? await onRevertDiffHunk(entry.file.path, input)
        : { ok: true, filePath: entry.file.path };
      if (!res.ok) {
        setGitFeedback({
          tone: 'err',
          text: res.error || (zh ? '回滚代码块失败' : 'Failed to revert hunk')
        });
        return;
      }
      const machine = getOrCreateMachine(entry);
      if (machine) {
        machine.revertHunk(hunk.id);
        syncDecisions(entry.cacheKey, machine);
        lastRevertedKeyRef.current = entry.cacheKey;
      }
      scheduleLocalToast(res.filePath || entry.file.path, res.undoToken, res.undoText);
    } catch (err) {
      setGitFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRevertingHunkId(null);
    }
  };

  const handleRevertAllConfirm = async () => {
    if (revertingAll) return;
    setRevertingAll(true);
    setGitFeedback(null);
    try {
      for (const entry of visibleEntries) {
        const machine = getOrCreateMachine(entry);
        const hunks = entry.parsed?.hunks ?? [];
        if (onRevertDiffHunk && hunks.length > 0) {
          for (const hunk of [...hunks].reverse()) {
            if (ownRecordGet(ownRecordGet(decisionsByKey, entry.cacheKey), hunk.id) === 'reverted') continue;
            const res = await onRevertDiffHunk(entry.file.path, buildDiffHunkRevertInput(hunk));
            if (res.ok && machine) {
              machine.revertHunk(hunk.id);
              syncDecisions(entry.cacheKey, machine);
            }
          }
        } else if (onDiscardGitFile) {
          await onDiscardGitFile(entry.file.path);
        } else if (machine) {
          machine.revertAll();
          syncDecisions(entry.cacheKey, machine);
        }
      }
      setConfirmRevertAll(false);
      await Promise.resolve(onRefreshDiff());
    } catch (err) {
      setGitFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRevertingAll(false);
    }
  };

  const handleUndoRevert = async () => {
    if (undoingRevert) return;
    setUndoingRevert(true);
    try {
      if (onUndoLastDiffRevert) await onUndoLastDiffRevert();
      if (lastRevertedKeyRef.current) {
        const machine = machinesRef.current.get(lastRevertedKeyRef.current);
        if (machine) {
          machine.undoLast();
          syncDecisions(lastRevertedKeyRef.current, machine);
        }
      }
      setLocalUndoToast(null);
    } catch (err) {
      setGitFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setUndoingRevert(false);
    }
  };

  const handleDismissToast = () => {
    if (localToastTimerRef.current !== null) {
      clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = null;
    }
    setLocalUndoToast(null);
    onDismissDiffUndoToast?.();
  };

  const handleSaveInlineComment = () => {
    if (!commentTarget) return;
    const text = commentDraft.trim();
    if (!text) return;
    setReviewComments((prev) => [
      ...prev,
      {
        id: `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        filePath: commentTarget.filePath,
        lineNumber: commentTarget.lineNumber,
        lineKind: commentTarget.lineKind,
        lineText: commentTarget.lineText,
        comment: text
      }
    ]);
    setCommentTarget(null);
    setCommentDraft('');
  };

  const handleSendAllCommentsToAgent = () => {
    const prompt = formatDiffInlineCommentsPrompt(reviewComments, locale);
    if (!prompt) return;
    if (onSendDiffCommentsToAgent) {
      void Promise.resolve(onSendDiffCommentsToAgent(prompt)).catch(() => undefined);
    } else {
      onInsertToMain(prompt);
    }
    setReviewComments([]);
    setCommentTarget(null);
    setCommentDraft('');
  };

  return {
    ...gitActions,
    selectedFileFilter,
    setSelectedFileFilter,
    expandedLargeDiffs,
    setExpandedLargeDiffs,
    gitFeedback,
    setGitFeedback,
    confirmRevertAll,
    setConfirmRevertAll,
    revertingAll,
    revertingHunkId,
    undoingRevert,
    decisionsByKey,
    effectiveUndoToast: diffUndoToast !== undefined ? diffUndoToast : localUndoToast,
    reviewComments,
    setReviewComments,
    commentTarget,
    setCommentTarget,
    commentDraft,
    setCommentDraft,
    parsedEntries,
    visibleEntries,
    handleKeepHunk,
    handleKeepAllHunks,
    handleRevertHunk,
    handleRevertAllConfirm,
    handleUndoRevert,
    handleDismissToast,
    handleSaveInlineComment,
    handleSendAllCommentsToAgent
  };
}
