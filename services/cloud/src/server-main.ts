import { loadCloudConfigFromEnv } from './config.js';
import { FugueCloudServer } from './server.js';

async function main(): Promise<void> {
  const config = loadCloudConfigFromEnv();
  if (
    config.nodeEnv === 'production' &&
    !process.env.CLOUD_JWT_SIGNING_KEY?.trim()
  ) {
    throw new Error(
      'CLOUD_JWT_SIGNING_KEY must be set explicitly when NODE_ENV=production'
    );
  }

  const server = new FugueCloudServer({ config });
  const info = await server.start();
  console.log(
    `[fugue-cloud] listening on ${info.host}:${info.port} (${info.baseUrl})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[fugue-cloud] received ${signal}, shutting down...`);
    try {
      await server.stop();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void main().catch((err) => {
  console.error('[fugue-cloud] fatal startup error:', err);
  process.exit(1);
});
