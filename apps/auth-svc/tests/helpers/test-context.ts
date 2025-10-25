import { execSync } from 'node:child_process';
import path from 'node:path';

import { PrismaClient, RoleName } from '@prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import pino from 'pino';
import request from 'supertest';

import { createApp } from '../../src/server';

const projectRoot = path.resolve(__dirname, '..', '..');
let prisma: PrismaClient | undefined;
let redis: RedisClient | undefined;
let migrated = false;

const applyMigrations = () => {
  if (migrated) {
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not defined for tests');
  }

  execSync('pnpm prisma migrate deploy', {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl
    },
    stdio: 'ignore'
  });

  migrated = true;
};

const seedRoles = async (client: PrismaClient) => {
  const roleValues = Object.values(RoleName);

  for (const name of roleValues) {
    await client.role.upsert({
      where: { name },
      update: {},
      create: { name }
    });
  }
};

export const getPrisma = async (): Promise<PrismaClient> => {
  if (!prisma) {
    applyMigrations();
    prisma = new PrismaClient();
    await seedRoles(prisma);
  }

  return prisma;
};

export const getRedis = (): RedisClient => {
  if (!redis) {
    redis = new Redis();
  }

  return redis;
};

export const createTestApp = async () => {
  const prismaClient = await getPrisma();
  const redisClient = getRedis();
  const logger = pino({ level: 'silent' });

  const app = createApp({ logger, prisma: prismaClient, redis: redisClient as unknown as RedisClient });
  return { app, prisma: prismaClient, redis: redisClient, request: () => request(app) };
};

export const resetState = async () => {
  if (!prisma) {
    return;
  }

  await prisma.outboxEvent.deleteMany();
  await prisma.passwordResetToken.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.userRole.deleteMany();
  await prisma.user.deleteMany();
  const redisClient = getRedis();
  await redisClient.flushall();
};

export const shutdown = async () => {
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
