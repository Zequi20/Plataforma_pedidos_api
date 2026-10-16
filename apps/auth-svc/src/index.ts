import { createLogger } from '@apipedidos/shared';
import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { createApp } from './server';
import { startOutboxDispatcher } from './workers/outbox-dispatcher';

const logger = createLogger({ serviceName: env.SERVICE_NAME });

const bootstrap =  (): void => {
  const prisma = getPrismaClient();
  const redis = getRedisClient();
  const app = createApp({ logger, prisma, redis });

  const dispatcher = startOutboxDispatcher({
    prisma,
    logger,
    redis,
    intervalMs: env.OUTBOX_DISPATCH_INTERVAL_MS,
    maxRetries: env.OUTBOX_MAX_RETRIES,
    processingTimeoutMs: env.OUTBOX_PROCESSING_TIMEOUT_MS,
    streamName: env.AUTH_STREAM,
    retentionMs: env.OUTBOX_RETENTION_MS
  });

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info({ port: env.PORT }, 'Auth service listening');
  });

  const shutdown = async (): Promise<void> => {
    logger.info('Shutting down auth service');

    await new Promise<void>(resolve => {
      server.close(error => {
        if (error) {
          logger.error({ error }, 'Error closing HTTP server');
        }
        resolve();
      });
    });

    dispatcher.stop();

    try {
      await prisma.$disconnect();
    } catch (disconnectError) {
      logger.error({ error: disconnectError }, 'Error disconnecting Prisma client');
    }

    redis.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
};

try {
  bootstrap();
} catch (error) {
  logger.error({ error }, 'Failed to start auth service');
  process.exit(1);
}
