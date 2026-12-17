import type {
  AccessClearanceTier,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '../knowledge.js';
import type { ExtractedDocumentFormat } from '../messages.js';

export interface KbListCollectionsRpcParams {
  scope?: KnowledgeScope;
  projectId?: string;
}

export interface KbCreateCollectionRpcParams {
  collectionId?: string;
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
  embeddingModel?: string;
  embeddingDim?: number;
}

export interface KbListDocumentsRpcParams {
  collectionId: string;
  status?: TemporalDocStatus;
  allowedTiers?: AccessClearanceTier[];
}

export interface KbIngestDocumentRpcParams {
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  sourceUri: string;
  content: string;
  changeSummary?: string;
}

export interface KbIngestFileRpcParams {
  collectionId: string;
  /** Optional local filesystem path read directly by the daemon (up to 20 MiB). */
  filePath?: string;
  /** Original file name including extension (e.g. `spec.pdf`, `handbook.docx`). */
  fileName: string;
  /** Optional base64-encoded file bytes when transferring file contents over RPC. */
  contentBase64?: string;
  /** Optional UTF-8 text content shortcut for plain-text/Markdown files. */
  contentText?: string;
  title?: string;
  version?: string;
  accessTier?: AccessClearanceTier;
  effectiveFrom?: string;
  lineageId?: string;
  changeSummary?: string;
}

export interface KbIngestFileRpcResult {
  status: 'ingested' | 'skipped_unchanged';
  doc: KnowledgeDocumentMeta;
  supersededDocId?: string;
  chunkCount: number;
  sectionCount: number;
  format: ExtractedDocumentFormat;
  extractedChars: number;
  pageCount?: number;
  warning?: string;
}

export type EmbeddingProviderMode = 'auto' | 'openai-compat' | 'gemini' | 'hash';

export interface EmbeddingProviderConfig {
  mode: EmbeddingProviderMode;
  baseUrl?: string;
  model?: string;
  /** Logical provider account ID in ProviderVault (e.g. `'openai'`, `'gemini'`, `'custom'`) whose credential is reused. */
  credentialProviderId?: string;
  /** Optional explicit vector dimensions override (defaults per provider/model). */
  dimensions?: number;
}

export const DEFAULT_EMBEDDING_PROVIDER_CONFIG: EmbeddingProviderConfig = {
  mode: 'auto'
};

export interface KbEmbeddingActiveStatus {
  activeMode: Exclude<EmbeddingProviderMode, 'auto'>;
  modelId: string;
  dimensions: number;
  configured: boolean;
  baseUrl?: string;
  credentialProviderId?: string;
  detail?: string;
}

export interface KbGetEmbeddingConfigRpcResult {
  config: EmbeddingProviderConfig;
  status: KbEmbeddingActiveStatus;
}

export interface KbUpdateEmbeddingConfigRpcParams {
  mode: EmbeddingProviderMode;
  baseUrl?: string | null;
  model?: string | null;
  credentialProviderId?: string | null;
  dimensions?: number | null;
}

export interface KbUpdateEmbeddingConfigRpcResult {
  config: EmbeddingProviderConfig;
  status: KbEmbeddingActiveStatus;
}

export interface KbDeleteDocumentRpcParams {
  docId: string;
}

export interface KbSearchRpcParams {
  projectId: string;
  query: string;
  allowedTiers?: AccessClearanceTier[];
  scope?: KnowledgeScope;
  lineageId?: string;
  asOfDate?: string;
  topK?: number;
}

export interface KbHistoryRpcParams {
  lineageId: string;
  projectId?: string;
  allowedTiers?: AccessClearanceTier[];
}

export interface KbReadSectionRpcParams {
  docId: string;
  sectionId: string;
  projectId?: string;
  allowedTiers?: AccessClearanceTier[];
}
