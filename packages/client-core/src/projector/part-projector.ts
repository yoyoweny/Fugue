import type {
  ApprovalPart,
  ChoicePart,
  EventEnvelope,
  ExecutionMode,
  MessagePart,
  MessageSourceEngine,
  PlanPart,
  ReasoningPart,
  TextPart,
  ToolGroupItem,
  UiMessage
} from '@fugue/protocol';
import { parseUnifiedDiffToParts } from '../diff/unified-diff-parser.js';
import {
  normalizeAcpInput,
  normalizeDirectInput,
  normalizeNativeEnvelope
} from './channel-normalizers.js';
import { buildUserAttachmentParts, projectPersistedHistory } from './history-projector.js';
import { normalizeMessageToolParts } from './tool-grouping.js';
import type {
  AcpProjectionInput,
  DirectProjectionInput,
  MessagePartProjectorOptions,
  NormalizedProjectorEvent,
  ToolGroupingOptions
} from './types.js';

export {
  normalizeAcpInput,
  normalizeDirectInput,
  normalizeNativeEnvelope,
  projectPersistedHistory
};

/**
 * Stateful isomorphic projector that renders Native, ACP, and Direct streams into
 * identical `UiMessage + MessagePart[]` structures.
 */
export class MessagePartProjector {
  private readonly defaultSourceEngine: MessageSourceEngine;
  private readonly toolGrouping: ToolGroupingOptions;
  private executionMode: ExecutionMode;
  private messages: UiMessage[] = [];
  private activeAssistantIndex = -1;
  private reasoningStartMs = new Map<string, number>();
  private seqCounter = 0;

  constructor(options: MessagePartProjectorOptions = {}) {
    this.defaultSourceEngine = options.sourceEngine ?? 'native';
    this.executionMode = options.initialMode ?? 'build';
    this.toolGrouping = options.toolGrouping ?? {};
  }

  getExecutionMode(): ExecutionMode {
    return this.executionMode;
  }

  getMessages(): UiMessage[] {
    return this.messages;
  }

  reset(): void {
    this.messages = [];
    this.activeAssistantIndex = -1;
    this.reasoningStartMs.clear();
    this.seqCounter = 0;
  }

  applyNativeEnvelope(envelope: EventEnvelope, sourceEngine?: MessageSourceEngine): UiMessage[] {
    for (const ev of normalizeNativeEnvelope(envelope, sourceEngine ?? this.defaultSourceEngine)) this.applyNormalized(ev);
    return this.messages;
  }
  applyAcpEvent(input: AcpProjectionInput): UiMessage[] {
    for (const ev of normalizeAcpInput(input)) this.applyNormalized(ev);
    return this.messages;
  }
  applyDirectEvent(input: DirectProjectionInput): UiMessage[] {
    for (const ev of normalizeDirectInput(input)) this.applyNormalized(ev);
    return this.messages;
  }

  applyNormalized(event: NormalizedProjectorEvent): UiMessage[] {
    switch (event.type) {
      case 'user_message': {
        this.finalizeActiveReasoning(event.timestamp);
        this.activeAssistantIndex = -1;
        const parts: MessagePart[] = buildUserAttachmentParts(event.attachments, event.fileAttachments);
        if (event.text.length > 0) {
          parts.push({ id: `text-${++this.seqCounter}`, kind: 'text', text: event.text });
        }
        this.messages.push({
          id: event.messageId ?? `user-${++this.seqCounter}`,
          role: 'user',
          createdAt: event.timestamp,
          updatedAt: event.timestamp,
          sourceEngine: event.sourceEngine,
          status: 'completed',
          parts
        });
        return this.messages;
      }

      case 'mode_changed':
        this.executionMode = event.mode;
        return this.messages;

      case 'run_start': {
        if (event.mode) this.executionMode = event.mode;
        this.messages.push({
          id: event.runId ? `assistant-${event.runId}` : `assistant-${++this.seqCounter}`,
          role: 'assistant',
          createdAt: event.timestamp,
          updatedAt: event.timestamp,
          sourceEngine: event.sourceEngine,
          ...(event.modelId ? { modelId: event.modelId } : {}),
          status: 'streaming',
          parts: []
        });
        this.activeAssistantIndex = this.messages.length - 1;
        return this.messages;
      }

      case 'reasoning_delta': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.kind === 'reasoning' && last.streaming) {
          last.text += event.delta;
        } else {
          const partId = `reasoning-${++this.seqCounter}`;
          const part: ReasoningPart = {
            id: partId, kind: 'reasoning', text: event.delta, collapsedByDefault: false, streaming: true
          };
          this.reasoningStartMs.set(partId, event.timestamp);
          msg.parts.push(part);
        }
        msg.updatedAt = event.timestamp;
        return this.messages;
      }

