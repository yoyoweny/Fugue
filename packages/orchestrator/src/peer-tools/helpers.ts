import type {
  AgentInstanceSummary,
  CanonicalMessage,
  ContentBlock,
  EventEnvelope,
  PeerHandoffMetadata,
  ToolExecutionResult
} from '@fugue/protocol';

export function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new TypeError(`Argument "${key}" must be a string.`);
  }
  return val;
}

export function readRequiredString(args: Record<string, unknown>, key: string): string {
  const val = readOptionalString(args, key);
  if (!val || val.trim().length === 0) {
    throw new TypeError(`Argument "${key}" must be a non-empty string.`);
  }
  return val.trim();
}

export function readOptionalInt(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    throw new TypeError(`Argument "${key}" must be an integer.`);
  }
  return val;
}

export function readOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new TypeError(`Argument "${key}" must be a boolean.`);
  }
  return val;
}

export function truncateText(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function summarizeMessageText(msg: CanonicalMessage): string {
  const textParts: string[] = [];
  const toolNames: string[] = [];
  for (const block of msg.blocks as readonly ContentBlock[]) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      textParts.push(block.text.trim());
    } else if (block.type === 'tool_call') {
      toolNames.push(block.toolName);
    }
  }
  if (textParts.length > 0) {
    return textParts.join('\n');
  }
  if (toolNames.length > 0) {
    return `[Called tools: ${toolNames.join(', ')}]`;
  }
  return '';
}

export function formatPeerToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return { ok: false, output: `${err.name}: ${err.message}` };
  }
  return { ok: false, output: `Error: ${String(err)}` };
}

export function extractNativePeerHandoffFromEvent(
  payload: EventEnvelope['payload'],
  getAgent: (agentId: string) => AgentInstanceSummary | undefined
): PeerHandoffMetadata | undefined {
  if (payload.type === 'tool.started' && payload.toolName === 'send_peer_message') {
    const targetId =
      typeof payload.args['targetAgentId'] === 'string' ? payload.args['targetAgentId'].trim() : '';
    const target = targetId ? getAgent(targetId) : undefined;
    if (!target) return undefined;
    return {
      direction: 'outgoing',
      peerAgentId: target.agentId,
      peerDisplayName: target.displayName,
      peerEngineType: target.engineType,
      status: 'pending'
    };
  }
  if (payload.type === 'tool.finished' && payload.toolName === 'send_peer_message') {
    try {
      const parsed = JSON.parse(payload.outputPreview) as {
        targetAgentId?: string;
        targetName?: string;
        delivered?: boolean;
        async?: boolean;
        status?: string;
        reply?: string;
        note?: string;
        runId?: string;
      };
      const target = parsed.targetAgentId ? getAgent(parsed.targetAgentId) : undefined;
      if (!target) return undefined;
      const failed =
        !payload.ok ||
        parsed.delivered === false ||
        parsed.status === 'failed' ||
        parsed.status === 'aborted' ||
        parsed.status === 'timeout';
      const pending = !failed && (parsed.async === true || parsed.status === 'still_running');
      const summary = (parsed.reply ?? parsed.note)?.trim()?.slice(0, 320);
      return {
        direction: 'outgoing',
        peerAgentId: target.agentId,
        peerDisplayName: parsed.targetName ?? target.displayName,
        peerEngineType: target.engineType,
        status: failed ? 'failed' : pending ? 'pending' : 'replied',
        ...(summary ? { summary } : {}),
        ...(parsed.runId ? { targetRunId: parsed.runId } : {})
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}
