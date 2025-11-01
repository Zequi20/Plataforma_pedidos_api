import type { Redis } from 'ioredis';

import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_TTL_SECONDS,
  type IdempotencyStore,
  type StoredIdempotentResponse
} from './types';

const dataKey = (key: string): string => `idempotency:data:${key}`;
const lockKey = (key: string): string => `idempotency:lock:${key}`;

export interface RedisIdempotencyStoreOptions {
  defaultTtlSeconds?: number;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly ttlSeconds: number;

  constructor(private readonly redis: Redis, options: RedisIdempotencyStoreOptions = {}) {
    this.ttlSeconds = options.defaultTtlSeconds ?? IDEMPOTENCY_TTL_SECONDS;
  }

  async get(key: string): Promise<StoredIdempotentResponse | null> {
    const raw = await this.redis.get(dataKey(key));
    if (!raw) {
      return null;
    }

    try {
      return JSON.parse(raw) as StoredIdempotentResponse;
    } catch {
      return null;
    }
  }

  async set(
    key: string,
    value: StoredIdempotentResponse,
    ttlSeconds: number = this.ttlSeconds
  ): Promise<void> {
    await this.redis.set(dataKey(key), JSON.stringify(value), 'EX', ttlSeconds);
  }

  async acquireLock(key: string, ttlSeconds: number = this.ttlSeconds): Promise<boolean> {
    const result = await this.redis.set(lockKey(key), '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async releaseLock(key: string): Promise<void> {
    await this.redis.del(lockKey(key));
  }

  async purge(key: string): Promise<void> {
    await this.redis.del(dataKey(key), lockKey(key));
  }
}

export const buildIdempotencyKey = (serviceName: string, key: string): string => {
  return `${serviceName}:${IDEMPOTENCY_HEADER}:${key}`;
};
