import type {
  AnchoredStateCard,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  ContentBlock,
  ImageAttachmentMimeType,
  ReferencedPeerSnapshot,
  SandboxedTool,
  SessionGoalAnchor,
  SessionSendRpcParams,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { AgentWakeupEvent } from '../orchestrator.js';
import { formatAttachedFileContentBlock, splitUserBlocksAndFileAttachments } from '../store.js';
import type { PendingSteeringOptions } from './types.js';

export class InMemoryTier0AnchorStore implements Tier0AnchorStore {
  private readonly goals = new Map<string, SessionGoalAnchor>();
  private readonly cards = new Map<string, AnchoredStateCard>();
  private readonly snapshots = new Map<string, string>();

  async loadGoalAnchor(
    projectId: string,
    sessionId: string
  ): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}\0${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}\0${anchor.sessionId}`, anchor);
  }

  async loadStateCard(
    projectId: string,
    sessionId: string
  ): Promise<AnchoredStateCard | undefined> {
    return this.cards.get(`${projectId}\0${sessionId}`);
  }

  async saveStateCard(
    projectId: string,
    sessionId: string,
    card: AnchoredStateCard
  ): Promise<void> {
    this.cards.set(`${projectId}\0${sessionId}`, card);
  }

  async loadCollabGroupSnapshot(
    projectId: string,
    agentId: string
  ): Promise<string | undefined> {
    return this.snapshots.get(`${projectId}\0${agentId}`);
  }

  async saveCollabGroupSnapshot(
    projectId: string,
    agentId: string,
    markdown: string
  ): Promise<void> {
    this.snapshots.set(`${projectId}\0${agentId}`, markdown);
  }

  async clearCollabGroupSnapshot(projectId: string, agentId: string): Promise<void> {
    this.snapshots.delete(`${projectId}\0${agentId}`);
  }

  async clearGoalAnchor(projectId: string, sessionId: string): Promise<void> {
    this.goals.delete(`${projectId}\0${sessionId}`);
  }

  async clearStateCard(projectId: string, sessionId: string): Promise<void> {
    this.cards.delete(`${projectId}\0${sessionId}`);
  }

  async deleteStateCard(projectId: string, sessionId: string): Promise<void> {
    this.cards.delete(`${projectId}\0${sessionId}`);
  }
}

export const NOOP_TRACE_RECORDER: TraceRecorder = {
  async appendEvent(): Promise<void> {
    // Authoritative event persistence is performed by LocalWorkspaceOrchestrator.recordEvent.
  }
};

export function buildUserContentBlocksForHost(
  prompt: string,
  attachments?: readonly ChatImageAttachment[],
  fileAttachments?: readonly ChatFileAttachment[]
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const hasImages = Boolean(attachments && attachments.length > 0);
  const hasFiles = Boolean(fileAttachments && fileAttachments.length > 0);
  if (prompt.length > 0 || (!hasImages && !hasFiles)) {
    blocks.push({ type: 'text', text: prompt });
  }
  if (fileAttachments && fileAttachments.length > 0) {
    for (const fileAtt of fileAttachments) {
      blocks.push({
        type: 'text',
        text: formatAttachedFileContentBlock(fileAtt)
      });
    }
  }
  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      blocks.push({
        type: 'image',
        mimeType: att.mimeType,
        dataBase64: att.dataBase64,
        ...(att.fileName !== undefined ? { fileName: att.fileName } : {}),
        ...(att.width !== undefined ? { width: att.width } : {}),
        ...(att.height !== undefined ? { height: att.height } : {})
      });
    }
  }
  return blocks;
}

export function cloneCanonicalBlock(block: ContentBlock): ContentBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        ...(block.originProvider !== undefined ? { originProvider: block.originProvider } : {}),
        ...(block.originModelId !== undefined ? { originModelId: block.originModelId } : {}),
        ...(block.providerOpaqueMeta !== undefined
          ? { providerOpaqueMeta: { ...block.providerOpaqueMeta } }
          : {})
      };
    case 'tool_call':
      return {
        type: 'tool_call',
        callId: block.callId,
        toolName: block.toolName,
        args: { ...block.args },
        ...(block.rawArgumentsJson !== undefined
          ? { rawArgumentsJson: block.rawArgumentsJson }
          : {})
      };
    case 'image':
      return {
        type: 'image',
        mimeType: block.mimeType,
        dataBase64: block.dataBase64,
        ...(block.fileName !== undefined ? { fileName: block.fileName } : {}),
        ...(block.width !== undefined ? { width: block.width } : {}),
        ...(block.height !== undefined ? { height: block.height } : {})
      };
    case 'tool_result':
      return {
        type: 'tool_result',
        callId: block.callId,
        toolName: block.toolName,
        content: block.content,
        isError: block.isError,
        ...(block.archivedArtifactPath !== undefined
          ? { archivedArtifactPath: block.archivedArtifactPath }
          : {})
      };
  }
}

export function cloneCanonicalMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((msg) => ({
    ...msg,
    blocks: msg.blocks.map(cloneCanonicalBlock)
  }));
}

export function mergeSandboxedTools(
  baseTools: readonly SandboxedTool[],
  layer2BoundTools: readonly SandboxedTool[]
): SandboxedTool[] {
  const byName = new Map<string, SandboxedTool>();
  for (const tool of baseTools) {
    byName.set(tool.definition.name, tool);
  }
  // Layer-2 ACL-bound collaboration and knowledge tools always take precedence.
  for (const tool of layer2BoundTools) {
    byName.set(tool.definition.name, tool);
  }
  return [...byName.values()];
}

export function formatWakeupMessageText(event: AgentWakeupEvent): string {
  const lines: string[] = [
    `[Collab Wakeup | reason=${event.reason} | group=${event.groupId}]`,
    event.summary
  ];
  if (event.triggeredByAgentId) {
    lines.push(`Triggered by: ${event.triggeredByAgentId}`);
  }
  if (event.message) {
    lines.push(`Board message #${event.message.msgSeq}: ${event.message.content}`);
  }
  if (event.task) {
    lines.push(
      `Task ${event.task.taskId} [${event.task.status}] "${event.task.title}": ${event.task.briefContext} (acceptance: ${event.task.acceptanceCriteria})`
    );
  }
  if (event.pendingTasks && event.pendingTasks.length > 0) {
    lines.push(
      `Incomplete tasks (${event.pendingTasks.length}): ${event.pendingTasks
        .map((t) => `${t.taskId}[${t.status}]: ${t.title}`)
        .join('; ')}`
    );
  }
  return lines.join('\n');
}

