import { E2eeCryptoError } from '@fugue/client-core';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  ImageAttachmentMimeType,
  ProviderDialect,
  ProviderFamily
} from '@fugue/protocol';
import { extractArtifactsFromMarkdown } from '../core/mobile-helpers';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  POCKET_DIRECT_NODE_ID,
  type DesktopStandaloneSyncedRecord,
  type DirectVendorSlotId,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileUiErrorCode,
  type StandaloneMobileSession
} from '../core/mobile-types';
import type { HostNodeWorkspaceCache, MobileStoreInternals, MobileStoreSnapshot } from './types';

export function generateShortId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function createInitialStandaloneSession(
  now: number,
  modelId = 'deepseek-reasoner'
): StandaloneMobileSession {
  return {
    sessionId: `pocket_${now.toString(36)}_init`,
    title: 'New Conversation',
    modelId,
    reasoningEffort: 'medium',
    messages: [],
    artifacts: [],
    createdAt: now,
    updatedAt: now
  };
}

export function createEmptyHostCache(deviceId: string): HostNodeWorkspaceCache {
  return {
    deviceId,
    projects: [],
    agentsByProject: {},
    messagesByAgent: {},
    pendingApprovalsByAgent: {},
    pendingChoicesByAgent: {},
    activePlanByAgent: {},
    activeSwarmByAgent: {},
    diffsByAgent: {},
    artifactsByAgent: {}
  };
}

export function inferVendorSlotFromKey(
  accountId: string,
  provider: ProviderFamily,
  baseUrl?: string
): { slotId: DirectVendorSlotId; dialect: ProviderDialect } {
  const lower = accountId.toLowerCase();
  const urlLower = (baseUrl ?? '').toLowerCase();
  if (provider === 'anthropic' || lower === 'anthropic') {
    return { slotId: 'anthropic', dialect: 'anthropic-messages' };
  }
  if (provider === 'gemini' || lower === 'gemini') {
    return { slotId: 'gemini', dialect: 'gemini-native' };
  }
  if (lower === 'deepseek' || urlLower.includes('deepseek')) {
    return { slotId: 'deepseek', dialect: 'deepseek-reasoning' };
  }
  if (lower === 'openai' || urlLower.includes('api.openai.com') || !baseUrl) {
    return { slotId: 'openai', dialect: 'openai-standard' };
  }
  return { slotId: 'custom', dialect: 'openai-standard' };
}

const MESSAGE_ROLE_RANK: Record<MobileChatMessage['role'], number> = {
  system: 0,
  user: 1,
  assistant: 2
};

export function sortMessagesDeterministically(messages: MobileChatMessage[]): MobileChatMessage[] {
  return [...messages]
    .sort((a, b) => {
      const tsA = a.calibratedTsMs ?? a.createdAt;
      const tsB = b.calibratedTsMs ?? b.createdAt;
      if (tsA !== tsB) return tsA - tsB;
      const rankDiff = (MESSAGE_ROLE_RANK[a.role] ?? 9) - (MESSAGE_ROLE_RANK[b.role] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      const devA = a.sourceDeviceId ?? '';
      const devB = b.sourceDeviceId ?? '';
      if (devA !== devB) return devA.localeCompare(devB);
      return a.id.localeCompare(b.id);
    })
    .map((msg, idx) => ({
      ...msg,
      turn: msg.turn ?? idx + 1
    }));
}

export function rebuildSessionArtifacts(messages: MobileChatMessage[]): MobileArtifactItem[] {
  const artifacts: MobileArtifactItem[] = [];
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.text) {
      artifacts.push(...extractArtifactsFromMarkdown(msg.text, msg.id, msg.createdAt));
    }
  }
  return artifacts;
}

export function mobileSessionToDesktopRecord(
  session: StandaloneMobileSession
): DesktopStandaloneSyncedRecord {
  const agent: AgentInstanceSummary = {
    agentId: session.sessionId,
    projectId: GENERAL_WORKSPACE_PROJECT_ID,
    displayName: session.title,
    engineType: 'native',
    modelId: session.modelId,
    isolationMode: 'shared_tree',
    reasoningEffort: session.reasoningEffort,
    lifecycleState: 'WAITING',
    createdAt: session.createdAt,
    ...(session.archivedAt !== undefined ? { archivedAt: session.archivedAt } : {})
  };

  const messages: CanonicalMessage[] = session.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .map((m, idx) => {
      const blocks: CanonicalMessage['blocks'] = [];
      if (m.attachments) {
        for (const img of m.attachments) {
          blocks.push({
            type: 'image',
            mimeType: img.mimeType,
            dataBase64: img.dataBase64,
            ...(img.fileName ? { fileName: img.fileName } : {})
          });
        }
      }
      blocks.push({ type: 'text', text: m.text });
      return {
        id: m.id,
        role: m.role,
        turnIndex: m.turn ?? idx + 1,
        blocks,
        createdAt: m.calibratedTsMs ?? m.createdAt
      };
    });

  return { agent, messages };
}

