import { DEFAULT_CLOUD_SERVER_URL, PLACEHOLDER_CLOUD_SERVER_URL } from '../mobile-types';
import type { DesktopQrPairingPayload, ParsedLanPairingUri } from './types';

function normalizeSingleCloudUrlValue(rawValue: string): string {
  const stripped = rawValue.trim().replace(/\/+$/, '');
  if (!stripped) {
    return PLACEHOLDER_CLOUD_SERVER_URL;
  }
  if (stripped.startsWith('http://') || stripped.startsWith('https://')) {
    return stripped;
  }
  if (stripped.startsWith('ws://')) {
    return `http://${stripped.slice('ws://'.length)}`;
  }
  if (stripped.startsWith('wss://')) {
    return `https://${stripped.slice('wss://'.length)}`;
  }
  if (
    /^localhost(?::\d+)?(?:\/.*)?$/i.test(stripped) ||
    /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(stripped)
  ) {
    return `http://${stripped}`;
  }
  return `https://${stripped}`;
}

export function normalizeCloudServerUrl(serverUrl?: string): string {
  const trimmed = (serverUrl ?? '').trim();
  if (!trimmed) {
    return normalizeSingleCloudUrlValue(DEFAULT_CLOUD_SERVER_URL);
  }
  return normalizeSingleCloudUrlValue(trimmed);
}

export function toRelayWebSocketUrl(
  serverUrl: string,
  params: { accessToken?: string; deviceId: string }
): string {
  const base = normalizeCloudServerUrl(serverUrl);
  const wsBase = base.startsWith('https://')
    ? `wss://${base.slice('https://'.length)}`
    : base.startsWith('http://')
      ? `ws://${base.slice('http://'.length)}`
      : base.startsWith('wss://') || base.startsWith('ws://')
        ? base
        : `wss://${base}`;

  const query = new URLSearchParams();
  query.set('deviceId', params.deviceId);
  if (params.accessToken) {
    query.set('token', params.accessToken);
  }
  return `${wsBase}/v1/relay?${query.toString()}`;
}

export function computeReconnectDelayMs(
  attempt: number,
  baseMs = 800,
  maxMs = 20_000
): number {
  const safeAttempt = Math.max(0, Math.min(12, Math.floor(attempt)));
  return Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
}

export function parseDesktopPairingQr(rawQr: string): DesktopQrPairingPayload {
  const trimmed = rawQr.trim();
  if (!trimmed) {
    throw new Error('Empty QR pairing payload');
  }
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return {
      serverUrl: normalizeCloudServerUrl(
        typeof parsed.serverUrl === 'string' ? parsed.serverUrl : DEFAULT_CLOUD_SERVER_URL
      ),
      pairingToken: typeof parsed.pairingToken === 'string' ? parsed.pairingToken : undefined,
      accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : undefined,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      targetDeviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : undefined,
      targetDeviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined
    };
  }
  if (
    trimmed.startsWith('fugue://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  ) {
    const url = new URL(trimmed);
    const serverParam = url.searchParams.get('server') ?? url.searchParams.get('serverUrl');
    const inferredServer =
      serverParam ||
      (trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? `${url.protocol}//${url.host}`
        : DEFAULT_CLOUD_SERVER_URL);
    return {
      serverUrl: normalizeCloudServerUrl(inferredServer),
      pairingToken:
        url.searchParams.get('token') ?? url.searchParams.get('pairingToken') ?? undefined,
      accessToken: url.searchParams.get('accessToken') ?? undefined,
      targetDeviceId: url.searchParams.get('deviceId') ?? undefined,
      targetDeviceName: url.searchParams.get('deviceName') ?? undefined
    };
  }
  throw new Error('Unrecognized Fugue QR pairing code');
}

function parseValidatedPort(rawPort: string | number | undefined | null): number {
  const num = typeof rawPort === 'number' ? rawPort : Number.parseInt(String(rawPort ?? ''), 10);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('Invalid LAN daemon port (expected 1..65535)');
  }
  return num;
}

