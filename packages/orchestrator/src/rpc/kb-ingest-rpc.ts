import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { DIAGNOSTIC_EVENTS, emitRuntimeEvent } from '@fugue/client-core';
import {
  deriveStableLineageId,
  extractDocumentTextFromBuffer,
  suggestNextDocumentVersion,
  type ExtractedDocumentResult,
  type KnowledgeIngestionPipeline,
  type SqliteKnowledgeStore,
  type SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import type { AccessClearanceTier, KbIngestFileRpcResult } from '@fugue/protocol';
import { assertPathInSandbox } from '@fugue/tools';
import type { GatewayKnowledgeEmbeddingController, RpcMethodHandler } from '../gateway.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  readRpcOptionalString,
  readRpcRequiredString,
  VALID_CLEARANCE_TIERS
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
  if (
    /\.(sqlite|sqlite3|db)(-wal|-shm|-journal)?$/i.test(lowerBase) ||
    /\.sqlite[0-9a-z_.-]*$/i.test(lowerBase)
  ) {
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

function resolveDocumentVersion(
  kbStore: SqliteKnowledgeStore | undefined,
  collectionId: string,
  lineageId: string,
  textContent: string,
  accessTier: AccessClearanceTier,
  explicitVersion?: string
): string {
  if (explicitVersion) {
    return explicitVersion;
  }
  const prevActive = kbStore
    ?.listDocuments(collectionId, { status: 'active' })
    .find((doc) => doc.lineageId === lineageId);
  if (!prevActive) {
    return 'v1';
  }
  const digest = createHash('sha256').update(textContent.trim(), 'utf8').digest('hex');
  return prevActive.fileSha256 === digest && prevActive.accessTier === accessTier
    ? prevActive.version
    : suggestNextDocumentVersion(prevActive.version);
}

export function registerKbIngestRpcMethods(ctx: KbRpcRegistrationContext): void {
  const kbStore = ctx.knowledgeStore;
  const kbIngestion = ctx.knowledgeIngestion;
  if (!kbIngestion) {
    return;
  }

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

    const version = resolveDocumentVersion(
      kbStore,
      collectionId,
      lineageId,
      content,
      accessTier,
      explicitVersion
    );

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
    const version = resolveDocumentVersion(
      kbStore,
      collectionId,
      lineageId,
      extracted.text,
      accessTier,
      explicitVersion
    );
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

    const extension = extname(fileName).toLowerCase().replace(/^\./, '') || 'none';
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.KB_FILE_IMPORTED, {
      extension,
      format: extracted.format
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
