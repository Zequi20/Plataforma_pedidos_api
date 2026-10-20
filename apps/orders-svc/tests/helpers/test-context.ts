import { createServer, type Server as HttpServer } from 'node:http';
import { execSync } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '#prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import pino from 'pino';
import request, { type SuperTest, type Test } from 'supertest';

import { AuthClient } from '../../src/modules/auth/auth-client';
import {
  loadMerchantAutomaticConfirmation,
  loadOperationalCourierCandidates,
} from '../../src/modules/orders/automatic-assignment-context';
import { OrderService } from '../../src/modules/orders/order-service';
import { env } from '../../src/env';
import { createApp } from '../../src/server';
import { OrdersGateway } from '../../src/ws/orders-gateway';
import {
  startAutomaticAssignmentWorker,
  type AutomaticAssignmentWorker,
} from '../../src/workers/automatic-assignment-worker';

const projectRoot = path.resolve(__dirname, '..', '..');

let prisma: PrismaClient | undefined;
let redis: RedisClient | undefined;
let httpServer: HttpServer | undefined;
let agent: SuperTest<Test> | undefined;
let automaticAssignmentWorker: AutomaticAssignmentWorker | undefined;
let migrated = false;

const applyMigrations = () => {
  if (migrated) {
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be defined for tests');
  }

  execSync('pnpm prisma migrate deploy', {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DIRECT_URL: process.env.DIRECT_URL ?? databaseUrl,
    },
    stdio: 'ignore',
  });

  migrated = true;
};

export const getPrisma = async (): Promise<PrismaClient> => {
  if (!prisma) {
    applyMigrations();
    prisma = new PrismaClient();
  }

  return prisma;
};

export const getRedis = (): RedisClient => {
  if (!redis) {
    redis = new Redis();
  }

  return redis as RedisClient;
};

export const createTestApp = async () => {
  const prismaClient = await getPrisma();
  const redisClient = getRedis();
  const logger = pino({ level: 'silent' });
  const authClient = new AuthClient(logger);
  const gateway = new OrdersGateway(
    logger,
    prismaClient,
    authClient,
    redisClient as unknown as RedisClient,
  );
  const orderService = new OrderService(
    prismaClient,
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
  const app = createApp({
    logger,
    prisma: prismaClient,
    redis: redisClient as unknown as RedisClient,
    gateway,
    authClient,
    orderService,
  });
  const server = createServer(app);
  gateway.initialize(server);
  automaticAssignmentWorker = startAutomaticAssignmentWorker({
    prisma: prismaClient,
    logger,
    processor: orderService,
    intervalMs: env.AUTO_ASSIGNMENT_WORKER_INTERVAL_MS,
    retryInitialDelayMs: env.AUTO_ASSIGNMENT_RETRY_INITIAL_DELAY_MS,
    retryMaxDelayMs: env.AUTO_ASSIGNMENT_RETRY_MAX_DELAY_MS,
    lockTimeoutMs: env.AUTO_ASSIGNMENT_LOCK_TIMEOUT_MS,
    reconcileIntervalMs: env.AUTO_ASSIGNMENT_RECONCILE_INTERVAL_MS,
  });

  httpServer = server;
  agent = request(server);

  return {
    prisma: prismaClient,
    redis: redisClient,
    request: () => {
      if (!agent) {
        throw new Error('Test agent not initialized');
      }
      return agent;
    },
  };
};

export const resetState = async () => {
  const prismaClient = await getPrisma();
  await prismaClient.automaticAssignmentJob.deleteMany();
  await prismaClient.courierOffer.deleteMany();
  await prismaClient.orderOperationalMessage.deleteMany();
  await prismaClient.orderEstimatedDeliveryHistory.deleteMany();
  await prismaClient.orderStatusHistory.deleteMany();
  await prismaClient.outboxEvent.deleteMany();
  await prismaClient.idempotencyKey.deleteMany();
  await prismaClient.order.deleteMany();

  if (redis) {
    await redis.flushall();
  }
};

export const shutdown = async () => {
  if (automaticAssignmentWorker) {
    await automaticAssignmentWorker.stop();
    automaticAssignmentWorker = undefined;
  }

  if (httpServer) {
    if (httpServer.listening)
      await new Promise<void>((resolve, reject) => {
        httpServer?.close(error => {
          if (error) reject(error);
          else resolve();
        });
      });
    httpServer = undefined;
    agent = undefined;
  }

  if (redis) {
    await redis.quit();
    redis = undefined;
  }

  if (prisma) {
    await prisma.$disconnect();
    prisma = undefined;
    migrated = false;
  }
};
