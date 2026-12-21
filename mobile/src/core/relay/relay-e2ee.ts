import { decryptE2eeEnvelope, type DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type { CloudRelayFrame, E2eeEncryptedEnvelope, EventEnvelope } from '@fugue/protocol';

export interface PendingRelayRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  targetDeviceId: string;
  method: string;
  encrypted: boolean;
}

export type RelayE2eeKeyResolver = (
  passphrase: string,
  kdfSaltBase64: string
) => Promise<DerivedE2eeKeyMaterial>;

export async function resolveEncryptedRelayRpcResponse(
  frame: Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>,
  encryptedPayload: E2eeEncryptedEnvelope,
  pending: PendingRelayRpc,
  getPassphrase?: () => string | undefined,
  resolveE2eeKey?: RelayE2eeKeyResolver
): Promise<void> {
  try {
    const passphrase = getPassphrase?.();
    if (!passphrase) {
      throw new Error('Received E2EE relay frame before unlocking sync passphrase');
    }
    const cachedKey =
      resolveE2eeKey && encryptedPayload.kdfSaltBase64
        ? await resolveE2eeKey(passphrase, encryptedPayload.kdfSaltBase64)
        : undefined;
    if (getPassphrase?.() !== passphrase) {
      throw new Error('E2EE session locked or switched during relay key derivation');
    }
    const decrypted = await decryptE2eeEnvelope<{
      ok?: boolean;
      result?: unknown;
      error?: { code: number; message: string };
    }>(encryptedPayload, passphrase, cachedKey ? { cachedKey } : undefined);
    if (getPassphrase?.() !== passphrase) {
      throw new Error('E2EE session locked or switched during relay response decryption');
    }
    if (decrypted && typeof decrypted === 'object' && 'ok' in decrypted) {
      if (decrypted.ok === false) {
        pending.reject(new Error(decrypted.error?.message || `Remote RPC ${pending.method} failed`));
        return;
      }
      pending.resolve(decrypted.result);
      return;
    }
    if (!frame.ok) {
      pending.reject(new Error(frame.error?.message || `Remote RPC ${pending.method} failed`));
      return;
    }
    pending.resolve(decrypted);
  } catch (err) {
    pending.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

export async function dispatchEncryptedRelayEvent(
  sourceDeviceId: string,
  encryptedPayload: E2eeEncryptedEnvelope,
  getPassphrase?: () => string | undefined,
  onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void,
  onError?: (sourceDeviceId: string, reason: 'locked' | 'decrypt_failed', error?: Error) => void,
  resolveE2eeKey?: RelayE2eeKeyResolver
): Promise<void> {
  try {
    const passphrase = getPassphrase?.();
    if (!passphrase) {
      onError?.(sourceDeviceId, 'locked');
      return;
    }
    const cachedKey =
      resolveE2eeKey && encryptedPayload.kdfSaltBase64
        ? await resolveE2eeKey(passphrase, encryptedPayload.kdfSaltBase64)
        : undefined;
    if (getPassphrase?.() !== passphrase) {
      onError?.(sourceDeviceId, 'locked');
      return;
    }
    const rawEvt = await decryptE2eeEnvelope<EventEnvelope | { envelope?: EventEnvelope }>(
      encryptedPayload,
      passphrase,
      cachedKey ? { cachedKey } : undefined
    );
    if (getPassphrase?.() !== passphrase) {
      onError?.(sourceDeviceId, 'locked');
      return;
    }
    const envelope =
      rawEvt && typeof rawEvt === 'object' && 'envelope' in rawEvt && rawEvt.envelope
        ? rawEvt.envelope
        : (rawEvt as EventEnvelope | undefined);
    if (envelope) {
      onRemoteEvent?.(sourceDeviceId, envelope);
    }
  } catch (err) {
    onError?.(
      sourceDeviceId,
      'decrypt_failed',
      err instanceof Error ? err : new Error(String(err))
    );
  }
}

export function handleInboundRelayRpcResponse(
  frame: Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>,
  pending: PendingRelayRpc,
  getPassphrase?: () => string | undefined,
  resolveE2eeKey?: RelayE2eeKeyResolver
): void {
  if (frame.encryptedPayload) {
    void resolveEncryptedRelayRpcResponse(frame, frame.encryptedPayload, pending, getPassphrase, resolveE2eeKey);
    return;
  }
  if (!frame.ok) {
    pending.reject(new Error(frame.error?.message || `Remote RPC ${pending.method} failed`));
    return;
  }
  if (pending.encrypted) {
    pending.reject(new Error('E2EE_REQUIRED: remote host returned an unencrypted response to an encrypted request'));
    return;
  }
  pending.resolve(frame.result);
}

export function handleInboundRelayEvent(
  frame: Extract<CloudRelayFrame, { type: 'relay.event' }>,
  sourceDeclaresE2ee: boolean,
  options: {
    getPassphrase?: () => string | undefined;
    resolveE2eeKey?: RelayE2eeKeyResolver;
    onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
    onEncryptedEventError?: (sourceDeviceId: string, reason: 'locked' | 'decrypt_failed', error?: Error) => void;
  }
): void {
  if (frame.encryptedPayload) {
    void dispatchEncryptedRelayEvent(
      frame.sourceDeviceId,
      frame.encryptedPayload,
      options.getPassphrase,
      options.onRemoteEvent,
      options.onEncryptedEventError,
      options.resolveE2eeKey
    );
    return;
  }
  if (frame.envelope === undefined) return;
  const unlocked = Boolean(options.getPassphrase?.());
  if (unlocked || sourceDeclaresE2ee) {
    options.onEncryptedEventError?.(
      frame.sourceDeviceId,
      unlocked ? 'decrypt_failed' : 'locked',
      new Error('E2EE_REQUIRED: rejected unencrypted relay event')
    );
    return;
  }
  options.onRemoteEvent?.(frame.sourceDeviceId, frame.envelope);
}