export function parseLanPairingUri(raw: string): ParsedLanPairingUri {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty LAN pairing URI');
  }

  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.qrPayload === 'string' && parsed.qrPayload.trim().startsWith('fugue://lan')) {
      return parseLanPairingUri(parsed.qrPayload);
    }
    const lanUrl = typeof parsed.lanUrl === 'string' ? parsed.lanUrl.trim() : '';
    let host = typeof parsed.host === 'string' ? parsed.host.trim() : '';
    let portRaw: string | number | undefined =
      typeof parsed.port === 'number' || typeof parsed.port === 'string'
        ? (parsed.port as number | string)
        : undefined;
    let protocol: 'http' | 'https' = 'http';
    if (lanUrl && (!host || portRaw === undefined)) {
      const parsedUrl = new URL(
        lanUrl.startsWith('http://') || lanUrl.startsWith('https://') ? lanUrl : `http://${lanUrl}`
      );
      host = host || parsedUrl.hostname;
      portRaw = portRaw ?? parsedUrl.port;
      protocol = parsedUrl.protocol === 'https:' ? 'https' : 'http';
    }
    if (!host) {
      throw new Error('LAN pairing JSON is missing host');
    }
    return {
      host,
      port: parseValidatedPort(portRaw),
      ...(typeof parsed.token === 'string' && parsed.token.trim()
        ? { token: parsed.token.trim() }
        : {}),
      ...(typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
        ? { name: parsed.deviceName.trim() }
        : typeof parsed.name === 'string' && parsed.name.trim()
          ? { name: parsed.name.trim() }
          : {}),
      ...(typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
        ? { deviceId: parsed.deviceId.trim() }
        : {}),
      protocol
    };
  }

  if (trimmed.toLowerCase().startsWith('fugue://lan')) {
    const url = new URL(trimmed);
    const embeddedUrl = url.searchParams.get('lanUrl') ?? url.searchParams.get('url');
    let host = (url.searchParams.get('host') ?? '').trim();
    let portStr = (url.searchParams.get('port') ?? '').trim();
    let protocol: 'http' | 'https' =
      url.searchParams.get('protocol') === 'https' ? 'https' : 'http';

    if (embeddedUrl && (!host || !portStr)) {
      const sub = new URL(
        embeddedUrl.startsWith('http://') || embeddedUrl.startsWith('https://')
          ? embeddedUrl
          : `http://${embeddedUrl}`
      );
      host = host || sub.hostname;
      portStr = portStr || sub.port;
      protocol = sub.protocol === 'https:' ? 'https' : protocol;
    }

    if (host && !portStr && host.includes(':') && !host.endsWith(']')) {
      const sub = new URL(`http://${host}`);
      host = sub.hostname;
      portStr = sub.port;
    }

    if (!host) {
      throw new Error('LAN pairing link is missing host parameter');
    }

    const token =
      (url.searchParams.get('token') ?? url.searchParams.get('daemonToken') ?? '').trim() ||
      undefined;
    const name =
      (url.searchParams.get('name') ?? url.searchParams.get('deviceName') ?? '').trim() ||
      undefined;
    const deviceId = (url.searchParams.get('deviceId') ?? '').trim() || undefined;

    return {
      host,
      port: parseValidatedPort(portStr),
      ...(token ? { token } : {}),
      ...(name ? { name } : {}),
      ...(deviceId ? { deviceId } : {}),
      protocol
    };
  }

  const normalizedHttp =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `http://${trimmed}`;
  const url = new URL(normalizedHttp);
  const host = url.hostname.trim();
  if (!host) {
    throw new Error('Invalid LAN host address');
  }
  const port = parseValidatedPort(url.port);
  const token =
    (url.searchParams.get('token') ?? url.searchParams.get('daemonToken') ?? '').trim() ||
    undefined;
  const name =
    (url.searchParams.get('name') ?? url.searchParams.get('deviceName') ?? '').trim() ||
    undefined;
  const deviceId = (url.searchParams.get('deviceId') ?? '').trim() || undefined;

  return {
    host,
    port,
    ...(token ? { token } : {}),
    ...(name ? { name } : {}),
    ...(deviceId ? { deviceId } : {}),
    protocol: url.protocol === 'https:' ? 'https' : 'http'
  };
}
