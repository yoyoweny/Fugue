import { useEffect, useId, useRef, type DialogHTMLAttributes } from 'react';
import type {
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ProjectWorkspace
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import { KnowledgeManagerView } from './KnowledgeManagerView';

export interface ProjectSettingsDialogProps {
  locale: EffectiveLocale;
  project: ProjectWorkspace | null;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onClose: () => void;
  onInspectDocument: (docId: string) => void;
}

export function ProjectSettingsDialog({
  locale,
  project,
  collections,
  documents,
  onClose,
  onInspectDocument
}: ProjectSettingsDialogProps) {
  const m = getMessages(locale);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (project && !dialog.open) {
      dialog.showModal();
    } else if (!project && dialog.open) {
      dialog.close();
    }
  }, [project]);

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
      const isTopMost = () => {
        const openDialogs = document.querySelectorAll('dialog[open]');
        return openDialogs[openDialogs.length - 1] === dialog;
      };
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isTopMost() && isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isTopMost() && isOutside(e)) {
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

  return (
    <dialog
      ref={dialogRef}
      className="fg-dialog fg-dialog-wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {project && (
        <>
          <div className="fg-dialog-header">
            <div className="fg-stack-sm" style={{ gap: '3px' }}>
              <h1 id={titleId} className="fg-dialog-title">
                {m.projectSettings.title(project.name)}
              </h1>
              <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                {m.projectSettings.workspacePath}: {project.workspaceRoot}
              </span>
            </div>
            <form method="dialog">
              <button
                type="submit"
                className="fg-icon-btn"
                value="close"
                aria-label={m.common.close}
                autoFocus
              >
                ✕
              </button>
            </form>
          </div>

          <div className="fg-dialog-body">
            <KnowledgeManagerView
              locale={locale}
              scopeMode="project"
              projectId={project.projectId}
              collections={collections}
              documents={documents}
              onInspectDocument={onInspectDocument}
            />
          </div>
        </>
      )}
    </dialog>
  );
}
