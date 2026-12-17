import type {
  AcpContentBlock,
  ApprovalRiskLevel,
  EventEnvelope,
  ExecutionMode,
  MessageSourceEngine
} from '@fugue/protocol';
import type {
  AcpProjectionInput,
  DirectProjectionInput,
  NormalizedProjectorEvent
} from './types.js';

function extractAcpText(block: AcpContentBlock): string {
  if (block.type === 'text') return block.text;
  if (block.type === 'resource') return block.resource.text ?? '';
  if (block.type === 'resource_link') return block.name ?? block.uri;
  return '';
}

function buildUnifiedDiffFromPair(filePath: string, oldText: string, newText: string): string {
  const oldLines = oldText.length > 0 ? oldText.replace(/\r\n/g, '\n').split('\n') : [];
  const newLines = newText.length > 0 ? newText.replace(/\r\n/g, '\n').split('\n') : [];
  const body = [...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)].join('\n');
  return `--- a/${filePath}\n+++ b/${filePath}\n@@ -1,${oldLines.length} +1,${newLines.length} @@\n${body}`;
}

function inferRiskLevel(toolName: string, commandPreview?: string): ApprovalRiskLevel {
  const text = `${toolName} ${commandPreview ?? ''}`.toLowerCase();
  if (/(rm\s+-rf|sudo\s|git\s+push|chmod|chown|mkfs|dd\s+if=)/.test(text)) return 'high';
  if (/(shell|exec|write|edit|delete|remove|install)/.test(text)) return 'medium';
  return 'low';
}

function pickArg(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) return val;
  }
  return undefined;
}

/**
 * Normalizes a Layer 2/3 `EventEnvelope` into neutral projector events.
 */
export function normalizeNativeEnvelope(
  envelope: EventEnvelope,
  sourceEngine: MessageSourceEngine = 'native'
): NormalizedProjectorEvent[] {
  const timestamp = envelope.timestamp;
  const p = envelope.payload;

  switch (p.type) {
    case 'message.user':
      return [{
        type: 'user_message', sourceEngine, messageId: p.messageId, text: p.text, timestamp,
        ...(p.attachments ? { attachments: p.attachments } : {}),
        ...(p.fileAttachments ? { fileAttachments: p.fileAttachments } : {})
      }];
    case 'run.started':
      return [{ type: 'run_start', sourceEngine, runId: envelope.runId, modelId: p.modelId, timestamp }];
    case 'message.delta':
      return [{ type: p.channel === 'thinking' ? 'reasoning_delta' : 'text_delta', sourceEngine, delta: p.delta, timestamp }];
    case 'plan.updated':
      return [{
        type: 'plan_updated', sourceEngine, timestamp, steps: p.plan.steps,
        ...(p.plan.title !== undefined ? { title: p.plan.title } : {}),
        status: p.plan.awaitingApproval
          ? 'awaiting_approval'
          : p.plan.steps.every((s) => s.status === 'completed' || s.status === 'skipped')
            ? 'completed'
            : 'executing'
      }];
    case 'tool.started': {
      const filePath = pickArg(p.args, ['path', 'filePath', 'file_path', 'targetPath']);
      const cmd = pickArg(p.args, ['command', 'cmd']);
      return [{
        type: 'tool_started', sourceEngine, callId: p.callId, toolName: p.toolName, timestamp,
        ...(filePath ? { filePath } : {}),
        ...(cmd || filePath ? { summary: cmd ?? filePath } : {})
      }];
    }
    case 'tool.finished':
      return [{
        type: 'tool_finished', sourceEngine, callId: p.callId, toolName: p.toolName, ok: p.ok,
        outputPreview: p.outputPreview, durationMs: p.durationMs, timestamp,
        ...(p.filePath ? { filePath: p.filePath } : {}),
        ...(p.diffPreview ? { diffPreview: p.diffPreview } : {})
      }];
    case 'tool.approval_required': {
      const cmd = pickArg(p.args, ['command', 'cmd']);
      const dir = pickArg(p.args, ['cwd', 'directory', 'path', 'filePath']);
      return [{
        type: 'approval_required', sourceEngine, approvalId: p.callId, toolName: p.toolName,
        summary: cmd ?? dir ?? p.toolName, riskLevel: inferRiskLevel(p.toolName, cmd), timestamp,
        ...(cmd ? { commandPreview: cmd } : {}),
        ...(dir ? { directoryScope: dir } : {})
      }];
    }
    case 'tool.approval_resolved':
      return [{ type: 'approval_resolved', sourceEngine, approvalId: p.callId, status: p.approved ? 'approved_once' : 'denied', timestamp }];
    case 'interaction.choice_requested':
      return [{
        type: 'choice_requested', sourceEngine, choiceId: p.callId, question: p.question, options: p.options,
        allowMultiSelect: Boolean(p.allowMultiple), allowCustomInput: p.allowCustomInput ?? true, timestamp
      }];
    case 'interaction.choice_resolved':
      return [{
        type: 'choice_resolved', sourceEngine, choiceId: p.callId, selectedIds: p.selectedOptionIds,
        cancelled: Boolean(p.cancelled), timestamp,
        ...(p.customText !== undefined ? { customReply: p.customText } : {})
      }];
    case 'run.finished':
      return [{
        type: 'run_end', sourceEngine, status: p.status === 'failed' ? 'error' : p.status, timestamp,
        ...(p.error ? { error: p.error } : {})
      }];
    case 'session.rewound':
      return [{ type: 'session_rewound', sourceEngine, targetMessageId: p.targetMessageId, timestamp }];
    default:
      return [];
  }
}

