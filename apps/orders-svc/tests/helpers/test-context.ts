import { createServer, type Server as HttpServer } from 'node:http';
import { execSync } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '#prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import pino from 'pino';
import request, { type SuperTest, type Test } from 'supertest';

import { AuthClient } from '../../src/modules/auth/auth-client';
import { createApp } from '../../src/server';
import { OrdersGateway } from '../../src/ws/orders-gateway';

const projectRoot = path.resolve(__dirname, '..', '..');

let prisma: PrismaClient | undefined;
let redis: RedisClient | undefined;
let httpServer: HttpServer | undefined;
let agent: SuperTest<Test> | undefined;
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
  const app = createApp({
    logger,
    prisma: prismaClient,
    redis: redisClient as unknown as RedisClient,
    gateway,
    authClient,
  });
  const server = createServer(app);
  gateway.initialize(server);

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
  await prismaClient.orderStatusHistory.deleteMany();
  await prismaClient.outboxEvent.deleteMany();
  await prismaClient.idempotencyKey.deleteMany();
  await prismaClient.order.deleteMany();

  if (redis) {
    await redis.flushall();
  }
};

export const shutdown = async () => {
  if (httpServer) {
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
