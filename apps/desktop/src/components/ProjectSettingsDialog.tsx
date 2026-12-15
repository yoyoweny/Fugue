import { useEffect, useId, useState, type FormEvent } from 'react';
import { Trash } from '@phosphor-icons/react';
import type {
  KbIngestFileRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ProjectWorkspace
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import {
  KnowledgeManagerView,
  type CreateKbCollectionInput,
  type IngestKbDocumentInput,
  type IngestKbFileInput
} from './KnowledgeManagerView';
import { DialogShell } from './ui/DialogShell';

export interface ProjectSettingsDialogProps {
  locale: EffectiveLocale;
  project: ProjectWorkspace | null;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onClose: () => void;
  onInspectDocument: (docId: string) => void;
  onRenameProject?: (projectId: string, name: string) => Promise<void>;
  onDeleteProject?: (projectId: string) => Promise<void>;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
  onDeleteDocument?: (docId: string) => Promise<void>;
}

export function ProjectSettingsDialog({
  locale,
  project,
  collections,
  documents,
  onClose,
  onInspectDocument,
  onRenameProject,
  onDeleteProject,
  onCreateCollection,
  onIngestDocument,
  onIngestFile,
  onDeleteDocument
}: ProjectSettingsDialogProps) {
  const m = getMessages(locale);
  const renameInputId = useId();

  const [nameDraft, setNameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(project?.name ?? '');
    setConfirmingDelete(false);
    setError(null);
  }, [project?.projectId, project?.name]);

  const handleRenameSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project || !onRenameProject || renaming) {
      return;
    }
    const cleanName = nameDraft.trim();
    if (!cleanName || cleanName === project.name) {
      return;
    }
    setRenaming(true);
    setError(null);
    try {
      await onRenameProject(project.projectId, cleanName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!project || !onDeleteProject || deleting) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await onDeleteProject(project.projectId);
      setConfirmingDelete(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const canSaveRename = Boolean(
    project && onRenameProject && !renaming && nameDraft.trim().length > 0 && nameDraft.trim() !== project.name
  );

  return (
    <DialogShell
      open={Boolean(project)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={project ? m.projectSettings.title(project.name) : ''}
      description={
        project ? `${m.projectSettings.workspacePath}: ${project.workspaceRoot}` : undefined
      }
      closeLabel={m.common.close}
      size="wide"
    >
      {project && (
        <div className="flex flex-1 min-h-0 flex-col gap-6 overflow-y-auto px-6 pb-6">
          <div className="h-px bg-[var(--edge-whisper)]" />

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12.5px] text-[var(--tone-rose)]"
            >
              {error}
            </div>
          )}

          {onRenameProject && (
            <form
              onSubmit={(e) => void handleRenameSubmit(e)}
              className="flex flex-wrap items-end gap-2.5"
            >
              <div className="flex flex-1 min-w-[220px] flex-col gap-1.5">
                <label
                  htmlFor={renameInputId}
                  className="text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  {m.projectSettings.renameProject}
                </label>
                <input
                  id={renameInputId}
                  type="text"
                  value={nameDraft}
                  disabled={renaming}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder={m.projectSettings.renameProjectPlaceholder}
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] disabled:opacity-55"
                />
              </div>
              <button
                type="submit"
                disabled={!canSaveRename}
                className="rounded-lg bg-[var(--accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {renaming ? m.common.saving : m.common.save}
              </button>
            </form>
          )}

          {onRenameProject && <div className="h-px bg-[var(--edge-whisper)]" />}

          <KnowledgeManagerView
            locale={locale}
            scopeMode="project"
            projectId={project.projectId}
            collections={collections}
            documents={documents}
            onInspectDocument={onInspectDocument}
            onCreateCollection={onCreateCollection}
            onIngestDocument={onIngestDocument}
            onIngestFile={onIngestFile}
            onDeleteDocument={onDeleteDocument}
          />

          {onDeleteProject && (
            <>
              <div className="h-px bg-[var(--edge-whisper)]" />
              <section className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <div className="flex flex-col gap-0.5 max-w-[520px]">
                  <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                    {m.projectSettings.deleteProject}
                  </span>
                  <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {m.projectSettings.deleteProjectHint}
                  </span>
                </div>

                {confirmingDelete ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmingDelete(false)}
                      className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                    >
                      {m.common.cancel}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDeleteConfirm()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tone-rose-soft)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                    >
                      <Trash size={13} weight="regular" aria-hidden="true" />
                      <span>{m.projectSettings.deleteProjectConfirm}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
                  >
                    <Trash size={13} weight="regular" aria-hidden="true" />
                    <span>{m.projectSettings.deleteProject}</span>
                  </button>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </DialogShell>
  );
}
