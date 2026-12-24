import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CloudLanPairingInfo, DaemonHandshakeBeacon } from '@fugue/protocol';
import { detectPrimaryLanIpv4 } from '../cloud-connector.js';
import { MCP_MEMORY_HTTP_PATH } from '../mcp-memory/protocol-handler.js';
import { GatewayAuthGuard, writeJson } from './auth-guard.js';
import type { GatewayRpcRouter } from './router.js';
import type { GatewaySseHub } from './sse-hub.js';
import type { StartedDaemonGateway } from './types.js';

export interface GatewayHttpServerOptions {
  daemonToken: string;
  requestedPort: number;
  allowLanAccess?: boolean | (() => boolean);
  lanHostOverride?: string;
  beaconWriter?: (jsonLine: string) => void;
  emitBeaconToStdout: boolean;
  allowedOrigins: Set<string>;
  requireOriginHeader: boolean;
  router: GatewayRpcRouter;
  sseHub: GatewaySseHub;
  mcpMemoryHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  onBeforeStart: () => void;
  onStop: () => void;
}

export class GatewayHttpServer {
  private readonly opts: GatewayHttpServerOptions;
  private readonly authGuard: GatewayAuthGuard;

  private server: Server | undefined;
  private boundPort: number | undefined;
  private lanServer: Server | undefined;
  private lanBoundHost: string | undefined;
  private lanBoundPort: number | undefined;

  constructor(opts: GatewayHttpServerOptions) {
    this.opts = opts;
    this.authGuard = new GatewayAuthGuard({
      daemonToken: opts.daemonToken,
      allowedOrigins: opts.allowedOrigins,
      requireOriginHeader: opts.requireOriginHeader,
      isLanAccessAllowed: () => this.isLanAccessAllowed(),
      getBoundPorts: () => ({
        boundPort: this.boundPort,
        lanBoundPort: this.lanBoundPort
      })
    });
  }

  get port(): number | undefined {
    return this.boundPort;
  }

  isLanAccessAllowed(): boolean {
    if (typeof this.opts.allowLanAccess === 'function') {
      return Boolean(this.opts.allowLanAccess());
    }
    return Boolean(this.opts.allowLanAccess);
  }

  getLanPairingInfo(deviceName = 'Fugue Desktop'): CloudLanPairingInfo | undefined {
    if (this.boundPort === undefined || !this.isLanAccessAllowed()) {
      return undefined;
    }
    const host = this.lanBoundHost ?? this.opts.lanHostOverride ?? detectPrimaryLanIpv4();
    if (!host) {
      return undefined;
    }
    const port = this.lanBoundPort ?? this.boundPort;
    const cleanName = deviceName.trim() || 'Fugue Desktop';
    return {
      lanUrl: `http://${host}:${port}`,
      qrPayload: `fugue://lan?host=${encodeURIComponent(host)}&port=${port}&token=${encodeURIComponent(this.opts.daemonToken)}&name=${encodeURIComponent(cleanName)}`,
      host,
      port,
      deviceName: cleanName
    };
  }

  private async closeLanServer(): Promise<void> {
    const lanSrv = this.lanServer;
    this.lanServer = undefined;
    this.lanBoundHost = undefined;
    this.lanBoundPort = undefined;
    if (!lanSrv) {
      return;
    }
    await new Promise<void>((resolveClose) => {
      lanSrv.close(() => {
        resolveClose();
      });
      lanSrv.closeAllConnections();
    });
  }

