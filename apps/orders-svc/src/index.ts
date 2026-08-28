import { createServer, type Server as HttpServer } from 'node:http';

import { createLogger } from '@apipedidos/shared';

import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { AuthClient } from './modules/auth/auth-client';
import { createApp } from './server';
import { OrdersGateway } from './ws/orders-gateway';
import { startOutboxDispatcher } from './workers/outbox-dispatcher';

const logger = createLogger({ serviceName: env.SERVICE_NAME });

const waitForServer = (server: HttpServer): Promise<void> => {
  return new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
};

const closeServer = (server: HttpServer): Promise<void> => {
  return new Promise((resolve, reject) => {
    server.close(error => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
};

const bootstrap = async (): Promise<void> => {
  const prisma = getPrismaClient();
  const redis = getRedisClient();
  const authClient = new AuthClient(logger);
  const gateway = new OrdersGateway(
    logger,
    prisma,
    authClient,
    redis,
    env.COURIER_PRESENCE_TTL_SECONDS,
  );
  const app = createApp({ logger, prisma, redis, gateway, authClient });

  const httpServer = createServer(app);
  gateway.initialize(httpServer);

  const dispatcher = startOutboxDispatcher({
    prisma,
    logger,
    redis,
    intervalMs: env.OUTBOX_DISPATCH_INTERVAL_MS,
  });

  const server = httpServer.listen(env.PORT, '0.0.0.0');
  await waitForServer(server);
  logger.info({ port: env.PORT }, 'Orders service listening');

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, 'Shutting down orders service');
    dispatcher.stop();

    try {
      await closeServer(server);
    } catch (error) {
      logger.error({ error }, 'Error closing HTTP server');
    }

    try {
      await prisma.$disconnect();
    } catch (error) {
      logger.error({ error }, 'Error disconnecting Prisma client');
    }

    try {
      redis.disconnect();
    } catch (error) {
      logger.error({ error }, 'Error disconnecting Redis client');
    }

    process.exit(0);
  };

  process.on('SIGINT', signal => {
    void shutdown(signal);
  });
  process.on('SIGTERM', signal => {
    void shutdown(signal);
  });
};

bootstrap().catch((error: unknown) => {
  logger.error({ error }, 'Failed to start orders service');
  process.exit(1);
});
