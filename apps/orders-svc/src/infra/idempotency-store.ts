import { createHash } from 'node:crypto';

import type { Prisma, PrismaClient } from '#prisma/client';
import type { IdempotencyStore, StoredIdempotentResponse } from '@apipedidos/shared';
import { RedisIdempotencyStore } from '@apipedidos/shared';
import type { Redis } from 'ioredis';

import { env } from '../env';

export const namespacedIdempotencyKey = (key: string): string =>
  `${env.SERVICE_NAME}:idempotency:${key}`;

type PersistedResponseBody = Prisma.JsonValue | null;

interface IdempotencyKeyRecord {
  key: string;
  requestHash: string;
  responseBody: PersistedResponseBody;
  responseHeaders: Prisma.JsonValue | null;
  isBase64Encoded: boolean | null;
  statusCode: number;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
}

type IdempotencyKeyData = {
  requestHash: string;
  responseBody: PersistedResponseBody;
  responseHeaders: Prisma.JsonValue | null;
  isBase64Encoded: boolean;
  statusCode: number;
  expiresAt: Date;
};

type PrismaWithIdempotencyKey = PrismaClient & {
  idempotencyKey: {
    findUnique: (args: { where: { key: string } }) => Promise<IdempotencyKeyRecord | null>;
    upsert: (args: {
      where: { key: string };
      update: IdempotencyKeyData;
      create: IdempotencyKeyData & { key: string };
    }) => Promise<IdempotencyKeyRecord>;
  };
};

const serializeResponseBody = (body: PersistedResponseBody): string => {
  if (body === null) {
    return '';
  }

  return typeof body === 'string' ? body : JSON.stringify(body);
};

const normalizeHeaders = (headers: Prisma.JsonValue | null): Record<string, string> => {
  if (!headers || Array.isArray(headers) || typeof headers !== 'object') {
    return {};
  }

  return Object.entries(headers).reduce<Record<string, string>>((acc, [key, value]) => {
    if (typeof value === 'string') {
      acc[key] = value;
    }
    return acc;
  }, {});
};

export class NamespacedIdempotencyStore implements IdempotencyStore {
  private readonly store: RedisIdempotencyStore;
  private readonly persistence: PrismaWithIdempotencyKey['idempotencyKey'];

  constructor(prisma: PrismaClient, redis: Redis) {
    this.store = new RedisIdempotencyStore(redis);
    this.persistence = (prisma as PrismaWithIdempotencyKey).idempotencyKey;
  }

  async get(key: string): Promise<StoredIdempotentResponse | null> {
    const namespaced = namespacedIdempotencyKey(key);
    const cached = await this.store.get(namespaced);
    if (cached) {
      return cached;
    }

    const record = await this.persistence.findUnique({
      where: { key: namespaced }
    });

    if (!record) {
      return null;
    }

    const response: StoredIdempotentResponse = {
      statusCode: record.statusCode,
      headers: normalizeHeaders(record.responseHeaders),
      body: serializeResponseBody(record.responseBody),
      createdAt: record.createdAt.toISOString(),
      isBase64Encoded: record.isBase64Encoded ?? false,
      requestHash: record.requestHash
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
    const requestHash =
      value.requestHash ??
      createHash('sha256')
        .update(`${namespaced}:${value.body ?? ''}:${value.statusCode}`)
        .digest('hex');

    const headersToPersist: Prisma.JsonValue | null =
      Object.keys(value.headers).length > 0 ? value.headers : null;

    await this.persistence.upsert({
      where: { key: namespaced },
      update: {
        requestHash,
        responseBody: value.body ?? null,
        responseHeaders: headersToPersist,
        isBase64Encoded: value.isBase64Encoded ?? false,
        statusCode: value.statusCode,
        expiresAt
      },
      create: {
        key: namespaced,
        requestHash,
        responseBody: value.body ?? null,
        responseHeaders: headersToPersist,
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
