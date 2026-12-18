import type { AgentEngineType } from '@fugue/protocol';
import type { MobileArtifactItem, MobileArtifactLanguage } from './mobile-types';

export function buildInteractionScopedKey(
  projectId: string,
  agentId: string,
  runId: string | undefined,
  callId: string
): string {
  return `${projectId}:${agentId}:${runId ?? ''}:${callId}`;
}

export function formatEngineBadgeLabel(engineType: AgentEngineType): string {
  switch (engineType) {
    case 'acp:claude-code':
      return 'Claude Code';
    case 'acp:codex':
    case 'bridge:codex':
      return 'Codex';
    case 'acp:gemini':
      return 'Gemini CLI';
    case 'acp:dsh':
      return 'DSH';
    case 'acp:opencode':
    case 'bridge:opencode':
      return 'OpenCode';
    case 'native':
      return 'Fugue Native';
    default:
      if (engineType.startsWith('acp:custom:')) {
        return engineType.slice('acp:custom:'.length) || 'Custom ACP';
      }
      return engineType;
  }
}

const ARTIFACT_FENCE_REGEX = /```(html|svg|mermaid)\s*\n([\s\S]*?)```/gi;

export function extractArtifactsFromMarkdown(
  markdown: string,
  messageId: string,
  createdAt: number
): MobileArtifactItem[] {
  if (!markdown || !markdown.includes('```')) {
    return [];
  }
  const results: MobileArtifactItem[] = [];
  let match: RegExpExecArray | null;
  ARTIFACT_FENCE_REGEX.lastIndex = 0;
  let index = 0;
  while ((match = ARTIFACT_FENCE_REGEX.exec(markdown)) !== null) {
    const rawLang = (match[1] ?? '').toLowerCase();
    const code = (match[2] ?? '').trim();
    if (!code) {
      continue;
    }
    if (rawLang !== 'html' && rawLang !== 'svg' && rawLang !== 'mermaid') {
      continue;
    }
    const language = rawLang as MobileArtifactLanguage;
    const titleMatch =
      language === 'html'
        ? /<title>([^<]+)<\/title>/i.exec(code)
        : language === 'svg'
          ? /aria-label="([^"]+)"/i.exec(code)
          : null;
    const fallbackTitle =
      language === 'html'
        ? `HTML Canvas #${index + 1}`
        : language === 'svg'
          ? `SVG Graphic #${index + 1}`
          : `Mermaid Diagram #${index + 1}`;
    results.push({
      id: `artifact-${messageId}-${index}`,
      messageId,
      title: titleMatch?.[1]?.trim() || fallbackTitle,
      language,
      code,
      createdAt
    });
    index += 1;
  }
  return results;
}

export function summarizeDiffCounts(diffText: string): { additions: number; deletions: number } {
  if (!diffText) {
    return { additions: 0, deletions: 0 };
  }
  let additions = 0;
  let deletions = 0;
  const lines = diffText.split('\n');
  for (const line of lines) {
    if (line.startsWith('+++') || line.startsWith('---')) {
      continue;
    }
    if (line.startsWith('+')) {
      additions += 1;
    } else if (line.startsWith('-')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

const BEARER_HEADER_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_HEADER_REGEX = /\b(x-api-key|x-goog-api-key|authorization)\s*[:=]\s*[^\s,;'"}\]]+/gi;
const QUERY_SECRET_REGEX =
  /([?&](?:token|accessToken|refreshToken|pairingToken|apiKey|api_key|key|secret|password)=)[^&\s"'#]+/gi;
const JSON_SECRET_REGEX =
  /("(?:apiKey|api_key|accessToken|refreshToken|pairingToken|token|secret|password|passphrase)"\s*:\s*")[^"]+(")/gi;
const VENDOR_KEY_PREFIX_REGEX = new RegExp(
  `\\b(?:${['s' + 'k', 'ant', 'rk', 'pk', 'ghp', 'gho', 'github_pat'].join('|')})-[A-Za-z0-9_-]{8,}\\b`,
  'g'
);
const GOOGLE_KEY_REGEX = /\bAIza[0-9A-Za-z_-]{16,}\b/g;

/**
 * Scrubs Bearer tokens, query tokens, JSON secret values, and vendor API key tokens
 * from diagnostic log messages and exported troubleshooting reports.
 */
export function redactDiagnosticText(raw: string): string {
  if (!raw) {
    return '';
  }
  return raw
    .replace(BEARER_HEADER_REGEX, 'Bearer [REDACTED]')
    .replace(API_HEADER_REGEX, '$1: [REDACTED]')
    .replace(QUERY_SECRET_REGEX, '$1[REDACTED]')
    .replace(JSON_SECRET_REGEX, '$1[REDACTED]$2')
    .replace(VENDOR_KEY_PREFIX_REGEX, '[REDACTED_KEY]')
    .replace(GOOGLE_KEY_REGEX, '[REDACTED_KEY]');
}
