import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  deriveStableLineageId,
  extractDocumentTextFromBuffer,
  suggestNextDocumentVersion,
  type ExtractedDocumentResult,
  type KnowledgeIngestionPipeline,
  type SqliteKnowledgeStore,
  type SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  EmbeddingProviderMode,
  KbGetEmbeddingConfigRpcResult,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import { assertPathInSandbox } from '@fugue/tools';
import type { GatewayKnowledgeEmbeddingController, RpcMethodHandler } from '../gateway.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  ALL_CLEARANCE_TIERS,
  readRpcOptionalClearanceTiers,
  readRpcOptionalFiniteNumber,
  readRpcOptionalString,
  readRpcRequiredString,
  VALID_CLEARANCE_TIERS,
  VALID_EMBEDDING_MODES,
  VALID_KB_SCOPES,
  VALID_TEMPORAL_STATUSES
} from './rpc-utils.js';

const MAX_KB_INGEST_FILE_BYTES = 20 * 1024 * 1024;

export interface KbRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  knowledgeEngine?: SqliteTemporalKnowledgeEngine;
  knowledgeStore?: SqliteKnowledgeStore;
  knowledgeIngestion?: KnowledgeIngestionPipeline;
  kbEmbeddingController?: GatewayKnowledgeEmbeddingController;
  defaultEmbeddingModel: string;
  defaultEmbeddingDim: number;
}

/**
 * SEC-03: Hard blocklist for sensitive credential, environment, key, and SQLite files
 * so Knowledge Base file ingestion can never exfiltrate secrets or local databases.
 */
export function isBlockedSensitiveKbPath(filePathOrName: string): boolean {
  const normalized = filePathOrName.replace(/\\/g, '/').trim();
  const lowerBase = basename(normalized).toLowerCase();
  if (!lowerBase) {
    return false;
  }
  if (lowerBase === 'provider-credentials.json' || lowerBase === 'vault-key.bin') {
    return true;
  }
  if (/^\.env($|\.)/i.test(lowerBase)) {
    return true;
  }
  if (/\.(sqlite|sqlite3|db)(-wal|-shm|-journal)?$/i.test(lowerBase) || /\.sqlite[0-9a-z_.-]*$/i.test(lowerBase)) {
    return true;
  }
  if (
    /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)($|\.)/i.test(lowerBase) ||
    /\.(pem|key|p12|pfx|kdbx|jks|keystore)$/i.test(lowerBase)
  ) {
    return true;
  }
  return false;
}

function collectAllowedKbSandboxRoots(orchestrator: LocalWorkspaceOrchestrator): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const addRoot = (candidate: string | undefined): void => {
    const trimmed = candidate?.trim();
    if (!trimmed || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    roots.push(trimmed);
  };

  for (const project of orchestrator.store.listProjects()) {
    if (project.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      continue;
    }
    addRoot(project.workspaceRoot);
    for (const agent of orchestrator.store.listProjectAgents(project.projectId)) {
      addRoot(agent.worktreePath);
    }
  }
  return roots;
}

async function resolveSandboxedKbFilePath(
  orchestrator: LocalWorkspaceOrchestrator,
  rawFilePath: string,
  fileName: string
): Promise<string> {
  if (isBlockedSensitiveKbPath(rawFilePath) || isBlockedSensitiveKbPath(fileName)) {
    throw new OrchestratorValidationError(
      `SEC_BLOCKED_FILE: Refusing to ingest sensitive credential, key, .env, or SQLite file "${fileName}".`
    );
  }

  const sandboxRoots = collectAllowedKbSandboxRoots(orchestrator);
  if (sandboxRoots.length === 0) {
    throw new OrchestratorValidationError(
      `SEC_SANDBOX_VIOLATION: Refusing to read local filePath "${fileName}" because no project workspace is registered. Pass contentBase64 from the desktop file picker or register the project workspace first.`
    );
  }

  for (const root of sandboxRoots) {
    try {
      const canonical = await assertPathInSandbox(root, rawFilePath, 'read');
      if (isBlockedSensitiveKbPath(canonical)) {
        throw new OrchestratorValidationError(
          `SEC_BLOCKED_FILE: Refusing to ingest sensitive credential, key, .env, or SQLite file "${basename(canonical)}".`
        );
      }
      return canonical;
    } catch (err) {
      if (err instanceof OrchestratorValidationError) {
        throw err;
      }
      // Continue checking remaining registered project sandbox roots.
    }
  }

  throw new OrchestratorValidationError(
    `SEC_SANDBOX_VIOLATION: File path for "${fileName}" lies outside all registered project workspaces. Pass contentBase64 from the desktop file picker or place the file inside a registered workspace.`
  );
}

