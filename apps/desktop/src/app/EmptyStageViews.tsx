import { ArrowRight, FolderPlus, NotePencil, Sparkle, UserCircle } from '@phosphor-icons/react';
import { FugueMark } from '../components/ui/FugueMark';
import type { Messages } from '../i18n';

export interface ColdEmptyStageProps {
  m: Messages;
  onConfigureModel: () => void;
  onOpenAccountSync: () => void;
}

/**
 * State 1 · Cold Empty (§3.2):
 * Centered 40px FugueMark + title ("Connect a model to begin") + strictly 2 action buttons.
 * Zero blocking welcome wizard, zero multi-column feature cards.
 */
export function ColdEmptyStage({
  m,
  onConfigureModel,
  onOpenAccountSync
}: ColdEmptyStageProps) {
  return (
    <section
      data-testid="stage-cold-empty"
      className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center"
    >
      <div className="flex max-w-[420px] flex-col items-center gap-4">
        <FugueMark size={40} className="text-[var(--ink-primary)]" />
        <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {m.stage.connectModelToStart}
        </h2>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            data-testid="cold-empty-configure-btn"
            onClick={onConfigureModel}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
          >
            <Sparkle size={14} weight="fill" aria-hidden="true" />
            <span>{m.stage.configureModelOrEngine}</span>
            <ArrowRight size={14} weight="regular" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="cold-empty-sync-btn"
            onClick={onOpenAccountSync}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <UserCircle size={15} weight="regular" aria-hidden="true" />
            <span>{m.stage.signInToSyncConfig}</span>
          </button>
        </div>
      </div>
    </section>
  );
}

export interface ReadyIdleStageProps {
  m: Messages;
  onStartNewChat: () => void;
  onAddProject: () => void;
}

/**
 * State 2 · Ready Idle (§3.2):
 * Centered 32px FugueMark + prompt ("How can I help?") + lightweight actions.
 */
export function ReadyIdleStage({ m, onStartNewChat, onAddProject }: ReadyIdleStageProps) {
  return (
    <section
      data-testid="stage-ready-idle"
      className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center"
    >
      <div className="flex max-w-[380px] flex-col items-center gap-5">
        <FugueMark size={32} className="text-[var(--ink-primary)]" />
        <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {m.stage.howCanIHelp}
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onStartNewChat}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <NotePencil size={15} weight="regular" aria-hidden="true" />
            <span>{m.sidebar.newChat}</span>
          </button>
          <button
            type="button"
            onClick={onAddProject}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <FolderPlus size={15} weight="regular" aria-hidden="true" />
            <span>{m.stage.idleAddProject}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
