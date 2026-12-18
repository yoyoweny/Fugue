import type {
  CloudFetchLike,
  CloudPushNotification,
  CloudServerConfig,
  PushDeliveryResult,
  PushSender,
  StoredPushToken
} from './types.js';
import {
  buildApnsPayload,
  buildApnsProviderToken,
  buildExpoPayload,
  buildFcmPayload,
  buildPushNotificationForAgentEvent
} from './push/payloads.js';
import {
  type ApnsTransport,
  defaultApnsHttp2Transport,
  fetchFcmOAuthToken,
  postExpoMessage,
  postFcmMessage
} from './push/transports.js';

export {
  buildApnsPayload,
  buildApnsProviderToken,
  buildExpoPayload,
  buildFcmPayload,
  buildPushNotificationForAgentEvent,
  type ApnsTransport
};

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
        return await postExpoMessage({
          fetchImpl: this.fetchImpl,
          ...(this.config.push.expo.accessToken
            ? { accessToken: this.config.push.expo.accessToken }
            : {}),
          target,
          notification
        });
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
    const now = Date.now();
    if (
      this.cachedFcmAccessToken &&
      this.cachedFcmAccessToken.expiresAtMs - 60_000 > now
    ) {
      return this.cachedFcmAccessToken.token;
    }
    const refreshed = await fetchFcmOAuthToken(this.fetchImpl, fcm, now);
    this.cachedFcmAccessToken = refreshed;
    return refreshed.token;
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
    return postFcmMessage({
      fetchImpl: this.fetchImpl,
      projectId: fcm.projectId,
      accessToken,
      target,
      notification
    });
  }
}
