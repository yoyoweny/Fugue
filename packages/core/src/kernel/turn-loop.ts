import {
  createEventEnvelope,
  validateSweetSpotConfig,
  type AgentEventPayload,
  type EventEnvelope,
  type ToolCallContentBlock,
  type ToolExecutionContext
} from '@fugue/protocol';
import { archiveColdToolOutputs, cloneMessagesSnapshot } from '../context-projector.js';
import {
  formatRuntimeErrorMessage,
  parseAccumulatedToolCall,
  scheduleToolCalls,
  type ParsedToolCall
} from '../tool-scheduler.js';
import { prepareTurnContextProjection } from './compaction-driver.js';
import { executeInferenceWithHealing } from './stream-executor.js';
import {
  initializeTurnSessionLedger,
  resolveRunLoopConfig,
  type TurnSessionLedger
} from './turn-session.js';
import {
  addUsage,
  createEmptyUsage,
  isAbnormalProviderStopReason,
  type AgentRunInput,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from './types.js';

export async function* runKernelTurnLoop(
  deps: RuntimeKernelDependencies,
  options: RuntimeKernelOptions,
  input: AgentRunInput
): AsyncIterable<EventEnvelope> {
  validateSweetSpotConfig(input.model);

  let seq = input.initialSeq ?? 0;
  const emit = async <T extends AgentEventPayload>(payload: T): Promise<EventEnvelope<T>> => {
    seq += 1;
    const envelope = createEventEnvelope({
      projectId: input.projectId,
      agentId: input.agentId,
      groupId: input.groupId,
      runId: input.runId,
      seq,
      payload
    });
    await deps.trace.appendEvent(envelope);
    return envelope;
  };

  const totalUsage = createEmptyUsage();
  const cfg = resolveRunLoopConfig(deps, options, input);

  yield await emit({
    type: 'run.started',
    modelId: input.model.id,
    workspaceRoot: input.workspaceRoot
  });

  if (input.signal?.aborted) {
    yield await emit({
      type: 'run.finished',
      status: 'aborted',
      totalUsage: { ...totalUsage }
    });
    return;
  }

  let ledger: TurnSessionLedger | undefined;

  try {
    ledger = await initializeTurnSessionLedger({
      deps,
      options,
      input,
      executionMode: cfg.executionMode,
      tokenEstimator: cfg.tokenEstimator
    });

    yield await emit({
      type: 'message.user',
      turn: ledger.userTurnIndex,
      messageId: ledger.userMessage.id,
      text: input.userPrompt,
      source: input.userMessageSource ?? 'user',
      ...(input.attachments && input.attachments.length > 0
        ? { attachments: input.attachments.map((att) => ({ ...att })) }
        : {}),
      ...(input.fileAttachments && input.fileAttachments.length > 0
        ? { fileAttachments: input.fileAttachments.map((file) => ({ ...file })) }
        : {})
    });

    for (let turn = ledger.userTurnIndex; ; turn += 1) {
      if (input.signal?.aborted) {
        await ledger.persistPartialOrRollbackOnStop(turn, []);
        yield await emit({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (input.drainInboxMessages !== undefined) {
        const drained = await input.drainInboxMessages();
        if (drained.length > 0) {
          ledger.messages.push(...cloneMessagesSnapshot(drained));
          await ledger.markMessagesMutatedAndNotify();
        }
      }

      const archiveStats = archiveColdToolOutputs(
        ledger.messages,
        turn,
        cfg.tier1HotTurns,
        cfg.tier1CharThreshold,
        cfg.artifactDir,
        cfg.artifactMaxBytes,
        cfg.artifactMaxFiles
      );
      if (archiveStats.warnings.length > 0) {
        await deps.trace.appendRawRecord?.({
          type: 'artifact_archive_warning',
          projectId: input.projectId,
          agentId: input.agentId,
          runId: input.runId,
          turn,
          timestamp: Date.now(),
          warnings: archiveStats.warnings
        });
      }
      if (archiveStats.archivedCallIds.length > 0) {
        await ledger.markMessagesMutatedAndNotify();
        yield await emit({
          type: 'context.archived',
          archivedCallIds: archiveStats.archivedCallIds,
          reclaimedChars: archiveStats.reclaimedChars
        });
      }

      const projectionState = yield* prepareTurnContextProjection({
        deps,
        projectId: input.projectId,
        sessionId: ledger.sessionId,
        workspaceRoot: input.workspaceRoot,
        model: input.model,
        ...(input.knowledgeAllowedTiers !== undefined ? { knowledgeAllowedTiers: input.knowledgeAllowedTiers } : {}),
        ...(input.disableSharedStateCard ? { disableSharedStateCard: true } : {}),
        ...(cfg.useIsolatedProjectionCache ? { useIsolatedProjectionCache: true } : {}),
        compactFocus: input.compactFocus,
        signal: input.signal,
        goalAnchor: ledger.goalAnchor,
        messages: ledger.messages,
        baseSysCtx: ledger.baseSysCtx,
        persistedStateCard: ledger.persistedStateCard,
        baseUnscopedStateCard: ledger.baseUnscopedStateCard,
        turn,
        tier2TailBudgetRatio: cfg.tier2TailBudgetRatio,
        tokenEstimator: cfg.tokenEstimator,
        stateCardMerger: cfg.stateCardMerger,
        readFileHeader: cfg.readFileHeader,
        projectionCache: cfg.projectionCache,
        buildSystemContext: ledger.buildSystemContext,
        sortedToolDefinitions: cfg.sortedToolDefinitions,
        totalUsage,
        emit
      });
      if (projectionState.isCompactedProjection) {
        input.onContextCompacted?.(projectionState.activeCoveredThroughTurn);
      }

      const inference = yield* executeInferenceWithHealing({
        deps,
        input,
        sessionId: ledger.sessionId,
        turn,
        goalAnchor: ledger.goalAnchor,
        persistedStateCard: ledger.persistedStateCard,
        messages: ledger.messages,
        projectionState,
        triggerThreshold: cfg.triggerThreshold,
        tier2TailBudgetRatio: cfg.tier2TailBudgetRatio,
        artifactDir: cfg.artifactDir,
        artifactMaxBytes: cfg.artifactMaxBytes,
        artifactMaxFiles: cfg.artifactMaxFiles,
        tokenEstimator: cfg.tokenEstimator,
        stateCardMerger: cfg.stateCardMerger,
        readFileHeader: cfg.readFileHeader,
        projectionCache: cfg.projectionCache,
        buildSystemContext: ledger.buildSystemContext,
        sortedToolDefinitions: cfg.sortedToolDefinitions,
        totalUsage,
        emit,
        persistPartialOrRollbackOnStop: ledger.persistPartialOrRollbackOnStop
      });

      if (inference.aborted) {
        return;
      }

      const {
        turnStartMs,
        firstTokenMs,
        stopReason,
        streamStopError,
        turnUsage,
        assistantBlocks,
        pendingToolCalls,
        toolCallOrder,
        rawEstimatedTokens
      } = inference;

      addUsage(totalUsage, turnUsage);
      const actualInputTokens =
        turnUsage.inputTokens > 0
          ? turnUsage.inputTokens
          : turnUsage.cacheReadTokens + turnUsage.cacheWriteTokens;
      if (actualInputTokens > 0 && rawEstimatedTokens > 0) {
        cfg.tokenEstimator.calibrate(rawEstimatedTokens, actualInputTokens);
      }

      const totalLatencyMs = Math.max(0, Date.now() - turnStartMs);
      const ttftMs =
        firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;

      yield await emit({
        type: 'turn.llm_response',
        turn,
        usage: { ...turnUsage },
        stopReason,
        ttftMs,
        totalLatencyMs
      });

      if (isAbnormalProviderStopReason(stopReason)) {
        await ledger.persistPartialOrRollbackOnStop(turn, assistantBlocks);
        const errorDetail =
          streamStopError !== undefined && streamStopError.trim().length > 0
            ? formatRuntimeErrorMessage(streamStopError)
            : `Provider terminated stream abnormally with stopReason "${stopReason}".`;
        yield await emit({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: errorDetail
        });
        return;
      }

      const parsedToolCalls: ParsedToolCall[] = [];
      for (const callIndex of toolCallOrder) {
        const acc = pendingToolCalls.get(callIndex);
        if (!acc) {
          continue;
        }
        const parsedCall = parseAccumulatedToolCall(acc);
        parsedToolCalls.push(parsedCall);
        const toolCallBlock: ToolCallContentBlock = {
          type: 'tool_call',
          callId: parsedCall.callId,
          toolName: parsedCall.toolName,
          args: parsedCall.args,
          rawArgumentsJson: parsedCall.rawArgumentsJson
        };
        assistantBlocks.push(toolCallBlock);
      }

      if (assistantBlocks.length > 0) {
        ledger.messages.push({
          id: `${input.runId}_msg_assistant_${turn}`,
          role: 'assistant',
          turnIndex: turn,
          blocks: assistantBlocks,
          createdAt: Date.now(),
          originProvider: input.model.provider,
          originModelId: input.model.id
        });
        ledger.markAssistantOutputProduced();
        await ledger.markMessagesMutatedAndNotify();
      }

      if (parsedToolCalls.length === 0) {
        await ledger.flushFinalMessagesIfNeeded();
        yield await emit({
          type: 'run.finished',
          status: 'completed',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      const baseToolCtx: ToolExecutionContext = {
        projectId: input.projectId,
        agentId: input.agentId,
        runId: input.runId,
        workspaceRoot: input.workspaceRoot,
        artifactDir: cfg.artifactDir,
        snapshotDir: cfg.snapshotDir,
        fileHashTracker: cfg.fileHashTracker,
        ...(input.fileLease !== undefined ? { fileLease: input.fileLease } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {})
      };

      const effectivePermissionPolicy = input.permissionPolicy ?? options.permissionPolicy;
      const effectiveSessionAllowRules =
        input.sessionAllowRules ?? options.sessionAllowRules ?? new Set<string>();
      const effectiveOnSessionAllowRulesChanged =
        input.onSessionAllowRulesChanged ?? options.onSessionAllowRulesChanged;

      const scheduleResult = yield* scheduleToolCalls({
        projectId: input.projectId,
        agentId: input.agentId,
        runId: input.runId,
        parsedToolCalls,
        toolMap: cfg.toolMap,
        sortedToolDefinitions: cfg.sortedToolDefinitions,
        baseToolCtx,
        verificationHooks: deps.verificationHooks,
        executionMode: cfg.executionMode,
        permissionPolicy: effectivePermissionPolicy,
        sessionAllowRules: effectiveSessionAllowRules,
        ...(effectiveOnSessionAllowRulesChanged !== undefined
          ? { onSessionAllowRulesChanged: effectiveOnSessionAllowRulesChanged }
          : {}),
        approvalHandler: options.approvalHandler,
        userChoiceHandler: options.userChoiceHandler,
        doomLoop: cfg.doomLoop,
        previewChars: cfg.previewChars,
        diffPreviewChars: cfg.diffPreviewChars,
        signal: input.signal,
        emit
      });

      if (scheduleResult.aborted) {
        await ledger.ensureCompleteToolResults(
          turn,
          parsedToolCalls,
          scheduleResult.toolResultBlocks,
          'TOOL_EXECUTION_ABORTED'
        );
        yield await emit({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (scheduleResult.pauseDetail !== undefined) {
        await ledger.ensureCompleteToolResults(
          turn,
          parsedToolCalls,
          scheduleResult.toolResultBlocks,
          'TOOL_EXECUTION_PAUSED'
        );
        await ledger.flushFinalMessagesIfNeeded();
        yield await emit({
          type: 'run.paused',
          reason: 'doom_loop',
          detail: scheduleResult.pauseDetail
        });
        return;
      }

      ledger.messages.push({
        id: `${input.runId}_msg_tool_${turn}`,
        role: 'tool',
        turnIndex: turn,
        blocks: scheduleResult.toolResultBlocks,
        createdAt: Date.now()
      });
      await ledger.markMessagesMutatedAndNotify();
    }
  } catch (err) {
    await ledger?.rollbackUserMessageOnError();

    if (input.signal?.aborted) {
      yield await emit({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    yield await emit({
      type: 'run.finished',
      status: 'failed',
      totalUsage: { ...totalUsage },
      error: formatRuntimeErrorMessage(err)
    });
  }
}
