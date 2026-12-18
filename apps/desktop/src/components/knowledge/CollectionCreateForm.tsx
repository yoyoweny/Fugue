import { useState, type FormEvent } from 'react';
import type { AccessClearanceTier, KnowledgeCollection, KnowledgeScope } from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../../i18n';
import { SelectMenu } from '../ui/SelectMenu';
import type { CreateKbCollectionInput } from './types';

export interface CollectionCreateFormProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onError: (error: string | null) => void;
  onCancel: () => void;
  onCreated: () => void;
  onCreateCollection: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
}

export function CollectionCreateForm({
  locale,
  scopeMode,
  projectId,
  busy,
  onBusyChange,
  onError,
  onCancel,
  onCreated,
  onCreateCollection
}: CollectionCreateFormProps) {
  const m = getMessages(locale);
  const [colName, setColName] = useState('');
  const [colTier, setColTier] = useState<AccessClearanceTier>('internal');

  const tierOptions: readonly { value: AccessClearanceTier; label: string }[] = [
    { value: 'public', label: formatAccessTier('public', locale) },
    { value: 'internal', label: formatAccessTier('internal', locale) },
    { value: 'confidential', label: formatAccessTier('confidential', locale) }
  ];

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const cleanName = colName.trim();
    if (!cleanName) {
      return;
    }
    onBusyChange(true);
    onError(null);
    try {
      await onCreateCollection({
        name: cleanName,
        scope: scopeMode,
        ...(scopeMode === 'project' && projectId ? { projectId } : {}),
        defaultTier: colTier
      });
      setColName('');
      onCreated();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="flex flex-col gap-3 rounded-xl bg-[var(--surface-rail)] p-4"
    >
      <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
        {m.kb.createCollection}
      </span>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.collectionName}
          </label>
          <input
            type="text"
            value={colName}
            onChange={(e) => setColName(e.target.value)}
            placeholder={m.kb.collectionNamePlaceholder}
            autoFocus
            className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {m.kb.collectionTierLabel}
          </span>
          <SelectMenu
            ariaLabel={m.kb.collectionTierLabel}
            value={colTier}
            options={tierOptions}
            onChange={setColTier}
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
        >
          {m.common.cancel}
        </button>
        <button
          type="submit"
          disabled={busy || !colName.trim()}
          className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {busy ? m.common.saving : m.common.save}
        </button>
      </div>
    </form>
  );
}
