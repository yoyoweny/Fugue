import type {
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import type { WorkbenchStoreContext } from './context';
import { selectAgent } from './sessions-slice';

export function insertComposerChip(
  ctx: WorkbenchStoreContext,
  agentId: string,
  chip: { peerAgentId?: string; workspaceFilePath?: string; quoteText?: string }
): void {
  const cleanId = agentId.trim() || ctx.getState().activeAgentId || '__draft__';
  if (!chip.peerAgentId && !chip.workspaceFilePath && !chip.quoteText) {
    return;
  }
  const nonce = ctx.nextComposerInsertNonce();
  ctx.setState((prev) => ({
    ...prev,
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
