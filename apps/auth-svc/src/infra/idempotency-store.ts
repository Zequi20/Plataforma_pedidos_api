import type { IdempotencyStore, StoredIdempotentResponse } from '@apipedidos/shared';
import { RedisIdempotencyStore } from '@apipedidos/shared';
import type { Redis } from 'ioredis';

import { env } from '../env';

const withNamespace = (key: string): string => `${env.SERVICE_NAME}:idempotency:${key}`;

export class NamespacedIdempotencyStore implements IdempotencyStore {
  private readonly store: RedisIdempotencyStore;

  constructor(redis: Redis) {
    this.store = new RedisIdempotencyStore(redis);
  }

  get(key: string): Promise<StoredIdempotentResponse | null> {
    return this.store.get(withNamespace(key));
  }

  set(
    key: string,
    value: StoredIdempotentResponse,
    ttlSeconds: number,
    lockToken?: string,
  ): Promise<void> {
    return this.store.set(withNamespace(key), value, ttlSeconds, lockToken);
  }

  acquireLock(key: string, ttlSeconds: number, token: string): Promise<boolean> {
    return this.store.acquireLock(withNamespace(key), ttlSeconds, token);
  }

  releaseLock(key: string, token: string): Promise<void> {
    return this.store.releaseLock(withNamespace(key), token);
  }
}
