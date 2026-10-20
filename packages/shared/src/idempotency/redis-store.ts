import type { Redis } from 'ioredis';

import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_TTL_SECONDS,
  type IdempotencyStore,
  type StoredIdempotentResponse,
} from './types';

const dataKey = (key: string): string => `idempotency:data:${key}`;
const lockKey = (key: string): string => `idempotency:lock:${key}`;

export interface RedisIdempotencyStoreOptions {
  defaultTtlSeconds?: number;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: Redis,
    options: RedisIdempotencyStoreOptions = {},
  ) {
    this.ttlSeconds = options.defaultTtlSeconds ?? IDEMPOTENCY_TTL_SECONDS;
  }

  async get(key: string): Promise<StoredIdempotentResponse | null> {
    const raw = await this.redis.get(dataKey(key));
    if (!raw) {
      return null;
    }

    try {
      const stored = JSON.parse(raw) as StoredIdempotentResponse;
      if (stored.expiresAt && Date.parse(stored.expiresAt) <= Date.now()) return null;
      return stored;
    } catch {
      return null;
    }
  }

  async set(
    key: string,
    value: StoredIdempotentResponse,
    ttlSeconds: number = this.ttlSeconds,
    lockToken?: string,
  ): Promise<void> {
    if (lockToken) {
      const saved = await this.redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]); return 1 else return 0 end",
        2,
        lockKey(key),
        dataKey(key),
        lockToken,
        JSON.stringify(value),
        ttlSeconds,
      );
      if (saved !== 1) throw new Error('Idempotency reservation is no longer owned');
      return;
    }
    await this.redis.set(dataKey(key), JSON.stringify(value), 'EX', ttlSeconds);
  }

  async acquireLock(key: string, ttlSeconds: number, token: string): Promise<boolean> {
    const result = await this.redis.set(lockKey(key), token, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.redis.eval(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
      1,
      lockKey(key),
      token,
    );
  }

  async purge(key: string): Promise<void> {
    await this.redis.del(dataKey(key), lockKey(key));
  }
}

export const buildIdempotencyKey = (serviceName: string, key: string): string => {
  return `${serviceName}:${IDEMPOTENCY_HEADER}:${key}`;
};
