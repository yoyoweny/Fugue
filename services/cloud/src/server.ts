import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { loadCloudConfigFromEnv } from './config.js';
import { createDefaultEmailSender } from './email-sender.js';
import { handleCloudHttpRequest, handleCloudUpgrade } from './http-app.js';
import { DefaultOAuthVerifier } from './oauth-providers.js';
import { DefaultPushGateway } from './push-gateway.js';
import { CloudRelayHub } from './relay-hub.js';
import { CloudRouteContext } from './routes/context.js';
import { SqliteCloudStore } from './store.js';
import type {
  CloudServerConfig,
  CloudStore,
  EmailOtpSender,
  OAuthVerifier,
  PushSender
} from './types.js';

export type CloudServerConfigOverrides = Partial<
  Omit<CloudServerConfig, 'oauth' | 'email' | 'push' | 'tls'>
> & {
  oauth?: Partial<CloudServerConfig['oauth']>;
  email?: Partial<CloudServerConfig['email']>;
  push?: {
    apns?: Partial<CloudServerConfig['push']['apns']>;
    fcm?: Partial<CloudServerConfig['push']['fcm']>;
    expo?: Partial<CloudServerConfig['push']['expo']>;
  };
  tls?: CloudServerConfig['tls'];
};

export interface FugueCloudServerOptions {
  config?: CloudServerConfigOverrides;
  store?: CloudStore;
  oauthVerifier?: OAuthVerifier;
  emailSender?: EmailOtpSender;
  pushSender?: PushSender;
  heartbeatTimeoutMs?: number;
  onEmailDevCode?: (message: {
    email: string;
    code: string;
    expiresInSec: number;
  }) => void;
  onPushError?: (err: unknown) => void;
}

function mergeConfig(overrides?: CloudServerConfigOverrides): CloudServerConfig {
  const base = loadCloudConfigFromEnv();
  if (!overrides) {
    return base;
  }
  const mergedNodeEnv = overrides.nodeEnv ?? base.nodeEnv;
  const allowDevCodeHint =
    mergedNodeEnv === 'production'
      ? false
      : (overrides.allowDevCodeHint ?? base.allowDevCodeHint);
  const mergedTls =
    overrides.tls !== undefined
      ? { ...base.tls, ...overrides.tls }
      : base.tls;
  const hasMergedTls = Boolean(mergedTls?.certPem && mergedTls?.keyPem);
  const defaultTrustProxy =
    hasMergedTls && !process.env.CLOUD_TRUST_PROXY?.trim() ? false : base.trustProxy;

  return {
    ...base,
    ...overrides,
    trustProxy: overrides.trustProxy ?? defaultTrustProxy,
    nodeEnv: mergedNodeEnv,
    allowDevCodeHint,
    ...(mergedTls ? { tls: mergedTls } : {}),
    oauth: {
      github: { ...base.oauth.github, ...overrides.oauth?.github },
      google: { ...base.oauth.google, ...overrides.oauth?.google },
      apple: { ...base.oauth.apple, ...overrides.oauth?.apple }
    },
    email: {
      ...base.email,
      ...overrides.email
    },
    push: {
      apns: { ...base.push.apns, ...overrides.push?.apns },
      fcm: { ...base.push.fcm, ...overrides.push?.fcm },
      expo: { ...base.push.expo, ...overrides.push?.expo }
    }
  };
}

export class FugueCloudServer {
  readonly config: CloudServerConfig;
  readonly store: CloudStore;
  readonly relayHub: CloudRelayHub;
  private readonly ownsStore: boolean;
  private readonly httpServer: HttpServer | HttpsServer;
  private readonly routeContext: CloudRouteContext;
  private readonly pruneTimer: ReturnType<typeof setInterval>;
  private readonly usesTls: boolean;
  private actualPort = 0;

