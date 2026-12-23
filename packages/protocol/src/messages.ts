import type {
  AgentEngineType,
  PeerOriginMetadata,
  ReferencedPeerSnapshot
} from './collaboration.js';
import type { ProviderFamily } from './models.js';

export type MessageOriginEngineType = AgentEngineType | 'direct';

export type CrossEngineHandoffMode = 'reuse_warm' | 'delta_catchup' | 'full_projection';

export interface PersistedHandoffSummary {
  syncedTurnCount: number;
  fromEngineType?: MessageOriginEngineType;
  fromModelId?: string;
  handoffMode?: CrossEngineHandoffMode;
}

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface TextContentBlock {
  type: 'text';
  text: string;
}

export type ImageAttachmentMimeType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif';

export type ExtractedDocumentFormat = 'markdown' | 'text' | 'docx' | 'pdf' | 'html';

/**
 * Extracted text/code/document file attachment passed via RPC (`session.send`) and stored on persisted chat items.
 */
export interface ChatFileAttachment {
  id: string;
  fileName: string;
  mimeType?: string;
  format: ExtractedDocumentFormat;
  textContent: string;
  sizeBytes?: number;
  truncated?: boolean;
}

/**
 * Multimodal image attachment passed via RPC (`session.send`) and stored on persisted chat items.
 */
export interface ChatImageAttachment {
  id?: string;
  mimeType: ImageAttachmentMimeType;
  dataBase64: string;
  fileName?: string;
  width?: number;
  height?: number;
}

/**
 * Canonical multimodal image content block preserved losslessly across provider adapters.
 */
export interface ImageContentBlock {
  type: 'image';
  mimeType: string;
  dataBase64: string;
  fileName?: string;
  width?: number;
  height?: number;
}

/**
 * Preserves cross-vendor reasoning blocks and cryptographic signatures
 * (e.g., Anthropic thinking.signature, Gemini thoughtSignature, DeepSeek reasoning_content)
 * for lossless multi-turn tool-call round-tripping.
 */
export interface ThinkingContentBlock {
  type: 'thinking';
  thinking: string;
  /** Optional provider family that generated this reasoning block for safe cross-provider replay. */
  originProvider?: ProviderFamily;
  /** Optional concrete model ID that generated this reasoning block. */
  originModelId?: string;
  providerOpaqueMeta?: {
    signature?: string;
    thoughtSignature?: string;
    redactedPayload?: string;
  };
}

export interface ToolCallContentBlock {
  type: 'tool_call';
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  rawArgumentsJson?: string;
}

export interface ToolResultContentBlock {
  type: 'tool_result';
  callId: string;
  toolName: string;
  content: string;
  isError: boolean;
  archivedArtifactPath?: string;
}

export type ContentBlock =
  | TextContentBlock
  | ThinkingContentBlock
  | ImageContentBlock
  | ToolCallContentBlock
  | ToolResultContentBlock;

export interface CanonicalMessage {
  id: string;
  role: MessageRole;
  turnIndex: number;
  blocks: ContentBlock[];
  createdAt: number;
  /** Optional provider family that produced this message (used for safe cross-provider replay). */
  originProvider?: ProviderFamily;
  /** Optional concrete model ID that produced this message. */
  originModelId?: string;
  /** Optional engine that produced this message (`native`, `direct`, `acp:*`, `bridge:*`). */
  originEngineType?: MessageOriginEngineType;
  /** Optional concise summary when cross-engine handoff projected context into this turn. */
  handoffSummary?: PersistedHandoffSummary;
  /** Optional structured origin metadata when this user turn arrived from a peer agent. */
  peerOrigin?: PeerOriginMetadata;
  /** Optional structured peer references explicitly attached or mentioned on this user turn. */
  referencedPeers?: ReferencedPeerSnapshot[];
}

export interface TokenUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
}

export type PermissionTier = 'auto_allow' | 'ask_user' | 'deny';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  defaultPermission: PermissionTier;
  readOnly: boolean;
}
