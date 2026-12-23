import {
  ContextOverflowError,
  type AgentEventPayload,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ContentBlock,
  type ContextProjectionTelemetry,
  type EventEnvelope,
  type InferenceRequest,
  type ProviderStopReason,
  type RedactedRequestSnapshot,
  type SessionGoalAnchor,
  type ThinkingContentBlock,
  type TokenUsage,
  type ToolDefinition
} from '@fugue/protocol';
import type { SessionProjectionCache } from '../context/projection-cache.js';
import type {
  AnchoredStateCardMerger,
  ReadFileHeaderFn
} from '../context/state-card-merger.js';
import {
  cloneSegmentsSnapshot,
  projectMessagesForInference
} from '../context-projector.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import type { PendingToolCallAccumulator } from '../tool-scheduler.js';
import type { BuildSystemContextFn } from './anchor-loader.js';
import type { TurnProjectionState } from './compaction-driver.js';
import { attemptContextOverflowHeal } from './overflow-healer.js';
import {
  createEmptyUsage,
  MAX_OVERFLOW_HEAL_ATTEMPTS,
  type AgentRunInput,
  type EmitEventFn,
  type RuntimeKernelDependencies
} from './types.js';

export type InferenceTurnOutcome =
  | { aborted: true }
  | {
      aborted: false;
      turnStartMs: number;
      firstTokenMs?: number;
      stopReason: ProviderStopReason;
      streamStopError?: string;
      turnUsage: TokenUsage;
      assistantBlocks: ContentBlock[];
      pendingToolCalls: Map<number, PendingToolCallAccumulator>;
      toolCallOrder: number[];
      rawEstimatedTokens: number;
      projectionState: TurnProjectionState;
    };

