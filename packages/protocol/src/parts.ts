import type { AgentPlanStep, UserChoiceOption } from './tools.js';

export type ExecutionMode = 'plan' | 'build';

export type MessageSourceEngine = 'native' | 'acp' | 'direct';

export type UiMessageStatus = 'streaming' | 'completed' | 'aborted' | 'error';

export interface TextPart {
  id: string;
  kind: 'text';
  text: string;
}

export interface ReasoningPart {
  id: string;
  kind: 'reasoning';
  text: string;
  durationMs?: number;
  collapsedByDefault: boolean;
  streaming: boolean;
}

export type PlanExecutionStatus = 'drafting' | 'awaiting_approval' | 'approved' | 'executing' | 'completed';

export interface PlanPart {
  id: string;
  kind: 'plan';
  mode: ExecutionMode;
  title?: string;
  status: PlanExecutionStatus;
  steps: AgentPlanStep[];
}

export interface ToolGroupItem {
  callId: string;
  toolName: string;
  status: 'running' | 'completed' | 'failed';
  summary?: string;
  filePath?: string;
  outputPreview?: string;
  diffPreview?: string;
  durationMs?: number;
}

export interface ToolGroupPart {
  id: string;
  kind: 'tool_group';
  summary: string;
  collapsedByDefault: boolean;
  status: 'running' | 'completed' | 'failed';
  items: ToolGroupItem[];
}

export type DiffHunkDecision = 'pending' | 'kept' | 'reverted';

export interface DiffHunkItem {
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
  decision: DiffHunkDecision;
}

export interface DiffPatchPart {
  id: string;
  kind: 'diff_patch';
  filePath: string;
  language: string;
  additions: number;
  deletions: number;
  hunks: DiffHunkItem[];
}

export type ApprovalRiskLevel = 'low' | 'medium' | 'high';

export type ApprovalResolutionStatus =
  | 'pending'
  | 'approved_once'
  | 'approved_dir'
  | 'approved_session'
  | 'denied';

export interface ApprovalPart {
  id: string;
  kind: 'approval';
  approvalId: string;
  toolName: string;
  summary: string;
  commandPreview?: string;
  riskLevel: ApprovalRiskLevel;
  directoryScope?: string;
  status: ApprovalResolutionStatus;
}

export type ChoicePartStatus = 'pending' | 'submitted' | 'cancelled';

export interface ChoicePart {
  id: string;
  kind: 'choice';
  choiceId: string;
  question: string;
  options: UserChoiceOption[];
  allowMultiSelect: boolean;
  allowCustomInput: boolean;
  selectedIds: string[];
  customReply?: string;
  status: ChoicePartStatus;
}

export type UnifiedAttachmentKind = 'image' | 'file' | 'browser_annotation';

export interface AttachmentPart {
  id: string;
  kind: 'attachment';
  attachmentKind: UnifiedAttachmentKind;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  previewUri?: string;
  sourceUrl?: string;
  note?: string;
}

export type RecoverableErrorAction = 'configure_provider' | 'retry_turn' | 'relogin_acp' | 'open_cloud_auth';

export interface ErrorRecoverablePart {
  id: string;
  kind: 'error_recoverable';
  code: string;
  message: string;
  recoveryAction?: RecoverableErrorAction;
  providerId?: string;
  retryable: boolean;
}

export type MessagePart =
  | TextPart
  | ReasoningPart
  | PlanPart
  | ToolGroupPart
  | DiffPatchPart
  | ApprovalPart
  | ChoicePart
  | AttachmentPart
  | ErrorRecoverablePart;

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  createdAt: number;
  updatedAt: number;
  sourceEngine: MessageSourceEngine;
  modelId?: string;
  status: UiMessageStatus;
  parts: MessagePart[];
}
