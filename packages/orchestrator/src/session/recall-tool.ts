import path from 'node:path';
import { readArtifactById } from '@fugue/core';
import type { AccessClearanceTier, CanonicalMessage, SandboxedTool } from '@fugue/protocol';

function truncateUtf16Safe(input: string, maxUnits: number): string {
  if (input.length <= maxUnits) return input;
  let end = maxUnits;
  const lastCode = input.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return input.slice(0, end);
}

function formatMessageForRecall(msg: CanonicalMessage, maxChars = 1_500): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(block.text.trim());
    } else if (block.type === 'tool_call') {
      parts.push(`[tool_call ${block.toolName}(${JSON.stringify(block.args)})]`);
    } else if (block.type === 'tool_result') {
      parts.push(`[tool_result ${block.toolName}]: ${block.content.trim()}`);
    }
  }
  const combined = parts.join('\n').trim();
  const clipped =
    combined.length > maxChars
      ? `${truncateUtf16Safe(combined, Math.max(64, maxChars - 3))}...`
      : combined;
  const modelMeta = msg.originModelId ? ` | model=${msg.originModelId}` : '';
  return `[Turn ${msg.turnIndex} | ${msg.role}${modelMeta}]\n${clipped || '(empty)'}`;
}

export function createRecallSessionHistoryTool(deps: {
  getMessages: () => readonly CanonicalMessage[];
  getArtifactDirs: () => readonly string[];
  isArtifactBlocked?: (artifactId: string) => AccessClearanceTier | undefined;
  isArtifactIsolated?: (artifactId: string) => boolean;
  isArtifactAllowed?: (artifactId: string, stem: string) => boolean;
  resolveAllowedArtifactFilenames?: (artifactId: string, stem: string) => readonly string[];
  checkArtifactContentClearance?: (fullContent: string) => AccessClearanceTier | undefined;
}): SandboxedTool {
  return {
    definition: {
      name: 'recall_session_history',
      description:
        'Retrieve verbatim earlier conversation turns or archived tool outputs from this session ledger by keyword query, turn range, or artifactId. Use when earlier topics or tool clues were compressed out of the active model window.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Case-insensitive keyword or phrase to search across earlier turns.'
          },
          startTurn: {
            type: 'integer',
            minimum: 1,
            description: 'Inclusive starting turnIndex to inspect.'
          },
          endTurn: {
            type: 'integer',
            minimum: 1,
            description: 'Inclusive ending turnIndex to inspect.'
          },
          artifactId: {
            type: 'string',
            description:
              'Exact artifact ID from a [Tool Clue | ... | artifact=<id>] stub to retrieve raw tool output.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Maximum matching turns to return (default: 6, max: 20).'
          }
        },
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    async execute(args: Record<string, unknown>) {
      const rawArtifactId = typeof args['artifactId'] === 'string' ? args['artifactId'].trim() : '';
      if (rawArtifactId.length > 0) {
        const stem = rawArtifactId.replace(/\.(txt|log)$/i, '');
        if (deps.isArtifactIsolated?.(rawArtifactId) || deps.isArtifactIsolated?.(stem)) {
          return {
            ok: false,
            output: `[ISOLATED: Archived artifact "${rawArtifactId}" belongs to another engine and cannot be recalled while cross-engine memory sharing is disabled.]`
          };
        }
        const blockedTier = deps.isArtifactBlocked?.(rawArtifactId) ?? deps.isArtifactBlocked?.(stem);
        if (blockedTier) {
          return {
            ok: false,
            output: `[REDACTED: Archived artifact "${rawArtifactId}" requires "${blockedTier}" clearance, exceeding the active model's data clearance.]`
          };
        }
        let artifact: ReturnType<typeof readArtifactById> | undefined;
        if (deps.resolveAllowedArtifactFilenames) {
          const allowedNames = deps.resolveAllowedArtifactFilenames(rawArtifactId, stem);
          if (allowedNames.length === 0) {
            return {
              ok: false,
              output: `Archived artifact "${rawArtifactId}" is not referenced by this session.`
            };
          }
          const exactBlockedTier = allowedNames.map((n) => deps.isArtifactBlocked?.(n)).find(Boolean);
          if (exactBlockedTier) {
            return {
              ok: false,
              output: `[REDACTED: Archived artifact "${rawArtifactId}" requires "${exactBlockedTier}" clearance, exceeding the active model's data clearance.]`
            };
          }
          const allowedExactSet = new Set(allowedNames);
          for (const exactName of allowedNames) {
            const candidate = readArtifactById(deps.getArtifactDirs(), exactName, Number.POSITIVE_INFINITY);
            if (candidate && allowedExactSet.has(path.basename(candidate.artifactPath))) {
              artifact = candidate;
              break;
            }
          }
        } else {
          if (deps.isArtifactAllowed && !deps.isArtifactAllowed(rawArtifactId, stem)) {
            return {
              ok: false,
              output: `Archived artifact "${rawArtifactId}" is not referenced by this session.`
            };
          }
          artifact = readArtifactById(deps.getArtifactDirs(), rawArtifactId, Number.POSITIVE_INFINITY);
        }
        if (!artifact) {
          return {
            ok: false,
            output: `Archived artifact "${rawArtifactId}" was not found (it may have been evicted by the bounded LRU cache). Re-run the original read/search tool to inspect fresh content.`
          };
        }
        const contentBlockedTier = deps.checkArtifactContentClearance?.(artifact.content);
        if (contentBlockedTier) {
          return {
            ok: false,
            output: `[REDACTED: Archived artifact "${rawArtifactId}" requires "${contentBlockedTier}" clearance, exceeding the active model's data clearance.]`
          };
        }
        const truncated = artifact.content.length > 12_000;
        const displayContent = truncated ? truncateUtf16Safe(artifact.content, 12_000) : artifact.content;
        const suffix = truncated ? '\n... [artifact output truncated at 12,000 chars]' : '';
        return {
          ok: true,
          output: `[Artifact ${rawArtifactId} | path=${artifact.artifactPath}]\n${displayContent}${suffix}`
        };
      }

      const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
      const startTurn =
        typeof args['startTurn'] === 'number' && Number.isInteger(args['startTurn'])
          ? args['startTurn']
          : undefined;
      const endTurn =
        typeof args['endTurn'] === 'number' && Number.isInteger(args['endTurn'])
          ? args['endTurn']
          : undefined;
      const limit =
        typeof args['limit'] === 'number' && Number.isInteger(args['limit'])
          ? Math.min(20, Math.max(1, args['limit']))
          : 6;

      let candidates = [...deps.getMessages()];
      if (startTurn !== undefined) {
        candidates = candidates.filter((msg) => msg.turnIndex >= startTurn);
      }
      if (endTurn !== undefined) {
        candidates = candidates.filter((msg) => msg.turnIndex <= endTurn);
      }

      if (candidates.length === 0) {
        return {
          ok: true,
          output: 'No matching turns found in the session ledger for the requested range.'
        };
      }

      let selected: CanonicalMessage[];
      if (query.length > 0) {
        const lowerQuery = query.toLowerCase();
        const keywords = lowerQuery.split(/\s+/).filter((token) => token.length > 0);
        const scored: Array<{ msg: CanonicalMessage; score: number }> = [];
        for (const msg of candidates) {
          const formatted = formatMessageForRecall(msg, 4_000).toLowerCase();
          let score = 0;
          if (formatted.includes(lowerQuery)) {
            score += 10;
          }
          for (const kw of keywords) {
            if (formatted.includes(kw)) {
              score += 2;
            }
          }
          if (score > 0) {
            scored.push({ msg, score });
          }
        }
        if (scored.length === 0) {
          return {
            ok: true,
            output: `No turns in the session ledger matched query "${query}".`
          };
        }
        scored.sort((a, b) => b.score - a.score || b.msg.turnIndex - a.msg.turnIndex);
        selected = scored
          .slice(0, limit)
          .map((item) => item.msg)
          .sort((a, b) => a.turnIndex - b.turnIndex || a.createdAt - b.createdAt);
      } else {
        selected = candidates.slice(0, limit);
      }

      const chunks: string[] = [];
      let totalChars = 0;
      const maxTotalChars = 12_000;
      for (const msg of selected) {
        const block = formatMessageForRecall(msg, 1_500);
        if (totalChars + block.length > maxTotalChars && chunks.length > 0) {
          break;
        }
        chunks.push(block);
        totalChars += block.length + 2;
      }

      return {
        ok: true,
        output: `Recalled ${chunks.length} turn(s) from canonical session ledger (${deps.getMessages().length} total messages):\n\n${chunks.join('\n\n---\n\n')}`
      };
    }
  };
}