export function extractCanonicalMessageText(msg: CanonicalMessage): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

export function mergePendingSteeringOptions(params: {
  prev?: PendingSteeringOptions;
  incoming: SessionSendRpcParams;
  resolvedPeers: readonly ReferencedPeerSnapshot[];
  userMessageId: string;
  inboxCount: number;
}): PendingSteeringOptions {
  const { prev, incoming, resolvedPeers, userMessageId, inboxCount } = params;
  const mergedAttachments = [
    ...(prev?.attachments ?? []),
    ...(incoming.attachments ? incoming.attachments.map((a) => ({ ...a })) : [])
  ];
  const mergedFiles = [
    ...(prev?.fileAttachments ?? []),
    ...(incoming.fileAttachments ? incoming.fileAttachments.map((f) => ({ ...f })) : [])
  ];
  const mergedPeerIds = Array.from(
    new Set<string>([
      ...(prev?.referencedPeerAgentIds ?? []),
      ...(incoming.referencedPeerAgentIds ?? []),
      ...resolvedPeers.map((p) => p.agentId)
    ])
  );
  const reasoningEffort = incoming.reasoningEffort ?? prev?.reasoningEffort;
  const permissionMode = incoming.permissionMode ?? prev?.permissionMode;
  const executionMode = incoming.executionMode ?? prev?.executionMode;
  const swarmMode = incoming.swarmMode ?? prev?.swarmMode;
  return {
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(executionMode !== undefined ? { executionMode } : {}),
    ...(swarmMode !== undefined ? { swarmMode } : {}),
    ...(inboxCount === 1 ? { clientMessageId: userMessageId } : {}),
    ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
    ...(mergedFiles.length > 0 ? { fileAttachments: mergedFiles } : {}),
    ...(mergedPeerIds.length > 0 ? { referencedPeerAgentIds: mergedPeerIds } : {}),
    suppressUserMessageEvent: true
  };
}

export function extractDrainedInboxPayload(
  drained: readonly CanonicalMessage[],
  options?: {
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
  }
): {
  combinedPrompt: string;
  attachments: ChatImageAttachment[];
  fileAttachments: ChatFileAttachment[];
  referencedPeerAgentIds: string[];
} {
  const textParts: string[] = [];
  const extractedImages: ChatImageAttachment[] = [];
  const extractedFiles: ChatFileAttachment[] = [];
  const peerIdSet = new Set<string>(options?.referencedPeerAgentIds ?? []);
  for (const msg of drained) {
    const { userText, parsedAttachments } = splitUserBlocksAndFileAttachments(msg.blocks);
    if (userText.trim().length > 0) textParts.push(userText.trim());
    for (const f of parsedAttachments) extractedFiles.push(f);
    for (const block of msg.blocks) {
      if (block.type === 'image') {
        const imgBlock = block as Extract<ContentBlock, { type: 'image' }>;
        extractedImages.push({
          mimeType: imgBlock.mimeType as ImageAttachmentMimeType,
          dataBase64: imgBlock.dataBase64,
          ...(imgBlock.fileName !== undefined ? { fileName: imgBlock.fileName } : {}),
          ...(imgBlock.width !== undefined ? { width: imgBlock.width } : {}),
          ...(imgBlock.height !== undefined ? { height: imgBlock.height } : {})
        });
      }
    }
    if (msg.referencedPeers) {
      for (const peer of msg.referencedPeers) peerIdSet.add(peer.agentId);
    }
  }
  return {
    combinedPrompt: textParts.join('\n\n---\n\n').trim(),
    attachments:
      options?.attachments && options.attachments.length > 0
        ? [...options.attachments]
        : extractedImages,
    fileAttachments:
      options?.fileAttachments && options.fileAttachments.length > 0
        ? [...options.fileAttachments]
        : extractedFiles,
    referencedPeerAgentIds: [...peerIdSet]
  };
}
