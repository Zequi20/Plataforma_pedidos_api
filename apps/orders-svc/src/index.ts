import { createServer } from 'node:http';

import { createLogger } from '@apipedidos/shared';

import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { createApp } from './server';
import { OrdersGateway } from './ws/orders-gateway';
import { startOutboxDispatcher } from './workers/outbox-dispatcher';

const logger = createLogger({ serviceName: env.SERVICE_NAME });

const bootstrap = async () => {
  const prisma = getPrismaClient();
  const redis = getRedisClient();
  const gateway = new OrdersGateway(logger);
  const app = createApp({ logger, prisma, redis, gateway });

  const httpServer = createServer(app);
  gateway.initialize(httpServer);

  const dispatcher = startOutboxDispatcher({
    prisma,
    logger,
    redis,
    intervalMs: env.OUTBOX_DISPATCH_INTERVAL_MS
  });

  const server = httpServer.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Orders service listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down orders service');
    dispatcher.stop();
    server.close(async error => {
      if (error) {
        logger.error({ error }, 'Error closing HTTP server');
      }
      await prisma.$disconnect();
      redis.disconnect();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

bootstrap().catch(error => {
  logger.error({ error }, 'Failed to start orders service');
  process.exit(1);
});
