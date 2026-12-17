import type {
  BridgeRuntimeCapabilities,
  ExecutionPermissionMode,
  ReasoningEffortLevel
} from '@fugue/protocol';
import { isRecord } from '../bridge-utils.js';
import type { BridgeFetchLike } from '../types.js';

export interface OpenCodeBridgeOptions {
  /** Public OpenCode HTTP/SSE/ACP server base URL (default: 'http://127.0.0.1:4096'). */
  baseUrl?: string;
  /** Optional static auth headers sent to the OpenCode server. */
  authHeaders?: Record<string, string>;
  /** Optional Bearer API key used if `authHeaders` does not already set Authorization. */
  apiKey?: string;
  /** Health check path relative to `baseUrl` (default: '/global/health'). */
  healthPath?: string;
  /** Streaming prompt endpoint path relative to `baseUrl` (default: '/session/prompt'). */
  promptPath?: string;
  /** Model label recorded in `run.started` and forwarded when set (default: 'opencode/default'). */
  modelId?: string;
  /** Alias for `modelId` for parity with `CodexBridgeOptions`. */
  model?: string;
  /** Default reasoning effort forwarded when per-run effort is unset or `'default'`. */
  reasoningEffort?: ReasoningEffortLevel;
  /** Request timeout in milliseconds for `dispatchPrompt` (default: 300_000). */
  timeoutMs?: number;
  /** Health probe timeout in milliseconds for `isAvailable` (default: 5_000). */
  healthTimeoutMs?: number;
  /** Optional injectable fetch implementation for offline tests. */
  fetchImpl?: BridgeFetchLike;
}

export const DEFAULT_OPENCODE_BASE_URL = 'http://127.0.0.1:4096';
export const DEFAULT_OPENCODE_HEALTH_PATH = '/global/health';
export const DEFAULT_OPENCODE_PROMPT_PATH = '/session/prompt';
export const DEFAULT_OPENCODE_MODEL_ID = 'opencode/default';
export const DEFAULT_OPENCODE_TIMEOUT_MS = 300_000;
export const DEFAULT_OPENCODE_HEALTH_TIMEOUT_MS = 5_000;

export const OPENCODE_BRIDGE_CAPABILITIES: Readonly<BridgeRuntimeCapabilities> = {
  supportsInteractiveApproval: false,
  supportsSessionHistory: true,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

export function joinOpenCodeUrl(baseUrl: string, endpointPath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  return `${cleanBase}${cleanPath}`;
}

export function readOpenCodeStringField(
  obj: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      return val;
    }
  }
  return undefined;
}

export function normalizeOpenCodeArgsObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

export function extractOpenCodeHttpErrorSummary(bodyText: string, fallback: string): string {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        return parsed.error.message;
      }
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        return parsed.message;
      }
      if (typeof parsed.error === 'string' && parsed.error.length > 0) {
        return parsed.error;
      }
    }
  } catch {
    // Non-JSON error body; fall back to raw trimmed text.
  }
  const trimmed = bodyText.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : fallback;
}

export function buildOpenCodePermissionPayload(
  permissionMode: ExecutionPermissionMode | undefined
): Record<string, unknown> {
  if (permissionMode === 'ask') {
    return {
      permissionMode: 'ask',
      approvalPolicy: 'read_only',
      allowMutations: false
    };
  }
  if (permissionMode === 'auto') {
    return {
      permissionMode: 'auto',
      approvalPolicy: 'workspace_write',
      allowMutations: true
    };
  }
  if (permissionMode === 'full_auto') {
    return {
      permissionMode: 'full_auto',
      approvalPolicy: 'full_auto',
      allowMutations: true
    };
  }
  return {};
}
