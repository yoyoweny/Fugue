import { useEffect, useId, useState, type FormEvent } from 'react';
import { FolderOpen } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../i18n';
import { DialogShell } from './ui/DialogShell';

export interface RegisterProjectDialogProps {
  locale: EffectiveLocale;
  open: boolean;
  onClose: () => void;
  onPickNativeFolder?: () => Promise<void>;
  onSubmit: (name: string, workspaceRoot: string) => Promise<void>;
}

export function RegisterProjectDialog({
  locale,
  open,
  onClose,
  onPickNativeFolder,
  onSubmit
}: RegisterProjectDialogProps) {
  const m = getMessages(locale);
  const nameId = useId();
  const pathId = useId();

  const [name, setName] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
    }
  }, [open]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(name.trim(), workspaceRoot.trim());
      setName('');
      setWorkspaceRoot('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleNativePick = async () => {
    if (!onPickNativeFolder || submitting) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onPickNativeFolder();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={m.dialogs.openProjectTitle}
      description={m.dialogs.openProjectSubtitle}
      closeLabel={m.common.close}
      size="sm"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6"
      >
        <div className="h-px bg-[var(--edge-whisper)]" />

        {error && (
          <div
            role="alert"
            className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12.5px] text-[var(--tone-rose)]"
          >
            {error}
          </div>
        )}

        {onPickNativeFolder && (
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleNativePick()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <FolderOpen size={15} weight="regular" aria-hidden="true" />
            <span>{m.dialogs.pickFromOs}</span>
          </button>
        )}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={pathId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {m.dialogs.folderPathLabel}
          </label>
          <input
            id={pathId}
            type="text"
            value={workspaceRoot}
            onChange={(e) => setWorkspaceRoot(e.target.value)}
            placeholder={m.dialogs.folderPathPlaceholder}
            required
            autoFocus
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
          <span className="text-[11.5px] text-[var(--ink-muted)]">
            {m.dialogs.folderPathHint}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {m.dialogs.projectNameLabel}
          </label>
          <input
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={m.dialogs.projectNamePlaceholder}
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg bg-[var(--surface-field)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            {m.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !workspaceRoot.trim()}
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {submitting ? m.dialogs.openingProject : m.dialogs.openProjectSubmit}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
