import {
  resolveModelThinkingSupport,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ModelProviderAdapter,
  type TokenUsage
} from '@fugue/protocol';
import {
  buildMergeUserPrompt,
  extractFallbackSignalsFromDelta,
  finalizeMergedCard
} from './state-card/card-merge-helpers.js';
import { tryExtractCandidateCard } from './state-card/card-parsing.js';
import {
  createWorkspaceFileHeaderReader,
  findSafeCompactionSplit,
  formatRehydratedFilesSection,
  isFileReferencedInMessages,
  shouldTriggerTier2Compaction
} from './state-card/compaction-split.js';
import {
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  MAX_REHYDRATED_FILES,
  MERGER_SYSTEM_PROMPT,
  type CompactionSplitResult,
  type ReadFileHeaderFn,
  type RehydratedFileHeader,
  type SafeSplitOptions,
  type StateCardMergeInput,
  type StateCardMergeResult
} from './state-card/types.js';

export {
  createWorkspaceFileHeaderReader,
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  findSafeCompactionSplit,
  formatRehydratedFilesSection,
  MAX_REHYDRATED_FILES,
  shouldTriggerTier2Compaction,
  type CompactionSplitResult,
  type ReadFileHeaderFn,
  type RehydratedFileHeader,
  type SafeSplitOptions,
  type StateCardMergeInput,
  type StateCardMergeResult
};

/**
 * Tier-2 7-Slot AnchoredStateCard Incremental Merger with:
 * - Lossless carry-forward union across generations (zero summary-of-summaries decay)
 * - Robust JSON extraction + deterministic fallback merger on malformed model output
 * - Post-compaction workspace re-hydration of up to 3 active modified files
 */
export class AnchoredStateCardMerger {
  constructor(private readonly provider: ModelProviderAdapter) {}

  async merge(input: StateCardMergeInput): Promise<StateCardMergeResult> {
    const nextGeneration = (input.previousCard?.compactionGeneration ?? 0) + 1;
    const fallbackSignals = extractFallbackSignalsFromDelta(input.deltaMessages);
    const mergeUserPrompt = buildMergeUserPrompt(input, nextGeneration);

    let rawOutput = '';
    let compactionUsage: TokenUsage | undefined;
    let candidateCard: Partial<AnchoredStateCard> | undefined;

    try {
      const mergeMessage: CanonicalMessage = {
        id: `tier2_merge_gen_${nextGeneration}`,
        role: 'user',
        turnIndex: 0,
        blocks: [{ type: 'text', text: mergeUserPrompt }],
        createdAt: Date.now()
      };

      const thinkingSupport = resolveModelThinkingSupport(input.model.capabilities);
      for await (const chunk of this.provider.streamInference({
        model: input.model,
        systemPrompt: MERGER_SYSTEM_PROMPT,
        systemSegments: [
          {
            id: 'global_static',
            content: MERGER_SYSTEM_PROMPT,
            cacheable: true
          }
        ],
        messages: [mergeMessage],
        tools: [],
        ...(thinkingSupport.mode === 'none' ? { temperature: 0 } : {}),
        maxOutputTokens: Math.min(input.model.maxOutputTokens, 4_096),
        ...(input.signal !== undefined ? { signal: input.signal } : {})
      })) {
        if (chunk.type === 'text_delta') {
          rawOutput += chunk.delta;
        } else if (chunk.type === 'usage') {
          compactionUsage = {
            inputTokens: chunk.usage.inputTokens || (compactionUsage?.inputTokens ?? 0),
            cacheReadTokens:
              chunk.usage.cacheReadTokens || (compactionUsage?.cacheReadTokens ?? 0),
            cacheWriteTokens:
              chunk.usage.cacheWriteTokens || (compactionUsage?.cacheWriteTokens ?? 0),
            outputTokens: chunk.usage.outputTokens || (compactionUsage?.outputTokens ?? 0),
            ...(chunk.usage.reasoningTokens !== undefined
              ? { reasoningTokens: chunk.usage.reasoningTokens }
              : compactionUsage?.reasoningTokens !== undefined
                ? { reasoningTokens: compactionUsage.reasoningTokens }
                : {})
          };
        }
      }

      candidateCard = tryExtractCandidateCard(rawOutput);
    } catch (err) {
      if (input.signal?.aborted) {
        throw err;
      }
      candidateCard = undefined;
    }

    const usedFallback = candidateCard === undefined;
    const stateCard = finalizeMergedCard({
      nextGeneration,
      previousCard: input.previousCard,
      goalAnchor: input.goalAnchor,
      candidate: candidateCard,
      fallbackSignals,
      focusInstruction: input.focusInstruction,
      deltaMessages: input.deltaMessages
    });

    const rehydratedFiles: RehydratedFileHeader[] = [];
    if (input.readFileHeader !== undefined && stateCard.slot3_modifiedFilesLedger.length > 0) {
      const recentEntries = [...stateCard.slot3_modifiedFilesLedger].reverse();
      for (const entry of recentEntries) {
        if (rehydratedFiles.length >= MAX_REHYDRATED_FILES) {
          break;
        }
        if (isFileReferencedInMessages(entry.path, input.retainedMessages)) {
          continue;
        }
        try {
          const headerPreview = await input.readFileHeader(entry.path, input.workspaceRoot);
          if (headerPreview !== undefined && headerPreview.trim().length > 0) {
            rehydratedFiles.push({
              path: entry.path,
              headerPreview: headerPreview.trim()
            });
          }
        } catch {
          // Best-effort re-hydration; never abort compaction due to missing/unreadable files
        }
      }
    }

    return {
      stateCard,
      rehydratedFiles,
      usedFallback,
      ...(compactionUsage !== undefined ? { compactionUsage } : {})
    };
  }
}
