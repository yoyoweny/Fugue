import { randomUUID } from 'node:crypto';
import {
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  type EmbeddingProviderConfig,
  type EmbeddingProviderMode,
  type McpServerConfigItem,
  type McpServerTransport,
  type McpUpsertServerRpcParams
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import { VALID_EMBEDDING_MODES, VALID_MCP_TRANSPORTS } from './types.js';

export function cloneMcpServer(item: McpServerConfigItem): McpServerConfigItem {
  return {
    id: item.id,
    name: item.name,
    transport: item.transport,
    enabled: item.enabled,
    ...(item.command !== undefined ? { command: item.command } : {}),
    ...(item.args !== undefined ? { args: [...item.args] } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
    ...(item.headers !== undefined ? { headers: { ...item.headers } } : {})
  };
}

export function sanitizeMcpHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      continue;
    }
    const key = k.trim();
    const val = v.replace(/[\r\n]+/g, ' ').trim();
    if (key.length > 0 && val.length > 0) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function generateMcpServerId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 8);
  return slug.length > 0 ? `mcp-${slug}-${suffix}` : `mcp-${suffix}`;
}

export function sanitizeMcpServerConfigInput(
  input: McpUpsertServerRpcParams,
  fallbackId?: string
): McpServerConfigItem {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) {
    throw new OrchestratorValidationError('Extension (MCP) "name" must be a non-empty string.');
  }
  if (
    typeof input.transport !== 'string' ||
    !VALID_MCP_TRANSPORTS.has(input.transport as McpServerTransport)
  ) {
    throw new OrchestratorValidationError(
      `Extension (MCP) "transport" must be stdio|http, got "${String(input.transport)}".`
    );
  }
  const transport = input.transport as McpServerTransport;
  const rawId =
    typeof input.id === 'string' && input.id.trim().length > 0
      ? input.id.trim()
      : fallbackId?.trim();
  const id = rawId && rawId.length > 0 ? rawId : generateMcpServerId(name);
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
    throw new OrchestratorValidationError(
      `Extension (MCP) "id" contains unsupported characters: "${id}".`
    );
  }
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;

  if (transport === 'stdio') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (command.length === 0) {
      throw new OrchestratorValidationError(
        'Extension (MCP) stdio transport requires a non-empty "command" string.'
      );
    }
    const args = Array.isArray(input.args)
      ? input.args
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.replace(/[\r\n]+/g, ' '))
          .filter((item) => item.length > 0)
      : undefined;
    return {
      id,
      name,
      transport: 'stdio',
      enabled,
      command,
      ...(args && args.length > 0 ? { args } : {})
    };
  }

  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  if (rawUrl.length === 0) {
    throw new OrchestratorValidationError('Extension (MCP) HTTP transport requires a non-empty "url" string.');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new OrchestratorValidationError(`Invalid Extension (MCP) HTTP URL: "${rawUrl}".`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new OrchestratorValidationError(
      `Extension (MCP) HTTP URL must use http:// or https://, got "${parsedUrl.protocol}".`
    );
  }
  const headers = sanitizeMcpHeaders(input.headers);
  return {
    id,
    name,
    transport: 'http',
    enabled,
    url: parsedUrl.toString(),
    ...(headers ? { headers } : {})
  };
}

export function normalizeMcpServer(raw: unknown): McpServerConfigItem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  try {
    return sanitizeMcpServerConfigInput({
      ...(typeof obj.id === 'string' ? { id: obj.id } : {}),
      name: typeof obj.name === 'string' ? obj.name : '',
      transport: obj.transport as McpServerTransport,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
      ...(typeof obj.command === 'string' ? { command: obj.command } : {}),
      ...(Array.isArray(obj.args) ? { args: obj.args as string[] } : {}),
      ...(typeof obj.url === 'string' ? { url: obj.url } : {}),
      ...(obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)
        ? { headers: obj.headers as Record<string, string> }
        : {})
    });
  } catch {
    return undefined;
  }
}

