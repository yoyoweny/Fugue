import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent
} from 'react';
import { UploadSimple } from '@phosphor-icons/react';
import type {
  AccessClearanceTier,
  KbIngestFileRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { isDesktopShell, pickKbFile } from '../../services/desktop-bridge';
import { CollectionCreateForm } from './CollectionCreateForm';
import { DocumentIngestForm } from './DocumentIngestForm';
import {
  SUPPORTED_DOC_ACCEPT_ATTR,
  bumpRevisionVersion,
  readBrowserFileForIngest,
  stagePickedKbFile,
  todayIsoDate,
  type StagedFileResult
} from './helpers';
import { submitKnowledgeIngest } from './ingest-submit';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput,
  KbIngestFeedback,
  LoadedKbFileMeta,
  StagedKbFile
} from './types';

export interface FileIngestSectionProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  activeForm: 'none' | 'collection' | 'document';
  onActiveFormChange: (next: 'none' | 'collection' | 'document') => void;
  visibleCollections: KnowledgeCollection[];
  revisableDocs: KnowledgeDocumentMeta[];
  formBusy: boolean;
  onFormBusyChange: (busy: boolean) => void;
  onFormError: (error: string | null) => void;
  onIngestFeedback: (feedback: KbIngestFeedback | null) => void;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
}

