import type { RequestHandler } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { AuthenticatedUser } from '@apipedidos/shared';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { PushQueue } from '../../src/modules/notifications/push-queue';
import { createApp } from '../../src/server';

const customer: AuthenticatedUser = {
  id: 201,
  role: 'CUSTOMER',
  roles: ['CUSTOMER'],
  permissions: [],
};

const courier: AuthenticatedUser = {
  id: 301,
  role: 'COURIER',
  roles: ['COURIER'],
  permissions: [],
  courierId: 401,
};

const createTestApp = (actor: AuthenticatedUser) => {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'b19623e2-3b76-4823-86ae-b579aa008faf',
    ...data,
    idempotencyKey: data.idempotencyKey ?? null,
    comment: data.comment ?? null,
    updatedAt: data.createdAt,
  }));
  const findUnique = vi.fn(async () => null);
  const authenticate: RequestHandler = (req, _res, next) => {
    req.user = actor;
    next();
  };
  const pushQueue = {
    enqueue: vi.fn(async () => {}),
    start: vi.fn(),
    shutdown: vi.fn(),
  } as unknown as PushQueue;
  const app = createApp({
    logger: pino({ level: 'silent' }),
    prisma: { experienceFeedback: { create, findUnique } } as unknown as PrismaClient,
    authenticate,
    pushQueue,
  });

  return { app, create };
};

describe('Experience feedback route', () => {
  it('uses the authenticated customer and normalizes the optional comment', async () => {
    const { app, create } = createTestApp(customer);
    const response = await request(app)
      .post('/api/v1/feedback')
      .set('idempotency-key', 'customer-feedback-route')
      .send({
        userId: 999,
        userType: 'CUSTOMER',
        rating: 5,
        comment: '  Buena experiencia.  ',
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(201);

    expect(response.body).toMatchObject({
      userId: 201,
      userType: 'CUSTOMER',
      rating: 5,
      comment: 'Buena experiencia.',
      createdAt: '2026-09-06T21:00:00.000Z',
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 201,
        idempotencyKey: 'customer-feedback-route',
      }),
    });
  });

  it('accepts driver feedback without a comment', async () => {
    const { app } = createTestApp(courier);
    const response = await request(app)
      .post('/api/v1/feedback')
      .send({
        userType: 'DRIVER',
        rating: 1,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(201);

    expect(response.body).toMatchObject({
      userId: 301,
      userType: 'DRIVER',
      rating: 1,
      comment: null,
    });
  });

  it('rejects a mismatched user type', async () => {
    const { app } = createTestApp(customer);
    await request(app)
      .post('/api/v1/feedback')
      .send({
        userType: 'DRIVER',
        rating: 4,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(403);
  });

  it('rejects ratings outside the one-to-five range', async () => {
    const { app } = createTestApp(customer);
    await request(app)
      .post('/api/v1/feedback')
      .send({
        userType: 'CUSTOMER',
        rating: 6,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(400);
  });
});
