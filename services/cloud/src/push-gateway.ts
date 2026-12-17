import http2 from 'node:http2';
import type { EventEnvelope } from '@fugue/protocol';
import { signEs256Jwt, signRs256Jwt } from './jwt-tokens.js';
import type {
  CloudFetchLike,
  CloudPushNotification,
  CloudServerConfig,
  PushDeliveryResult,
  PushSender,
  StoredPushToken
} from './types.js';

export function buildPushNotificationForAgentEvent(params: {
  hostDeviceId: string;
  hostDeviceName: string;
  envelope: EventEnvelope;
}): CloudPushNotification | null {
  const { hostDeviceId, hostDeviceName, envelope } = params;
  const payload = envelope.payload;

  if (payload.type === 'run.finished') {
    const body =
      payload.status === 'completed'
        ? 'Agent run completed'
        : payload.status === 'aborted'
          ? 'Agent run was aborted'
          : payload.error
            ? `Agent run failed: ${payload.error.slice(0, 140)}`
            : 'Agent run failed';
    return {
      eventType: payload.type,
      title: `Fugue · ${hostDeviceName}`,
      body,
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        status: payload.status,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  if (payload.type === 'tool.approval_required') {
    return {
      eventType: payload.type,
      title: `Approval Needed · ${hostDeviceName}`,
      body: `Tool "${payload.toolName}" is waiting for your approval`,
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        callId: payload.callId,
        toolName: payload.toolName,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  if (payload.type === 'interaction.choice_requested') {
    return {
      eventType: payload.type,
      title: `Input Needed · ${hostDeviceName}`,
      body: payload.question.slice(0, 140),
      hostDeviceId,
      hostDeviceName,
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      data: {
        type: payload.type,
        callId: payload.callId,
        hostDeviceId,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId
      }
    };
  }

  return null;
}

export function buildApnsProviderToken(params: {
  teamId: string;
  keyId: string;
  privateKeyPem: string;
  nowMs?: number;
}): string {
  const iat = Math.floor((params.nowMs ?? Date.now()) / 1000);
  return signEs256Jwt({
    header: { kid: params.keyId },
    payload: {
      iss: params.teamId,
      iat
    },
    privateKeyPem: params.privateKeyPem
  });
}

export function buildApnsPayload(
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    aps: {
      alert: {
        title: notification.title,
        body: notification.body
      },
      sound: 'default',
      'interruption-level': 'time-sensitive'
    },
    fugue: notification.data
  };
}

export function buildFcmPayload(
  token: string,
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    message: {
      token,
      notification: {
        title: notification.title,
        body: notification.body
      },
      data: notification.data,
      android: {
        priority: 'HIGH'
      }
    }
  };
}

export function buildExpoPayload(
  token: string,
  notification: CloudPushNotification
): Record<string, unknown> {
  return {
    to: token,
    title: notification.title,
    body: notification.body,
    sound: 'default',
    priority: 'high',
    data: notification.data
  };
}

export type ApnsTransport = (params: {
  authority: string;
  deviceToken: string;
  bearerJwt: string;
  topic: string;
  payloadJson: string;
}) => Promise<{ statusCode: number; body: string }>;

async function defaultApnsHttp2Transport(params: {
  authority: string;
  deviceToken: string;
  bearerJwt: string;
  topic: string;
  payloadJson: string;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const client = http2.connect(params.authority);
    let settled = false;

    const cleanup = () => {
      try {
        client.close();
      } catch {
        // Ignore close errors.
      }
    };

    client.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${encodeURIComponent(params.deviceToken)}`,
      authorization: `bearer ${params.bearerJwt}`,
      'apns-topic': params.topic,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'content-type': 'application/json'
    });

    req.setTimeout(10_000, () => {
      if (!settled) {
        settled = true;
        req.close();
        cleanup();
        reject(new Error('APNs HTTP/2 request timed out'));
      }
    });

    let statusCode = 0;
    const chunks: Buffer[] = [];

    req.on('response', (headers) => {
      const rawStatus = headers[':status'];
      statusCode = typeof rawStatus === 'number' ? rawStatus : Number(rawStatus ?? 0);
    });
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve({
          statusCode,
          body: Buffer.concat(chunks).toString('utf8')
        });
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    req.end(params.payloadJson, 'utf8');
  });
}

export class DefaultPushGateway implements PushSender {
  private readonly config: CloudServerConfig;
  private readonly fetchImpl: CloudFetchLike;
  private readonly apnsTransport: ApnsTransport;

  private cachedApnsJwt?: { token: string; issuedAtMs: number };
  private cachedFcmAccessToken?: { token: string; expiresAtMs: number };

  constructor(
    config: CloudServerConfig,
    options: {
      fetchImpl?: CloudFetchLike;
      apnsTransport?: ApnsTransport;
    } = {}
  ) {
    this.config = config;
    this.fetchImpl =
      options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.apnsTransport = options.apnsTransport ?? defaultApnsHttp2Transport;
  }

  async send(
    target: StoredPushToken,
    notification: CloudPushNotification
  ): Promise<PushDeliveryResult> {
    try {
      if (target.pushProvider === 'apns') {
        return await this.sendApns(target, notification);
      }
      if (target.pushProvider === 'fcm') {
        return await this.sendFcm(target, notification);
      }
      if (target.pushProvider === 'pushkit') {
        return {
          ok: false,
          provider: 'pushkit',
          deviceId: target.deviceId,
          error: 'PushKit push is not configured on this server'
        };
      }
      if (target.pushProvider === 'expo') {
        return await this.sendExpo(target, notification);
      }
      return {
        ok: false,
        provider: target.pushProvider,
        deviceId: target.deviceId,
        error: `Unsupported push provider: ${String(target.pushProvider)}`
      };
    } catch (err) {
      return {
        ok: false,
        provider: target.pushProvider,
        deviceId: target.deviceId,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private getApnsJwt(): string {
    const apns = this.config.push.apns;
    if (!apns.teamId || !apns.keyId || !apns.privateKeyPem || !apns.bundleId) {
      throw new Error('APNs push credentials are not configured');
    }
    const now = Date.now();
    if (
      this.cachedApnsJwt &&
      now - this.cachedApnsJwt.issuedAtMs < 45 * 60 * 1000
    ) {
      return this.cachedApnsJwt.token;
    }
    const token = buildApnsProviderToken({
      teamId: apns.teamId,
      keyId: apns.keyId,
      privateKeyPem: apns.privateKeyPem,
      nowMs: now
    });
    this.cachedApnsJwt = { token, issuedAtMs: now };
    return token;
  }

  private async sendApns(
    target: StoredPushToken,
    notification: CloudPushNotification
  ): Promise<PushDeliveryResult> {
    const apns = this.config.push.apns;
    if (!apns.teamId || !apns.keyId || !apns.privateKeyPem || !apns.bundleId) {
      return {
        ok: false,
        provider: 'apns',
        deviceId: target.deviceId,
        error: 'APNs push is not configured on this server'
      };
    }

    const authority = apns.sandbox
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com';
    const bearerJwt = this.getApnsJwt();
    const res = await this.apnsTransport({
      authority,
      deviceToken: target.token,
      bearerJwt,
      topic: apns.bundleId,
      payloadJson: JSON.stringify(buildApnsPayload(notification))
    });

    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      provider: 'apns',
      deviceId: target.deviceId,
      statusCode: res.statusCode,
      ...(res.statusCode >= 300 && res.body ? { error: res.body } : {})
    };
  }

  private async getFcmAccessToken(): Promise<string> {
    const fcm = this.config.push.fcm;
    if (fcm.accessToken) {
      return fcm.accessToken;
    }
    if (!fcm.clientEmail || !fcm.privateKeyPem) {
      throw new Error('FCM service account credentials are not configured');
    }
    const now = Date.now();
    if (
      this.cachedFcmAccessToken &&
      this.cachedFcmAccessToken.expiresAtMs - 60_000 > now
    ) {
      return this.cachedFcmAccessToken.token;
    }

    const iat = Math.floor(now / 1000);
    const assertion = signRs256Jwt({
      payload: {
        iss: fcm.clientEmail,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat,
        exp: iat + 3600
      },
      privateKeyPem: fcm.privateKeyPem
    });

    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      }).toString()
    });
    if (!res.ok) {
      throw new Error(`FCM OAuth token exchange failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof json.access_token !== 'string' || !json.access_token) {
      throw new Error('FCM OAuth token response missing access_token');
    }
    const expiresInSec =
      typeof json.expires_in === 'number' ? json.expires_in : 3600;
    this.cachedFcmAccessToken = {
      token: json.access_token,
      expiresAtMs: now + expiresInSec * 1000
    };
    return json.access_token;
  }

  private async sendFcm(
    target: StoredPushToken,
    notification: CloudPushNotification
  ): Promise<PushDeliveryResult> {
    const fcm = this.config.push.fcm;
    if (!fcm.projectId || (!fcm.accessToken && (!fcm.clientEmail || !fcm.privateKeyPem))) {
      return {
        ok: false,
        provider: 'fcm',
        deviceId: target.deviceId,
        error: 'FCM push is not configured on this server'
      };
    }

    const accessToken = await this.getFcmAccessToken();
    const res = await this.fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcm.projectId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify(buildFcmPayload(target.token, notification))
      }
    );

    return {
      ok: res.ok,
      provider: 'fcm',
      deviceId: target.deviceId,
      statusCode: res.status,
      ...(!res.ok ? { error: await res.text().catch(() => '') } : {})
    };
  }

  private async sendExpo(
    target: StoredPushToken,
    notification: CloudPushNotification
  ): Promise<PushDeliveryResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (this.config.push.expo.accessToken) {
      headers.Authorization = `Bearer ${this.config.push.expo.accessToken}`;
    }

    const res = await this.fetchImpl('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(buildExpoPayload(target.token, notification))
    });

    return {
      ok: res.ok,
      provider: 'expo',
      deviceId: target.deviceId,
      statusCode: res.status,
      ...(!res.ok ? { error: await res.text().catch(() => '') } : {})
    };
  }
}