export function FileIngestSection({
  locale,
  scopeMode,
  projectId,
  activeForm,
  onActiveFormChange,
  visibleCollections,
  revisableDocs,
  formBusy,
  onFormBusyChange,
  onFormError,
  onIngestFeedback,
  onCreateCollection,
  onIngestDocument,
  onIngestFile
}: FileIngestSectionProps) {
  const isZh = locale === 'zh-CN';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [ingestMode, setIngestMode] = useState<'new' | 'revise'>('new');
  const [targetLineageId, setTargetLineageId] = useState('');
  const [docCollectionId, setDocCollectionId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docVersion, setDocVersion] = useState('v1.0');
  const [docEffectiveFrom, setDocEffectiveFrom] = useState(() => todayIsoDate());
  const [docChangeSummary, setDocChangeSummary] = useState('');
  const [docTier, setDocTier] = useState<AccessClearanceTier>('internal');
  const [docSourceUri, setDocSourceUri] = useState('');
  const [docContent, setDocContent] = useState('');
  const [stagedFile, setStagedFile] = useState<StagedKbFile | null>(null);
  const [loadedFileMeta, setLoadedFileMeta] = useState<LoadedKbFileMeta | null>(null);
  const [pickingFile, setPickingFile] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const collectionById = useMemo(
    () => new Map(visibleCollections.map((c) => [c.collectionId, c])),
    [visibleCollections]
  );

  const effectiveDocCollectionId =
    visibleCollections.find((c) => c.collectionId === docCollectionId)?.collectionId ??
    visibleCollections[0]?.collectionId ??
    '';

  const selectedRevisionTarget = useMemo(
    () => revisableDocs.find((doc) => doc.lineageId === targetLineageId) ?? null,
    [revisableDocs, targetLineageId]
  );

  const applyRevisionTarget = (target: KnowledgeDocumentMeta | null) => {
    if (!target) {
      setTargetLineageId('');
      return;
    }
    setTargetLineageId(target.lineageId);
    setDocCollectionId(target.collectionId);
    setDocTier(target.accessTier);
    setDocTitle(target.title);
    setDocVersion(bumpRevisionVersion(target.version));
  };

  const resetDocumentForm = () => {
    setIngestMode('new');
    setTargetLineageId('');
    setDocTitle('');
    setDocVersion('v1.0');
    setDocEffectiveFrom(todayIsoDate());
    setDocChangeSummary('');
    setDocSourceUri('');
    setDocContent('');
    setStagedFile(null);
    setLoadedFileMeta(null);
  };

  const applyStagedFileResult = (res: StagedFileResult) => {
    if (res.error) {
      setStagedFile(null);
      setLoadedFileMeta(null);
      onFormError(res.error);
      return;
    }
    setStagedFile(res.stagedFile);
    setLoadedFileMeta(res.loadedMeta);
    setDocContent(res.contentText);
    if (ingestMode !== 'revise' && (!docTitle.trim() || loadedFileMeta !== null)) {
      setDocTitle(res.suggestedTitle);
    }
    setDocSourceUri(res.sourceUri);
    const firstCol = visibleCollections[0];
    if (firstCol && !docCollectionId) {
      setDocCollectionId(firstCol.collectionId);
      setDocTier(firstCol.defaultTier);
    }
    onFormError(null);
    onIngestFeedback(null);
    onActiveFormChange('document');
  };

  const handleTriggerLocalFilePick = async () => {
    if (pickingFile || formBusy) {
      return;
    }
    if (isDesktopShell()) {
      setPickingFile(true);
      try {
        const picked = await pickKbFile();
        if (picked) {
          applyStagedFileResult(stagePickedKbFile(picked, locale));
        }
      } catch (err) {
        onFormError(err instanceof Error ? err.message : String(err));
      } finally {
        setPickingFile(false);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleImportBrowserFile = async (file: File) => {
    try {
      applyStagedFileResult(await readBrowserFileForIngest(file, locale));
    } catch (err) {
      onFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileInputChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    if (!file) {
      return;
    }
    await handleImportBrowserFile(file);
    inputEl.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (formBusy || (!onIngestFile && !onIngestDocument)) {
      return;
    }
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleImportBrowserFile(file);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if ((!onIngestDocument && !onIngestFile) || formBusy) {
      return;
    }
    onFormBusyChange(true);
    onFormError(null);
    onIngestFeedback(null);
    try {
      const outcome = await submitKnowledgeIngest({
        locale,
        scopeMode,
        projectId,
        ingestMode,
        selectedRevisionTarget,
        effectiveDocCollectionId,
        docTitle,
        docVersion,
        docEffectiveFrom,
        docChangeSummary,
        docTier,
        docSourceUri,
        docContent,
        stagedFile,
        onCreateCollection,
        onIngestDocument,
        onIngestFile
      });
      if (outcome.feedback) {
        onIngestFeedback(outcome.feedback);
      }
      if (outcome.submitted) {
        resetDocumentForm();
        onActiveFormChange('none');
      }
    } catch (err) {
      onFormError(err instanceof Error ? err.message : String(err));
    } finally {
      onFormBusyChange(false);
    }
  };

  if (!onCreateCollection && !onIngestDocument && !onIngestFile) {
    return null;
  }

  return (
    <section data-testid="kb-file-ingest-section" className="flex flex-col gap-3">
      <input
        ref={fileInputRef}
        type="file"
        accept={SUPPORTED_DOC_ACCEPT_ATTR}
        aria-label={isZh ? '选择本地知识库文档' : 'Choose local knowledge document'}
        onChange={(e) => void handleFileInputChange(e)}
        className="hidden"
      />

      {(onIngestFile || onIngestDocument) && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 transition-colors ${
            dragActive ? 'bg-[var(--surface-active)]' : 'bg-[var(--surface-rail)]'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
            <UploadSimple size={14} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
            <span>
              {isZh ? '拖拽本地文档到此处，或点击导入' : 'Drop local documents here or import'}
            </span>
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
              .pdf · .docx · .md · .txt
            </span>
          </div>
          <button
            type="button"
            disabled={pickingFile || formBusy}
            onClick={() => void handleTriggerLocalFilePick()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <UploadSimple size={13} weight="regular" aria-hidden="true" />
            <span>{isZh ? '导入本地文件' : 'Import local file'}</span>
          </button>
        </div>
      )}

      {activeForm === 'collection' && onCreateCollection && (
        <CollectionCreateForm
          locale={locale}
          scopeMode={scopeMode}
          projectId={projectId}
          busy={formBusy}
          onBusyChange={onFormBusyChange}
          onError={onFormError}
          onCancel={() => onActiveFormChange('none')}
          onCreated={() => onActiveFormChange('none')}
          onCreateCollection={onCreateCollection}
        />
      )}

      {activeForm === 'document' && (onIngestDocument || onIngestFile) && (
        <DocumentIngestForm
          locale={locale}
          scopeMode={scopeMode}
          formBusy={formBusy}
          ingestMode={ingestMode}
          visibleCollections={visibleCollections}
          revisableDocs={revisableDocs}
          selectedRevisionTarget={selectedRevisionTarget}
          effectiveDocCollectionId={effectiveDocCollectionId}
          docTier={docTier}
          docTitle={docTitle}
          docVersion={docVersion}
          docEffectiveFrom={docEffectiveFrom}
          docChangeSummary={docChangeSummary}
          docContent={docContent}
          stagedFile={stagedFile}
          loadedFileMeta={loadedFileMeta}
          onSelectModeNew={() => {
            setIngestMode('new');
            setTargetLineageId('');
            setDocVersion('v1.0');
          }}
          onSelectModeRevise={() => {
            setIngestMode('revise');
            const initialTarget = selectedRevisionTarget ?? revisableDocs[0] ?? null;
            if (initialTarget) {
              applyRevisionTarget(initialTarget);
            }
          }}
          onSelectRevisionTarget={applyRevisionTarget}
          onClearStagedFile={() => {
            setStagedFile(null);
            setLoadedFileMeta(null);
          }}
          onCollectionChange={(nextId) => {
            setDocCollectionId(nextId);
            const col = collectionById.get(nextId);
            if (col) {
              setDocTier(col.defaultTier);
            }
          }}
          onTierChange={setDocTier}
          onTitleChange={setDocTitle}
          onVersionChange={setDocVersion}
          onEffectiveFromChange={setDocEffectiveFrom}
          onChangeSummaryChange={setDocChangeSummary}
          onContentChange={setDocContent}
          onCancel={() => {
            resetDocumentForm();
            onActiveFormChange('none');
          }}
          onSubmit={(e) => void handleSubmit(e)}
        />
      )}
    </section>
  );
}
