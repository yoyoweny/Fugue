import type { EventEnvelope, SystemPromptSegment } from '@fugue/protocol';

/**
 * Formats byte-aligned `SystemPromptSegment[]` into a concise single-line cacheability summary.
 */
export function formatSystemSegmentsSummary(segments: readonly SystemPromptSegment[]): string {
  if (segments.length === 0) {
    return 'systemSegments=[]';
  }
  const parts = segments.map(
    (seg) => `${seg.id}(${seg.cacheable ? 'cacheable' : 'volatile'},${seg.content.length}c)`
  );
  return `systemSegments=[${parts.join(', ')}]`;
}

/**
 * Formats an EventEnvelope into a single transparent diagnostic line for CLI streaming output.
 */
export function formatEventLine(envelope: EventEnvelope): string {
  const prefix = `[seq=${envelope.seq}]`;
  const payload = envelope.payload;

  switch (payload.type) {
    case 'run.started':
      return `${prefix} run.started model=${payload.modelId} workspace=${payload.workspaceRoot}`;
    case 'message.user':
      return `${prefix} message.user turn=${payload.turn} id=${payload.messageId}${payload.source ? ` source=${payload.source}` : ''}${payload.attachments && payload.attachments.length > 0 ? ` attachments=${payload.attachments.length}` : ''} text=${JSON.stringify(payload.text)}`;
    case 'turn.llm_request':
      return `${prefix} turn.llm_request turn=${payload.turn} estInputTokens=${payload.estimatedInputTokens} alpha=${payload.calibrationFactor.toFixed(3)} cacheSegments=${payload.cacheBreakpoints.length} cacheBreakpoints=[${payload.cacheBreakpoints.join(',')}]`;
    case 'message.delta':
      return `${prefix} message.delta turn=${payload.turn} channel=${payload.channel} delta=${JSON.stringify(payload.delta)}`;
    case 'turn.llm_response':
      return `${prefix} turn.llm_response turn=${payload.turn} stop=${payload.stopReason} tokens(in=${payload.usage.inputTokens}, cacheRead=${payload.usage.cacheReadTokens}, cacheWrite=${payload.usage.cacheWriteTokens}, out=${payload.usage.outputTokens}${payload.usage.reasoningTokens !== undefined ? `, reasoning=${payload.usage.reasoningTokens}` : ''}) ttft=${payload.ttftMs}ms latency=${payload.totalLatencyMs}ms`;
    case 'tool.approval_required':
      return `${prefix} tool.approval_required callId=${payload.callId} tool=${payload.toolName} args=${JSON.stringify(payload.args)}`;
    case 'tool.approval_resolved':
      return `${prefix} tool.approval_resolved callId=${payload.callId} tool=${payload.toolName} approved=${payload.approved}${payload.feedback ? ` feedback=${JSON.stringify(payload.feedback)}` : ''}`;
    case 'tool.started':
      return `${prefix} tool.started callId=${payload.callId} tool=${payload.toolName} args=${JSON.stringify(payload.args)}`;
    case 'tool.finished':
      return `${prefix} tool.finished callId=${payload.callId} tool=${payload.toolName} ok=${payload.ok} duration=${payload.durationMs}ms preview=${JSON.stringify(payload.outputPreview)}`;
    case 'context.archived':
      return `${prefix} context.archived calls=${payload.archivedCallIds.length} reclaimedChars=${payload.reclaimedChars}`;
    case 'context.compacted': {
      const savedTokens = Math.max(0, payload.beforeTokens - payload.afterTokens);
      const reductionPct =
        payload.beforeTokens > 0
          ? Math.round((savedTokens / payload.beforeTokens) * 100)
          : 0;
      return `${prefix} context.compacted gen=${payload.stateCard.compactionGeneration} tokens=${payload.beforeTokens}->${payload.afterTokens} (saved=${savedTokens}, -${reductionPct}%) ledgerFiles=${payload.stateCard.slot3_modifiedFilesLedger.length} ruledOut=${payload.stateCard.slot4_ruledOutHypothesesAndFixes.length}`;
    }
    case 'context.healed':
      return `${prefix} context.healed turn=${payload.turn} detail=${payload.recoveryDetail}`;
    case 'run.paused':
      return `${prefix} run.paused reason=${payload.reason} detail=${payload.detail}`;
    case 'run.finished':
      return `${prefix} run.finished status=${payload.status} totalTokens(in=${payload.totalUsage.inputTokens}, cacheRead=${payload.totalUsage.cacheReadTokens}, cacheWrite=${payload.totalUsage.cacheWriteTokens}, out=${payload.totalUsage.outputTokens}${payload.totalUsage.reasoningTokens !== undefined ? `, reasoning=${payload.totalUsage.reasoningTokens}` : ''})${payload.error ? ` error=${payload.error}` : ''}`;
    case 'collab.board_posted':
      return `${prefix} collab.board_posted group=${payload.groupId} msgSeq=${payload.message.msgSeq}`;
    case 'collab.task_updated':
      return `${prefix} collab.task_updated group=${payload.groupId} task=${payload.task.taskId} status=${payload.task.status}`;
    case 'bridge.fallback':
      return `${prefix} bridge.fallback from=${payload.fromEngine} to=${payload.toModelId} reason=${payload.reason} detail=${JSON.stringify(payload.detail)}`;
    case 'interaction.choice_requested':
      return `${prefix} interaction.choice_requested callId=${payload.callId} question=${JSON.stringify(payload.question)} options=${payload.options.length}`;
    case 'interaction.choice_resolved':
      return `${prefix} interaction.choice_resolved callId=${payload.callId} selected=[${payload.selectedOptionIds.join(',')}]${payload.cancelled ? ' cancelled=true' : ''}`;
    case 'ui.open_url':
      return `${prefix} ui.open_url target=${payload.target} url=${JSON.stringify(payload.url)}`;
    case 'swarm.updated':
      return `${prefix} swarm.updated swarmId=${payload.swarm.swarmId} status=${payload.swarm.status} workers=${payload.swarm.workers.length} board=${payload.swarm.boardMessages.length}`;
    case 'session.rewound':
      return `${prefix} session.rewound target=${payload.targetMessageId} removed=${payload.removedCount} remaining=${payload.remainingCount}`;
    case 'plan.updated': {
      const completed = payload.plan.steps.filter((s) => s.status === 'completed').length;
      return `${prefix} plan.updated steps=${completed}/${payload.plan.steps.length}${payload.plan.awaitingApproval ? ' awaitingApproval=true' : ''}${payload.plan.title ? ` title=${JSON.stringify(payload.plan.title)}` : ''}`;
    }
    case 'acp.lifecycle.progress': {
      const p = payload.progress;
      return `${prefix} acp.lifecycle.progress agent=${p.agentId} op=${p.operation} phase=${p.phase}${p.percent !== undefined ? ` percent=${p.percent}%` : ''}${p.error ? ` error=${JSON.stringify(p.error)}` : ''}`;
    }
  }
}
