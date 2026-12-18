import { Sparkle } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../i18n';

export interface DiffGitCommitBarProps {
  locale: EffectiveLocale;
  commitMessage: string;
  committingGit: boolean;
  generatingCommitMsg: boolean;
  canGenerateMessage: boolean;
  canCommit: boolean;
  onChangeCommitMessage: (next: string) => void;
  onGenerateCommitMessage: () => void;
  onSubmitCommit: () => void;
}

export function DiffGitCommitBar({
  locale,
  commitMessage,
  committingGit,
  generatingCommitMsg,
  canGenerateMessage,
  canCommit,
  onChangeCommitMessage,
  onGenerateCommitMessage,
  onSubmitCommit
}: DiffGitCommitBarProps) {
  const zh = locale === 'zh-CN';

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmitCommit();
      }}
      data-testid="diff-git-commit-bar"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2"
    >
      <input
        type="text"
        value={commitMessage}
        disabled={committingGit}
        onChange={(e) => onChangeCommitMessage(e.target.value)}
        placeholder={zh ? '输入 Git 提交说明…' : 'Commit message…'}
        aria-label={zh ? 'Git 提交说明' : 'Git commit message'}
        className="h-7 min-w-[140px] flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)] disabled:opacity-50"
      />
      {canGenerateMessage && (
        <button
          type="button"
          disabled={generatingCommitMsg || committingGit}
          onClick={onGenerateCommitMessage}
          data-testid="diff-generate-commit-msg-btn"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
        >
          <Sparkle
            size={12.5}
            weight="regular"
            className={generatingCommitMsg ? 'animate-pulse text-[var(--accent-ink)]' : ''}
            aria-hidden="true"
          />
          <span>
            {generatingCommitMsg
              ? zh
                ? '生成中…'
                : 'Generating…'
              : zh
                ? 'AI 生成说明'
                : 'AI Message'}
          </span>
        </button>
      )}
      {canCommit && (
        <button
          type="submit"
          disabled={!commitMessage.trim() || committingGit}
          data-testid="diff-commit-btn"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <span>
            {committingGit ? (zh ? '提交中…' : 'Committing…') : zh ? '提交' : 'Commit'}
          </span>
        </button>
      )}
    </form>
  );
}
