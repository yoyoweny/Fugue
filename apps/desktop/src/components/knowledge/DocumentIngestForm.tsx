import type { FormEvent } from 'react';
import { CheckCircle } from '@phosphor-icons/react';
import type {
  AccessClearanceTier,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../../i18n';
import { SelectMenu } from '../ui/SelectMenu';
import { formatByteSize, getDefaultCollectionName } from './helpers';
import type { LoadedKbFileMeta, StagedKbFile } from './types';

export interface DocumentIngestFormProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  formBusy: boolean;
  ingestMode: 'new' | 'revise';
  visibleCollections: KnowledgeCollection[];
  revisableDocs: KnowledgeDocumentMeta[];
  selectedRevisionTarget: KnowledgeDocumentMeta | null;
  effectiveDocCollectionId: string;
  docTier: AccessClearanceTier;
  docTitle: string;
  docVersion: string;
  docEffectiveFrom: string;
  docChangeSummary: string;
  docContent: string;
  stagedFile: StagedKbFile | null;
  loadedFileMeta: LoadedKbFileMeta | null;
  onSelectModeNew: () => void;
  onSelectModeRevise: () => void;
  onSelectRevisionTarget: (doc: KnowledgeDocumentMeta | null) => void;
  onClearStagedFile: () => void;
  onCollectionChange: (collectionId: string) => void;
  onTierChange: (tier: AccessClearanceTier) => void;
  onTitleChange: (value: string) => void;
  onVersionChange: (value: string) => void;
  onEffectiveFromChange: (value: string) => void;
  onChangeSummaryChange: (value: string) => void;
  onContentChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent) => void;
}

