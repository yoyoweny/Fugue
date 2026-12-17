import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import type { TemporalKnowledgeEngine } from '../engine.js';
import { formatCitationTag, type KnowledgeToolBindingOptions } from './search-tool.js';

export function createKbReadSectionTool(
  engine: TemporalKnowledgeEngine,
  binding: KnowledgeToolBindingOptions
): SandboxedTool {
  const lockedTiers = [...binding.allowedTiers];

  return {
    definition: {
      name: 'kb_read_section',
      description:
        'Reads the complete, unchunked verbatim Markdown text of a specific section from a knowledge base document using docId and sectionId returned by kb_search.',
      inputSchema: {
        type: 'object',
        properties: {
          docId: {
            type: 'string',
            description: 'Document ID returned in kb_search citations.'
          },
          sectionId: {
            type: 'string',
            description: 'Section ID returned in kb_search citations.'
          }
        },
        required: ['docId', 'sectionId'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: kb_read_section was aborted.' };
      }

      const docId = args['docId'];
      if (typeof docId !== 'string' || docId.trim().length === 0) {
        return { ok: false, output: 'INVALID_ARGS: "docId" must be a non-empty string.' };
      }

      const sectionId = args['sectionId'];
      if (typeof sectionId !== 'string' || sectionId.trim().length === 0) {
        return { ok: false, output: 'INVALID_ARGS: "sectionId" must be a non-empty string.' };
      }

      if (!engine.readSection) {
        return {
          ok: false,
          output: 'UNSUPPORTED: Configured knowledge engine does not support readSection.'
        };
      }

      try {
        const section = await engine.readSection(docId.trim(), sectionId.trim(), {
          projectId: binding.projectId,
          allowedTiers: lockedTiers
        });

        if (!section) {
          return {
            ok: false,
            output: `SECTION_NOT_FOUND: Section "${sectionId.trim()}" in document "${docId.trim()}" was not found or is outside current clearance/workspace scope.`
          };
        }

        const citeTag = formatCitationTag(section.docId, section.startLine, section.endLine);
        const effectiveRange = section.effectiveUntil
          ? `${section.effectiveFrom}..${section.effectiveUntil}`
          : `${section.effectiveFrom}..present`;

        return {
          ok: true,
          output: [
            `# ${section.title} (${section.version}, status=${section.status}) ${citeTag}`,
            `- docId: ${section.docId} | lineageId: ${section.lineageId} | effective: ${effectiveRange}`,
            `- sectionId: ${section.sectionId} | sectionPath: ${section.sectionPath} | lines: L${section.startLine}-L${section.endLine}`,
            '',
            section.content
          ].join('\n')
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, output: `KB_READ_SECTION_ERROR: ${message}` };
      }
    }
  };
}

export function createKbHistoryTool(
  engine: TemporalKnowledgeEngine,
  binding: KnowledgeToolBindingOptions
): SandboxedTool {
  const lockedTiers = [...binding.allowedTiers];

  return {
    definition: {
      name: 'kb_history',
      description:
        'Retrieves the chronological version lineage timeline (v1.0 -> v2.0 -> v3.0) for a knowledge base lineageId, including effective dates, supersession links, change summaries, and optional section-level diffs between versions.',
      inputSchema: {
        type: 'object',
        properties: {
          lineageId: {
            type: 'string',
            description: 'Stable policy/document lineage identifier (e.g., POL-DATA-SEC).'
          },
          fromVersion: {
            type: 'string',
            description: 'Optional older version label (e.g., v1.0) to diff against toVersion.'
          },
          toVersion: {
            type: 'string',
            description: 'Optional newer version label (e.g., v3.0) to diff against fromVersion.'
          }
        },
        required: ['lineageId'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: kb_history was aborted.' };
      }

      const rawLineageId = args['lineageId'];
      if (typeof rawLineageId !== 'string' || rawLineageId.trim().length === 0) {
        return { ok: false, output: 'INVALID_ARGS: "lineageId" must be a non-empty string.' };
      }
      const lineageId = rawLineageId.trim();

      const fromVersion =
        typeof args['fromVersion'] === 'string' && args['fromVersion'].trim().length > 0
          ? args['fromVersion'].trim()
          : undefined;
      const toVersion =
        typeof args['toVersion'] === 'string' && args['toVersion'].trim().length > 0
          ? args['toVersion'].trim()
          : undefined;

      try {
        const docs = await engine.getLineageHistory(lineageId, lockedTiers, binding.projectId);
        if (docs.length === 0) {
          return {
            ok: false,
            output: `LINEAGE_NOT_FOUND: No accessible versions found for lineageId "${lineageId}".`
          };
        }

        const lines: string[] = [
          `# Version Lineage History: ${lineageId} (${docs.length} version(s))`
        ];

        for (const doc of docs) {
          const effectiveRange = doc.effectiveUntil
            ? `${doc.effectiveFrom}..${doc.effectiveUntil}`
            : `${doc.effectiveFrom}..present`;
          const supersedesNote = doc.supersedesDocId
            ? ` | supersedes=${doc.supersedesDocId}`
            : ' | initial version';
          const summaryNote = doc.changeSummary ? `\n  Change summary: ${doc.changeSummary}` : '';
          lines.push(
            `- **${doc.version}** (${doc.status}) | docId=${doc.docId} | effective=${effectiveRange} | tier=${doc.accessTier}${supersedesNote}${summaryNote}`
          );
        }

        // Optional section-level comparison when engine supports compareVersions and >= 2 revisions exist
        if (engine.compareVersions && docs.length >= 2) {
          const fromDoc = fromVersion
            ? docs.find((d) => d.version === fromVersion)
            : docs[docs.length - 2];
          const toDoc = toVersion
            ? docs.find((d) => d.version === toVersion)
            : docs[docs.length - 1];

          if (fromDoc && toDoc && fromDoc.docId !== toDoc.docId) {
            const comparison = await engine.compareVersions(
              lineageId,
              fromDoc.docId,
              toDoc.docId,
              lockedTiers,
              binding.projectId
            );
            if (comparison) {
              lines.push(
                '',
                `## Section Diff (${comparison.fromDoc.version} -> ${comparison.toDoc.version})`
              );
              if (comparison.sectionDiffs.length === 0) {
                lines.push('- No section text differences detected.');
              } else {
                for (const diff of comparison.sectionDiffs) {
                  if (diff.changeType === 'added') {
                    lines.push(
                      `- [ADDED] ${diff.sectionPath} (sectionId=${diff.toSectionId ?? '-'}): ${diff.toSnippet ?? ''}`
                    );
                  } else if (diff.changeType === 'removed') {
                    lines.push(
                      `- [REMOVED] ${diff.sectionPath} (sectionId=${diff.fromSectionId ?? '-'}): ${diff.fromSnippet ?? ''}`
                    );
                  } else {
                    lines.push(
                      `- [MODIFIED] ${diff.sectionPath} (${diff.fromSectionId ?? '-'} -> ${diff.toSectionId ?? '-'})`
                    );
                    if (diff.fromSnippet) {
                      lines.push(`  Before: ${diff.fromSnippet}`);
                    }
                    if (diff.toSnippet) {
                      lines.push(`  After:  ${diff.toSnippet}`);
                    }
                  }
                }
              }
            }
          }
        }

        return { ok: true, output: lines.join('\n') };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, output: `KB_HISTORY_ERROR: ${message}` };
      }
    }
  };
}