export function registerKnowledgeBaseRpcMethods(ctx: KbRpcRegistrationContext): void {
  const kbEngine = ctx.knowledgeEngine;
  const kbStore = ctx.knowledgeStore;
  const kbIngestion = ctx.knowledgeIngestion;

  if (kbEngine || kbStore) {
    ctx.registerMethod('kb.listCollections', async (params) => {
      const rawScope = readRpcOptionalString(params, 'scope');
      if (rawScope !== undefined && !VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
        throw new OrchestratorValidationError(
          `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
        );
      }
      const projectId = readRpcOptionalString(params, 'projectId');
      const filter = {
        ...(rawScope !== undefined ? { scope: rawScope as KnowledgeScope } : {}),
        ...(projectId !== undefined ? { projectId } : {})
      };
      if (kbEngine) {
        return kbEngine.listCollections(filter);
      }
      return kbStore!.listCollections(filter);
    });

    ctx.registerMethod('kb.listDocuments', async (params) => {
      const collectionId = readRpcRequiredString(params, 'collectionId');
      const rawStatus = readRpcOptionalString(params, 'status');
      if (
        rawStatus !== undefined &&
        !VALID_TEMPORAL_STATUSES.has(rawStatus as TemporalDocStatus)
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "status" must be "active", "superseded", or "archived", got "${rawStatus}".`
        );
      }
      const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers');
      const options = {
        ...(rawStatus !== undefined ? { status: rawStatus as TemporalDocStatus } : {}),
        ...(allowedTiers !== undefined ? { allowedTiers } : {})
      };
      if (kbEngine) {
        return kbEngine.listDocuments(collectionId, options);
      }
      return kbStore!.listDocuments(collectionId, options);
    });

    ctx.registerMethod('kb.deleteDocument', async (params) => {
      const docId = readRpcRequiredString(params, 'docId');
      const deleted = kbEngine
        ? await kbEngine.deleteDocument(docId)
        : kbStore!.deleteDocument(docId);
      return { ok: true, docId, deleted };
    });

    ctx.registerMethod('kb.deleteCollection', async (params) => {
      const collectionId = readRpcRequiredString(params, 'collectionId');
      const deleted = kbEngine
        ? await kbEngine.deleteCollection(collectionId)
        : kbStore!.deleteCollection(collectionId);
      return { ok: true, collectionId, deleted };
    });
  }

  if (kbStore) {
    ctx.registerMethod('kb.createCollection', (params) => {
      const name = readRpcRequiredString(params, 'name');
      const rawScope = readRpcRequiredString(params, 'scope');
      if (!VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
        throw new OrchestratorValidationError(
          `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
        );
      }
      const scope = rawScope as KnowledgeScope;
      const projectId = readRpcOptionalString(params, 'projectId');
      if (scope === 'project' && (!projectId || projectId.trim().length === 0)) {
        throw new OrchestratorValidationError(
          'RPC parameter "projectId" is required when creating a project-scoped collection.'
        );
      }
      const rawTier = readRpcRequiredString(params, 'defaultTier');
      if (!VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
        throw new OrchestratorValidationError(
          `RPC parameter "defaultTier" must be "public", "internal", or "confidential", got "${rawTier}".`
        );
      }
      const collectionId =
        readRpcOptionalString(params, 'collectionId')?.trim() ||
        `col_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const activeEmbedder = ctx.kbEmbeddingController?.getActiveEmbedder();
      const embeddingModel =
        readRpcOptionalString(params, 'embeddingModel')?.trim() ||
        activeEmbedder?.modelId ||
        ctx.defaultEmbeddingModel;
      const embeddingDim =
        readRpcOptionalFiniteNumber(params, 'embeddingDim') ??
        activeEmbedder?.dimensions ??
        ctx.defaultEmbeddingDim;

      return kbStore.createCollection({
        collectionId,
        name,
        scope,
        ...(projectId !== undefined ? { projectId } : {}),
        defaultTier: rawTier as AccessClearanceTier,
        embeddingModel,
        embeddingDim: Math.floor(embeddingDim)
      });
    });
  }

  if (kbIngestion) {
    ctx.registerMethod('kb.ingestDocument', async (params) => {
      const collectionId = readRpcRequiredString(params, 'collectionId');
      const title = readRpcRequiredString(params, 'title');
      const explicitLineage = readRpcOptionalString(params, 'lineageId')?.trim();
      const lineageId =
        explicitLineage && explicitLineage.length > 0
          ? explicitLineage
          : deriveStableLineageId(title);
      const explicitVersion = readRpcOptionalString(params, 'version')?.trim();
      const effectiveFrom =
        readRpcOptionalString(params, 'effectiveFrom')?.trim() ||
        new Date().toISOString().slice(0, 10);
      const rawTier = readRpcRequiredString(params, 'accessTier');
      if (!VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
        throw new OrchestratorValidationError(
          `RPC parameter "accessTier" must be "public", "internal", or "confidential", got "${rawTier}".`
        );
      }
      const accessTier = rawTier as AccessClearanceTier;
      const sourceUri = readRpcRequiredString(params, 'sourceUri');
      const content = readRpcRequiredString(params, 'content');
      const changeSummary = readRpcOptionalString(params, 'changeSummary');

      let version = explicitVersion;
      if (!version) {
        const prevActive = kbStore
          ?.listDocuments(collectionId, { status: 'active' })
          .find((doc) => doc.lineageId === lineageId);
        if (!prevActive) {
          version = 'v1';
        } else {
          const digest = createHash('sha256').update(content.trim(), 'utf8').digest('hex');
          version =
            prevActive.fileSha256 === digest && prevActive.accessTier === accessTier
              ? prevActive.version
              : suggestNextDocumentVersion(prevActive.version);
        }
      }

      return kbIngestion.ingestDocument({
        collectionId,
        lineageId,
        title,
        version,
        effectiveFrom,
        accessTier,
        sourceUri,
        content,
        ...(changeSummary !== undefined ? { changeSummary } : {})
      });
    });

    ctx.registerMethod('kb.ingestFile', async (params): Promise<KbIngestFileRpcResult> => {
      const collectionId = readRpcRequiredString(params, 'collectionId');
      const fileName = readRpcRequiredString(params, 'fileName').trim();
      const rawFilePath = readRpcOptionalString(params, 'filePath')?.trim();
      const rawContentBase64 = readRpcOptionalString(params, 'contentBase64');
      const rawContentText = readRpcOptionalString(params, 'contentText');

      if (
        isBlockedSensitiveKbPath(fileName) ||
        (rawFilePath && rawFilePath.length > 0 && isBlockedSensitiveKbPath(rawFilePath))
      ) {
        throw new OrchestratorValidationError(
          `SEC_BLOCKED_FILE: Refusing to ingest sensitive credential, key, .env, or SQLite file "${fileName}".`
        );
      }

      let bytes: Uint8Array;
      let sourceUri: string;

      // SEC-03: Prefer inline contentBase64 / contentText (supplied by trusted desktop main-process picker);
      // only read rawFilePath directly when inline content is absent AND rawFilePath passes registered workspace sandbox checks!
      if (rawContentBase64 !== undefined && rawContentBase64.length > 0) {
        const buf = Buffer.from(rawContentBase64, 'base64');
        if (buf.byteLength > MAX_KB_INGEST_FILE_BYTES) {
          throw new OrchestratorValidationError(
            `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit.`
          );
        }
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        sourceUri = `upload://${fileName}`;
      } else if (rawContentText !== undefined) {
        const buf = Buffer.from(rawContentText, 'utf8');
        if (buf.byteLength > MAX_KB_INGEST_FILE_BYTES) {
          throw new OrchestratorValidationError(
            `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit.`
          );
        }
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        sourceUri = `upload://${fileName}`;
      } else if (rawFilePath && rawFilePath.length > 0) {
        const resolved = await resolveSandboxedKbFilePath(
          ctx.orchestrator,
          rawFilePath,
          fileName
        );
        const fileStat = await stat(resolved).catch(() => undefined);
        if (!fileStat) {
          throw new OrchestratorNotFoundError(`File not found: ${resolved}`);
        }
        if (!fileStat.isFile()) {
          throw new OrchestratorValidationError(`Path is not a readable file: ${resolved}`);
        }
        if (fileStat.size > MAX_KB_INGEST_FILE_BYTES) {
          throw new OrchestratorValidationError(
            `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit (${fileStat.size} bytes).`
          );
        }
        const buf = await readFile(resolved);
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        sourceUri = `file://${resolved}`;
      } else {
        throw new OrchestratorValidationError(
          'RPC method "kb.ingestFile" requires at least one of "filePath", "contentBase64", or "contentText".'
        );
      }

      let extracted: ExtractedDocumentResult;
      try {
        extracted = extractDocumentTextFromBuffer(bytes, fileName);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(
          `Failed to extract text from "${fileName}": ${detail}`
        );
      }

      if (extracted.text.trim().length === 0) {
        throw new OrchestratorValidationError(
          extracted.warning ?? `No extractable text found in "${fileName}".`
        );
      }

      const rawTier = readRpcOptionalString(params, 'accessTier');
      if (rawTier !== undefined && !VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
        throw new OrchestratorValidationError(
          `RPC parameter "accessTier" must be "public", "internal", or "confidential", got "${rawTier}".`
        );
      }
      const collectionMeta = kbStore?.getCollection(collectionId);
      const accessTier: AccessClearanceTier =
        (rawTier as AccessClearanceTier | undefined) ?? collectionMeta?.defaultTier ?? 'internal';

      const baseTitle = basename(fileName, extname(fileName)).trim() || fileName;
      const title = readRpcOptionalString(params, 'title')?.trim() || baseTitle;
      const effectiveFrom =
        readRpcOptionalString(params, 'effectiveFrom')?.trim() ||
        new Date().toISOString().slice(0, 10);
      const explicitLineage = readRpcOptionalString(params, 'lineageId')?.trim();
      const lineageId =
        explicitLineage && explicitLineage.length > 0
          ? explicitLineage
          : deriveStableLineageId(title || baseTitle || fileName);

      const explicitVersion = readRpcOptionalString(params, 'version')?.trim();
      let version = explicitVersion;
      if (!version) {
        const prevActive = kbStore
          ?.listDocuments(collectionId, { status: 'active' })
          .find((doc) => doc.lineageId === lineageId);
        if (!prevActive) {
          version = 'v1';
        } else {
          const digest = createHash('sha256')
            .update(extracted.text.trim(), 'utf8')
            .digest('hex');
          version =
            prevActive.fileSha256 === digest && prevActive.accessTier === accessTier
              ? prevActive.version
              : suggestNextDocumentVersion(prevActive.version);
        }
      }
      const changeSummary = readRpcOptionalString(params, 'changeSummary');

      const ingestResult = await kbIngestion.ingestDocument({
        collectionId,
        lineageId,
        title,
        version,
        effectiveFrom,
        accessTier,
        sourceUri,
        content: extracted.text,
        ...(changeSummary !== undefined ? { changeSummary } : {})
      });

      return {
        ...ingestResult,
        format: extracted.format,
        extractedChars: extracted.text.length,
        ...(extracted.pageCount !== undefined ? { pageCount: extracted.pageCount } : {}),
        ...(extracted.warning !== undefined ? { warning: extracted.warning } : {})
      };
    });
  }

  const kbEmbeddingController = ctx.kbEmbeddingController;
  if (kbEmbeddingController) {
    ctx.registerMethod('kb.getEmbeddingConfig', (): KbGetEmbeddingConfigRpcResult => {
      return kbEmbeddingController.getConfig();
    });

    ctx.registerMethod(
      'kb.updateEmbeddingConfig',
      async (params): Promise<KbUpdateEmbeddingConfigRpcResult> => {
        const rawMode = readRpcRequiredString(params, 'mode');
        if (!VALID_EMBEDDING_MODES.has(rawMode as EmbeddingProviderMode)) {
          throw new OrchestratorValidationError(
            `RPC parameter "mode" must be auto|openai-compat|gemini|hash, got "${rawMode}".`
          );
        }
        const readNullableString = (field: string): string | null | undefined => {
          if (!(field in params)) {
            return undefined;
          }
          const val = params[field];
          if (val === null) {
            return null;
          }
          if (val === undefined) {
            return undefined;
          }
          if (typeof val !== 'string') {
            throw new OrchestratorValidationError(
              `RPC parameter "${field}" must be a string or null.`
            );
          }
          return val;
        };
        const readNullableNumber = (field: string): number | null | undefined => {
          if (!(field in params)) {
            return undefined;
          }
          const val = params[field];
          if (val === null) {
            return null;
          }
          if (val === undefined) {
            return undefined;
          }
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new OrchestratorValidationError(
              `RPC parameter "${field}" must be a finite number or null.`
            );
          }
          return val;
        };

        const baseUrl = readNullableString('baseUrl');
        const model = readNullableString('model');
        const credentialProviderId = readNullableString('credentialProviderId');
        const dimensions = readNullableNumber('dimensions');

        return kbEmbeddingController.updateConfig({
          mode: rawMode as EmbeddingProviderMode,
          ...(baseUrl !== undefined ? { baseUrl } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(credentialProviderId !== undefined ? { credentialProviderId } : {}),
          ...(dimensions !== undefined ? { dimensions } : {})
        });
      }
    );
  }

  if (kbEngine) {
    ctx.registerMethod('kb.search', async (params) => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const query = readRpcRequiredString(params, 'query');
      const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers') ?? [
        ...ALL_CLEARANCE_TIERS
      ];
      const rawScope = readRpcOptionalString(params, 'scope');
      if (rawScope !== undefined && !VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
        throw new OrchestratorValidationError(
          `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
        );
      }
      const lineageId = readRpcOptionalString(params, 'lineageId');
      const asOfDate = readRpcOptionalString(params, 'asOfDate');
      const topK = readRpcOptionalFiniteNumber(params, 'topK');

      return kbEngine.search({
        projectId,
        query,
        allowedTiers,
        ...(rawScope !== undefined ? { scope: rawScope as KnowledgeScope } : {}),
        ...(lineageId !== undefined ? { lineageId } : {}),
        ...(asOfDate !== undefined ? { asOfDate } : {}),
        ...(topK !== undefined ? { topK } : {})
      });
    });

    ctx.registerMethod('kb.history', async (params) => {
      const lineageId = readRpcRequiredString(params, 'lineageId');
      const projectId = readRpcOptionalString(params, 'projectId');
      const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers') ?? [
        ...ALL_CLEARANCE_TIERS
      ];
      return kbEngine.getLineageHistory(lineageId, allowedTiers, projectId);
    });

    ctx.registerMethod('kb.readSection', async (params) => {
      const docId = readRpcRequiredString(params, 'docId');
      const sectionId = readRpcRequiredString(params, 'sectionId');
      const projectId = readRpcOptionalString(params, 'projectId');
      const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers');
      const section = await kbEngine.readSection(docId, sectionId, {
        ...(projectId !== undefined ? { projectId } : {}),
        ...(allowedTiers !== undefined ? { allowedTiers } : {})
      });
      return section ?? null;
    });
  }
}
