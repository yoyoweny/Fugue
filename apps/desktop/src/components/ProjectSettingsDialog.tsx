import { useEffect, useId, useState, type FormEvent } from 'react';
import { Trash, WarningCircle } from '@phosphor-icons/react';
import type {
  KbIngestFileRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectWorkspace,
  WorktreeDeleteAction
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
  onDeleteProject?: (projectId: string, worktreeAction?: WorktreeDeleteAction) => Promise<void>;
  onInspectDeleteProjectSafety?: (
    projectId: string
  ) => Promise<ProjectInspectDeleteSafetyRpcResult | null>;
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
  onInspectDeleteProjectSafety,
  onCreateCollection,
  onIngestDocument,
  onIngestFile,
  onDeleteDocument
}: ProjectSettingsDialogProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const renameInputId = useId();

  const [nameDraft, setNameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [inspectingSafety, setInspectingSafety] = useState(false);
  const [dirtyProjectSafety, setDirtyProjectSafety] =
    useState<ProjectInspectDeleteSafetyRpcResult | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(project?.name ?? '');
    setConfirmingDelete(false);
    setDirtyProjectSafety(null);
    setInspectingSafety(false);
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

  const handleBeginDelete = async () => {
    if (!project || inspectingSafety || deleting) {
      return;
    }
    setError(null);
    setDirtyProjectSafety(null);
    if (onInspectDeleteProjectSafety) {
      setInspectingSafety(true);
      try {
        const safety = await onInspectDeleteProjectSafety(project.projectId).catch(() => null);
        if (safety && !safety.safeToDelete && safety.unsafeAgents.length > 0) {
          setDirtyProjectSafety(safety);
        }
      } finally {
        setInspectingSafety(false);
      }
    }
    setConfirmingDelete(true);
  };

  const handleDeleteConfirm = async (worktreeAction?: WorktreeDeleteAction) => {
    if (!project || !onDeleteProject || deleting) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await onDeleteProject(project.projectId, worktreeAction);
      setConfirmingDelete(false);
      setDirtyProjectSafety(null);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!worktreeAction && msg.includes('WORKTREE_DIRTY')) {
        setDirtyProjectSafety({
          projectId: project.projectId,
          safeToDelete: false,
          unsafeAgents: [
            {
              agentId: '',
              hasWorktree: true,
              safeToDelete: false,
              dirtyFiles: [],
              untrackedFiles: [],
              unmergedCommitCount: 0,
              uninspectable: true
            }
          ]
        });
        setConfirmingDelete(true);
      } else {
        setError(msg);
      }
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
        <div
          onKeyDown={(event) => event.stopPropagation()}
          className="flex flex-1 min-h-0 flex-col gap-6 overflow-y-auto px-6 pb-6"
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

                {confirmingDelete && dirtyProjectSafety ? (
                  <div className="flex w-full flex-col gap-3 rounded-xl bg-[var(--tone-amber-soft)] p-3.5 text-[12.5px]">
                    <div className="flex items-start gap-2 text-[var(--tone-amber)]">
                      <WarningCircle size={17} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
                      <div className="flex flex-col gap-1">
                        <span className="font-semibold">{m.sidebar.dirtyWorktreeDeleteTitle}</span>
                        <span className="leading-relaxed">
                          {dirtyProjectSafety.unsafeAgents.some((a) => a.uninspectable)
                            ? m.sidebar.dirtyWorktreeUninspectable
                            : isZh
                              ? `该项目下有 ${dirtyProjectSafety.unsafeAgents.length} 个独立分支工作区存在未提交改动或未合并提交。请选择如何处理工作区代码：`
                              : `${dirtyProjectSafety.unsafeAgents.length} isolated branch workspace(s) in this project contain uncommitted changes or unmerged commits. Choose how to handle those files:`}
                        </span>
                      </div>
                    </div>

                    {dirtyProjectSafety.unsafeAgents.some(
                      (a) => a.branchName || a.dirtyFiles.length > 0 || a.untrackedFiles.length > 0
                    ) && (
                      <div className="flex flex-col gap-1 rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                        {dirtyProjectSafety.unsafeAgents.slice(0, 6).map((item, idx) => (
                          <div key={item.agentId || `unsafe-${idx}`} className="truncate">
                            {item.branchName ?? item.worktreePath ?? item.agentId} ·{' '}
                            {m.sidebar.dirtyWorktreeFilesSummary(
                              item.dirtyFiles.length,
                              item.untrackedFiles.length,
                              item.unmergedCommitCount
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => {
                          setConfirmingDelete(false);
                          setDirtyProjectSafety(null);
                        }}
                        className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                      >
                        {m.common.cancel}
                      </button>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleDeleteConfirm('keep')}
                          className="rounded-lg bg-[var(--surface-active)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                        >
                          {isZh ? '仅移除项目（保留代码）' : 'Remove Project (Keep Code)'}
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleDeleteConfirm('discard')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-1.5 text-[12px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                        >
                          <Trash size={13} weight="regular" aria-hidden="true" />
                          <span>{isZh ? '移除并丢弃改动' : 'Remove & Discard Changes'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : confirmingDelete ? (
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
                    disabled={inspectingSafety}
                    onClick={() => void handleBeginDelete()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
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
