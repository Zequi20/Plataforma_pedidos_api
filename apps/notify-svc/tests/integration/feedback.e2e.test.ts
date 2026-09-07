import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { makeCourierToken, makeCustomerToken } from '../setup-env';
import { createTestServer, getPrisma, resetDatabase, shutdown } from '../helpers/test-app';

let request: ReturnType<typeof createTestServer>['request'];
let closeServer: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const app = await createTestServer();
  request = app.request;
  closeServer = app.close;
});

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await closeServer?.();
  await shutdown();
});

describe('Experience feedback API', () => {
  it('stores customer feedback using the authenticated user identifier', async () => {
    const createdAt = '2026-09-06T20:30:00.000Z';
    const response = await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .set('idempotency-key', 'customer-feedback-1')
      .send({
        userId: 999,
        userType: 'CUSTOMER',
        rating: 5,
        comment: '  Muy fácil de usar.  ',
        createdAt,
      })
      .expect(201);

    expect(response.body).toMatchObject({
      userId: 201,
      userType: 'CUSTOMER',
      rating: 5,
      comment: 'Muy fácil de usar.',
      createdAt,
    });
    expect(response.body).toHaveProperty('id');

    const prisma = await getPrisma();
    const stored = await prisma.experienceFeedback.findUnique({
      where: { id: response.body.id as string },
    });
    expect(stored).toMatchObject({
      userId: 201,
      userType: 'CUSTOMER',
      rating: 5,
      comment: 'Muy fácil de usar.',
      idempotencyKey: 'customer-feedback-1',
    });
    expect(stored?.createdAt.toISOString()).toBe(createdAt);
  });

  it('stores driver feedback without requiring a comment', async () => {
    const response = await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCourierToken()}`)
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

  it('rejects a user type that does not match the authenticated account', async () => {
    await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .send({
        userType: 'DRIVER',
        rating: 4,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(403);
  });

  it('validates rating and comment length', async () => {
    await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .send({
        userType: 'CUSTOMER',
        rating: 0,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(400);

    await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .send({
        userType: 'CUSTOMER',
        rating: 4,
        comment: 'a'.repeat(501),
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(400);
  });

  it('requires authentication', async () => {
    await request()
      .post('/api/v1/feedback')
      .send({
        userType: 'CUSTOMER',
        rating: 4,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(401);
  });

  it('replays the same idempotent request without creating a duplicate', async () => {
    const payload = {
      userType: 'CUSTOMER',
      rating: 4,
      createdAt: '2026-09-06T21:00:00.000Z',
    };
    const first = await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .set('idempotency-key', 'same-feedback-request')
      .send(payload)
      .expect(201);
    const replay = await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .set('idempotency-key', 'same-feedback-request')
      .send(payload)
      .expect(201);

    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.body.id).toBe(first.body.id);
    const prisma = await getPrisma();
    expect(await prisma.experienceFeedback.count()).toBe(1);
  });

  it('rejects reuse of an idempotency key with a different payload', async () => {
    const baseRequest = request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .set('idempotency-key', 'conflicting-feedback-request');

    await baseRequest
      .send({
        userType: 'CUSTOMER',
        rating: 4,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(201);

    await request()
      .post('/api/v1/feedback')
      .set('authorization', `Bearer ${makeCustomerToken()}`)
      .set('idempotency-key', 'conflicting-feedback-request')
      .send({
        userType: 'CUSTOMER',
        rating: 2,
        createdAt: '2026-09-06T21:00:00.000Z',
      })
      .expect(409);
  });
});