      case 'text_delta': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        this.finalizeReasoningInMessage(msg, event.timestamp);
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.kind === 'text') {
          last.text += event.delta;
        } else {
          const part: TextPart = { id: `text-${++this.seqCounter}`, kind: 'text', text: event.delta };
          msg.parts.push(part);
        }
        msg.updatedAt = event.timestamp;
        return this.messages;
      }

      case 'plan_updated': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        this.finalizeReasoningInMessage(msg, event.timestamp);
        const existingIdx = msg.parts.findIndex((p) => p.kind === 'plan');
        const nextPlan: PlanPart = {
          id: existingIdx >= 0 ? (msg.parts[existingIdx]?.id ?? `plan-${++this.seqCounter}`) : `plan-${++this.seqCounter}`,
          kind: 'plan',
          mode: event.mode ?? this.executionMode,
          ...(event.title !== undefined ? { title: event.title } : {}),
          status: event.status,
          steps: event.steps
        };
        if (existingIdx >= 0) msg.parts[existingIdx] = nextPlan;
        else msg.parts.push(nextPlan);
        msg.updatedAt = event.timestamp;
        return this.messages;
      }

      case 'tool_started': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        this.finalizeReasoningInMessage(msg, event.timestamp);
        this.upsertToolItem(msg, {
          callId: event.callId,
          toolName: event.toolName,
          status: 'running',
          ...(event.summary ? { summary: event.summary } : {}),
          ...(event.filePath ? { filePath: event.filePath } : {})
        });
        msg.updatedAt = event.timestamp;
        return this.messages;
      }

      case 'tool_finished': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        this.finalizeReasoningInMessage(msg, event.timestamp);
        this.upsertToolItem(msg, {
          callId: event.callId,
          toolName: event.toolName,
          status: event.ok ? 'completed' : 'failed',
          ...(event.filePath ? { filePath: event.filePath } : {}),
          ...(event.outputPreview ? { outputPreview: event.outputPreview } : {}),
          ...(event.diffPreview ? { diffPreview: event.diffPreview } : {}),
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {})
        });
        if (event.diffPreview) {
          msg.parts.push(...parseUnifiedDiffToParts(event.diffPreview, event.filePath ?? '', `diff-${event.callId}`));
        }
        msg.updatedAt = event.timestamp;
        return this.messages;
      }

      case 'approval_required': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        const part: ApprovalPart = {
          id: `approval-${event.approvalId}`, kind: 'approval', approvalId: event.approvalId,
          toolName: event.toolName, summary: event.summary, riskLevel: event.riskLevel, status: 'pending',
          ...(event.commandPreview ? { commandPreview: event.commandPreview } : {}),
          ...(event.directoryScope ? { directoryScope: event.directoryScope } : {})
        };
        msg.parts.push(part);
        msg.updatedAt = event.timestamp;
        return this.messages;
      }
      case 'approval_resolved': {
        const msg = this.getActiveAssistant();
        if (msg) {
          for (const part of msg.parts) {
            if (part.kind === 'approval' && part.approvalId === event.approvalId) part.status = event.status;
          }
          msg.updatedAt = event.timestamp;
        }
        return this.messages;
      }
      case 'choice_requested': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        const part: ChoicePart = {
          id: `choice-${event.choiceId}`, kind: 'choice', choiceId: event.choiceId,
          question: event.question, options: event.options, allowMultiSelect: event.allowMultiSelect,
          allowCustomInput: event.allowCustomInput, selectedIds: [], status: 'pending'
        };
        msg.parts.push(part);
        msg.updatedAt = event.timestamp;
        return this.messages;
      }
      case 'choice_resolved': {
        const msg = this.getActiveAssistant();
        if (msg) {
          for (const part of msg.parts) {
            if (part.kind === 'choice' && part.choiceId === event.choiceId) {
              part.selectedIds = event.selectedIds;
              if (event.customReply !== undefined) part.customReply = event.customReply;
              part.status = event.cancelled ? 'cancelled' : 'submitted';
            }
          }
          msg.updatedAt = event.timestamp;
        }
        return this.messages;
      }
      case 'error': {
        const msg = this.ensureActiveAssistant(event.sourceEngine, event.timestamp);
        this.finalizeReasoningInMessage(msg, event.timestamp);
        msg.parts.push({
          id: `err-${++this.seqCounter}`, kind: 'error_recoverable', code: event.code, message: event.message,
          retryable: event.retryable,
          ...(event.recoveryAction ? { recoveryAction: event.recoveryAction } : {}),
          ...(event.providerId ? { providerId: event.providerId } : {})
        });
        msg.updatedAt = event.timestamp;
        return this.messages;
      }
      case 'run_end': {
        const msg = this.getActiveAssistant();
        if (msg) {
          this.finalizeReasoningInMessage(msg, event.timestamp);
          msg.status = event.status;
          if (event.error && !msg.parts.some((p) => p.kind === 'error_recoverable')) {
            msg.parts.push({
              id: `err-${++this.seqCounter}`, kind: 'error_recoverable', code: 'RUN_FAILED',
              message: event.error, recoveryAction: 'retry_turn', retryable: true
            });
          }
          msg.updatedAt = event.timestamp;
          this.activeAssistantIndex = -1;
        }
        return this.messages;
      }
      case 'session_rewound': {
        const idx = this.messages.findIndex((m) => m.id === event.targetMessageId);
        if (idx >= 0) {
          this.messages = this.messages.slice(0, idx + 1);
          this.activeAssistantIndex = -1;
        }
        return this.messages;
      }
    }
  }

  private getActiveAssistant(): UiMessage | undefined {
    return this.activeAssistantIndex >= 0 ? this.messages[this.activeAssistantIndex] : undefined;
  }

  private ensureActiveAssistant(sourceEngine: MessageSourceEngine, timestamp: number): UiMessage {
    const existing = this.getActiveAssistant();
    if (existing && existing.status === 'streaming') return existing;
    const msg: UiMessage = {
      id: `assistant-${++this.seqCounter}`, role: 'assistant',
      createdAt: timestamp, updatedAt: timestamp, sourceEngine, status: 'streaming', parts: []
    };
    this.messages.push(msg);
    this.activeAssistantIndex = this.messages.length - 1;
    return msg;
  }

  private finalizeActiveReasoning(timestamp: number): void {
    const msg = this.getActiveAssistant();
    if (msg) this.finalizeReasoningInMessage(msg, timestamp);
  }

  private finalizeReasoningInMessage(msg: UiMessage, timestamp: number): void {
    for (const part of msg.parts) {
      if (part.kind === 'reasoning' && part.streaming) {
        part.streaming = false;
        part.collapsedByDefault = true;
        const startedAt = this.reasoningStartMs.get(part.id);
        if (startedAt !== undefined) {
          part.durationMs = Math.max(0, timestamp - startedAt);
          this.reasoningStartMs.delete(part.id);
        }
      }
    }
  }

  private upsertToolItem(msg: UiMessage, nextItem: ToolGroupItem): void {
    let updated = false;
    for (const part of msg.parts) {
      if (part.kind !== 'tool_group') continue;
      const idx = part.items.findIndex((item) => item.callId === nextItem.callId);
      if (idx >= 0) {
        part.items[idx] = { ...part.items[idx], ...nextItem };
        updated = true;
        break;
      }
    }
    if (!updated) {
      msg.parts.push({
        id: `tool-group:${nextItem.callId}`, kind: 'tool_group',
        summary: nextItem.toolName, collapsedByDefault: false, status: nextItem.status, items: [nextItem]
      });
    }
    msg.parts = normalizeMessageToolParts(msg.parts, this.toolGrouping);
  }
}