export function desktopRecordToMobileSession(
  record: DesktopStandaloneSyncedRecord
): StandaloneMobileSession {
  const messages: MobileChatMessage[] = record.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .map((m, idx) => {
      let text = '';
      let thinking = '';
      const attachments: NonNullable<MobileChatMessage['attachments']> = [];
      for (const block of m.blocks ?? []) {
        if (block.type === 'text') {
          text += (text ? '\n' : '') + block.text;
        } else if (block.type === 'thinking') {
          thinking += (thinking ? '\n' : '') + block.thinking;
        } else if (block.type === 'image') {
          const validMime: ImageAttachmentMimeType =
            block.mimeType === 'image/png' ||
            block.mimeType === 'image/jpeg' ||
            block.mimeType === 'image/webp' ||
            block.mimeType === 'image/gif'
              ? block.mimeType
              : 'image/png';
          attachments.push({
            mimeType: validMime,
            dataBase64: block.dataBase64,
            ...(block.fileName ? { fileName: block.fileName } : {})
          });
        }
      }
      const ts = m.createdAt || record.agent.createdAt;
      return {
        id: m.id || `sync_msg_${idx}`,
        projectId: record.agent.projectId || GENERAL_WORKSPACE_PROJECT_ID,
        agentId: record.agent.agentId,
        runId: `sync_run_${record.agent.agentId}`,
        role: m.role as 'user' | 'assistant' | 'system',
        turn: m.turnIndex ?? idx + 1,
        text,
        ...(thinking ? { thinking } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
        modelId: record.agent.modelId,
        createdAt: ts,
        calibratedTsMs: ts
      };
    });

  const artifacts = rebuildSessionArtifacts(messages);
  const lastMsgAt = messages[messages.length - 1]?.createdAt ?? record.agent.createdAt;

  return {
    sessionId: record.agent.agentId,
    title: record.agent.displayName || 'Synced Session',
    modelId: record.agent.modelId || 'deepseek-reasoner',
    reasoningEffort: record.agent.reasoningEffort ?? 'default',
    messages,
    artifacts,
    createdAt: record.agent.createdAt,
    updatedAt: lastMsgAt,
    ...(record.agent.archivedAt !== undefined ? { archivedAt: record.agent.archivedAt } : {})
  };
}

export function sortDevicesOnlineFirst<T extends { online: boolean; lastSeenAt: number }>(
  list: readonly T[]
): T[] {
  return [...list].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return b.lastSeenAt - a.lastSeenAt;
  });
}

export function classifyMobileErrorCode(
  err: unknown,
  fallback: MobileUiErrorCode
): MobileUiErrorCode {
  if (err instanceof E2eeCryptoError) {
    return 'ERR_E2EE_PASSPHRASE';
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('forbidden') ||
    msg.includes('unauthorized') ||
    msg.includes('invalid_credentials') ||
    msg.includes('invalid api key') ||
    msg.includes('invalid_api_key') ||
    msg.includes('authentication')
  ) {
    return 'ERR_AUTH_FAILED';
  }
  if (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limited') ||
    msg.includes('too many requests') ||
    msg.includes('quota')
  ) {
    return 'ERR_RATE_LIMIT';
  }
  if (msg.includes('e2ee') || msg.includes('passphrase') || msg.includes('decrypt')) {
    return 'ERR_E2EE_PASSPHRASE';
  }
  if (msg.includes('relay is offline') || msg.includes('not connected')) {
    return 'ERR_HOST_OFFLINE';
  }
  if (msg.includes('lan ')) {
    return 'ERR_LAN_UNREACHABLE';
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timed out')) {
    return 'ERR_NETWORK';
  }
  return fallback;
}

export function selectActiveTargetKey(snapshot: MobileStoreSnapshot): string {
  if (snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
    return `${POCKET_DIRECT_NODE_ID}:${snapshot.activeStandaloneSessionId}`;
  }
  const hostCache = snapshot.hostWorkspaces[snapshot.selectedNodeId];
  const projId = hostCache?.selectedProjectId ?? 'default';
  const agentId = hostCache?.selectedAgentId ?? 'default';
  return `host:${snapshot.selectedNodeId}:${projId}:${agentId}`;
}

export function selectActiveStandaloneSession(
  snapshot: MobileStoreSnapshot
): StandaloneMobileSession | undefined {
  return (
    snapshot.standaloneSessions.find((s) => s.sessionId === snapshot.activeStandaloneSessionId) ??
    snapshot.standaloneSessions[0]
  );
}

export function selectHostDisplayName(snapshot: MobileStoreSnapshot, deviceId: string): string {
  const lan = snapshot.lanHosts.find((h) => h.deviceId === deviceId);
  if (lan?.name?.trim()) return lan.name.trim();
  const host = snapshot.hostDevices.find((h) => h.deviceId === deviceId);
  if (host?.name?.trim()) return host.name.trim();
  const acc = snapshot.accountDevices.find((d) => d.deviceId === deviceId);
  if (acc?.name?.trim()) return acc.name.trim();
  if (lan) return `${lan.host}:${lan.port}`;
  return deviceId;
}

export function selectIsTargetRunning(store: MobileStoreInternals, targetKey?: string): boolean {
  const key = targetKey ?? store.getActiveTargetKey();
  const { snapshot } = store;
  if (key.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
    const sessionId = key.slice(`${POCKET_DIRECT_NODE_ID}:`.length);
    return snapshot.activeDirectStreaming && snapshot.activeStandaloneSessionId === sessionId;
  }
  if (key.startsWith('host:')) {
    const parts = key.split(':');
    const deviceId = parts[1];
    const projectId = parts[2];
    const agentId = parts[3];
    if (!deviceId || !projectId || !agentId) return false;
    if (!store.isHostReachable(deviceId)) return false;
    const cache = snapshot.hostWorkspaces[deviceId];
    if (!cache) return false;
    const agent = (cache.agentsByProject[projectId] ?? []).find((a) => a.agentId === agentId);
    if (agent && (agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'AWAITING_APPROVAL')) {
      return true;
    }
    const msgs = cache.messagesByAgent[agentId] ?? [];
    return msgs.some((m) => Boolean(m.streaming));
  }
  return false;
}