export function cloneEmbeddingConfig(cfg: EmbeddingProviderConfig): EmbeddingProviderConfig {
  return {
    mode: cfg.mode,
    ...(cfg.baseUrl !== undefined ? { baseUrl: cfg.baseUrl } : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.credentialProviderId !== undefined
      ? { credentialProviderId: cfg.credentialProviderId }
      : {}),
    ...(cfg.dimensions !== undefined ? { dimensions: cfg.dimensions } : {})
  };
}

function sanitizeEmbeddingBaseUrl(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new OrchestratorValidationError('Embedding "baseUrl" must be a string.');
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OrchestratorValidationError(`Invalid embedding baseUrl: "${trimmed}".`);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new OrchestratorValidationError(
      'Embedding baseUrl must be an HTTP(S) URL without embedded credentials, query, or fragment.'
    );
  }
  return trimmed;
}

export function sanitizeEmbeddingConfigInput(
  raw: unknown,
  strict: boolean
): EmbeddingProviderConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) {
      throw new OrchestratorValidationError('Embedding configuration must be an object.');
    }
    return cloneEmbeddingConfig(DEFAULT_EMBEDDING_PROVIDER_CONFIG);
  }
  const obj = raw as Record<string, unknown>;
  const rawMode = obj.mode;
  let mode: EmbeddingProviderMode;
  if (typeof rawMode === 'string' && VALID_EMBEDDING_MODES.has(rawMode as EmbeddingProviderMode)) {
    mode = rawMode as EmbeddingProviderMode;
  } else if (strict) {
    throw new OrchestratorValidationError(
      `Embedding "mode" must be auto|openai-compat|gemini|hash, got "${String(rawMode)}".`
    );
  } else {
    mode = DEFAULT_EMBEDDING_PROVIDER_CONFIG.mode;
  }

  let baseUrl: string | undefined;
  try {
    baseUrl = sanitizeEmbeddingBaseUrl(obj.baseUrl);
  } catch (err) {
    if (strict) {
      throw err;
    }
    baseUrl = undefined;
  }

  const rawModel = obj.model;
  let model: string | undefined;
  if (typeof rawModel === 'string') {
    const trimmed = rawModel.replace(/[\r\n]+/g, ' ').trim();
    if (trimmed.length > 0) {
      model = trimmed.slice(0, 128);
    }
  } else if (strict && rawModel !== undefined && rawModel !== null) {
    throw new OrchestratorValidationError('Embedding "model" must be a string.');
  }

  const rawCredId = obj.credentialProviderId;
  let credentialProviderId: string | undefined;
  if (typeof rawCredId === 'string') {
    const trimmed = rawCredId.trim().toLowerCase();
    if (trimmed.length > 0) {
      if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) {
        credentialProviderId = trimmed;
      } else if (strict) {
        throw new OrchestratorValidationError(
          `Invalid embedding "credentialProviderId": "${rawCredId}".`
        );
      }
    }
  } else if (strict && rawCredId !== undefined && rawCredId !== null) {
    throw new OrchestratorValidationError('Embedding "credentialProviderId" must be a string.');
  }

  const rawDims = obj.dimensions;
  let dimensions: number | undefined;
  if (typeof rawDims === 'number' && Number.isFinite(rawDims)) {
    const intDims = Math.floor(rawDims);
    if (intDims >= 16 && intDims <= 8192) {
      dimensions = intDims;
    } else if (strict) {
      throw new OrchestratorValidationError(
        `Embedding "dimensions" must be an integer between 16 and 8192, got ${rawDims}.`
      );
    }
  } else if (strict && rawDims !== undefined && rawDims !== null) {
    throw new OrchestratorValidationError('Embedding "dimensions" must be a positive integer.');
  }

  return {
    mode,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(credentialProviderId !== undefined ? { credentialProviderId } : {}),
    ...(dimensions !== undefined ? { dimensions } : {})
  };
}