  constructor(options: FugueCloudServerOptions = {}) {
    this.config = mergeConfig(options.config);
    this.ownsStore = !options.store;
    this.store = options.store ?? new SqliteCloudStore(this.config.dbPath);
    const oauthVerifier =
      options.oauthVerifier ?? new DefaultOAuthVerifier(this.config);
    const emailSender =
      options.emailSender ??
      createDefaultEmailSender(this.config, {
        ...(options.onEmailDevCode ? { onDevEmail: options.onEmailDevCode } : {})
      });
    const pushSender = options.pushSender ?? new DefaultPushGateway(this.config);

    const resolvedHeartbeatTimeoutMs =
      options.heartbeatTimeoutMs ?? this.config.wsHeartbeatTimeoutMs;
    this.relayHub = new CloudRelayHub(this.store, pushSender, {
      heartbeatIntervalMs: this.config.wsHeartbeatIntervalMs,
      ...(resolvedHeartbeatTimeoutMs !== undefined
        ? { heartbeatTimeoutMs: resolvedHeartbeatTimeoutMs }
        : {}),
      ...(this.config.wsMaxPreHelloPerIp !== undefined
        ? { maxPreHelloPerIp: this.config.wsMaxPreHelloPerIp }
        : {}),
      ...(this.config.wsMaxPreHelloGlobal !== undefined
        ? { maxPreHelloGlobal: this.config.wsMaxPreHelloGlobal }
        : {}),
      ...(this.config.wsPreHelloTimeoutMs !== undefined
        ? { preHelloTimeoutMs: this.config.wsPreHelloTimeoutMs }
        : {}),
      maxDevicesPerUser: this.config.maxDevicesPerUser,
      ...(options.onPushError ? { onPushError: options.onPushError } : {})
    });

    this.routeContext = new CloudRouteContext({
      config: this.config,
      store: this.store,
      relayHub: this.relayHub,
      oauthVerifier,
      emailSender,
      getFallbackBaseUrl: () => this.baseUrl
    });

    const tlsCert = this.config.tls?.certPem;
    const tlsKey = this.config.tls?.keyPem;
    this.usesTls = Boolean(tlsCert && tlsKey);

    const requestHandler = (
      req: Parameters<typeof handleCloudHttpRequest>[1],
      res: Parameters<typeof handleCloudHttpRequest>[2]
    ) => {
      void handleCloudHttpRequest(this.routeContext, req, res);
    };

    this.httpServer =
      tlsCert && tlsKey
        ? createHttpsServer(
            {
              cert: tlsCert,
              key: tlsKey,
              ...(this.config.tls?.caPem ? { ca: this.config.tls.caPem } : {})
            },
            requestHandler
          )
        : createHttpServer(requestHandler);

    this.httpServer.keepAliveTimeout = 65_000;
    this.httpServer.headersTimeout = 66_000;
    this.httpServer.on('upgrade', (req, socket, head) => {
      handleCloudUpgrade(this.routeContext, req, socket, head);
    });

    this.pruneTimer = setInterval(() => {
      const now = Date.now();
      try {
        this.store.pruneExpired?.(now);
        this.store.compactAllUsersSyncEvents?.({
          now,
          minEventsThreshold: 500,
          incrementalVacuumPages: 200
        });
      } catch {
        // Ignore opportunistic pruning/compaction errors if store is shutting down.
      }
    }, 15 * 60 * 1000);
    this.pruneTimer.unref();
  }

  get port(): number {
    return this.actualPort;
  }

  get baseUrl(): string {
    if (this.config.publicBaseUrl) {
      return this.config.publicBaseUrl;
    }
    const host =
      this.config.host === '0.0.0.0' || this.config.host === '::'
        ? '127.0.0.1'
        : this.config.host;
    const scheme = this.usesTls ? 'https' : 'http';
    return `${scheme}://${host}:${this.actualPort}`;
  }

  async start(): Promise<{ host: string; port: number; baseUrl: string }> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.httpServer.off('error', onError);
        const addr = this.httpServer.address() as AddressInfo | null;
        this.actualPort = addr?.port ?? this.config.port;
        resolve();
      };
      this.httpServer.once('error', onError);
      this.httpServer.once('listening', onListening);
      this.httpServer.listen(this.config.port, this.config.host);
    });
    return {
      host: this.config.host,
      port: this.actualPort,
      baseUrl: this.baseUrl
    };
  }

  async stop(): Promise<void> {
    clearInterval(this.pruneTimer);
    this.relayHub.closeAll();
    this.httpServer.closeIdleConnections?.();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => {
        resolve();
      });
    });
    if (this.ownsStore) {
      this.store.close();
    }
  }
}