export async function* executeInferenceWithHealing(params: {
  deps: RuntimeKernelDependencies;
  input: AgentRunInput;
  sessionId: string;
  turn: number;
  goalAnchor?: SessionGoalAnchor;
  persistedStateCard?: AnchoredStateCard;
  messages: readonly CanonicalMessage[];
  projectionState: TurnProjectionState;
  triggerThreshold: number;
  tier2TailBudgetRatio: number;
  artifactDir: string;
  artifactMaxBytes: number;
  artifactMaxFiles: number;
  tokenEstimator: DynamicTokenEstimator;
  stateCardMerger: AnchoredStateCardMerger;
  readFileHeader: ReadFileHeaderFn;
  projectionCache: SessionProjectionCache;
  buildSystemContext: BuildSystemContextFn;
  sortedToolDefinitions: readonly ToolDefinition[];
  totalUsage: TokenUsage;
  emit: EmitEventFn;
  persistPartialOrRollbackOnStop: (
    turn: number,
    partialBlocks: readonly ContentBlock[]
  ) => Promise<void>;
}): AsyncGenerator<EventEnvelope, InferenceTurnOutcome> {
  const { deps, input, turn, tokenEstimator, sortedToolDefinitions, emit } = params;
  const state: TurnProjectionState = { ...params.projectionState };

  let turnStartMs = Date.now();
  let firstTokenMs: number | undefined;
  let stopReason: ProviderStopReason = 'end_turn';
  let streamStopError: string | undefined;
  let turnUsage = createEmptyUsage();
  let assistantBlocks: ContentBlock[] = [];
  let pendingToolCalls = new Map<number, PendingToolCallAccumulator>();
  let toolCallOrder: number[] = [];
  let rawEstimatedTokens = 0;

  for (let healAttempt = 0; ; healAttempt += 1) {
    turnStartMs = Date.now();
    firstTokenMs = undefined;
    stopReason = 'end_turn';
    streamStopError = undefined;
    turnUsage = createEmptyUsage();
    assistantBlocks = [];
    pendingToolCalls = new Map<number, PendingToolCallAccumulator>();
    toolCallOrder = [];

    const wireMessages = projectMessagesForInference(state.projectedMessages, {
      ...(input.allowPeerCollaboration !== undefined
        ? { allowPeerCollaboration: input.allowPeerCollaboration }
        : {})
    });
    rawEstimatedTokens = tokenEstimator.estimateMessagesRaw(
      wireMessages,
      state.activeSysCtx.flatPrompt,
      sortedToolDefinitions
    );
    const estimatedInputTokens =
      rawEstimatedTokens === 0 ? 0 : Math.ceil(rawEstimatedTokens * tokenEstimator.alpha);

    const projectionTelemetry: ContextProjectionTelemetry = {
      canonicalMessageCount: params.messages.length,
      projectedMessageCount: state.projectedMessages.length,
      isCompactedProjection: state.isCompactedProjection,
      ...(state.activeCoveredThroughTurn !== undefined
        ? { coveredThroughTurn: state.activeCoveredThroughTurn }
        : {})
    };

    const buildLlmRequestPayload = (
      requestSnapshot?: RedactedRequestSnapshot
    ): Extract<AgentEventPayload, { type: 'turn.llm_request' }> => ({
      type: 'turn.llm_request',
      turn,
      estimatedInputTokens,
      calibrationFactor: tokenEstimator.alpha,
      cacheBreakpoints: [...state.activeSysCtx.breakpoints],
      modelId: input.model.id,
      effectiveContextLimit: input.model.effectiveContextLimit,
      triggerThreshold: params.triggerThreshold,
      projection: projectionTelemetry,
      ...(requestSnapshot !== undefined ? { requestSnapshot } : {})
    });
    let llmRequestEmitted = false;

    const inferenceRequest: InferenceRequest = {
      model: input.model,
      systemPrompt: state.activeSysCtx.flatPrompt,
      systemSegments: cloneSegmentsSnapshot(state.activeSysCtx.segments),
      messages: wireMessages,
      tools: [...sortedToolDefinitions],
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {})
    };

    let currentThinkingBlock: ThinkingContentBlock | undefined;
    let currentTextBlock: { type: 'text'; text: string } | undefined;

    try {
      for await (const chunk of deps.provider.streamInference(inferenceRequest)) {
        if (input.signal?.aborted) {
          await params.persistPartialOrRollbackOnStop(turn, assistantBlocks);
          yield await emit({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...params.totalUsage }
          });
          return { aborted: true };
        }

        if (chunk.type !== 'request_snapshot' && !llmRequestEmitted) {
          llmRequestEmitted = true;
          yield await emit(buildLlmRequestPayload());
        }

        switch (chunk.type) {
          case 'request_snapshot': {
            const snapshot: RedactedRequestSnapshot = {
              url: chunk.url,
              headers: { ...chunk.headers },
              body: { ...chunk.body }
            };
            await deps.trace.appendRawRecord?.({
              type: 'request_snapshot',
              projectId: input.projectId,
              agentId: input.agentId,
              runId: input.runId,
              turn,
              timestamp: Date.now(),
              url: snapshot.url,
              headers: snapshot.headers,
              body: snapshot.body
            });
            if (!llmRequestEmitted) {
              llmRequestEmitted = true;
              yield await emit(buildLlmRequestPayload(snapshot));
            }
            break;
          }
          case 'thinking_delta': {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            currentTextBlock = undefined;
            if (!currentThinkingBlock) {
              currentThinkingBlock = {
                type: 'thinking',
                thinking: '',
                originProvider: input.model.provider,
                originModelId: input.model.id
              };
              assistantBlocks.push(currentThinkingBlock);
            }
            currentThinkingBlock.thinking += chunk.delta;
            if (chunk.providerOpaqueMeta !== undefined) {
              const mergedMeta: NonNullable<ThinkingContentBlock['providerOpaqueMeta']> = {
                ...currentThinkingBlock.providerOpaqueMeta
              };
              if (chunk.providerOpaqueMeta.signature !== undefined) {
                mergedMeta.signature = chunk.providerOpaqueMeta.signature;
              }
              if (chunk.providerOpaqueMeta.thoughtSignature !== undefined) {
                mergedMeta.thoughtSignature = chunk.providerOpaqueMeta.thoughtSignature;
              }
              if (chunk.providerOpaqueMeta.redactedPayload !== undefined) {
                mergedMeta.redactedPayload = chunk.providerOpaqueMeta.redactedPayload;
              }
              currentThinkingBlock.providerOpaqueMeta = mergedMeta;
            }
            if (chunk.delta.length > 0) {
              yield await emit({
                type: 'message.delta',
                turn,
                channel: 'thinking',
                delta: chunk.delta
              });
            }
            break;
          }
          case 'text_delta': {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            currentThinkingBlock = undefined;
            if (!currentTextBlock) {
              currentTextBlock = { type: 'text', text: '' };
              assistantBlocks.push(currentTextBlock);
            }
            currentTextBlock.text += chunk.delta;
            if (chunk.delta.length > 0) {
              yield await emit({
                type: 'message.delta',
                turn,
                channel: 'text',
                delta: chunk.delta
              });
            }
            break;
          }
          case 'tool_call_start': {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            currentThinkingBlock = undefined;
            currentTextBlock = undefined;
            if (!pendingToolCalls.has(chunk.index)) {
              toolCallOrder.push(chunk.index);
            }
            pendingToolCalls.set(chunk.index, {
              index: chunk.index,
              callId: chunk.callId,
              toolName: chunk.toolName,
              rawArgsChunks: [],
              ended: false
            });
            break;
          }
          case 'tool_call_args_delta': {
            const acc = pendingToolCalls.get(chunk.index);
            if (acc) {
              acc.rawArgsChunks.push(chunk.argsDelta);
            }
            break;
          }
          case 'tool_call_end': {
            const acc = pendingToolCalls.get(chunk.index);
            if (acc) {
              acc.ended = true;
            }
            break;
          }
          case 'usage': {
            turnUsage = {
              inputTokens: chunk.usage.inputTokens || turnUsage.inputTokens,
              cacheReadTokens: chunk.usage.cacheReadTokens || turnUsage.cacheReadTokens,
              cacheWriteTokens: chunk.usage.cacheWriteTokens || turnUsage.cacheWriteTokens,
              outputTokens: chunk.usage.outputTokens || turnUsage.outputTokens,
              ...(chunk.usage.reasoningTokens !== undefined
                ? { reasoningTokens: chunk.usage.reasoningTokens }
                : turnUsage.reasoningTokens !== undefined
                  ? { reasoningTokens: turnUsage.reasoningTokens }
                  : {})
            };
            break;
          }
          case 'done': {
            stopReason = chunk.stopReason;
            if (chunk.error !== undefined) {
              streamStopError = chunk.error;
            }
            break;
          }
        }
      }

      if (!llmRequestEmitted) {
        llmRequestEmitted = true;
        yield await emit(buildLlmRequestPayload());
      }

      break;
    } catch (err) {
      if (input.signal?.aborted) {
        await params.persistPartialOrRollbackOnStop(turn, assistantBlocks);
        yield await emit({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...params.totalUsage }
        });
        return { aborted: true };
      }

      if (!llmRequestEmitted) {
        llmRequestEmitted = true;
        yield await emit(buildLlmRequestPayload());
      }

      if (err instanceof ContextOverflowError && healAttempt < MAX_OVERFLOW_HEAL_ATTEMPTS) {
        const healed = yield* attemptContextOverflowHeal({
          deps,
          input,
          sessionId: params.sessionId,
          turn,
          healAttempt,
          goalAnchor: params.goalAnchor,
          persistedStateCard: params.persistedStateCard,
          messages: params.messages,
          state,
          tier2TailBudgetRatio: params.tier2TailBudgetRatio,
          artifactDir: params.artifactDir,
          artifactMaxBytes: params.artifactMaxBytes,
          artifactMaxFiles: params.artifactMaxFiles,
          tokenEstimator,
          stateCardMerger: params.stateCardMerger,
          readFileHeader: params.readFileHeader,
          projectionCache: params.projectionCache,
          buildSystemContext: params.buildSystemContext,
          sortedToolDefinitions,
          totalUsage: params.totalUsage,
          emit
        });
        if (healed) {
          continue;
        }
      }

      if (assistantBlocks.length > 0) {
        await params.persistPartialOrRollbackOnStop(turn, assistantBlocks);
      }
      throw err;
    }
  }

  return {
    aborted: false,
    turnStartMs,
    ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
    stopReason,
    ...(streamStopError !== undefined ? { streamStopError } : {}),
    turnUsage,
    assistantBlocks,
    pendingToolCalls,
    toolCallOrder,
    rawEstimatedTokens,
    projectionState: state
  };
}
