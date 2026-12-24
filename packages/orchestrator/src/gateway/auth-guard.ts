import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPrivateLanIpv4 } from '../cloud-connector.js';

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost'
];

export function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = sha256Buffer(expected);
  const b = sha256Buffer(actual);
  return timingSafeEqual(a, b);
}

export function parseBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1];
}

export function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
    ...(extraHeaders ?? {})
  });
  res.end(payload);
}

export function readRequestBodyWithLimit(
  req: IncomingMessage,
  maxBodyBytes: number
): Promise<string> {
  return new Promise<string>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBodyBytes) {
        settled = true;
        req.pause();
        cleanup();
        rejectBody(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveBody(Buffer.concat(chunks).toString('utf8'));
    };

    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectBody(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

export interface GatewayAuthGuardConfig {
  daemonToken: string;
  allowedOrigins: Set<string>;
  requireOriginHeader: boolean;
  isLanAccessAllowed: () => boolean;
  getBoundPorts: () => { boundPort?: number; lanBoundPort?: number };
}

export class GatewayAuthGuard {
  private readonly cfg: GatewayAuthGuardConfig;

  constructor(cfg: GatewayAuthGuardConfig) {
    this.cfg = cfg;
  }

  validateOrigin(req: IncomingMessage): { ok: true; origin?: string } | { ok: false } {
    const rawOrigin = req.headers.origin;
    if (rawOrigin === undefined) {
      if (this.cfg.requireOriginHeader) {
        return { ok: false };
      }
      return { ok: true };
    }

    const origin = rawOrigin.trim();
    if (!origin || !this.cfg.allowedOrigins.has(origin)) {
      return { ok: false };
    }
    return { ok: true, origin };
  }

  isLoopbackRemoteSocket(req: IncomingMessage): boolean {
    const remote = req.socket?.remoteAddress?.trim();
    if (!remote) {
      return false;
    }
    return (
      remote === '127.0.0.1' ||
      remote === '::1' ||
      remote === '::ffff:127.0.0.1'
    );
  }

  isPermittedRemoteSocket(req: IncomingMessage): boolean {
    if (this.isLoopbackRemoteSocket(req)) {
      return true;
    }
    if (!this.cfg.isLanAccessAllowed()) {
      return false;
    }
    const remote = req.socket?.remoteAddress?.trim() ?? '';
    const ipv4 = remote.startsWith('::ffff:') ? remote.slice('::ffff:'.length) : remote;
    return isPrivateLanIpv4(ipv4);
  }

  /**
   * Strict loopback-only Host header validator for `/mcp/memory`.
   * Rejects LAN private IPv4 hosts, `lanBoundPort`, and arbitrary hostnames even when LAN access is enabled.
   */
  validateLoopbackHostHeader(req: IncomingMessage): boolean {
    const rawHost = req.headers.host;
    if (!rawHost) {
      return true;
    }
    const { boundPort } = this.cfg.getBoundPorts();
    const host = rawHost.trim().toLowerCase();
    const portSuffix = boundPort !== undefined ? `:${boundPort}` : '';
    return (
      host === `127.0.0.1${portSuffix}` ||
      host === `localhost${portSuffix}` ||
      host === `[::1]${portSuffix}` ||
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '[::1]'
    );
  }

  validateHostHeader(req: IncomingMessage): boolean {
    const rawHost = req.headers.host;
    if (!rawHost) {
      return true;
    }
    const { boundPort, lanBoundPort } = this.cfg.getBoundPorts();
    const host = rawHost.trim().toLowerCase();
    const portSuffix = boundPort !== undefined ? `:${boundPort}` : '';
    if (
      host === `127.0.0.1${portSuffix}` ||
      host === `localhost${portSuffix}` ||
      host === `[::1]${portSuffix}` ||
      host === '127.0.0.1' ||
      host === 'localhost'
    ) {
      return true;
    }

    if (this.cfg.isLanAccessAllowed()) {
      // Accept strictly IPv4 private LAN literals (never DNS domain names, preserving anti-DNS-rebinding).
      const colonIdx = host.lastIndexOf(':');
      const hostIp = colonIdx > 0 ? host.slice(0, colonIdx) : host;
      const hostPortRaw = colonIdx > 0 ? host.slice(colonIdx + 1) : undefined;
      if (isPrivateLanIpv4(hostIp)) {
        if (hostPortRaw === undefined) {
          return true;
        }
        const allowedPorts = new Set<string>();
        if (boundPort !== undefined) {
          allowedPorts.add(String(boundPort));
        }
        if (lanBoundPort !== undefined) {
          allowedPorts.add(String(lanBoundPort));
        }
        return allowedPorts.has(hostPortRaw);
      }
    }

    return false;
  }

  validateAuth(req: IncomingMessage): boolean {
    const candidate = parseBearerToken(req.headers.authorization);
    if (!candidate) {
      return false;
    }
    return constantTimeTokenEquals(this.cfg.daemonToken, candidate);
  }

  buildCorsHeaders(origin?: string): Record<string, string> {
    if (!origin) {
      return {};
    }
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin'
    };
  }
}
