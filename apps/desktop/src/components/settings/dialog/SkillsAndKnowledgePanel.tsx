import { useEffect, useState } from 'react';
import { Books, Sparkle } from '@phosphor-icons/react';
import type {
  EmbeddingProviderConfig,
  GeneralUserPreferences,
  KbEmbeddingActiveStatus,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  PreferencesUpdateRpcParams,
  ProviderCredentialStatus,
  SkillDetail,
  SkillSummary,
  SkillsDeleteRpcParams,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsToggleRpcParams,
  SkillsUpsertRpcParams
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import {
  KnowledgeManagerView,
  type CreateKbCollectionInput,
  type IngestKbDocumentInput,
  type IngestKbFileInput
} from '../../KnowledgeManagerView';
import { SkillsSettingsPanel } from '../SkillsSettingsPanel';

export interface SkillsAndKnowledgePanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  initialSubTab: 'skills' | 'knowledge';
  activeProjectId?: string;
  activeProjectName?: string;
  skills?: readonly SkillSummary[];
  globalMemory?: string;
  projectMemory?: string;
  globalMemoryPath?: string;
  projectMemoryPath?: string;
  skillsLoading?: boolean;
  generalPreferences?: GeneralUserPreferences;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  kbEmbeddingConfig?: EmbeddingProviderConfig;
  kbEmbeddingStatus?: KbEmbeddingActiveStatus;
  providerAccounts?: ProviderCredentialStatus[];
  onRefreshSkills?: (projectId?: string) => Promise<SkillsListRpcResult | void>;
  onGetSkill?: (id: string, projectId?: string) => Promise<SkillDetail | null>;
  onUpsertSkill?: (params: SkillsUpsertRpcParams) => Promise<SkillDetail | void>;
  onToggleSkill?: (params: SkillsToggleRpcParams) => Promise<void>;
  onDeleteSkill?: (params: SkillsDeleteRpcParams) => Promise<void>;
  onImportExternalSkills?: (
    params?: SkillsImportExternalRpcParams
  ) => Promise<SkillsImportExternalRpcResult | void>;
  onUpdateMemory?: (params: MemoryUpdateRpcParams) => Promise<MemoryUpdateRpcResult | void>;
  onInspectDocument: (docId: string) => void;
  onCreateKbCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestKbDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestKbFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
  onUpdateKbEmbeddingConfig?: (
    params: KbUpdateEmbeddingConfigRpcParams
  ) => Promise<KbUpdateEmbeddingConfigRpcResult | void>;
  onDeleteKbDocument?: (docId: string) => Promise<void>;
  onError: (message: string | null) => void;
}

export function SkillsAndKnowledgePanel({
  locale,
  resetNonce,
  initialSubTab,
  activeProjectId,
  activeProjectName,
  skills,
  globalMemory,
  projectMemory,
  globalMemoryPath,
  projectMemoryPath,
  skillsLoading,
  generalPreferences,
  onUpdateGeneralPreferences,
  collections,
  documents,
  kbEmbeddingConfig,
  kbEmbeddingStatus,
  providerAccounts,
  onRefreshSkills,
  onGetSkill,
  onUpsertSkill,
  onToggleSkill,
  onDeleteSkill,
  onImportExternalSkills,
  onUpdateMemory,
  onInspectDocument,
  onCreateKbCollection,
  onIngestKbDocument,
  onIngestKbFile,
  onUpdateKbEmbeddingConfig,
  onDeleteKbDocument,
  onError
}: SkillsAndKnowledgePanelProps) {
  const zh = locale === 'zh-CN';
  const [activeSubTab, setActiveSubTab] = useState<'skills' | 'knowledge'>(initialSubTab);

  useEffect(() => {
    setActiveSubTab(initialSubTab);
  }, [initialSubTab, resetNonce]);

  return (
    <div className="flex flex-col gap-6" data-testid="skills-knowledge-panel">
      {/* Clean Flat Underline Sub-Navigation */}
      <div
        role="tablist"
        aria-label={zh ? '技能与知识库子标签' : 'Skills and knowledge views'}
        className="flex items-center gap-5 border-b border-[var(--edge-whisper)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'skills'}
          onClick={() => setActiveSubTab('skills')}
          className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-[13px] transition-colors cursor-pointer ${
            activeSubTab === 'skills'
              ? 'border-[var(--accent)] font-medium text-[var(--ink-primary)]'
              : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Sparkle size={14} weight={activeSubTab === 'skills' ? 'fill' : 'regular'} aria-hidden="true" />
          <span>{zh ? '技能与记忆' : 'Skills & Memory'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'knowledge'}
          onClick={() => setActiveSubTab('knowledge')}
          className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-[13px] transition-colors cursor-pointer ${
            activeSubTab === 'knowledge'
              ? 'border-[var(--accent)] font-medium text-[var(--ink-primary)]'
              : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Books size={14} weight={activeSubTab === 'knowledge' ? 'fill' : 'regular'} aria-hidden="true" />
          <span>{zh ? '全局知识库与向量' : 'Global Knowledge & Embedding'}</span>
        </button>
      </div>

      {activeSubTab === 'skills' ? (
        <SkillsSettingsPanel
          locale={locale}
          resetNonce={resetNonce}
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          skills={skills}
          globalMemory={globalMemory}
          projectMemory={projectMemory}
          globalMemoryPath={globalMemoryPath}
          projectMemoryPath={projectMemoryPath}
          loading={skillsLoading}
          generalPreferences={generalPreferences}
          onUpdateGeneralPreferences={onUpdateGeneralPreferences}
          onRefreshSkills={onRefreshSkills}
          onGetSkill={onGetSkill}
          onUpsertSkill={onUpsertSkill}
          onToggleSkill={onToggleSkill}
          onDeleteSkill={onDeleteSkill}
          onImportExternal={onImportExternalSkills}
          onUpdateMemory={onUpdateMemory}
          onError={onError}
        />
      ) : (
        <KnowledgeManagerView
          locale={locale}
          scopeMode="global"
          collections={collections}
          documents={documents}
          embeddingConfig={kbEmbeddingConfig}
          embeddingStatus={kbEmbeddingStatus}
          providerAccounts={providerAccounts}
          onInspectDocument={onInspectDocument}
          onCreateCollection={onCreateKbCollection}
          onIngestDocument={onIngestKbDocument}
          onIngestFile={onIngestKbFile}
          onUpdateEmbeddingConfig={onUpdateKbEmbeddingConfig}
          onDeleteDocument={onDeleteKbDocument}
        />
      )}
    </div>
  );
}
