import { useEffect, useState } from 'react';
import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';

export interface UseDiffGitActionsOptions {
  locale: EffectiveLocale;
  agentId: string;
  onRefreshDiff: () => void | Promise<void>;
  onDiscardGitFile?: (filePath: string) => Promise<void>;
  onCommitGitChanges?: (
    message: string,
    paths?: string[]
  ) => Promise<WorkspaceGitCommitRpcResult | void>;
  onGenerateCommitMessage?: (
    paths?: string[]
  ) => Promise<WorkspaceGitGenerateCommitMessageRpcResult | string | void>;
  onSetFeedback: (feedback: { tone: 'ok' | 'err'; text: string } | null) => void;
  onClearCommentsForFile: (filePath: string) => void;
}

export function useDiffGitActions({
  locale,
  agentId,
  onRefreshDiff,
  onDiscardGitFile,
  onCommitGitChanges,
  onGenerateCommitMessage,
  onSetFeedback,
  onClearCommentsForFile
}: UseDiffGitActionsOptions) {
  const zh = locale === 'zh-CN';
  const [commitBarOpen, setCommitBarOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [generatingCommitMsg, setGeneratingCommitMsg] = useState(false);
  const [committingGit, setCommittingGit] = useState(false);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [discardingPath, setDiscardingPath] = useState<string | null>(null);

  useEffect(() => {
    setCommitBarOpen(false);
    setCommitMessage('');
    setConfirmDiscardPath(null);
  }, [agentId]);

  const handleGenerateCommitMessageClick = async () => {
    if (!onGenerateCommitMessage || generatingCommitMsg) return;
    setGeneratingCommitMsg(true);
    onSetFeedback(null);
    try {
      const res = await onGenerateCommitMessage();
      const text =
        typeof res === 'string'
          ? res.trim()
          : res && typeof res.message === 'string'
            ? res.message.trim()
            : '';
      if (text) setCommitMessage(text);
    } catch (err) {
      onSetFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGeneratingCommitMsg(false);
    }
  };

  const handleCommitGitClick = async () => {
    const trimmed = commitMessage.trim();
    if (!onCommitGitChanges || !trimmed || committingGit) return;
    setCommittingGit(true);
    onSetFeedback(null);
    try {
      const res = await onCommitGitChanges(trimmed);
      setCommitMessage('');
      const hashNote = res?.commitHash ? ` (${res.commitHash.slice(0, 7)})` : '';
      onSetFeedback({
        tone: 'ok',
        text: zh ? `已提交更改${hashNote}` : `Committed changes${hashNote}`
      });
      await Promise.resolve(onRefreshDiff());
    } catch (err) {
      onSetFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setCommittingGit(false);
    }
  };

  const handleDiscardFileConfirm = async (filePath: string) => {
    if (!onDiscardGitFile || discardingPath) return;
    setDiscardingPath(filePath);
    onSetFeedback(null);
    try {
      await onDiscardGitFile(filePath);
      setConfirmDiscardPath(null);
      onClearCommentsForFile(filePath);
      await Promise.resolve(onRefreshDiff());
    } catch (err) {
      onSetFeedback({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setDiscardingPath(null);
    }
  };

  return {
    commitBarOpen,
    setCommitBarOpen,
    commitMessage,
    setCommitMessage,
    generatingCommitMsg,
    committingGit,
    confirmDiscardPath,
    setConfirmDiscardPath,
    discardingPath,
    handleGenerateCommitMessageClick,
    handleCommitGitClick,
    handleDiscardFileConfirm
  };
}
