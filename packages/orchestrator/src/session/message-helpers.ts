import type {
  AnchoredStateCard,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  ContentBlock,
  SandboxedTool,
  SessionGoalAnchor,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { AgentWakeupEvent } from '../orchestrator.js';
import { formatAttachedFileContentBlock } from '../store.js';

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
