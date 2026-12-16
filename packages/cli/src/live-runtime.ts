import path from 'node:path';
import {
  NativeRuntimeKernel,
  type ApprovalHandler,
  type RuntimeKernelDependencies
} from '@fugue/core';
import type {
  ModelProfile,
  ModelProviderAdapter,
  PostToolVerificationHook
} from '@fugue/protocol';
import {
  AnthropicAdapter,
  ApiKeyAuth,
  GeminiAdapter,
  ModelRegistry,
  OpenAICompatAdapter,
  type FetchLike
} from '@fugue/providers';
import { createCoreToolSet } from '@fugue/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';

export const DEFAULT_LIVE_MODEL_ID = 'gpt-4.1';

export interface LiveRuntimeConfig {
  workspaceRoot: string;
  modelId?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  /** Optional explicit API key for programmatic callers (CLI always resolves from env vars). */
  apiKey?: string;
  sweetSpotTokens?: number;
  traceDir?: string;
  autoApprove?: boolean;
  approvalHandler?: ApprovalHandler;
  /** Optional deterministic post-tool verification hooks attached to RuntimeKernelDependencies. */
  verificationHooks?: PostToolVerificationHook[];
  fetchImpl?: FetchLike;
  registry?: ModelRegistry;
  env?: Readonly<Record<string, string | undefined>>;
  defaultHeaders?: Record<string, string>;
}

export interface LiveRuntimeBundle {
  runtime: NativeRuntimeKernel;
  deps: RuntimeKernelDependencies;
  model: ModelProfile;
  registry: ModelRegistry;
  traceRecorder: JsonlTraceRecorder;
  anchorStore: FileTier0AnchorStore;
  traceDir: string;
  apiKeyEnvUsed?: string;
}

/**
 * Returns strictly provider-bound candidate environment variable names for API key resolution (`P0-03`).
 * Never falls back to `OPENAI_API_KEY` for non-OpenAI provider dialects (DeepSeek, Anthropic,
 * Gemini, Qwen, GLM, MiniMax) so credentials are never silently sent to the wrong upstream vendor.
 */
export function getCandidateApiKeyEnvVars(
  profile: Pick<ModelProfile, 'dialect' | 'provider'>,
  explicitEnvName?: string
): string[] {
  if (explicitEnvName !== undefined && explicitEnvName.trim().length > 0) {
    return [explicitEnvName.trim()];
  }

  switch (profile.dialect) {
    case 'deepseek-reasoning':
      return ['DEEPSEEK_API_KEY'];
    case 'qwen-compatible':
      return ['QWEN_API_KEY', 'DASHSCOPE_API_KEY'];
    case 'glm-compatible':
      return ['GLM_API_KEY', 'ZHIPU_API_KEY'];
    case 'minimax-compatible':
      return ['MINIMAX_API_KEY'];
    case 'anthropic-messages':
      return ['ANTHROPIC_API_KEY'];
    case 'gemini-native':
      return ['GEMINI_API_KEY', 'GOOGLE_API_KEY'];
    case 'openai-standard':
      return ['OPENAI_API_KEY'];
  }
}

/**
 * Resolves an API key strictly from matching provider environment variables (never hardcoded,
 * never cross-bound across different vendors).
 */
export function resolveApiKeyFromEnv(
  profile: Pick<ModelProfile, 'dialect' | 'provider'>,
  options?: {
    apiKeyEnv?: string;
    env?: Readonly<Record<string, string | undefined>>;
  }
): { apiKey: string; envVarName: string } {
  const env = options?.env ?? process.env;
  const candidates = getCandidateApiKeyEnvVars(profile, options?.apiKeyEnv);

  for (const name of candidates) {
    const rawValue = env[name];
    if (typeof rawValue === 'string' && rawValue.trim().length > 0) {
      return { apiKey: rawValue.trim(), envVarName: name };
    }
  }

  throw new Error(
    `Missing API key for provider "${profile.provider}" (dialect "${profile.dialect}"). Set one of [${candidates.join(', ')}] in the environment or pass --api-key-env <VAR_NAME> explicitly (credentials are strictly bound per provider).`
  );
}

/**
 * Instantiates the appropriate native provider adapter (`OpenAICompatAdapter`,
 * `AnthropicAdapter`, or `GeminiAdapter`) and auth header strategy for `model.provider`.
 */