export function DocumentIngestForm({
  locale,
  scopeMode,
  formBusy,
  ingestMode,
  visibleCollections,
  revisableDocs,
  selectedRevisionTarget,
  effectiveDocCollectionId,
  docTier,
  docTitle,
  docVersion,
  docEffectiveFrom,
  docChangeSummary,
  docContent,
  stagedFile,
  loadedFileMeta,
  onSelectModeNew,
  onSelectModeRevise,
  onSelectRevisionTarget,
  onClearStagedFile,
  onCollectionChange,
  onTierChange,
  onTitleChange,
  onVersionChange,
  onEffectiveFromChange,
  onChangeSummaryChange,
  onContentChange,
  onCancel,
  onSubmit
}: DocumentIngestFormProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';

  const tierOptions: readonly { value: AccessClearanceTier; label: string }[] = [
    { value: 'public', label: formatAccessTier('public', locale) },
    { value: 'internal', label: formatAccessTier('internal', locale) },
    { value: 'confidential', label: formatAccessTier('confidential', locale) }
  ];

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-3 rounded-xl bg-[var(--surface-rail)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="radiogroup"
          aria-label={m.kb.ingestDocument}
          className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-field)] p-0.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={ingestMode === 'new'}
            data-testid="kb-mode-new"
            onClick={onSelectModeNew}
            className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
              ingestMode === 'new'
                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {m.kb.ingestModeNew}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={ingestMode === 'revise'}
            data-testid="kb-mode-revise"
            disabled={revisableDocs.length === 0}
            onClick={onSelectModeRevise}
            className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              ingestMode === 'revise'
                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {m.kb.ingestModeRevise}
          </button>
        </div>
        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
          .pdf · .docx · .md · .txt · .html
        </span>
      </div>

      {ingestMode === 'revise' && (
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.selectTargetDocLabel}
          </span>
          {revisableDocs.length > 0 ? (
            <SelectMenu
              ariaLabel={m.kb.selectTargetDocLabel}
              value={selectedRevisionTarget?.lineageId ?? ''}
              options={revisableDocs.map((doc) => ({
                value: doc.lineageId,
                label: `${doc.title} (${doc.version})`
              }))}
              onChange={(nextLineageId) => {
                const found = revisableDocs.find((d) => d.lineageId === nextLineageId) ?? null;
                onSelectRevisionTarget(found);
              }}
            />
          ) : (
            <p className="text-[12px] text-[var(--ink-muted)]">{m.kb.noExistingDocsToRevise}</p>
          )}
        </div>
      )}

      {loadedFileMeta && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--tone-emerald-soft)] px-2.5 py-1.5 text-[12px] text-[var(--tone-emerald)]">
          <div className="flex min-w-0 items-center gap-1.5">
            <CheckCircle size={14} weight="fill" aria-hidden="true" className="shrink-0" />
            <span className="truncate">
              {loadedFileMeta.engineExtracted
                ? isZh
                  ? `已选择 ${loadedFileMeta.fileName} (${formatByteSize(loadedFileMeta.sizeBytes ?? 0)}) · 提交后由本地引擎自动提取正文`
                  : `Selected ${loadedFileMeta.fileName} (${formatByteSize(loadedFileMeta.sizeBytes ?? 0)}) · Local Engine will extract text`
                : isZh
                  ? `已载入 ${loadedFileMeta.fileName} · ${(loadedFileMeta.chars ?? 0).toLocaleString()} 字符`
                  : `Loaded ${loadedFileMeta.fileName} · ${(loadedFileMeta.chars ?? 0).toLocaleString()} chars`}
            </span>
          </div>
          <button
            type="button"
            onClick={onClearStagedFile}
            className="shrink-0 text-[11px] underline opacity-85 hover:opacity-100 cursor-pointer"
          >
            {isZh ? '清除' : 'Clear'}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.documentCollectionLabel}
          </span>
          {visibleCollections.length > 0 ? (
            <SelectMenu
              ariaLabel={m.kb.documentCollectionLabel}
              value={effectiveDocCollectionId}
              options={visibleCollections.map((col) => ({
                value: col.collectionId,
                label: col.name
              }))}
              onChange={onCollectionChange}
            />
          ) : (
            <div className="flex h-8 items-center rounded-lg bg-[var(--surface-field)] px-3 text-[12px] text-[var(--ink-muted)]">
              {isZh
                ? `自动创建「${getDefaultCollectionName(scopeMode, locale)}」`
                : `Auto-creates "${getDefaultCollectionName(scopeMode, locale)}"`}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.collectionTierLabel}
          </span>
          <SelectMenu
            ariaLabel={m.kb.collectionTierLabel}
            value={docTier}
            options={tierOptions}
            onChange={onTierChange}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.documentTitle}
          </label>
          <input
            type="text"
            value={docTitle}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder={m.kb.documentTitlePlaceholder}
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.documentVersionLabel}
          </label>
          <input
            type="text"
            value={docVersion}
            onChange={(e) => onVersionChange(e.target.value)}
            placeholder="v1.0"
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[164px_minmax(0,1fr)]">
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.effectiveFromLabel}
          </label>
          <input
            type="date"
            value={docEffectiveFrom}
            onChange={(e) => onEffectiveFromChange(e.target.value)}
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 font-mono text-[12px] text-[var(--ink-primary)]"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.changeSummaryLabel}
          </label>
          <input
            type="text"
            value={docChangeSummary}
            onChange={(e) => onChangeSummaryChange(e.target.value)}
            placeholder={m.kb.changeSummaryPlaceholder}
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>
      </div>

      {!stagedFile?.isEngineExtracted && (
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.documentContent}
          </label>
          <textarea
            rows={5}
            value={docContent}
            onChange={(e) => onContentChange(e.target.value)}
            placeholder={
              isZh
                ? '粘贴文档内容，或通过上方按钮导入本地文件（支持 .pdf / .docx / .md / .txt / .html）…'
                : 'Paste document content, or import a local file above (.pdf / .docx / .md / .txt / .html)…'
            }
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={formBusy}
          className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
        >
          {m.common.cancel}
        </button>
        <button
          type="submit"
          disabled={
            formBusy ||
            !docTitle.trim() ||
            (ingestMode === 'revise' && !selectedRevisionTarget) ||
            (!docContent.trim() && !stagedFile?.isEngineExtracted)
          }
          className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {formBusy ? m.common.saving : m.kb.ingestDocument}
        </button>
      </div>
    </form>
  );
}
