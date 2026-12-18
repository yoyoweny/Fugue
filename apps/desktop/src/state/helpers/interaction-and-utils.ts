import {
  computeOutputReserve,
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ExtractedDocumentFormat,
  type KbEmbeddingActiveStatus,
  type KbGetEmbeddingConfigRpcResult,
  type UserChoiceOption,
  type UserChoiceRequest
} from '@fugue/protocol';
import type { InspectorTurnTelemetry, PendingUserChoice } from '../workbench-types';

const SWARM_SLASH_PREFIX_REGEX = /^\/swarm(?:\s+|$)/i;

/**
 * Builds a collision-free scoped composite key for interactive approvals & user choices
 * (`${projectId}:${agentId}:${runId}:${callId}`), preventing fallback vendor call IDs such as
 * `gemini_call_0` from colliding across turns, runs, or agents.
 */
export function buildInteractionScopedKey(
  projectId: string,
  agentId: string,
  runId: string | undefined,
  callId: string
): string {
  return `${projectId}:${agentId}:${runId ?? ''}:${callId}`;
}

export function resolveInteractionScopedKey(entry: {
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId?: string;
  callId: string;
}): string {
  return (
    entry.scopedKey ??
    buildInteractionScopedKey(entry.projectId, entry.agentId, entry.runId, entry.callId)
  );
}

export function matchesInteractionKey(
  entry: {
    scopedKey?: string;
    projectId: string;
    agentId: string;
    runId?: string;
    callId: string;
  },
  keyOrCallId: string,
  scope?: { projectId?: string; agentId?: string; runId?: string }
): boolean {
  const entryKey = resolveInteractionScopedKey(entry);
  if (keyOrCallId === entryKey) {
    return true;
  }
  if (entry.callId !== keyOrCallId) {
    return false;
  }
  if (scope?.projectId !== undefined && entry.projectId !== scope.projectId) {
    return false;
  }
  if (scope?.agentId !== undefined && entry.agentId !== scope.agentId) {
    return false;
  }
  if (scope?.runId !== undefined && entry.runId !== undefined && entry.runId !== scope.runId) {
    return false;
  }
  return true;
}

export function defaultKbEmbeddingStatus(): KbEmbeddingActiveStatus {
  return {
    activeMode: 'hash',
    modelId: 'local-hash-256',
    dimensions: 256,
    configured: false
  };
}

export function defaultKbEmbeddingResult(): KbGetEmbeddingConfigRpcResult {
  return {
    config: { ...DEFAULT_EMBEDDING_PROVIDER_CONFIG },
    status: defaultKbEmbeddingStatus()
  };
}

export function inferFormatFromFileName(fileName: string): ExtractedDocumentFormat {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (lower.endsWith('.docx')) {
    return 'docx';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return 'html';
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return 'markdown';
  }
  return 'text';
}

export function generateClientId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) {
    return `${prefix}-${randomUuid.replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function classifyRunError(message: string): {
  isCredentialError: boolean;
  errorCode: 'missing_key' | 'auth_rejected' | 'generic';
} {
  if (
    /\bHTTP\s*(?:401|403)\b|\b401\b|\b403\b|unauthorized|forbidden|invalid_api_key|authentication_error|incorrect api key/i.test(
      message
    )
  ) {
    return { isCredentialError: true, errorCode: 'auth_rejected' };
  }
  if (/no api key|api key|credential|authentication|未配置|missing.*key/i.test(message)) {
    return { isCredentialError: true, errorCode: 'missing_key' };
  }
  return { isCredentialError: false, errorCode: 'generic' };
}

export function sortInspectorTurnsDesc(
  turns: readonly InspectorTurnTelemetry[]
): InspectorTurnTelemetry[] {
  return [...turns].sort((a, b) => b.timestamp - a.timestamp || b.turn - a.turn);
}

export function hasSwarmSlashPrefix(text: string): boolean {
  return SWARM_SLASH_PREFIX_REGEX.test(text.trim());
}

export function resolveChoiceLabels(
  options: readonly UserChoiceOption[],
  selectedOptionIds: readonly string[]
): string[] {
  const labelById = new Map(options.map((opt) => [opt.id, opt.label]));
  return selectedOptionIds.map((id) => labelById.get(id) ?? id);
}

export function userChoiceRequestToPending(
  req: UserChoiceRequest,
  requestedAt = Date.now()
): PendingUserChoice {
  return {
    callId: req.callId,
    scopedKey: buildInteractionScopedKey(req.projectId, req.agentId, req.runId, req.callId),
    projectId: req.projectId,
    agentId: req.agentId,
    runId: req.runId,
    question: req.question,
    options: req.options.map((opt) => ({ ...opt })),
    allowMultiple: req.allowMultiple === true,
    allowCustomInput: req.allowCustomInput !== false,
    requestedAt
  };
}

export function cloneAttachments(
  attachments?: readonly ChatImageAttachment[]
): ChatImageAttachment[] | undefined {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }
  return attachments.map((att) => ({ ...att }));
}

export function cloneFileAttachments(
  fileAttachments?: readonly ChatFileAttachment[]
): ChatFileAttachment[] | undefined {
  if (!fileAttachments || fileAttachments.length === 0) {
    return undefined;
  }
  return fileAttachments.map((att) => ({ ...att }));
}

export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const stripped = trimmed.replace(/[\\/]+$/, '');
  return stripped.length > 0 ? stripped : trimmed;
}

export function extractFolderBasename(workspaceRoot: string): string {
  const normalized = normalizeWorkspacePath(workspaceRoot);
  const segments = normalized.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? 'Workspace';
}

export function isGenericAgentTitle(displayName: string): boolean {
  const trimmed = displayName.trim();
  return (
    trimmed.length === 0 ||
    trimmed === 'New Chat' ||
    trimmed === '新对话' ||
    trimmed.startsWith('Chat ') ||
    trimmed.startsWith('对话 ')
  );
}

export function deriveAgentTitleFromPrompt(prompt: string, maxChars = 24): string {
  const cleanedPrompt = prompt.trim().replace(/^\/swarm\s+/i, '');
  const source = cleanedPrompt.length > 0 ? cleanedPrompt : prompt;
  const firstNonEmptyLine =
    source
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find((line) => line.length > 0) ?? source.replace(/\s+/g, ' ').trim();

  if (firstNonEmptyLine.length <= maxChars) {
    return firstNonEmptyLine;
  }
  return `${firstNonEmptyLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function clampSweetSpot(
  effectiveContextLimit: number,
  maxContextWindow: number,
  maxOutputTokens: number
): number {
  const reserve = computeOutputReserve({ maxOutputTokens });
  const minValid = Math.min(maxContextWindow, reserve + 4_096);
  return Math.min(maxContextWindow, Math.max(minValid, Math.round(effectiveContextLimit)));
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) {
    return '****';
  }
  return `****${trimmed.slice(-4)}`;
}
