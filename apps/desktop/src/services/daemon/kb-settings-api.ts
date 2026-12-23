import type {
  DiagnosticsExportBundleRpcParams,
  DiagnosticsExportBundleRpcResult,
  KbCreateCollectionRpcParams,
  KbDeleteDocumentRpcParams,
  KbGetEmbeddingConfigRpcResult,
  KbHistoryRpcParams,
  KbIngestDocumentRpcParams,
  KbIngestFileRpcParams,
  KbIngestFileRpcResult,
  KbListCollectionsRpcParams,
  KbListDocumentsRpcParams,
  KbReadSectionRpcParams,
  KbSearchRpcParams,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeChunkHit,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  PermissionsGetPolicyRpcResult,
  PermissionsUpdatePolicyRpcParams,
  PermissionsUpdatePolicyRpcResult,
  PreferencesGetRpcResult,
  PreferencesUpdateRpcParams,
  PreferencesUpdateRpcResult,
  SkillsDeleteRpcParams,
  SkillsDeleteRpcResult,
  SkillsGetRpcParams,
  SkillsGetRpcResult,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcParams,
  SkillsListRpcResult,
  SkillsToggleRpcParams,
  SkillsToggleRpcResult,
  SkillsUpsertRpcParams,
  SkillsUpsertRpcResult,
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import type { DaemonRpcCaller } from './types';

export function createKbSettingsApi(call: DaemonRpcCaller) {
  return {
    getPermissionPolicy(signal?: AbortSignal): Promise<PermissionsGetPolicyRpcResult> {
      return call('permissions.getPolicy', undefined, signal);
    },

    updatePermissionPolicy(
      params: PermissionsUpdatePolicyRpcParams,
      signal?: AbortSignal
    ): Promise<PermissionsUpdatePolicyRpcResult> {
      return call('permissions.updatePolicy', params, signal);
    },

    getGeneralPreferences(signal?: AbortSignal): Promise<PreferencesGetRpcResult> {
      return call('preferences.get', undefined, signal);
    },

    updateGeneralPreferences(
      params: PreferencesUpdateRpcParams,
      signal?: AbortSignal
    ): Promise<PreferencesUpdateRpcResult> {
      return call('preferences.update', params, signal);
    },

    exportDiagnosticsBundle(
      params: DiagnosticsExportBundleRpcParams = {},
      signal?: AbortSignal
    ): Promise<DiagnosticsExportBundleRpcResult> {
      return call('diagnostics.exportBundle', params, signal);
    },

    listKbCollections(
      params?: KbListCollectionsRpcParams,
      signal?: AbortSignal
    ): Promise<KnowledgeCollection[]> {
      return call('kb.listCollections', params, signal);
    },

    createKbCollection(
      params: KbCreateCollectionRpcParams,
      signal?: AbortSignal
    ): Promise<KnowledgeCollection> {
      return call('kb.createCollection', params, signal);
    },

    deleteKbCollection(
      params: { collectionId: string },
      signal?: AbortSignal
    ): Promise<{ ok: boolean; collectionId: string; deleted: boolean }> {
      return call('kb.deleteCollection', params, signal);
    },

    listKbDocuments(
      params: KbListDocumentsRpcParams,
      signal?: AbortSignal
    ): Promise<KnowledgeDocumentMeta[]> {
      return call('kb.listDocuments', params, signal);
    },

    async ingestKbDocument(
      params: KbIngestDocumentRpcParams,
      signal?: AbortSignal
    ): Promise<KnowledgeDocumentMeta> {
      const res = await call<
        KnowledgeDocumentMeta | { doc: KnowledgeDocumentMeta },
        KbIngestDocumentRpcParams
      >('kb.ingestDocument', params, signal);
      if (res && typeof res === 'object' && 'doc' in res && res.doc) {
        return res.doc;
      }
      return res as KnowledgeDocumentMeta;
    },

    ingestKbFile(
      params: KbIngestFileRpcParams,
      signal?: AbortSignal
    ): Promise<KbIngestFileRpcResult> {
      return call<KbIngestFileRpcResult, KbIngestFileRpcParams>('kb.ingestFile', params, signal);
    },

    getKbEmbeddingConfig(signal?: AbortSignal): Promise<KbGetEmbeddingConfigRpcResult> {
      return call<KbGetEmbeddingConfigRpcResult, Record<string, never>>(
        'kb.getEmbeddingConfig',
        {},
        signal
      );
    },

    updateKbEmbeddingConfig(
      params: KbUpdateEmbeddingConfigRpcParams,
      signal?: AbortSignal
    ): Promise<KbUpdateEmbeddingConfigRpcResult> {
      return call<KbUpdateEmbeddingConfigRpcResult, KbUpdateEmbeddingConfigRpcParams>(
        'kb.updateEmbeddingConfig',
        params,
        signal
      );
    },

    deleteKbDocument(
      params: KbDeleteDocumentRpcParams,
      signal?: AbortSignal
    ): Promise<{ ok: boolean; docId?: string; deleted?: boolean }> {
      return call('kb.deleteDocument', params, signal);
    },

    searchKb(params: KbSearchRpcParams, signal?: AbortSignal): Promise<KnowledgeChunkHit[]> {
      return call('kb.search', params, signal);
    },

    getKbHistory(
      params: KbHistoryRpcParams,
      signal?: AbortSignal
    ): Promise<KnowledgeDocumentMeta[]> {
      return call('kb.history', params, signal);
    },

    readKbSection(
      params: KbReadSectionRpcParams,
      signal?: AbortSignal
    ): Promise<{ docId: string; sectionId: string; sectionPath: string; content: string } | null> {
      return call('kb.readSection', params, signal);
    },

    listSkills(
      params: SkillsListRpcParams = {},
      signal?: AbortSignal
    ): Promise<SkillsListRpcResult> {
      return call('skills.list', params, signal);
    },

    getSkill(params: SkillsGetRpcParams, signal?: AbortSignal): Promise<SkillsGetRpcResult> {
      return call('skills.get', params, signal);
    },

    upsertSkill(
      params: SkillsUpsertRpcParams,
      signal?: AbortSignal
    ): Promise<SkillsUpsertRpcResult> {
      return call('skills.upsert', params, signal);
    },

    toggleSkill(
      params: SkillsToggleRpcParams,
      signal?: AbortSignal
    ): Promise<SkillsToggleRpcResult> {
      return call('skills.toggle', params, signal);
    },

    deleteSkill(
      params: SkillsDeleteRpcParams,
      signal?: AbortSignal
    ): Promise<SkillsDeleteRpcResult> {
      return call('skills.delete', params, signal);
    },

    importExternalSkills(
      params: SkillsImportExternalRpcParams = {},
      signal?: AbortSignal
    ): Promise<SkillsImportExternalRpcResult> {
      return call('skills.importExternal', params, signal, 60_000);
    },

    updateMemory(
      params: MemoryUpdateRpcParams,
      signal?: AbortSignal
    ): Promise<MemoryUpdateRpcResult> {
      return call('memory.update', params, signal);
    },

    getStorageStats(signal?: AbortSignal): Promise<SystemStorageStatsRpcResult> {
      return call('system.storageStats', {}, signal);
    },

    clearCaches(signal?: AbortSignal): Promise<SystemClearCachesRpcResult> {
      return call('system.clearCaches', {}, signal, 60_000);
    }
  };
}

export type DaemonKbSettingsApi = ReturnType<typeof createKbSettingsApi>;