/**
 * Normalizes an ACP JSON-RPC stream event (`session/update`, `session/request_permission`, etc.)
 * into the exact same neutral event vocabulary as Native and Direct channels.
 */
export function normalizeAcpInput(input: AcpProjectionInput): NormalizedProjectorEvent[] {
  const timestamp = input.timestamp ?? Date.now();
  const sourceEngine: MessageSourceEngine = 'acp';

  if (input.kind === 'user_message') {
    return [{
      type: 'user_message', sourceEngine, text: input.text, timestamp,
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.fileAttachments ? { fileAttachments: input.fileAttachments } : {})
    }];
  }
  if (input.kind === 'run_start') {
    return [{
      type: 'run_start', sourceEngine, timestamp,
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.mode ? { mode: input.mode } : {})
    }];
  }
  if (input.kind === 'permission_request') {
    const tc = input.request.toolCall;
    const filePath = tc.locations?.[0]?.path;
    const cmd = tc.rawInput ? pickArg(tc.rawInput, ['command', 'cmd']) : undefined;
    return [{
      type: 'approval_required', sourceEngine, approvalId: tc.toolCallId,
      toolName: tc.kind ?? tc.title ?? 'acp_tool', summary: tc.title ?? cmd ?? filePath ?? 'Permission requested',
      riskLevel: inferRiskLevel(tc.kind ?? tc.title ?? '', cmd), timestamp,
      ...(cmd ? { commandPreview: cmd } : {}),
      ...(filePath ? { directoryScope: filePath } : {})
    }];
  }
  if (input.kind === 'permission_resolved') {
    return [{ type: 'approval_resolved', sourceEngine, approvalId: input.toolCallId, status: input.status, timestamp }];
  }
  if (input.kind === 'error') {
    return [{
      type: 'error', sourceEngine, code: input.code, message: input.message, retryable: input.retryable ?? true, timestamp,
      ...(input.recoveryAction ? { recoveryAction: input.recoveryAction } : {})
    }];
  }
  if (input.kind === 'run_end') {
    return [{ type: 'run_end', sourceEngine, status: input.status ?? 'completed', timestamp, ...(input.error ? { error: input.error } : {}) }];
  }

  const u = input.update;
  if (u.sessionUpdate === 'agent_message_chunk') {
    const delta = extractAcpText(u.content as AcpContentBlock);
    return delta ? [{ type: 'text_delta', sourceEngine, delta, timestamp }] : [];
  }
  if (u.sessionUpdate === 'agent_thought_chunk') {
    const delta = extractAcpText(u.content as AcpContentBlock);
    return delta ? [{ type: 'reasoning_delta', sourceEngine, delta, timestamp }] : [];
  }
  if (u.sessionUpdate === 'current_mode_update') {
    const mode: ExecutionMode = String(u.currentModeId).toLowerCase().includes('plan') ? 'plan' : 'build';
    return [{ type: 'mode_changed', sourceEngine, mode, timestamp }];
  }
  if (u.sessionUpdate === 'plan') {
    const entries = Array.isArray(u.entries) ? u.entries : [];
    return [{
      type: 'plan_updated', sourceEngine, timestamp,
      status: entries.every((e) => e.status === 'completed') ? 'completed' : 'executing',
      steps: entries.map((e, idx) => ({ id: `acp-plan-${idx + 1}`, title: e.content, status: e.status }))
    }];
  }
  if (u.sessionUpdate === 'tool_call') {
    const filePath = Array.isArray(u.locations) ? u.locations[0]?.path : undefined;
    const toolName = String(u.kind ?? u.title ?? 'tool');
    return [{
      type: 'tool_started', sourceEngine, callId: String(u.toolCallId), toolName,
      summary: String(u.title ?? toolName), timestamp, ...(filePath ? { filePath } : {})
    }];
  }
  if (u.sessionUpdate === 'tool_call_update') {
    const callId = String(u.toolCallId);
    const toolName = String(u.kind ?? u.title ?? 'tool');
    const filePath = Array.isArray(u.locations) ? u.locations[0]?.path : undefined;
    if (u.status === 'completed' || u.status === 'failed') {
      let diffPreview: string | undefined;
      let diffPath = filePath;
      if (Array.isArray(u.content)) {
        const diffBlock = u.content.find(
          (item) => item.type === 'diff' && typeof item.oldText === 'string' && typeof item.newText === 'string'
        );
        if (diffBlock && typeof diffBlock.oldText === 'string' && typeof diffBlock.newText === 'string') {
          diffPath = diffBlock.path ?? diffPath ?? 'patch.diff';
          diffPreview = buildUnifiedDiffFromPair(diffPath, diffBlock.oldText, diffBlock.newText);
        }
      }
      const outputPreview = typeof u.rawOutput === 'string' ? u.rawOutput : undefined;
      return [{
        type: 'tool_finished', sourceEngine, callId, toolName, ok: u.status === 'completed', timestamp,
        ...(outputPreview ? { outputPreview } : {}),
        ...(diffPath ? { filePath: diffPath } : {}),
        ...(diffPreview ? { diffPreview } : {})
      }];
    }
    return [{
      type: 'tool_started', sourceEngine, callId, toolName, timestamp,
      ...(u.title ? { summary: String(u.title) } : {}),
      ...(filePath ? { filePath } : {})
    }];
  }
  return [];
}

