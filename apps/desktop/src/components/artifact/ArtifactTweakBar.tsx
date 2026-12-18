import { useState } from 'react';
import { ArrowUp } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../i18n';

export interface ArtifactTweakBarProps {
  locale: EffectiveLocale;
  onRequestTweak: (instruction: string) => void;
}

export function ArtifactTweakBar({ locale, onRequestTweak }: ArtifactTweakBarProps) {
  const zh = locale === 'zh-CN';
  const [tweakDraft, setTweakDraft] = useState('');

  const handleSubmit = () => {
    const trimmed = tweakDraft.trim();
    if (!trimmed) {
      return;
    }
    onRequestTweak(trimmed);
    setTweakDraft('');
  };

  return (
    <form
      data-testid="artifact-tweak-bar"
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
      className="flex shrink-0 items-center gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2"
    >
      <input
        type="text"
        value={tweakDraft}
        onChange={(e) => setTweakDraft(e.target.value)}
        placeholder={
          zh
            ? '输入微调需求发送给主对话（如“调整为两栏布局”）…'
            : 'Request a revision in main chat (e.g. "Switch to 2 columns")…'
        }
        aria-label={zh ? '画布微调指令' : 'Artifact revision instruction'}
        className="h-7 min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
      />
      <button
        type="submit"
        disabled={!tweakDraft.trim()}
        aria-label={zh ? '发送修改要求' : 'Send revision'}
        title={zh ? '发送修改要求' : 'Send revision'}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
      >
        <ArrowUp size={13} weight="bold" aria-hidden="true" />
      </button>
    </form>
  );
}
