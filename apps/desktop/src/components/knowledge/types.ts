import type {
  AccessClearanceTier,
  EmbeddingProviderConfig,
  KbEmbeddingActiveStatus,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  ProviderCredentialStatus
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';

export interface CreateKbCollectionInput {
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
}

export interface IngestKbDocumentInput {
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  sourceUri: string;
  content: string;
  changeSummary?: string;
  /** Optional scope hint used to auto-create a default collection when `collectionId` is empty. */
  scope?: KnowledgeScope;
  /** Optional project scope ID used when auto-creating a default project collection. */
  projectId?: string;
  /** Optional localized fallback collection name when auto-creating a default collection. */
  defaultCollectionName?: string;
}

export interface IngestKbFileInput {
  collectionId: string;
  filePath?: string;
  fileName: string;
  contentBase64?: string;
  contentText?: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  changeSummary?: string;
  scope?: KnowledgeScope;
  projectId?: string;
  defaultCollectionName?: string;
}

export interface KnowledgeManagerViewProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  embeddingConfig?: EmbeddingProviderConfig;
  embeddingStatus?: KbEmbeddingActiveStatus;
  providerAccounts?: ProviderCredentialStatus[];
  onInspectDocument: (docId: string) => void;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
  onUpdateEmbeddingConfig?: (
    params: KbUpdateEmbeddingConfigRpcParams
  ) => Promise<KbUpdateEmbeddingConfigRpcResult | void>;
  onDeleteDocument?: (docId: string) => Promise<void>;
}

export interface StagedKbFile {
  fileName: string;
  filePath?: string;
  contentBase64?: string;
  contentText?: string;
  sizeBytes: number;
  isEngineExtracted: boolean;
}

export interface LoadedKbFileMeta {
  fileName: string;
  chars?: number;
  sizeBytes?: number;
  engineExtracted?: boolean;
}

export interface KbIngestFeedback {
  tone: 'success' | 'warning';
  text: string;
}

export interface KbLineageGroup {
  lineageId: string;
  revisions: KnowledgeDocumentMeta[];
}
