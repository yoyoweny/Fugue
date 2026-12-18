import type {
  CloudDeviceEngineCapability,
  CloudDevicePlatform
} from '@fugue/protocol';
import type { NativeWebSocket } from '../ws-server.js';

export interface ConnectedDeviceSession {
  userId: string;
  ws: NativeWebSocket;
  deviceId?: string;
  name?: string;
  platform?: CloudDevicePlatform;
  isHostNode: boolean;
  activeRunCount: number;
  engines: CloudDeviceEngineCapability[];
  appVersion?: string;
  lastSeenAt: number;
  replaced: boolean;
  catchupAfterSeq?: number;
}

export interface CloudRelayHubOptions {
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  maxDevicesPerUser?: number;
  onPushError?: (err: unknown) => void;
}

export interface CloudRelayStats {
  activeUsers: number;
  connectedDevices: number;
  sseSubscribers: number;
}
