import { createServer } from 'node:http';
import { execSync } from 'node:child_process';
import path from 'node:path';

import { PrismaClient } from '#prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import pino from 'pino';
import request, { type SuperTest, type Test } from 'supertest';
import { vi } from 'vitest';

import { createApp } from '../../src/server';
import { AuthClient } from '../../src/modules/auth/auth-client';
import { createAuthenticate } from '../../src/middleware/authenticate';

const projectRoot = path.resolve(__dirname, '..', '..');

let prisma: PrismaClient | undefined;
let redis: RedisClient | undefined;

const applyMigrations = () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be defined for tests');
  }

  execSync('pnpm prisma migrate deploy', {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl
    },
    stdio: 'ignore'
  });
};

export const getPrisma = async () => {
  if (!prisma) {
    applyMigrations();
    prisma = new PrismaClient();
  }

  return prisma;
};

export const getRedis = () => {
  if (!redis) {
    redis = new Redis();
  }

  return redis;
};

export const createTestServer = async () => {
  const prismaClient = await getPrisma();
  const logger = pino({ level: 'silent' });
  const authClient = new AuthClient(logger);
  const authenticate = createAuthenticate(authClient);

  const pushQueue = {
    enqueue: vi.fn(async () => {}),
    start: vi.fn(),
    shutdown: vi.fn()
  };

  const app = createApp({
    logger,
    prisma: prismaClient,
    authenticate,
    pushQueue
  } as unknown as Parameters<typeof createApp>[0]);

  const server = createServer(app);
  const agent: SuperTest<Test> = request(server);

  return {
    prisma: prismaClient,
    redis: getRedis(),
    pushQueue,
    request: () => agent,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  };
};

export const resetDatabase = async () => {
  const prismaClient = await getPrisma();
  await prismaClient.experienceFeedback.deleteMany();
  await prismaClient.notificationDedup.deleteMany();
  await prismaClient.notificationLog.deleteMany();
  await prismaClient.deviceToken.deleteMany();
};

export const shutdown = async () => {
  if (redis) {
    await redis.quit();
    redis = undefined;
  }

  if (prisma) {
    await prisma.$disconnect();
    prisma = undefined;
  }
};
