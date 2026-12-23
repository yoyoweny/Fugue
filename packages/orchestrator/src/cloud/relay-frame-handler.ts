import type { CloudDeviceSummary, CloudRelayFrame, EventEnvelope } from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import { decryptE2eeEnvelope, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { normalizeRemoteDeviceSummary } from './http-client.js';
import type { CloudStateStore } from './state-store.js';
import {
  BLOCKED_RELAY_RPC_METHODS,
  BLOCKED_RELAY_RPC_PREFIXES,
  E2EE_REQUIRED_RELAY_METHODS,
  isRecord,
  type UnlockedE2eeState
} from './types.js';

const PLAINTEXT_DISCOVERY_RELAY_METHODS = new Set<string>(['project.list']);

export interface PendingRemoteRpcEntry {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  encrypted?: boolean;
}

export interface RelayFrameHandlerContext {
  isClosed?: () => boolean;
  stateStore: CloudStateStore;
  nowFn: () => number;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  sendRelayFrame: (frame: CloudRelayFrame) => void;
  setRemoteDevices: (devices: CloudDeviceSummary[]) => void;
  handleSyncDeltaFrame: (frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>) => void;
  pendingRemoteRpcs: Map<string, PendingRemoteRpcEntry>;
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  getDispatchLocalRpc: () =>
    | ((method: string, params: Record<string, unknown>) => Promise<unknown>)
    | undefined;
}

export function buildOutboundRelayEventFrame(params: {
  envelope: EventEnvelope;
  deviceId: string;
  unlocked?: UnlockedE2eeState;
  calibratedNowMs: number;
}): CloudRelayFrame {
  if (params.unlocked) {
    return {
      type: 'relay.event',
      sourceDeviceId: params.deviceId,
      encryptedPayload: encryptE2eeEnvelope({
        payload: params.envelope,
        key: params.unlocked.key,
        kdfSaltBase64: params.unlocked.kdfSaltBase64,
        keyFingerprint: params.unlocked.keyFingerprint,
        revision: 1,
        deviceId: params.deviceId,
        now: params.calibratedNowMs
      })
    };
  }
  return {
    type: 'relay.event',
    sourceDeviceId: params.deviceId,
    envelope: params.envelope
  };
}

export async function handleIncomingRelayFrame(
  ctx: RelayFrameHandlerContext,
  rawJson: string
): Promise<void> {
  let frame: CloudRelayFrame;
  try {
    frame = JSON.parse(rawJson) as CloudRelayFrame;
  } catch {
    return;
  }
  if (!isRecord(frame) || typeof frame.type !== 'string') {
    return;
  }

  const deviceId = ctx.stateStore.getDeviceId();
  const isE2eeStillValid = (expectedFp?: string): boolean => {
    if (ctx.isClosed?.()) return false;
    if (!expectedFp) return true;
    const cur = ctx.getUnlockedE2ee();
    return Boolean(cur && cur.keyFingerprint === expectedFp);
  };

  if (frame.type === 'relay.ping') {
    if (typeof frame.serverTimeMs === 'number') {
      ctx.stateStore.updateClockOffsetFromServerTime(frame.serverTimeMs);
    }
    try {
      ctx.sendRelayFrame({
        type: 'relay.pong',
        ts: frame.ts,
        serverTimeMs: ctx.stateStore.calibratedNowMs()
      });
    } catch {
      // Ignore
    }
    return;
  }

  if (frame.type === 'relay.pong') {
    if (typeof frame.serverTimeMs === 'number') {
      const now = ctx.nowFn();
      const midpoint =
        typeof frame.ts === 'number' && frame.ts > 0 && frame.ts <= now
          ? frame.ts + (now - frame.ts) / 2
          : now;
      ctx.stateStore.updateClockOffsetFromServerTime(frame.serverTimeMs, midpoint);
    }
    return;
  }

  if (frame.type === 'relay.presence') {
    if (Array.isArray(frame.devices)) {
      ctx.setRemoteDevices(
        frame.devices
          .map(normalizeRemoteDeviceSummary)
          .filter((d): d is CloudDeviceSummary => d !== undefined)
      );
    }
    return;
  }

  if (frame.type === 'sync.delta') {
    ctx.handleSyncDeltaFrame(frame);
    return;
  }

  if (frame.type === 'relay.rpc_response') {
    if (frame.targetDeviceId && frame.targetDeviceId !== deviceId) {
      return;
    }
    const pending = ctx.pendingRemoteRpcs.get(frame.requestId);
    if (!pending) {
      return;
    }
    ctx.pendingRemoteRpcs.delete(frame.requestId);
    clearTimeout(pending.timer);

    const unlocked = ctx.getUnlockedE2ee();
    if (frame.encryptedPayload) {
      const expectedFp = unlocked?.keyFingerprint;
      try {
        const decrypted = await decryptE2eeEnvelope<{
          ok: boolean;
          result?: unknown;
          error?: { code: number; message: string };
        }>({
          envelope: frame.encryptedPayload,
          ...(unlocked
            ? { passphrase: unlocked.passphrase, cachedKey: { key: unlocked.key, kdfSaltBase64: unlocked.kdfSaltBase64 } }
            : {})
        });
        if (!isE2eeStillValid(expectedFp)) {
          pending.reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay session closed or locked during response decrypt.'));
          return;
        }
        if (!decrypted.payload.ok) {
          pending.reject(new OrchestratorValidationError(decrypted.payload.error?.message ?? 'Remote Host Node RPC failed.'));
          return;
        }
        pending.resolve(decrypted.payload.result);
      } catch (err) {
        if (!isE2eeStillValid(expectedFp)) {
          pending.reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay session closed or locked during response decrypt.'));
          return;
        }
        pending.reject(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    }

    if (!frame.ok) {
      pending.reject(
        new OrchestratorValidationError(frame.error?.message ?? 'Remote Host Node RPC failed.')
      );
      return;
    }
    if (pending.encrypted) {
      pending.reject(
        new OrchestratorValidationError(
          'E2EE_REQUIRED: remote host returned an unencrypted response to an encrypted request.'
        )
      );
      return;
    }
    pending.resolve(frame.result);
    return;
  }

  if (frame.type === 'relay.event') {
    if (frame.sourceDeviceId === deviceId) {
      return;
    }
    if (frame.targetDeviceId && frame.targetDeviceId !== deviceId) {
      return;
    }
    const unlocked = ctx.getUnlockedE2ee();
    const expectedFp = frame.encryptedPayload ? unlocked?.keyFingerprint : undefined;
    let envelope: EventEnvelope | undefined;
    if (frame.encryptedPayload) {
      if (!unlocked) return;
      try {
        const decrypted = await decryptE2eeEnvelope<EventEnvelope | { envelope?: EventEnvelope }>({
          envelope: frame.encryptedPayload,
          passphrase: unlocked.passphrase,
          cachedKey: { key: unlocked.key, kdfSaltBase64: unlocked.kdfSaltBase64 }
        });
        if (!isE2eeStillValid(expectedFp)) return;
        const unwrapped = decrypted.payload;
        envelope =
          isRecord(unwrapped) && isRecord((unwrapped as { envelope?: unknown }).envelope)
            ? (unwrapped as { envelope: EventEnvelope }).envelope
            : (unwrapped as EventEnvelope);
      } catch {
        return;
      }
    } else if (!unlocked) {
      envelope = frame.envelope;
    } else {
      return;
    }
    if (envelope && isE2eeStillValid(expectedFp)) {
      ctx.onRemoteRelayEvent?.(frame.sourceDeviceId, envelope);
    }
    return;
  }

  if (frame.type === 'relay.rpc_request') {
    if (frame.targetDeviceId !== deviceId) {
      return;
    }
    const unlocked = ctx.getUnlockedE2ee();
    const expectedFp = frame.encryptedPayload ? unlocked?.keyFingerprint : undefined;
    const isHostRpcAuthorized = (): boolean =>
      isE2eeStillValid(expectedFp) && ctx.stateStore.isHostRelayEnabled();
    const sendResponse = (payload: {
      ok: boolean;
      result?: unknown;
      error?: { code: number; message: string };
    }): void => {
      if (ctx.isClosed?.()) return;
      try {
        if (frame.encryptedPayload && unlocked) {
          if (!isE2eeStillValid(expectedFp)) return;
          ctx.sendRelayFrame({
            type: 'relay.rpc_response',
            requestId: frame.requestId,
            sourceDeviceId: deviceId,
            targetDeviceId: frame.sourceDeviceId,
            ok: payload.ok,
            e2eeEnabled: true,
            encryptedPayload: encryptE2eeEnvelope({
              payload,
              key: unlocked.key,
              kdfSaltBase64: unlocked.kdfSaltBase64,
              keyFingerprint: unlocked.keyFingerprint,
              revision: 1,
              deviceId,
              now: ctx.stateStore.calibratedNowMs()
            })
          });
          return;
        }
        ctx.sendRelayFrame({
          type: 'relay.rpc_response',
          requestId: frame.requestId,
          sourceDeviceId: deviceId,
          targetDeviceId: frame.sourceDeviceId,
          ok: payload.ok,
          e2eeEnabled: Boolean(unlocked),
          ...(payload.result !== undefined ? { result: payload.result } : {}),
          ...(payload.error !== undefined ? { error: payload.error } : {})
        });
      } catch {
        // Ignore send errors on closed socket.
      }
    };

    const dispatchLocalRpc = ctx.getDispatchLocalRpc();
    if (!ctx.stateStore.isHostRelayEnabled() || !dispatchLocalRpc) {
      sendResponse({
        ok: false,
        error: {
          code: -32001,
          message: 'Host Node remote relay is disabled on this desktop.'
        }
      });
      return;
    }

    let method: unknown = frame.method;
    let rpcParams: Record<string, unknown> = isRecord(frame.params) ? frame.params : {};

    if (frame.encryptedPayload) {
      if (!unlocked) {
        sendResponse({
          ok: false,
          error: {
            code: -32002,
            message: 'E2EE_LOCKED: Target Host Node has not unlocked E2EE sync yet.'
          }
        });
        return;
      }
      try {
        const decrypted = await decryptE2eeEnvelope<{ method?: unknown; params?: unknown }>({
          envelope: frame.encryptedPayload,
          passphrase: unlocked.passphrase,
          cachedKey: { key: unlocked.key, kdfSaltBase64: unlocked.kdfSaltBase64 }
        });
        if (!isHostRpcAuthorized()) return;
        method = decrypted.payload?.method;
        rpcParams = isRecord(decrypted.payload?.params) ? decrypted.payload.params : {};
      } catch (err) {
        if (!isHostRpcAuthorized()) return;
        sendResponse({ ok: false, error: { code: -32003, message: err instanceof Error ? err.message : String(err) } });
        return;
      }
    }

    if (typeof method !== 'string' || method.trim().length === 0) {
      sendResponse({
        ok: false,
        error: {
          code: -32600,
          message: 'Invalid relay RPC method: expected a non-empty string.'
        }
      });
      return;
    }
    const cleanMethod = method.trim();

    if (
      !frame.encryptedPayload &&
      (E2EE_REQUIRED_RELAY_METHODS.has(cleanMethod) ||
        (unlocked && !PLAINTEXT_DISCOVERY_RELAY_METHODS.has(cleanMethod)))
    ) {
      sendResponse({
        ok: false,
        error: {
          code: -32004,
          message: 'E2EE_REQUIRED: Target Host Node requires end-to-end encrypted relay requests.'
        }
      });
      return;
    }

    if (
      BLOCKED_RELAY_RPC_METHODS.has(cleanMethod) ||
      BLOCKED_RELAY_RPC_PREFIXES.some((prefix) => cleanMethod.startsWith(prefix))
    ) {
      sendResponse({
        ok: false,
        error: {
          code: -32601,
          message: `RPC method "${cleanMethod}" is restricted from remote relay execution.`
        }
      });
      return;
    }

    if (!isHostRpcAuthorized()) return;
    try {
      const result = await dispatchLocalRpc(cleanMethod, rpcParams);
      if (!isHostRpcAuthorized()) return;
      sendResponse({ ok: true, result });
    } catch (err) {
      if (!isHostRpcAuthorized()) return;
      sendResponse({ ok: false, error: { code: -32000, message: err instanceof Error ? err.message : String(err) } });
    }
  }
}
