import {
  useEffect,
  useId,
  useRef,
  useState,
  type DialogHTMLAttributes,
  type FormEvent
} from 'react';
import { getMessages, type EffectiveLocale } from '../i18n';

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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const nameId = useId();
  const pathId = useId();

  const [name, setName] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(name, workspaceRoot);
      setName('');
      setWorkspaceRoot('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="fg-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {open && (
        <>
          <div className="fg-dialog-header">
            <div className="fg-stack-sm" style={{ gap: '3px' }}>
              <h1 id={titleId} className="fg-dialog-title">
                {m.dialogs.openProjectTitle}
              </h1>
              <p className="fg-muted">{m.dialogs.openProjectSubtitle}</p>
            </div>
            <form method="dialog">
              <button
                type="submit"
                className="fg-icon-btn"
                value="cancel"
                aria-label={m.common.close}
              >
                ✕
              </button>
            </form>
          </div>

          <form className="fg-dialog-body" onSubmit={handleSubmit}>
            {error && (
              <div role="alert" className="fg-error-banner">
                {error}
              </div>
            )}

            {onPickNativeFolder && (
              <button
                type="button"
                className="fg-btn"
                onClick={() => void onPickNativeFolder()}
              >
                {m.dialogs.pickFromOs}
              </button>
            )}

            <div className="fg-stack-sm">
              <label htmlFor={pathId} style={{ fontSize: '12.5px', fontWeight: 550 }}>
                {m.dialogs.folderPathLabel}
              </label>
              <input
                id={pathId}
                type="text"
                className="fg-input mono"
                value={workspaceRoot}
                onChange={(e) => setWorkspaceRoot(e.target.value)}
                placeholder={m.dialogs.folderPathPlaceholder}
                required
                autoFocus
              />
              <span className="fg-muted" style={{ fontSize: '11.5px' }}>
                {m.dialogs.folderPathHint}
              </span>
            </div>

            <div className="fg-stack-sm">
              <label htmlFor={nameId} style={{ fontSize: '12.5px', fontWeight: 550 }}>
                {m.dialogs.projectNameLabel}
              </label>
              <input
                id={nameId}
                type="text"
                className="fg-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={m.dialogs.projectNamePlaceholder}
              />
            </div>

            <div className="fg-row" style={{ justifyContent: 'flex-end', marginTop: '4px' }}>
              <button type="button" className="fg-btn" onClick={onClose} disabled={submitting}>
                {m.common.cancel}
              </button>
              <button
                type="submit"
                className="fg-btn fg-btn-primary"
                disabled={submitting || !workspaceRoot.trim()}
              >
                {submitting ? m.dialogs.openingProject : m.dialogs.openProjectSubmit}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}
