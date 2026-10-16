import { createServer } from 'node:http';

import { createLogger } from '@apipedidos/shared';

import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { createApp } from './server';
import { NotifyGateway } from './ws/notify-gateway';
import { DeviceService } from './modules/devices/device-service';
import { NotificationService } from './modules/notifications/notification-service';
import { createEmailProvider } from './modules/notifications/email-provider';
import { createPushProvider } from './modules/notifications/push-provider';
import { PushQueue } from './modules/notifications/push-queue';
import { AuthClient } from './modules/auth/auth-client';
import { createAuthenticate } from './middleware/authenticate';
import { StreamConsumer } from './workers/stream-consumer';
import { UserDataEraser } from './modules/privacy/user-data-eraser';

const logger = createLogger({ serviceName: env.SERVICE_NAME });

const bootstrap = async (): Promise<void> => {
  const prisma = getPrismaClient();
  const redis = getRedisClient();
  const authClient = new AuthClient(logger);
  const gateway = new NotifyGateway(logger, authClient);
  const authenticate = createAuthenticate(authClient);
  const notificationService = new NotificationService(prisma);
  const deviceService = new DeviceService(prisma);
  const pushProvider = createPushProvider(logger);
  const pushQueue = new PushQueue(redis, deviceService, notificationService, pushProvider, logger);
  pushQueue.start();

  const app = createApp({
    logger,
    prisma,
    authenticate: (req, res, next) => {
      void authenticate(req, res, next);
    },
    pushQueue,
  });
  const httpServer = createServer(app);
  gateway.initialize(httpServer);

  const consumer = new StreamConsumer(
    redis,
    notificationService,
    pushQueue,
    gateway,
    logger,
    authClient,
    deviceService,
    createEmailProvider(logger),
    new UserDataEraser(prisma),
  );
  await consumer.start();

  const server = httpServer.listen(env.PORT, '0.0.0.0', () => {
    logger.info({ port: env.PORT }, 'Notify service listening');
  });

  const shutdown = async (): Promise<void> => {
    logger.info('Shutting down notify service');
    consumer.stop();
    try {
      await pushQueue.shutdown();
    } catch (error: unknown) {
      logger.error({ error }, 'Failed to shutdown push queue');
    }

    const closeError = await new Promise<Error | undefined>(resolve => {
      server.close((error?: Error) => {
        resolve(error);
      });
    });

    if (closeError) {
      logger.error({ error: closeError }, 'Error closing HTTP server');
    }

    try {
      await prisma.$disconnect();
    } catch (error: unknown) {
      logger.error({ error }, 'Error disconnecting Prisma');
    }

    redis.disconnect();
    process.exit(closeError ? 1 : 0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
};

bootstrap().catch((error: unknown) => {
  logger.error({ error }, 'Failed to start notify service');
  process.exit(1);
});
