import type {
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ProjectWorkspace
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import { KnowledgeManagerView } from './KnowledgeManagerView';
import { DialogShell } from './ui/DialogShell';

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
        <div className="flex flex-1 min-h-0 flex-col overflow-y-auto px-6 pb-6">
          <div className="mb-5 h-px bg-[var(--edge-whisper)]" />
          <KnowledgeManagerView
            locale={locale}
            scopeMode="project"
            projectId={project.projectId}
            collections={collections}
            documents={documents}
            onInspectDocument={onInspectDocument}
          />
        </div>
      )}
    </DialogShell>
  );
}