  async syncLanListener(): Promise<void> {
    if (!this.server || this.boundPort === undefined) {
      return;
    }
    if (!this.isLanAccessAllowed()) {
      await this.closeLanServer();
      return;
    }
    const targetHost = this.opts.lanHostOverride ?? detectPrimaryLanIpv4();
    if (!targetHost) {
      await this.closeLanServer();
      return;
    }
    if (targetHost === '127.0.0.1') {
      await this.closeLanServer();
      this.lanBoundHost = '127.0.0.1';
      this.lanBoundPort = this.boundPort;
      return;
    }
    if (this.lanServer && this.lanBoundHost === targetHost && this.lanBoundPort !== undefined) {
      return;
    }

    await this.closeLanServer();

    const tryBindPort = (portToTry: number): Promise<number> =>
      new Promise<number>((resolvePort, rejectBind) => {
        const candidate = createServer((req, res) => {
          void this.handleRequest(req, res, true).catch((err) => {
            this.handleUnhandledRequestError(res, err);
          });
        });
        // Prevent Node 22's default 5-min requestTimeout from aborting slow-network managed ACP installs/updates.
        candidate.requestTimeout = 0;
        candidate.headersTimeout = 60_000;
        candidate.once('error', (err) => {
          rejectBind(err);
        });
        candidate.listen(portToTry, targetHost, () => {
          candidate.removeAllListeners('error');
          const addr = candidate.address();
          if (!addr || typeof addr === 'string') {
            candidate.close();
            rejectBind(new Error('Unexpected non-TCP LAN server address'));
            return;
          }
          this.lanServer = candidate;
          resolvePort((addr as AddressInfo).port);
        });
      });

    try {
      const bound = await tryBindPort(this.boundPort);
      this.lanBoundHost = targetHost;
      this.lanBoundPort = bound;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE') {
        try {
          const fallbackBound = await tryBindPort(0);
          this.lanBoundHost = targetHost;
          this.lanBoundPort = fallbackBound;
          return;
        } catch {
          // Fall through
        }
      }
      if (this.opts.lanHostOverride === targetHost) {
        this.lanBoundHost = targetHost;
        this.lanBoundPort = this.boundPort;
      }
    }
  }

  async start(): Promise<StartedDaemonGateway> {
    if (this.server && this.boundPort !== undefined) {
      const beacon: DaemonHandshakeBeacon = { port: this.boundPort, status: 'ready' };
      return {
        host: '127.0.0.1',
        port: this.boundPort,
        baseUrl: `http://127.0.0.1:${this.boundPort}`,
        token: this.opts.daemonToken,
        beacon
      };
    }

    this.server = createServer((req, res) => {
      void this.handleRequest(req, res, false).catch((err) => {
        this.handleUnhandledRequestError(res, err);
      });
    });
    // Prevent Node 22's default 5-min requestTimeout from aborting slow-network managed ACP installs/updates.
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60_000;

    this.opts.onBeforeStart();

    const port = await new Promise<number>((resolvePort, rejectStart) => {
      const srv = this.server;
      if (!srv) {
        rejectStart(new Error('HTTP server not initialized'));
        return;
      }
      srv.once('error', rejectStart);
      srv.listen(this.opts.requestedPort, '127.0.0.1', () => {
        srv.removeListener('error', rejectStart);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          rejectStart(new Error('Unexpected non-TCP server address'));
          return;
        }
        resolvePort((addr as AddressInfo).port);
      });
    });

    this.boundPort = port;
    await this.syncLanListener();
    const beacon: DaemonHandshakeBeacon = { port, status: 'ready' };
    const beaconLine = `${JSON.stringify(beacon)}\n`;

    if (this.opts.beaconWriter) {
      this.opts.beaconWriter(beaconLine);
    }
    if (this.opts.emitBeaconToStdout) {
      process.stdout.write(beaconLine);
    }

    return {
      host: '127.0.0.1',
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      token: this.opts.daemonToken,
      beacon
    };
  }

  async stop(): Promise<void> {
    this.opts.onStop();
    await this.closeLanServer();

    const srv = this.server;
    this.server = undefined;
    this.boundPort = undefined;

    if (!srv) {
      return;
    }

    await new Promise<void>((resolveClose) => {
      srv.close(() => {
        resolveClose();
      });
      srv.closeAllConnections();
    });
  }

  private handleUnhandledRequestError(res: ServerResponse, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    try {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        writeJson(res, 500, {
          error: 'INTERNAL_SERVER_ERROR',
          message: message || 'Unexpected local engine gateway error.'
        });
        return;
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch {
      try { res.destroy(); } catch { /* ignore */ }
    }
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    isLanListener = false
  ): Promise<void> {
    try {
      await this.dispatchRequest(req, res, isLanListener);
    } catch (err) {
      this.handleUnhandledRequestError(res, err);
    }
  }

  private async dispatchRequest(
    req: IncomingMessage,
    res: ServerResponse,
    isLanListener = false
  ): Promise<void> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      writeJson(res, 400, { error: 'BAD_REQUEST', message: 'Malformed request URL.' });
      return;
    }

    // Phase U3: Built-in `/mcp/memory` endpoint — strictly loopback-only, NEVER accessible via LAN
    // listener, NEVER accepts browser Origin headers, and ONLY accepts least-privilege mcpSessionToken.
    if (parsedUrl.pathname === MCP_MEMORY_HTTP_PATH) {
      if (isLanListener || !this.authGuard.isLoopbackRemoteSocket(req)) {
        writeJson(res, 403, {
          error: 'FORBIDDEN_LOOPBACK_ONLY',
          message: '/mcp/memory is strictly restricted to loopback (127.0.0.1).'
        });
        return;
      }
      if (!this.authGuard.validateLoopbackHostHeader(req)) {
        writeJson(res, 403, {
          error: 'FORBIDDEN_HOST',
          message: 'Invalid loopback Host header for /mcp/memory.'
        });
        return;
      }
      if (req.headers.origin !== undefined) {
        writeJson(res, 403, {
          error: 'FORBIDDEN_ORIGIN',
          message: 'Browser cross-origin requests are not permitted on /mcp/memory.'
        });
        return;
      }
      if (!this.opts.mcpMemoryHandler) {
        writeJson(res, 404, {
          error: 'NOT_FOUND',
          message: 'Built-in MCP session memory endpoint is not attached on this gateway.'
        });
        return;
      }
      await this.opts.mcpMemoryHandler(req, res);
      return;
    }

    if (!this.authGuard.isPermittedRemoteSocket(req)) {
      writeJson(res, 403, {
        error: 'FORBIDDEN_LAN_DISABLED',
        message: 'LAN remote access is not enabled on this local engine.'
      });
      return;
    }

    if (!this.authGuard.validateHostHeader(req)) {
      writeJson(res, 403, { error: 'FORBIDDEN_HOST', message: 'Invalid loopback Host header.' });
      return;
    }

    const originCheck = this.authGuard.validateOrigin(req);
    if (!originCheck.ok) {
      writeJson(res, 403, {
        error: 'FORBIDDEN_ORIGIN',
        message: 'Origin is not permitted by local engine.'
      });
      return;
    }

    const corsHeaders = this.authGuard.buildCorsHeaders(originCheck.origin);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers':
          'Authorization, Content-Type, Last-Event-ID, X-Fugue-Project-Cursors',
        'Access-Control-Max-Age': '600'
      });
      res.end();
      return;
    }

    if (!this.authGuard.validateAuth(req)) {
      writeJson(
        res,
        403,
        {
          error: 'FORBIDDEN_TOKEN',
          message: 'Missing or invalid local engine Bearer token.'
        },
        corsHeaders
      );
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/health') {
      writeJson(
        res,
        200,
        {
          ok: true,
          status: 'ready',
          timestamp: Date.now()
        },
        corsHeaders
      );
      return;
    }

    if (req.method === 'POST' && parsedUrl.pathname === '/rpc') {
      await this.opts.router.handleRpcRequest(req, res, corsHeaders);
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/events') {
      await this.opts.sseHub.handleSseRequest(req, res, parsedUrl, corsHeaders);
      return;
    }

    writeJson(
      res,
      404,
      {
        error: 'NOT_FOUND',
        message: `Unsupported endpoint: ${req.method ?? 'UNKNOWN'} ${parsedUrl.pathname}`
      },
      corsHeaders
    );
  }
}
