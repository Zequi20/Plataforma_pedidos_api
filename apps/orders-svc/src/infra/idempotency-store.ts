import { createHash } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';
import type { IdempotencyStore, StoredIdempotentResponse } from '@apipedidos/shared';
import { RedisIdempotencyStore } from '@apipedidos/shared';
import type { Redis } from 'ioredis';

import { env } from '../env';

export const namespacedIdempotencyKey = (key: string): string =>
  `${env.SERVICE_NAME}:idempotency:${key}`;

export class NamespacedIdempotencyStore implements IdempotencyStore {
  private readonly store: RedisIdempotencyStore;

  constructor(private readonly prisma: PrismaClient, redis: Redis) {
    this.store = new RedisIdempotencyStore(redis);
  }

  async get(key: string): Promise<StoredIdempotentResponse | null> {
    const namespaced = namespacedIdempotencyKey(key);
    const cached = await this.store.get(namespaced);
    if (cached) {
      return cached;
    }

    const record = await this.prisma.idempotencyKey.findUnique({
      where: { key: namespaced }
    });

    if (!record) {
      return null;
    }

    const response: StoredIdempotentResponse = {
      statusCode: record.statusCode,
      headers: (record.responseHeaders as Record<string, string>) ?? {},
      body:
        typeof record.responseBody === 'string'
          ? (record.responseBody as string)
          : JSON.stringify(record.responseBody),
      createdAt: record.createdAt.toISOString(),
      isBase64Encoded: record.isBase64Encoded ?? false
    };

    const ttlMs = (record.expiresAt?.getTime() ?? Date.now()) - Date.now();
    const ttlSeconds = ttlMs > 0 ? Math.floor(ttlMs / 1000) : 1;
    await this.store.set(namespaced, response, ttlSeconds);

    return response;
  }

  async set(key: string, value: StoredIdempotentResponse, ttlSeconds: number): Promise<void> {
    const namespaced = namespacedIdempotencyKey(key);
    await this.store.set(namespaced, value, ttlSeconds);

    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const requestHash = createHash('sha256')
      .update(`${namespaced}:${value.body ?? ''}:${value.statusCode}`)
      .digest('hex');

    await this.prisma.idempotencyKey.upsert({
      where: { key: namespaced },
      update: {
        requestHash,
        responseBody: value.body ?? null,
        responseHeaders: value.headers ?? null,
        isBase64Encoded: value.isBase64Encoded ?? false,
        statusCode: value.statusCode,
        expiresAt
      },
      create: {
        key: namespaced,
        requestHash,
        responseBody: value.body ?? null,
        responseHeaders: value.headers ?? null,
        isBase64Encoded: value.isBase64Encoded ?? false,
        statusCode: value.statusCode,
        expiresAt
      }
    });
  }

  acquireLock(key: string, ttlSeconds: number): Promise<boolean> {
    return this.store.acquireLock(namespacedIdempotencyKey(key), ttlSeconds);
  }

  releaseLock(key: string): Promise<void> {
    return this.store.releaseLock(namespacedIdempotencyKey(key));
  }
}
