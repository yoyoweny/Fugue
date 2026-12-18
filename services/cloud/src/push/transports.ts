import http2 from 'node:http2';
import { signRs256Jwt } from '../jwt-tokens.js';
import type {
  CloudFetchLike,
  CloudPushNotification,
  FcmPushConfig,
  PushDeliveryResult,
  StoredPushToken
} from '../types.js';
import { buildExpoPayload, buildFcmPayload } from './payloads.js';

export type ApnsTransport = (params: {
  authority: string;
  deviceToken: string;
  bearerJwt: string;
  topic: string;
  payloadJson: string;
}) => Promise<{ statusCode: number; body: string }>;

export async function defaultApnsHttp2Transport(params: {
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

export async function fetchFcmOAuthToken(
  fetchImpl: CloudFetchLike,
  fcm: FcmPushConfig,
  now: number
): Promise<{ token: string; expiresAtMs: number }> {
  if (!fcm.clientEmail || !fcm.privateKeyPem) {
    throw new Error('FCM service account credentials are not configured');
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

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    }).toString(),
    signal: AbortSignal.timeout(10_000)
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
  return {
    token: json.access_token,
    expiresAtMs: now + expiresInSec * 1000
  };
}

export async function postFcmMessage(params: {
  fetchImpl: CloudFetchLike;
  projectId: string;
  accessToken: string;
  target: StoredPushToken;
  notification: CloudPushNotification;
}): Promise<PushDeliveryResult> {
  const res = await params.fetchImpl(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.projectId)}/messages:send`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`
      },
      body: JSON.stringify(buildFcmPayload(params.target.token, params.notification)),
      signal: AbortSignal.timeout(10_000)
    }
  );
  return {
    ok: res.ok,
    provider: 'fcm',
    deviceId: params.target.deviceId,
    statusCode: res.status,
    ...(!res.ok ? { error: await res.text().catch(() => '') } : {})
  };
}

export async function postExpoMessage(params: {
  fetchImpl: CloudFetchLike;
  accessToken?: string;
  target: StoredPushToken;
  notification: CloudPushNotification;
}): Promise<PushDeliveryResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (params.accessToken) {
    headers.Authorization = `Bearer ${params.accessToken}`;
  }
  const res = await params.fetchImpl('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers,
    body: JSON.stringify(buildExpoPayload(params.target.token, params.notification)),
    signal: AbortSignal.timeout(10_000)
  });
  return {
    ok: res.ok,
    provider: 'expo',
    deviceId: params.target.deviceId,
    statusCode: res.status,
    ...(!res.ok ? { error: await res.text().catch(() => '') } : {})
  };
}
