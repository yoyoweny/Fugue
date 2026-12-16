import { computeTriggerThreshold, type AgentInstanceSummary, type ModelProfile } from '@fugue/protocol';
import type { ChatTurnMessage, InspectorTurnTelemetry } from './demo-data';
import { omitRecordKey, sortInspectorTurnsDesc } from './store-helpers';
import type { StreamDeltaBatcher } from './stream-buffer';

export interface DemoTurnSimulationContext {
  getAgents: () => readonly AgentInstanceSummary[];
  getModels: () => readonly ModelProfile[];
  getInspectorTurns: () => readonly InspectorTurnTelemetry[];
  batcher: StreamDeltaBatcher;
  registerTimer: (timer: ReturnType<typeof setTimeout>) => void;
  deleteTimer: (timer: ReturnType<typeof setTimeout>) => void;
  clearPromptRunId: (runId: string) => void;
  appendTelemetry: (telemetry: InspectorTurnTelemetry) => void;
  finishDemoTurn: (params: {
    agentId: string;
    runId: string;
    turn: number;
    turnId: string;
    estimatedInputTokens: number;
    cacheReadTokens: number;
  }) => void;
}

export function runDemoStreamingTurn(
  ctx: DemoTurnSimulationContext,
  params: {
    projectId: string;
    agentId: string;
    turn: number;
    prompt: string;
    runId: string;
  }
): void {
  const { projectId, agentId, turn, prompt, runId } = params;
  const agent = ctx.getAgents().find((a) => a.agentId === agentId);
  const models = ctx.getModels();
  const model = models.find((m) => m.id === agent?.modelId) ?? models[0];
  const effectiveLimit = model?.effectiveContextLimit ?? 180_000;
  const triggerThreshold = model ? computeTriggerThreshold(model) : 163_616;
  const priorTurn = sortInspectorTurnsDesc(
    ctx.getInspectorTurns().filter((t) => t.agentId === agentId)
  )[0];
  const estimatedInputTokens = Math.min(
    Math.round(triggerThreshold * 0.94),
    (priorTurn?.estimatedInputTokens ?? 42_000) + Math.max(1_240, prompt.length * 14)
  );

  const turnId = `demo-turn-${agentId}-${runId}-${turn}`;
  const newTelemetry: InspectorTurnTelemetry = {
    id: turnId,
    projectId,
    agentId,
    runId,
    turn,
    modelId: model?.id ?? 'claude-sonnet-4-5',
    estimatedInputTokens,
    calibrationFactor: 1.028,
    effectiveContextLimit: effectiveLimit,
    triggerThreshold,
    cacheBreakpoints: [0, 1, 2],
    timestamp: Date.now(),
    requestSnapshot: {
      url: `${model?.baseUrl ?? 'https://api.anthropic.com/v1'}/messages`,
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer [REDACTED]'
      },
      body: {
        model: model?.id ?? 'claude-sonnet-4-5',
        stream: true,
        cache_breakpoints: [0, 1, 2],
        user_prompt_preview: prompt.slice(0, 120)
      }
    }
  };

  ctx.appendTelemetry(newTelemetry);

  const thinkingChunks = [
    'Checking Tier-0 anchors and active KB temporal filter (status=active)... ',
    'Segment 1-3 prefix cache aligned; estimating token headroom under sweet-spot budget.'
  ];
  const citationRef =
    projectId === 'proj-telemetry-sdk'
      ? '[[cite:doc-tel-spec-v1#L18-L32]]'
      : '[[cite:doc-sec-v3#L42-L58]]';

  const replyChunks = [
    'Acknowledged — running inside isolated project scope `',
    projectId,
    '` with 60fps rAF stream batching.\n\n',
    'Per the active governing specification ',
    citationRef,
    ', every state mutation stays strictly bounded by the configured sweet-spot trigger (',
    `${triggerThreshold.toLocaleString()} tokens`,
    ') while preserving prefix-cache byte alignment across turns.'
  ];

  let delay = 40;
  for (const chunk of thinkingChunks) {
    const timer = setTimeout(() => {
      ctx.deleteTimer(timer);
      ctx.batcher.push({
        projectId,
        agentId,
        runId,
        turn,
        channel: 'thinking',
        delta: chunk,
        timestamp: Date.now()
      });
    }, delay);
    ctx.registerTimer(timer);
    delay += 55;
  }

  for (const chunk of replyChunks) {
    const timer = setTimeout(() => {
      ctx.deleteTimer(timer);
      ctx.batcher.push({
        projectId,
        agentId,
        runId,
        turn,
        channel: 'text',
        delta: chunk,
        timestamp: Date.now()
      });
    }, delay);
    ctx.registerTimer(timer);
    delay += 45;
  }

  const doneTimer = setTimeout(() => {
    ctx.deleteTimer(doneTimer);
    ctx.batcher.flushNow();
    ctx.clearPromptRunId(runId);
    const cacheReadTokens = Math.round(estimatedInputTokens * 0.875);
    ctx.finishDemoTurn({
      agentId,
      runId,
      turn,
      turnId,
      estimatedInputTokens,
      cacheReadTokens
    });
  }, delay + 50);
  ctx.registerTimer(doneTimer);
}

export function buildDemoTurnCompletionPatch<TActivity>(
  prev: {
    agents: AgentInstanceSummary[];
    agentActivityById: Record<string, TActivity>;
    messages: ChatTurnMessage[];
    inspectorTurns: InspectorTurnTelemetry[];
  },
  params: {
    agentId: string;
    runId: string;
    turn: number;
    turnId: string;
    estimatedInputTokens: number;
    cacheReadTokens: number;
  }
): {
  agents: AgentInstanceSummary[];
  agentActivityById: Record<string, TActivity>;
  messages: ChatTurnMessage[];
  inspectorTurns: InspectorTurnTelemetry[];
} {
  const { agentId, runId, turn, turnId, estimatedInputTokens, cacheReadTokens } = params;
  return {
    agents: prev.agents.map((a) =>
      a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
    ),
    agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
    messages: prev.messages.map((m) =>
      m.agentId === agentId && m.runId === runId && m.turn === turn && m.role === 'assistant'
        ? { ...m, streaming: false }
        : m
    ),
    inspectorTurns: prev.inspectorTurns.map((t) =>
      t.id === turnId
        ? {
            ...t,
            usage: {
              inputTokens: estimatedInputTokens,
              cacheReadTokens,
              cacheWriteTokens: 1_920,
              outputTokens: 312,
              reasoningTokens: 118
            },
            stopReason: 'end_turn',
            ttftMs: 340,
            totalLatencyMs: 1_180
          }
        : t
    )
  };
}
