import { randomUUID } from 'node:crypto';

import { describe, beforeAll, afterAll, beforeEach, it, expect } from 'vitest';

import { OrderStatus } from '#prisma/client';

import { makeCustomerToken, makeIdempotencyKey, makeMerchantToken } from '../setup-env';
import { createTestApp, resetState, shutdown } from '../helpers/test-context';

let request: ReturnType<typeof createTestApp>['request'];

beforeAll(async () => {
  const app = await createTestApp();
  request = app.request;
});

beforeEach(async () => {
  await resetState();
});

afterAll(async () => {
  await shutdown();
});

const createOrderPayload = () => ({
  merchantId: 'merchant-demo',
  address: '742 Evergreen Terrace, Springfield',
  currency: 'USD',
  items: [
    {
      sku: 'SKU-' + randomUUID().slice(0, 8),
      name: 'Test Item',
      quantity: 2,
      unitPrice: 19.95
    }
  ]
});

const customerHeaders = () => ({
  authorization: `Bearer ${makeCustomerToken()}`,
  'content-type': 'application/json'
});

const merchantHeaders = () => ({
  authorization: `Bearer ${makeMerchantToken()}`,
  'content-type': 'application/json'
});

describe('Orders API', () => {
  it('reuses the same response for duplicate idempotent create requests', async () => {
    const payload = createOrderPayload();
    const idempotencyKey = makeIdempotencyKey();

    const first = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', idempotencyKey)
      .send(payload)
      .expect(201);

    const second = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', idempotencyKey)
      .send(payload)
      .expect(201);

    expect(second.body.id).toBe(first.body.id);
    expect(second.body.version).toBe(first.body.version);
  });

  it('detects optimistic locking conflicts on stale status updates', async () => {
    const payload = createOrderPayload();

    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(payload)
      .expect(201);

    const orderId = created.body.id as string;

    const confirmResponse = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: 0
      })
      .expect(200);

    expect(confirmResponse.body.status).toBe(OrderStatus.CONFIRMED);

    await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.PICKED_UP,
        expectedVersion: 0
      })
      .expect(409);
  });

  it('allows only one concurrent assignment to succeed', async () => {
    const payload = createOrderPayload();

    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(payload)
      .expect(201);

    const orderId = created.body.id as string;

    const confirmed = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: 0
      })
      .expect(200);

    const nextVersion = confirmed.body.version as number;

    const [first, second] = await Promise.all([
      request()
        .post(`/api/v1/orders/${orderId}/assign`)
        .set(merchantHeaders())
        .send({
          courierId: 'courier-demo',
          expectedVersion: nextVersion
        }),
      request()
        .post(`/api/v1/orders/${orderId}/assign`)
        .set(merchantHeaders())
        .send({
          courierId: 'courier-demo',
          expectedVersion: nextVersion
        })
    ]);

    const statuses = [first.status, second.status];
    expect(statuses.filter(status => status === 200).length).toBe(1);
    expect(statuses.filter(status => status === 409).length).toBe(1);
  });
});
