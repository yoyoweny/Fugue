import type { DaemonHandshakeBeacon, EventEnvelope } from '@consumagent/protocol';

export interface DesktopGatewayConnectionConfig {
  beacon: DaemonHandshakeBeacon;
  daemonToken: string;
}

export type EnvelopeSubscriber = (envelope: EventEnvelope) => void;
