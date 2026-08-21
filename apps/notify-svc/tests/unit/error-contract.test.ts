import type { RequestHandler } from 'express';
import type { PrismaClient } from '#prisma/client';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { PushQueue } from '../../src/modules/notifications/push-queue';
import { createApp } from '../../src/server';

const createTestApp = () => {
  const authenticate: RequestHandler = (_req, _res, next) => next();
  const pushQueue = {
    enqueue: vi.fn(async () => {}),
    start: vi.fn(),
    shutdown: vi.fn(),
  } as unknown as PushQueue;

  return createApp({
    logger: pino({ level: 'silent' }),
    prisma: {} as PrismaClient,
    authenticate,
    pushQueue,
  });
};

describe('global error response compatibility', () => {
  it('does not change a successful response body', async () => {
    const response = await request(createTestApp()).post('/api/v1/ws/ping').expect(200);

    expect(response.body).toEqual({ status: 'ok' });
  });

  it('preserves Problem Details fields and extends the error additively', async () => {
    const response = await request(createTestApp())
      .get('/api/v1/missing-route')
      .set('x-request-id', 'request-123')
      .expect(404);

    expect(response.body).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'Route GET /api/v1/missing-route was not found',
      instance: '/api/v1/missing-route',
      message: 'Route GET /api/v1/missing-route was not found',
      code: 'RESOURCE_NOT_FOUND',
      requestId: 'request-123',
    });
    expect(typeof response.body.status).toBe('number');
    expect(typeof response.body.detail).toBe('string');
    expect(typeof response.body.message).toBe('string');
    expect('field' in response.body).toBe(false);
  });
});
