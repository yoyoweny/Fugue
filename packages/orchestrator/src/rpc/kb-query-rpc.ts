import { randomUUID } from 'node:crypto';
import type {
  AccessClearanceTier,
  EmbeddingProviderMode,
  KbGetEmbeddingConfigRpcResult,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { KbRpcRegistrationContext } from './kb-ingest-rpc.js';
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

export function registerKbQueryAndConfigRpcMethods(ctx: KbRpcRegistrationContext): void {
  const kbEngine = ctx.knowledgeEngine;
  const kbStore = ctx.knowledgeStore;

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
