import path from 'node:path';
import {
  GeminiEmbeddingProvider,
  HashEmbeddingProvider,
  KnowledgeIngestionPipeline,
  OpenAICompatEmbeddingProvider,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine,
  type EmbeddingProvider,
  type FetchLike
} from '@fugue/knowledge';
import type {
  EmbeddingProviderConfig,
  KbGetEmbeddingConfigRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult
} from '@fugue/protocol';
import type { GatewayKnowledgeEmbeddingController } from '../gateway.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { DaemonEnv, ResolvedEmbeddingRuntime } from './types.js';

function isLoopbackEmbeddingUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function inferDefaultEmbeddingDimensions(
  mode: 'openai-compat' | 'gemini' | 'hash',
  modelId?: string
): number {
  if (mode === 'hash') {
    return 128;
  }
  if (mode === 'gemini') {
    return 768;
  }
  const lower = (modelId ?? '').toLowerCase();
  if (lower.includes('3-large')) return 3072;
  if (lower.includes('bge-m3') || lower.includes('bge-large') || lower.includes('e5-large')) {
    return 1024;
  }
  if (lower.includes('nomic-embed') || lower.includes('bge-base') || lower.includes('m3e')) {
    return 768;
  }
  return 1536;
}

export function resolveConfiguredEmbeddingProvider(
  config: EmbeddingProviderConfig,
  options: {
    env: DaemonEnv;
    providerVault?: LocalProviderVault;
    fetchImpl?: FetchLike;
  }
): ResolvedEmbeddingRuntime {
  const { env, providerVault, fetchImpl } = options;

  const buildHashFallback = (configured: boolean, detail: string): ResolvedEmbeddingRuntime => {
    const dimensions = config.mode === 'hash' && config.dimensions ? config.dimensions : 128;
    const embedder = new HashEmbeddingProvider({ dimensions });
    return {
      embedder,
      status: {
        activeMode: 'hash',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured,
        detail
      }
    };
  };

  if (config.mode === 'hash') {
    return buildHashFallback(true, 'Local lightweight offline vector index.');
  }

  const buildOpenAiCompat = (
    explicitBaseUrl?: string,
    explicitModel?: string,
    explicitDims?: number,
    credentialProviderId?: string
  ): ResolvedEmbeddingRuntime => {
    const vaultCred = credentialProviderId
      ? providerVault?.resolveRawCredentialByAccountId(credentialProviderId)
      : (providerVault?.resolveRawCredential('openai-compat', 'openai') ??
        providerVault?.resolveRawCredential('openai-compat'));
    const envApiKey = env.FUGUE_EMBEDDING_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
    const apiKey = vaultCred?.apiKey || envApiKey;
    const baseUrl =
      explicitBaseUrl?.trim() ||
      vaultCred?.baseUrl ||
      env.FUGUE_EMBEDDING_BASE_URL?.trim() ||
      'https://api.openai.com/v1';
    const modelId =
      explicitModel?.trim() || env.FUGUE_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
    const dimensions = explicitDims ?? inferDefaultEmbeddingDimensions('openai-compat', modelId);
    const allowKeyless = isLoopbackEmbeddingUrl(baseUrl);

    if (!apiKey && !allowKeyless) {
      return buildHashFallback(
        false,
        `Missing API key for OpenAI-compatible embedding endpoint (${baseUrl}); using local offline vectors.`
      );
    }

    const embedder = new OpenAICompatEmbeddingProvider({
      modelId,
      dimensions,
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      ...(fetchImpl ? { fetchImpl } : {})
    });
    return {
      embedder,
      status: {
        activeMode: 'openai-compat',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured: true,
        baseUrl,
        ...(credentialProviderId ? { credentialProviderId } : {}),
        detail:
          allowKeyless && !apiKey ? 'Local OpenAI-compatible endpoint' : 'OpenAI-compatible /embeddings'
      }
    };
  };

  const buildGemini = (
    explicitBaseUrl?: string,
    explicitModel?: string,
    explicitDims?: number,
    credentialProviderId?: string
  ): ResolvedEmbeddingRuntime => {
    const vaultCred = credentialProviderId
      ? providerVault?.resolveRawCredentialByAccountId(credentialProviderId)
      : providerVault?.resolveRawCredential('gemini', 'gemini');
    const apiKey =
      vaultCred?.apiKey || env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
    const baseUrl =
      explicitBaseUrl?.trim() ||
      vaultCred?.baseUrl ||
      'https://generativelanguage.googleapis.com/v1beta';
    const modelId = explicitModel?.trim() || 'text-embedding-004';
    const dimensions = explicitDims ?? inferDefaultEmbeddingDimensions('gemini', modelId);

    if (!apiKey) {
      return buildHashFallback(
        false,
        'Missing Google Gemini API key for embeddings; using local offline vectors.'
      );
    }

    const embedder = new GeminiEmbeddingProvider({
      modelId,
      dimensions,
      baseUrl,
      apiKey,
      ...(fetchImpl ? { fetchImpl } : {})
    });
    return {
      embedder,
      status: {
        activeMode: 'gemini',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured: true,
        baseUrl,
        ...(credentialProviderId ? { credentialProviderId } : {}),
        detail: 'Google Gemini :embedContent'
      }
    };
  };

  if (config.mode === 'openai-compat') {
    return buildOpenAiCompat(
      config.baseUrl,
      config.model,
      config.dimensions,
      config.credentialProviderId
    );
  }

  if (config.mode === 'gemini') {
    return buildGemini(
      config.baseUrl,
      config.model,
      config.dimensions,
      config.credentialProviderId
    );
  }

  // mode === 'auto'
  const envBaseUrl = env.FUGUE_EMBEDDING_BASE_URL?.trim();
  const envModel = env.FUGUE_EMBEDDING_MODEL?.trim();
  const envDimRaw = env.FUGUE_EMBEDDING_DIM?.trim();
  if (envBaseUrl && envModel && envDimRaw && /^\d+$/.test(envDimRaw)) {
    const parsedDim = Number.parseInt(envDimRaw, 10);
    if (parsedDim > 0) {
      return buildOpenAiCompat(envBaseUrl, envModel, parsedDim, config.credentialProviderId);
    }
  }

  if (config.credentialProviderId || config.baseUrl) {
    const looksGemini =
      config.credentialProviderId === 'gemini' ||
      config.credentialProviderId === 'google' ||
      Boolean(config.baseUrl?.toLowerCase().includes('generativelanguage.googleapis.com'));
    return looksGemini
      ? buildGemini(config.baseUrl, config.model, config.dimensions, config.credentialProviderId)
      : buildOpenAiCompat(
          config.baseUrl,
          config.model,
          config.dimensions,
          config.credentialProviderId
        );
  }

  return buildHashFallback(
    true,
    'Auto mode using local offline vectors (configure OpenAI-compatible or Gemini for neural embeddings).'
  );
}

