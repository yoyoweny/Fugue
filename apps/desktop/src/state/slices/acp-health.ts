import type { AcpAgentDescriptor } from '@fugue/protocol';
import type { AcpPresetHealthView } from './types';

const MISSING_BINARY_REGEX =
  /not found|enoent|no such file|missing.*binary|command not found|not installed|cannot find|executable.*not/i;
const AUTH_REQUIRED_REGEX =
  /\b(auth[_ -]?required|not logged in|logged out|unauthenticated|unauthorized|sign in|please\s+log\s*in|login required|not authenticated|requires authentication|authentication\s+(?:required|failed|error))\b|(?:http|status|error)\s*:?\s*(?:401|403)\b|run\s+`?(?:claude|codex|gemini|opencode|dsh)\s+(?:auth|login)\b`?|api[\s_-]?key\s+(?:is\s+)?(?:not\s+set|missing|required|invalid)|(?:missing|invalid|expired)\s+(?:api[\s_-]?key|credential|token)|token\s+expired|未登录|需要登录|请先登录|认证失败/i;

function buildMissingBinaryGuidance(agent: AcpAgentDescriptor): string {
  switch (agent.presetId) {
    case 'claude-code':
      return 'Install Claude Code CLI (`npm i -g @anthropic-ai/claude-code`) and verify `claude` is on PATH.';
    case 'codex':
      return 'Install OpenAI Codex CLI (`npm i -g @openai/codex`) and verify `codex` is on PATH.';
    case 'gemini':
      return 'Install Gemini CLI (`npm i -g @google/gemini-cli`) and verify `gemini` is on PATH.';
    case 'dsh':
      return 'Install DSH (`dsh`) and ensure the binary is available on PATH.';
    case 'opencode':
      return 'Install OpenCode CLI and verify `opencode` is available on PATH.';
    default:
      return `Install "${agent.command}" and ensure it is on PATH or specify an absolute command path.`;
  }
}

function buildAuthGuidance(agent: AcpAgentDescriptor): string {
  const authCmd =
    agent.presetId === 'gemini'
      ? 'gemini auth'
      : agent.presetId === 'opencode'
        ? 'opencode auth login'
        : `${agent.command} login`;
  return `Authenticate "${agent.command}" in your terminal (e.g. run \`${authCmd}\`) and re-probe.`;
}

/**
 * Derives a structured health status & actionable guidance record from an `AcpAgentDescriptor`
 * so Settings UI can render unified API + Local CLI Engine diagnostics cleanly.
 */
export function deriveAcpAgentHealth(agent: AcpAgentDescriptor): AcpPresetHealthView {
  const detail = agent.detail?.trim() ?? '';
  const quotaExhausted = Boolean(agent.quotaExhausted);
  const base = {
    id: agent.id,
    presetId: agent.presetId,
    engineType: agent.engineType,
    displayName: agent.displayName,
    command: agent.command,
    quotaExhausted
  };

  if (agent.healthStatus === 'auth_required') {
    return { ...base, status: 'auth_required', ready: false, detail: detail || 'Authentication required.', guidance: buildAuthGuidance(agent) };
  }
  if (agent.healthStatus === 'missing_binary') {
    return { ...base, status: 'missing_binary', ready: false, detail: detail || `${agent.displayName} binary not found.`, guidance: buildMissingBinaryGuidance(agent) };
  }
  if (agent.healthStatus === 'disabled' && !agent.enabled) {
    return { ...base, status: 'disabled', ready: false, detail: detail || 'Disabled by default (strict opt-in local agent).', guidance: 'Scan or enable this local agent to connect.' };
  }
  if (agent.healthStatus === 'ready' && agent.enabled && agent.available) {
    return {
      ...base, status: 'available', ready: true, detail: detail || `${agent.displayName} detected and ready.`,
      ...(quotaExhausted ? { guidance: 'Subscription quota reached; backup model will be used until reset.' } : {})
    };
  }
  if (agent.healthStatus === 'error' && agent.enabled && !agent.available) {
    return { ...base, status: 'error', ready: false, detail: detail || `${agent.displayName} health probe failed.`, guidance: `Check "${agent.command}" installation or run a re-probe in Settings.` };
  }

  if (!agent.enabled) {
    const isBenignDetail = detail.length === 0 || /^disabled\b/i.test(detail);
    if (!isBenignDetail && AUTH_REQUIRED_REGEX.test(detail)) {
      return { ...base, status: 'auth_required', ready: false, detail, guidance: buildAuthGuidance(agent) };
    }
    if (!isBenignDetail && MISSING_BINARY_REGEX.test(detail)) {
      return { ...base, status: 'missing_binary', ready: false, detail, guidance: buildMissingBinaryGuidance(agent) };
    }
    return {
      ...base,
      status: 'disabled',
      ready: false,
      detail: detail || 'Disabled by default (strict opt-in local agent).',
      guidance: 'Scan or enable this local agent to connect.'
    };
  }

  if (agent.available) {
    return {
      ...base,
      status: 'available',
      ready: true,
      detail: detail || `${agent.displayName} detected and ready.`,
      ...(quotaExhausted ? { guidance: 'Subscription quota reached; backup model will be used until reset.' } : {})
    };
  }

  if (MISSING_BINARY_REGEX.test(detail)) {
    return { ...base, status: 'missing_binary', ready: false, detail, guidance: buildMissingBinaryGuidance(agent) };
  }

  if (AUTH_REQUIRED_REGEX.test(detail)) {
    return { ...base, status: 'auth_required', ready: false, detail, guidance: buildAuthGuidance(agent) };
  }

  return {
    ...base,
    status: 'error',
    ready: false,
    detail: detail || `${agent.displayName} is unavailable.`,
    guidance: `Verify "${agent.command}" installation and permissions, then re-probe.`
  };
}

export function deriveAcpHealthMap(
  agents: readonly AcpAgentDescriptor[]
): Record<string, AcpPresetHealthView> {
  const map: Record<string, AcpPresetHealthView> = {};
  for (const agent of agents) {
    if (agent.id === '__proto__') continue;
    map[agent.id] = deriveAcpAgentHealth(agent);
  }
  return map;
}
