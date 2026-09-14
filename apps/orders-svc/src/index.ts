import { createServer, type Server as HttpServer } from 'node:http';

import { createLogger } from '@apipedidos/shared';

import { env } from './env';
import { getPrismaClient } from './infra/prisma';
import { getRedisClient } from './infra/redis';
import { AuthClient } from './modules/auth/auth-client';
import {
  loadMerchantAutomaticConfirmation,
  loadOperationalCourierCandidates,
} from './modules/orders/automatic-assignment-context';
import { OrderService } from './modules/orders/order-service';
import { createApp } from './server';
import { OrdersGateway } from './ws/orders-gateway';
import { startAutomaticAssignmentWorker } from './workers/automatic-assignment-worker';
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
  const orderService = new OrderService(
    prisma,
    logger,
    gateway,
    {
      confirmationDelayMs: env.AUTO_ASSIGNMENT_CONFIRMATION_DELAY_MS,
      assignmentDelayMs: env.AUTO_ASSIGNMENT_DELAY_MS,
      offerTimeoutMs: env.COURIER_OFFER_TIMEOUT_MS,
      roundDelayMs: env.COURIER_OFFER_ROUND_DELAY_MS,
      noCourierRetryMs: env.COURIER_OFFER_NO_COURIER_RETRY_MS,
    },
    merchantId => loadOperationalCourierCandidates(authClient, merchantId),
    merchantId => loadMerchantAutomaticConfirmation(authClient, merchantId),
  );
  const app = createApp({ logger, prisma, redis, gateway, authClient, orderService });

  const httpServer = createServer(app);
  gateway.initialize(httpServer);

  const dispatcher = startOutboxDispatcher({
    prisma,
    logger,
    redis,
    intervalMs: env.OUTBOX_DISPATCH_INTERVAL_MS,
    maxRetries: env.OUTBOX_MAX_RETRIES,
    processingTimeoutMs: env.OUTBOX_PROCESSING_TIMEOUT_MS,
  });
  const automaticAssignmentWorker = startAutomaticAssignmentWorker({
    prisma,
    logger,
    processor: orderService,
    intervalMs: env.AUTO_ASSIGNMENT_WORKER_INTERVAL_MS,
    retryInitialDelayMs: env.AUTO_ASSIGNMENT_RETRY_INITIAL_DELAY_MS,
    retryMaxDelayMs: env.AUTO_ASSIGNMENT_RETRY_MAX_DELAY_MS,
    lockTimeoutMs: env.AUTO_ASSIGNMENT_LOCK_TIMEOUT_MS,
    reconcileIntervalMs: env.AUTO_ASSIGNMENT_RECONCILE_INTERVAL_MS,
  });

  const server = httpServer.listen(env.PORT, '0.0.0.0');
  await waitForServer(server);
  logger.info({ port: env.PORT }, 'Orders service listening');

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, 'Shutting down orders service');
    dispatcher.stop();
    await automaticAssignmentWorker.stop();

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
