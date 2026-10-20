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

  constructor(
    private readonly prisma: PrismaClient,
    redis: Redis,
  ) {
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
      where: { key: namespaced },
    });

    if (
      !record ||
      record.statusCode === 0 ||
      !record.expiresAt ||
      record.expiresAt.getTime() <= Date.now()
    ) {
      return null;
    }

    const response: StoredIdempotentResponse = {
      statusCode: record.statusCode,
      headers: normalizeHeaders(record.responseHeaders),
      body: serializeResponseBody(record.responseBody),
      createdAt: record.createdAt.toISOString(),
      isBase64Encoded: record.isBase64Encoded ?? false,
      requestHash: record.requestHash,
      expiresAt: record.expiresAt.toISOString(),
    };

    const ttlMs = (record.expiresAt?.getTime() ?? Date.now()) - Date.now();
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    await this.store.set(namespaced, response, ttlSeconds);

    return response;
  }

  async set(
    key: string,
    value: StoredIdempotentResponse,
    ttlSeconds: number,
    lockToken?: string,
  ): Promise<void> {
    const namespaced = namespacedIdempotencyKey(key);

    const expiresAt = new Date(value.expiresAt ?? Date.now() + ttlSeconds * 1000);
    if (!value.requestHash) throw new Error('Idempotency request hash is required');
    const requestHash = value.requestHash;

    const headersToPersist: Prisma.JsonValue | null =
      Object.keys(value.headers).length > 0 ? value.headers : null;

    const data = {
      requestHash,
      responseBody: value.body,
      responseHeaders: headersToPersist ?? {},
      isBase64Encoded: value.isBase64Encoded ?? false,
      statusCode: value.statusCode,
      expiresAt,
    };
    if (lockToken) {
      const result = await this.prisma.idempotencyKey.updateMany({
        where: { key: namespaced, statusCode: 0, requestHash: `pending:${lockToken}` },
        data,
      });
      if (result.count !== 1) {
        // Creation may already have committed the identical response in its transaction.
        const committed = await this.get(key);
        if (
          !committed ||
          committed.requestHash !== requestHash ||
          committed.body !== value.body ||
          committed.statusCode !== value.statusCode
        ) {
          throw new Error('Idempotency reservation is no longer owned');
        }
        return;
      }
    } else {
      await this.persistence.upsert({
        where: { key: namespaced },
        update: data,
        create: { key: namespaced, ...data },
      });
    }
    await this.store.set(namespaced, { ...value, expiresAt: expiresAt.toISOString() }, ttlSeconds);
  }

  async acquireLock(key: string, ttlSeconds: number, token: string): Promise<boolean> {
    // PostgreSQL owns the reservation, so a Redis restart cannot admit a second writer.
    const namespaced = namespacedIdempotencyKey(key);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const count = await this.prisma.$executeRaw`
      INSERT INTO "IdempotencyKey" ("key", "requestHash", "statusCode", "createdAt", "updatedAt", "expiresAt")
      VALUES (${namespaced}, ${`pending:${token}`}, 0, NOW(), NOW(), ${expiresAt})
      ON CONFLICT ("key") DO UPDATE
      SET "requestHash" = EXCLUDED."requestHash", "statusCode" = 0,
          "responseBody" = NULL, "responseHeaders" = NULL,
          "createdAt" = NOW(), "updatedAt" = NOW(), "expiresAt" = EXCLUDED."expiresAt"
      WHERE "IdempotencyKey"."expiresAt" <= NOW()`;
    return count === 1;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.prisma.idempotencyKey.deleteMany({
      where: { key: namespacedIdempotencyKey(key), statusCode: 0, requestHash: `pending:${token}` },
    });
  }
}
