import { createServer } from 'node:http';

import { createLogger } from '@apipedidos/shared';

import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { createApp } from './server';
import { NotifyGateway } from './ws/notify-gateway';
import { DeviceService } from './modules/devices/device-service';
import { NotificationService } from './modules/notifications/notification-service';
import { PushProvider } from './modules/notifications/push-provider';
import { PushQueue } from './modules/notifications/push-queue';
import { AuthClient } from './modules/auth/auth-client';
import { createAuthenticate } from './middleware/authenticate';
import { StreamConsumer } from './workers/stream-consumer';

const logger = createLogger({ serviceName: env.SERVICE_NAME });

const bootstrap = async () => {
  const prisma = getPrismaClient();
  const redis = getRedisClient();
  const gateway = new NotifyGateway(logger);
  const authClient = new AuthClient(logger);
  const authenticate = createAuthenticate(authClient);
  const notificationService = new NotificationService(prisma);
  const deviceService = new DeviceService(prisma);
  const pushProvider = new PushProvider();
  const pushQueue = new PushQueue(redis, deviceService, notificationService, pushProvider, logger);
  pushQueue.start();

  const app = createApp({ logger, prisma, authenticate, pushQueue });
  const httpServer = createServer(app);
  gateway.initialize(httpServer);

  const consumer = new StreamConsumer(redis, notificationService, pushQueue, gateway, logger);
  await consumer.start();

  const server = httpServer.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Notify service listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down notify service');
    consumer.stop();
    await pushQueue.shutdown().catch(error => {
      logger.error({ error }, 'Failed to shutdown push queue');
    });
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
  logger.error({ error }, 'Failed to start notify service');
  process.exit(1);
});