export function createKnowledgeEmbeddingRuntime(params: {
  dataDir: string;
  env: DaemonEnv;
  runtimeSettings: RuntimeSettingsStore;
  providerVault: LocalProviderVault;
  overrideEmbedder?: EmbeddingProvider;
  embeddingFetchImpl?: FetchLike;
}): {
  knowledgeStore: SqliteKnowledgeStore;
  knowledgeIngestion: KnowledgeIngestionPipeline;
  knowledgeEngine: SqliteTemporalKnowledgeEngine;
  kbEmbeddingController: GatewayKnowledgeEmbeddingController;
  getActiveEmbedder: () => EmbeddingProvider;
} {
  const knowledgeStore = new SqliteKnowledgeStore({
    dbPath: path.join(params.dataDir, 'knowledge.sqlite')
  });
  const initialResolved: ResolvedEmbeddingRuntime = params.overrideEmbedder
    ? {
        embedder: params.overrideEmbedder,
        status: {
          activeMode: 'hash',
          modelId: params.overrideEmbedder.modelId,
          dimensions: params.overrideEmbedder.dimensions,
          configured: true,
          detail: 'Custom injected embedding provider.'
        }
      }
    : resolveConfiguredEmbeddingProvider(params.runtimeSettings.getEmbeddingConfig(), {
        env: params.env,
        providerVault: params.providerVault,
        ...(params.embeddingFetchImpl ? { fetchImpl: params.embeddingFetchImpl } : {})
      });
  let activeEmbedder = initialResolved.embedder;
  let activeStatus = initialResolved.status;

  const knowledgeIngestion = new KnowledgeIngestionPipeline({
    store: knowledgeStore,
    embedder: activeEmbedder
  });
  const knowledgeEngine = new SqliteTemporalKnowledgeEngine({
    store: knowledgeStore,
    embedder: activeEmbedder
  });

  const applyResolvedConfig = (savedConfig: EmbeddingProviderConfig): void => {
    const next = resolveConfiguredEmbeddingProvider(savedConfig, {
      env: params.env,
      providerVault: params.providerVault,
      ...(params.embeddingFetchImpl ? { fetchImpl: params.embeddingFetchImpl } : {})
    });
    activeEmbedder = next.embedder;
    activeStatus = next.status;
    knowledgeEngine.setEmbedder(activeEmbedder);
    knowledgeIngestion.setEmbedder(activeEmbedder);
  };

  params.runtimeSettings.onEmbeddingConfigChanged?.((nextConfig) => {
    if (params.overrideEmbedder) return;
    applyResolvedConfig(nextConfig);
  });

  const kbEmbeddingController: GatewayKnowledgeEmbeddingController = {
    getConfig: (): KbGetEmbeddingConfigRpcResult => {
      const savedConfig = params.runtimeSettings.getEmbeddingConfig();
      if (!params.overrideEmbedder && !activeStatus.configured && savedConfig.mode !== 'hash') {
        const refreshed = resolveConfiguredEmbeddingProvider(savedConfig, {
          env: params.env,
          providerVault: params.providerVault,
          ...(params.embeddingFetchImpl ? { fetchImpl: params.embeddingFetchImpl } : {})
        });
        if (refreshed.status.configured) {
          activeEmbedder = refreshed.embedder;
          activeStatus = refreshed.status;
          knowledgeEngine.setEmbedder(activeEmbedder);
          knowledgeIngestion.setEmbedder(activeEmbedder);
        }
      }
      return {
        config: savedConfig,
        status: { ...activeStatus }
      };
    },
    updateConfig: async (
      updateParams: KbUpdateEmbeddingConfigRpcParams
    ): Promise<KbUpdateEmbeddingConfigRpcResult> => {
      const savedConfig = await params.runtimeSettings.updateEmbeddingConfig(updateParams);
      applyResolvedConfig(savedConfig);
      return {
        config: savedConfig,
        status: { ...activeStatus }
      };
    },
    refresh: (): KbGetEmbeddingConfigRpcResult => {
      const savedConfig = params.runtimeSettings.getEmbeddingConfig();
      if (!params.overrideEmbedder) {
        applyResolvedConfig(savedConfig);
      }
      return {
        config: savedConfig,
        status: { ...activeStatus }
      };
    },
    getActiveEmbedder: () => activeEmbedder
  };

  return {
    knowledgeStore,
    knowledgeIngestion,
    knowledgeEngine,
    kbEmbeddingController,
    getActiveEmbedder: () => activeEmbedder
  };
}
