import type {
  CloudDeviceSummary,
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import { formatEngineLabel } from '../../i18n';
import { setRemoteExecutionTarget } from './cloud-remote-relay';
import { syncCloudNow } from './cloud-sync-slice';
import type { WorkbenchStoreContext } from './context';
import { selectAgent } from './sessions-slice';

export function insertComposerChip(
  ctx: WorkbenchStoreContext,
  agentId: string,
  chip: { peerAgentId?: string; workspaceFilePath?: string; quoteText?: string }
): void {
  if (!chip.peerAgentId && !chip.workspaceFilePath && !chip.quoteText) {
    return;
  }
  const initialState = ctx.getState();
  const resolvedAgentId = agentId.trim() || initialState.activeAgentId;
  let cleanId = resolvedAgentId || '__draft__';
  if (!resolvedAgentId && !initialState.newChatDraft) {
    ctx.startNewChatDraft(null);
    cleanId = '__draft__';
  }
  const nonce = ctx.nextComposerInsertNonce();
  ctx.setState((prev) => ({
    ...prev,
    activeMainView: 'chat',
    activeTab: 'chat',
    composerFocusNonce: prev.composerFocusNonce + 1,
    pendingComposerInsert: {
      agentId: cleanId,
      text: '',
      nonce,
      mode: 'chip',
      ...(chip.peerAgentId ? { peerAgentId: chip.peerAgentId } : {}),
      ...(chip.workspaceFilePath ? { workspaceFilePath: chip.workspaceFilePath } : {}),
      ...(chip.quoteText ? { quoteText: chip.quoteText } : {})
    }
  }));
}

export async function takeOverRemoteDevice(
  ctx: WorkbenchStoreContext,
  device: CloudDeviceSummary
): Promise<boolean> {
  if (ctx.isDisposed()) return false;
  const state = ctx.getState();
  if (!state.cloudStatus.loggedIn) {
    return false;
  }
  void syncCloudNow(ctx).catch(() => undefined);

  const latest = ctx.getState();
  let composerKey = latest.activeAgentId
    ? `agent:${latest.activeAgentId}`
    : latest.newChatDraft
      ? latest.newChatDraft.projectId
        ? `draft:project:${latest.newChatDraft.projectId}`
        : 'draft:standalone'
      : '';
  if (!composerKey) {
    ctx.startNewChatDraft(null);
    composerKey = 'draft:standalone';
  }

  const primaryEngine = device.engines.find((e) => e.available) ?? device.engines[0];
  const engineType = primaryEngine?.engineType ?? 'native';
  const modelId = primaryEngine?.modelId?.trim() || (engineType === 'native' ? 'default' : engineType);
  const locale = ctx.preferChineseLocale() ? 'zh-CN' : 'en';
  const displayName = primaryEngine?.displayName || formatEngineLabel(engineType, locale);

  setRemoteExecutionTarget(ctx, composerKey, {
    deviceId: device.deviceId,
    deviceName: device.name,
    engineType,
    modelId,
    displayName
  });
  dismissRelayDevice(ctx, device.deviceId);
  ctx.setState((prev) => ({
    ...prev,
    activeMainView: 'chat',
    activeTab: 'chat',
    composerFocusNonce: prev.composerFocusNonce + 1,
    statusBanner: ctx.preferChineseLocale()
      ? `已接管 ${device.name} · ${displayName}，正在同步最新对话记录。`
      : `Took over ${device.name} · ${displayName} and synced latest session state.`
  }));
  return true;
}

export function jumpToPeerAgent(ctx: WorkbenchStoreContext, peerAgentId: string): void {
  const state = ctx.getState();
  const fromAgent = state.agents.find((a) => a.agentId === state.activeAgentId);
  const toAgent = state.agents.find((a) => a.agentId === peerAgentId);
  if (!toAgent) {
    return;
  }
  selectAgent(ctx, peerAgentId);
  if (fromAgent && fromAgent.agentId !== toAgent.agentId) {
    ctx.setState((prev) => ({
      ...prev,
      lastPeerJumpBack: {
        fromAgentId: fromAgent.agentId,
        fromDisplayName: fromAgent.displayName,
        toAgentId: toAgent.agentId
      }
    }));
  }
}

export function dismissPeerJumpBack(ctx: WorkbenchStoreContext): void {
  ctx.setState((prev) => (prev.lastPeerJumpBack ? { ...prev, lastPeerJumpBack: null } : prev));
}

export function dismissRelayDevice(ctx: WorkbenchStoreContext, deviceId: string): void {
  const clean = deviceId.trim();
  if (!clean) {
    return;
  }
  ctx.setState((prev) =>
    prev.dismissedRelayDeviceIds.includes(clean)
      ? prev
      : { ...prev, dismissedRelayDeviceIds: [...prev.dismissedRelayDeviceIds, clean] }
  );
}

export async function getSystemStorageStats(
  ctx: WorkbenchStoreContext
): Promise<SystemStorageStatsRpcResult> {
  const client = ctx.getClient();
  if (ctx.getState().connectionMode === 'live' && client) {
    return client.getStorageStats();
  }
  return {
    dataDirPath: '~/.fugue-demo',
    dbBytes: 4_820_000,
    walBytes: 262_144,
    freelistBytes: 131_072,
    autoVacuumMode: 'INCREMENTAL',
    artifactsBytes: 1_940_000,
    logsBytes: 512_000,
    totalReclaimableBytes: 2_583_072,
    totalBytes: 7_534_144
  };
}

export async function clearSystemSafeCaches(
  ctx: WorkbenchStoreContext
): Promise<SystemClearCachesRpcResult> {
  const client = ctx.getClient();
  if (ctx.getState().connectionMode === 'live' && client) {
    return client.clearCaches();
  }
  const before = await getSystemStorageStats(ctx);
  return {
    ok: true,
    freedBytes: 2_452_000,
    reclaimedArtifactsCount: 11,
    reclaimedLogFilesCount: 3,
    stats: {
      ...before,
      artifactsBytes: 0,
      logsBytes: 0,
      freelistBytes: 0,
      totalReclaimableBytes: 0,
      totalBytes: before.dbBytes + before.walBytes
    }
  };
}
