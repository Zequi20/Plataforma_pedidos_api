import express from 'express';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import {
  createIdempotencyMiddleware,
  RedisIdempotencyStore,
  HttpError,
  type IdempotencyStore,
  type StoredIdempotentResponse,
  type AuthenticatedUser,
} from '@apipedidos/shared';

const fixture = () => {
  const records = new Map<string, StoredIdempotentResponse>();
  const locks = new Map<string, string>();
  const store: IdempotencyStore = {
    get: async key => records.get(key) ?? null,
    set: async (key, value) => {
      records.set(key, value);
    },
    acquireLock: async (key, _ttl, token) => {
      if (locks.has(key)) return false;
      locks.set(key, token);
      return true;
    },
    releaseLock: async (key, token) => {
      if (locks.get(key) === token) locks.delete(key);
    },
  };
  let allowed = true;
  const operation = vi.fn();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = Number(req.header('x-user'));
    if (id) req.user = { id, roles: ['CUSTOMER'], permissions: [] } as unknown as AuthenticatedUser;
    next();
  });
  const middleware = createIdempotencyMiddleware(store, {
    beforeReplay: async () => {
      if (!allowed) throw new HttpError(403, { title: 'Forbidden' });
    },
  });
  app.post(['/orders', '/other-operation'], middleware, (req, res) => {
    operation();
    res.status(201).json({ owner: req.user?.id, invocation: operation.mock.calls.length });
  });
  app.use(
    (
      error: HttpError,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(error.status ?? 500).json({ title: error.message });
    },
  );
  const send = (user?: number, body: object = { item: 1 }, path = '/orders') => {
    const test = request(app).post(path).set('idempotency-key', 'same-key').send(body);
    return user ? test.set('x-user', String(user)) : test;
  };
  return {
    records,
    locks,
    store,
    operation,
    send,
    revoke: () => {
      allowed = false;
    },
  };
};

describe('shared idempotency middleware H02', () => {
  it('never replays a private response without an authenticated identity', async () => {
    const f = fixture();
    expect((await f.send(1)).status).toBe(201);
    const anonymous = await f.send();
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.owner).toBeUndefined();
    expect(f.operation).toHaveBeenCalledTimes(1);
  });
  it('isolates users and operations, and conflicts only within their own operation', async () => {
    const f = fixture();
    expect((await f.send(1)).body.owner).toBe(1);
    expect((await f.send(2)).body.owner).toBe(2);
    expect((await f.send(1, { item: 2 })).status).toBe(409);
    expect((await f.send(1, { item: 2 }, '/other-operation')).status).toBe(201);
    expect(f.operation).toHaveBeenCalledTimes(3);
  });
  it('uses user identity across renewed tokens and rechecks resource access', async () => {
    const f = fixture();
    const first = await f.send(1).set('authorization', 'Bearer old-session');
    const retry = await f.send(1).set('authorization', 'Bearer renewed-session');
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(f.operation).toHaveBeenCalledTimes(1);
    f.revoke();
    expect((await f.send(1)).status).toBe(403);
  });
  it('ignores legacy raw keys and expired responses', async () => {
    const f = fixture();
    f.records.set('same-key', {
      statusCode: 201,
      headers: {},
      body: 'legacy-private',
      createdAt: new Date().toISOString(),
    });
    expect((await f.send(1)).body.owner).toBe(1);
    for (const [key, record] of f.records)
      if (key !== 'same-key') record.expiresAt = new Date(0).toISOString();
    expect((await f.send(1)).body.invocation).toBe(2);
  });
  it('persists before success and admits only one concurrent operation', async () => {
    const f = fixture();
    const responses = await Promise.all(Array.from({ length: 8 }, () => f.send(1)));
    expect(responses.every(res => [201, 409].includes(res.status))).toBe(true);
    expect(f.operation).toHaveBeenCalledTimes(1);
    expect(f.records.size).toBe(1);
    expect(f.locks.size).toBe(0);
    expect((await f.send(1)).headers['x-idempotent-replay']).toBe('true');
  });
});

describe('Redis reservation ownership', () => {
  it('never lets an expired writer publish or unlock a replacement reservation', async () => {
    const redis = new RedisMock() as unknown as Redis;
    const store = new RedisIdempotencyStore(redis);
    expect(await store.acquireLock('test', 60, 'old')).toBe(true);
    await redis.del('idempotency:lock:test'); // simulate lease expiration
    expect(await store.acquireLock('test', 60, 'new')).toBe(true);
    await store.releaseLock('test', 'old');
    expect(await store.acquireLock('test', 60, 'third')).toBe(false);
    const response = {
      statusCode: 201,
      headers: {},
      body: 'private',
      createdAt: new Date().toISOString(),
      requestHash: 'hash',
    };
    await expect(store.set('test', response, 60, 'old')).rejects.toThrow('no longer owned');
    expect(await store.get('test')).toBeNull();
    await store.set('test', response, 60, 'new');
    expect((await store.get('test'))?.body).toBe('private');
    await store.releaseLock('test', 'new');
    await redis.quit();
  });
});