export function createProviderAdapterForModel(params: {
  model: ModelProfile;
  apiKey: string;
  fetchImpl?: FetchLike;
  defaultHeaders?: Record<string, string>;
}): ModelProviderAdapter {
  const baseUrl = params.model.baseUrl;

  switch (params.model.provider) {
    case 'anthropic': {
      const auth = new ApiKeyAuth(params.apiKey, { headerName: 'x-api-key' });
      return new AnthropicAdapter({
        auth,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(params.fetchImpl !== undefined ? { fetchImpl: params.fetchImpl } : {}),
        ...(params.defaultHeaders !== undefined ? { defaultHeaders: params.defaultHeaders } : {})
      });
    }
    case 'gemini': {
      const auth = new ApiKeyAuth(params.apiKey, { headerName: 'x-goog-api-key' });
      return new GeminiAdapter({
        auth,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(params.fetchImpl !== undefined ? { fetchImpl: params.fetchImpl } : {}),
        ...(params.defaultHeaders !== undefined ? { defaultHeaders: params.defaultHeaders } : {})
      });
    }
    case 'openai-compat': {
      const auth = new ApiKeyAuth(params.apiKey);
      return new OpenAICompatAdapter({
        auth,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(params.fetchImpl !== undefined ? { fetchImpl: params.fetchImpl } : {}),
        ...(params.defaultHeaders !== undefined ? { defaultHeaders: params.defaultHeaders } : {})
      });
    }
  }
}

/**
 * Assembles the full real Layer 3 runtime stack:
 * `ModelRegistry` + `ApiKeyAuth` + (`OpenAICompatAdapter` | `AnthropicAdapter` | `GeminiAdapter`)
 * + `createCoreToolSet()` + `JsonlTraceRecorder` + `FileTier0AnchorStore` + `NativeRuntimeKernel`.
 */
export function createLiveRuntime(config: LiveRuntimeConfig): LiveRuntimeBundle {
  const workspaceRoot = path.resolve(config.workspaceRoot);
  const registry = config.registry ?? new ModelRegistry();
  const requestedModelId = config.modelId?.trim() || DEFAULT_LIVE_MODEL_ID;

  let model = registry.get(requestedModelId);
  if (!model) {
    if (config.baseUrl !== undefined && config.baseUrl.trim().length > 0) {
      const initialLimit = config.sweetSpotTokens ?? 128_000;
      model = registry.register({
        id: requestedModelId,
        displayName: requestedModelId,
        provider: 'openai-compat',
        dialect: 'openai-standard',
        baseUrl: config.baseUrl.trim(),
        maxContextWindow: Math.max(128_000, initialLimit),
        effectiveContextLimit: initialLimit,
        maxOutputTokens: 16_384,
        capabilities: {
          tools: true,
          thinking: true,
          vision: false,
          promptCaching: true
        }
      });
    } else {
      const availableIds = registry
        .list()
        .map((item) => item.id)
        .join(', ');
      throw new Error(
        `Unknown model "${requestedModelId}". Built-in models: [${availableIds}]. Pass --base-url <url> to target a custom OpenAI-compatible model.`
      );
    }
  }

  if (config.sweetSpotTokens !== undefined) {
    model = registry.setEffectiveContextLimit(model.id, config.sweetSpotTokens);
  }

  if (config.baseUrl !== undefined && config.baseUrl.trim().length > 0) {
    model = {
      ...model,
      baseUrl: config.baseUrl.trim()
    };
  }

  let resolvedApiKey: string;
  let apiKeyEnvUsed: string | undefined;
  if (config.apiKey !== undefined && config.apiKey.trim().length > 0) {
    resolvedApiKey = config.apiKey.trim();
  } else {
    const fromEnv = resolveApiKeyFromEnv(model, {
      ...(config.apiKeyEnv !== undefined ? { apiKeyEnv: config.apiKeyEnv } : {}),
      ...(config.env !== undefined ? { env: config.env } : {})
    });
    resolvedApiKey = fromEnv.apiKey;
    apiKeyEnvUsed = fromEnv.envVarName;
  }

  const provider = createProviderAdapterForModel({
    model,
    apiKey: resolvedApiKey,
    ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}),
    ...(config.defaultHeaders !== undefined ? { defaultHeaders: config.defaultHeaders } : {})
  });

  const traceDir = path.resolve(config.traceDir ?? path.join(workspaceRoot, '.trace'));
  const traceRecorder = new JsonlTraceRecorder({
    baseDir: path.join(traceDir, 'traces')
  });
  const anchorStore = new FileTier0AnchorStore({
    baseDir: traceDir
  });
  const tools = createCoreToolSet();

  const deps: RuntimeKernelDependencies = {
    provider,
    tools,
    trace: traceRecorder,
    anchors: anchorStore,
    ...(config.verificationHooks !== undefined
      ? { verificationHooks: config.verificationHooks }
      : {})
  };

  const approvalHandler: ApprovalHandler =
    config.approvalHandler ??
    (config.autoApprove === true
      ? async () => ({ approved: true })
      : async (req) => ({
          approved: false,
          feedback: `Non-interactive CLI denied ask_user tool "${req.toolName}" (pass --auto-approve or provide a custom approvalHandler to permit mutating operations).`
        }));

  const runtime = new NativeRuntimeKernel(deps, {
    approvalHandler,
    resolveArtifactDir: (run) => path.join(traceDir, 'artifacts', run.runId),
    resolveSnapshotDir: () => path.join(traceDir, 'snapshots')
  });

  return {
    runtime,
    deps,
    model,
    registry,
    traceRecorder,
    anchorStore,
    traceDir,
    ...(apiKeyEnvUsed !== undefined ? { apiKeyEnvUsed } : {})
  };
}
