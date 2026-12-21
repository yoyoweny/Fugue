import type { DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type {
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudRelayFrame,
  EventEnvelope
} from '@fugue/protocol';

export interface MobileFetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type MobileFetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<MobileFetchResponseLike>;

export interface WebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface DesktopQrPairingPayload {
  serverUrl: string;
  pairingToken?: string;
  accessToken?: string;
  refreshToken?: string;
  targetDeviceId?: string;
  targetDeviceName?: string;
}

export interface ParsedLanPairingUri {
  host: string;
  port: number;
  token?: string;
  name?: string;
  deviceId?: string;
  protocol: 'http' | 'https';
}

export interface CloudApiClientOptions {
  serverUrl?: string;
  fetchImpl?: MobileFetchLike;
}

export type RelayConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface HostRelayClientOptions {
  deviceId: string;
  deviceName: string;
  platform: Extract<CloudDevicePlatform, 'ios' | 'android' | 'harmonyos'>;
  appVersion?: string;
  webSocketFactory?: WebSocketFactory;
  rpcTimeoutMs?: number;
  autoReconnect?: boolean;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  getE2eePassphrase?: () => string | undefined;
  getE2eeKdfSalt?: () => string | undefined;
  resolveE2eeKey?: (passphrase: string, kdfSaltBase64: string) => Promise<DerivedE2eeKeyMaterial>;
  encryptOutboundRpc?: boolean;
  onStateChange?: (state: RelayConnectionState, error?: string) => void;
  onPresenceUpdate?: (devices: CloudDeviceSummary[]) => void;
  onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  onHostE2eeState?: (sourceDeviceId: string, e2eeEnabled: boolean) => void;
  onEncryptedEventError?: (
    sourceDeviceId: string,
    reason: 'locked' | 'decrypt_failed',
    error?: Error
  ) => void;
  onSyncDelta?: (frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>) => void;
  onServerTimeSample?: (serverTimeMs: number) => void;
  onSyncUpdated?: (frame: {
    domain: string;
    revision: number;
    updatedAt: number;
    updatedByDeviceId: string;
  }) => void;
}

export interface LanEndpointTarget {
  host: string;
  port: number;
  token: string;
  protocol?: 'http' | 'https';
}

export interface LanDirectClientOptions {
  fetchImpl?: MobileFetchLike;
  now?: () => number;
}