/**
 * Normalizes a Direct API / mobile-offline stream event into neutral projector events.
 */
export function normalizeDirectInput(input: DirectProjectionInput): NormalizedProjectorEvent[] {
  const timestamp = input.timestamp ?? Date.now();
  const sourceEngine: MessageSourceEngine = 'direct';

  switch (input.kind) {
    case 'user_message':
      return [{ type: 'user_message', sourceEngine, text: input.text, ...(input.messageId ? { messageId: input.messageId } : {}), ...(input.attachments ? { attachments: input.attachments } : {}), ...(input.fileAttachments ? { fileAttachments: input.fileAttachments } : {}), timestamp }];
    case 'run_start':
      return [{ type: 'run_start', sourceEngine, ...(input.runId ? { runId: input.runId } : {}), ...(input.modelId ? { modelId: input.modelId } : {}), ...(input.mode ? { mode: input.mode } : {}), timestamp }];
    case 'reasoning_delta':
      return [{ type: 'reasoning_delta', sourceEngine, delta: input.delta, timestamp }];
    case 'text_delta':
      return [{ type: 'text_delta', sourceEngine, delta: input.delta, timestamp }];
    case 'plan_updated':
      return [{ type: 'plan_updated', sourceEngine, ...(input.title !== undefined ? { title: input.title } : {}), ...(input.mode ? { mode: input.mode } : {}), status: input.status ?? 'executing', steps: input.steps, timestamp }];
    case 'tool_started':
      return [{ type: 'tool_started', sourceEngine, callId: input.callId, toolName: input.toolName, ...(input.summary ? { summary: input.summary } : {}), ...(input.filePath ? { filePath: input.filePath } : {}), timestamp }];
    case 'tool_finished':
      return [{ type: 'tool_finished', sourceEngine, callId: input.callId, toolName: input.toolName, ok: input.ok, ...(input.outputPreview ? { outputPreview: input.outputPreview } : {}), ...(input.filePath ? { filePath: input.filePath } : {}), ...(input.diffPreview ? { diffPreview: input.diffPreview } : {}), ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}), timestamp }];
    case 'approval_required':
      return [{ type: 'approval_required', sourceEngine, approvalId: input.approvalId, toolName: input.toolName, summary: input.summary, ...(input.commandPreview ? { commandPreview: input.commandPreview } : {}), riskLevel: input.riskLevel ?? inferRiskLevel(input.toolName, input.commandPreview), ...(input.directoryScope ? { directoryScope: input.directoryScope } : {}), timestamp }];
    case 'approval_resolved':
      return [{ type: 'approval_resolved', sourceEngine, approvalId: input.approvalId, status: input.status, timestamp }];
    case 'choice_requested':
      return [{ type: 'choice_requested', sourceEngine, choiceId: input.choiceId, question: input.question, options: input.options, allowMultiSelect: Boolean(input.allowMultiSelect), allowCustomInput: input.allowCustomInput ?? true, timestamp }];
    case 'choice_resolved':
      return [{ type: 'choice_resolved', sourceEngine, choiceId: input.choiceId, selectedIds: input.selectedIds, ...(input.customReply !== undefined ? { customReply: input.customReply } : {}), cancelled: Boolean(input.cancelled), timestamp }];
    case 'error':
      return [{ type: 'error', sourceEngine, code: input.code, message: input.message, ...(input.recoveryAction ? { recoveryAction: input.recoveryAction } : {}), ...(input.providerId ? { providerId: input.providerId } : {}), retryable: input.retryable ?? true, timestamp }];
    case 'run_end':
      return [{ type: 'run_end', sourceEngine, status: input.status ?? 'completed', ...(input.error ? { error: input.error } : {}), timestamp }];
  }
}
