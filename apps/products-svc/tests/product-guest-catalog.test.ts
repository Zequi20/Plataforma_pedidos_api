import type { PrismaClient } from '#prisma/client';
import { HttpError, type Logger } from '@apipedidos/shared';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { AuthClient } from '../src/modules/auth/auth-client';
import { registerProductRoutes } from '../src/routes/products';

const buildRedis = (requestCount = 1): Redis => {
  const pipeline = {
    zadd: vi.fn(),
    zremrangebyscore: vi.fn(),
    zcard: vi.fn(),
    pexpire: vi.fn(),
    exec: vi.fn().mockResolvedValue([
      [null, 1],
      [null, 0],
      [null, requestCount],
      [null, 1],
    ]),
  };
  pipeline.zadd.mockReturnValue(pipeline);
  pipeline.zremrangebyscore.mockReturnValue(pipeline);
  pipeline.zcard.mockReturnValue(pipeline);
  pipeline.pexpire.mockReturnValue(pipeline);

  return {
    multi: vi.fn().mockReturnValue(pipeline),
    zrange: vi.fn().mockResolvedValue([]),
  } as unknown as Redis;
};

const buildApp = (redis: Redis = buildRedis()) => {
  const app = express();
  const findMany = vi.fn().mockResolvedValue([]);
  const prisma = { product: { findMany } } as unknown as PrismaClient;
  const authenticate = vi.fn<Parameters<RequestHandler>, void>((_req, _res, next) => next());
  const lookupReferences = vi.fn();

  registerProductRoutes(app, {
    logger: { info: vi.fn() } as unknown as Logger,
    prisma,
    redis,
    authenticate,
    authClient: { lookupReferences } as unknown as AuthClient,
  });

  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json(error.toProblem());
      return;
    }

    res.status(500).json({ message: 'Unexpected error' });
  };
  app.use(errorHandler);

  return { app, findMany, authenticate, lookupReferences };
};

describe('guest catalog browsing', () => {
  it('lists the customer-visible catalog without a session', async () => {
    const { app, findMany, authenticate, lookupReferences } = buildApp();

    await request(app).get('/api/v1/products?merchantId=7&expand=merchant').expect(200);

    expect(authenticate).not.toHaveBeenCalled();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          merchantId: 7,
          availabilityStatus: { not: 'INACTIVE' },
        }),
      }),
    );
    expect(lookupReferences).not.toHaveBeenCalled();
  });

  it('never falls back to guest access when a token is sent', async () => {
    const { app, authenticate } = buildApp();

    // The stub authenticator resolves no user, so the request must be rejected, not served.
    await request(app)
      .get('/api/v1/products?merchantId=7')
      .set('authorization', 'Bearer token')
      .expect(403);

    expect(authenticate).toHaveBeenCalledTimes(1);
  });

  it('rate limits anonymous browsing', async () => {
    const { app, findMany } = buildApp(buildRedis(121));

    await request(app).get('/api/v1/products?merchantId=7').expect(429);
    expect(findMany).not.toHaveBeenCalled();
  });
});
