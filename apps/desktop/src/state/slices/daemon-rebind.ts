import { DaemonGatewayClient, type DaemonConnectionInfo } from '../../services/daemon-client';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export const connectionGenerationByCtx = new WeakMap<WorkbenchStoreContext, number>();

export function nextConnectionGeneration(ctx: WorkbenchStoreContext): number {
  const next = (connectionGenerationByCtx.get(ctx) ?? 0) + 1;
  connectionGenerationByCtx.set(ctx, next);
  return next;
}

/**
 * Rebinds `DaemonGatewayClient` and the global SSE stream to a restarted daemon's new
 * ephemeral port and token while preserving unsent drafts, active conversation, and UI state.
 */
export async function rebindDaemonConnection(
  ctx: WorkbenchStoreContext,
  connection: DaemonConnectionInfo
): Promise<void> {
  if (ctx.isDisposed()) return;
  const prevInfo = ctx.getState().daemonInfo;
  if (
    ctx.getState().connectionMode === 'live' &&
    ctx.getClient() &&
    prevInfo?.baseUrl === connection.baseUrl &&
    prevInfo?.daemonToken === connection.daemonToken &&
    prevInfo?.port === connection.port
  ) {
    return;
  }
  ctx.resetConnectionTransport();
  const gen = nextConnectionGeneration(ctx);
  const client = new DaemonGatewayClient({
    baseUrl: connection.baseUrl,
    daemonToken: connection.daemonToken
  });
  ctx.setClient(client);
  try {
    await client.ping();
    if (
      ctx.isDisposed() ||
      connectionGenerationByCtx.get(ctx) !== gen ||
      ctx.getClient() !== client
    ) {
      return;
    }
    const state = ctx.getState();
    const activeAgent = state.agents.find((a) => a.agentId === state.activeAgentId);
    const streamProjectId =
      activeAgent?.projectId || state.activeProjectId || GENERAL_PROJECT_ID;
    ctx.dismissSystemAlert('daemon-recovery');
    ctx.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      daemonInfo: connection,
      connectionNote: `Local engine authenticated on 127.0.0.1:${connection.port}`
    }));
    ctx.connectProjectStream(streamProjectId);
  } catch (err) {
    if (
      ctx.isDisposed() ||
      connectionGenerationByCtx.get(ctx) !== gen ||
      ctx.getClient() !== client
    ) {
      return;
    }
    const detail = err instanceof Error ? err.message : String(err);
    ctx.setClient(undefined);
    ctx.setState((prev) => ({
      ...prev,
      connectionMode: 'error',
      connectionNote: detail || 'Failed to reconnect to local Fugue engine.',
      streamStatus: 'error'
    }));
    ctx.upsertSystemAlert({
      id: 'daemon-recovery',
      kind: 'daemon-recovery',
      detail,
      createdAt: Date.now()
    });
  }
}

export async function verifyOrRebindDaemonConnection(ctx: WorkbenchStoreContext): Promise<void> {
  if (ctx.isDisposed() || typeof window === 'undefined') return;
  const bridge = window.fugueDesktop;
  if (!bridge?.getDaemonConnection) return;
  try {
    const latest = await bridge.getDaemonConnection();
    if (ctx.isDisposed() || !latest?.baseUrl || !latest?.daemonToken) return;
    await rebindDaemonConnection(ctx, latest);
  } catch (err) {
    if (ctx.isDisposed()) return;
    const detail = err instanceof Error ? err.message : String(err);
    ctx.upsertSystemAlert({
      id: 'daemon-recovery',
      kind: 'daemon-recovery',
      detail,
      createdAt: Date.now()
    });
  }
}
