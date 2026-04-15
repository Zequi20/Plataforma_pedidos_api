import { describe, beforeAll, afterAll, beforeEach, it, expect } from 'vitest';

import { OrderFulfillmentType, OrderStatus } from '#prisma/client';

import { makeCustomerToken, makeIdempotencyKey, makeMerchantToken } from '../setup-env';
import { createTestApp, resetState, shutdown } from '../helpers/test-context';

let request: Awaited<ReturnType<typeof createTestApp>>['request'];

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
  merchantId: 101,
  address: '742 Evergreen Terrace, Springfield',
  currency: 'PYG',
  items: [
    {
      productId: 1001,
      quantity: 2
    }
  ]
});

const createPickupOrderPayload = () => ({
  merchantId: 101,
  fulfillmentType: OrderFulfillmentType.PICKUP,
  currency: 'PYG',
  items: [
    {
      productId: 1001,
      quantity: 1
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
  it('creates pickup orders without address', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);

    expect(created.body.fulfillmentType).toBe(OrderFulfillmentType.PICKUP);
    expect(created.body.address).toBeNull();
  });

  it('allows pickup orders to go from confirmed to delivered without assignment', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);

    const orderId = created.body.id as number;

    const confirmed = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: 0
      })
      .expect(200);

    expect(confirmed.body.status).toBe(OrderStatus.CONFIRMED);

    const delivered = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.DELIVERED,
        expectedVersion: confirmed.body.version
      })
      .expect(200);

    expect(delivered.body.status).toBe(OrderStatus.DELIVERED);
  });

  it('rejects courier assignment for pickup orders', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);

    const orderId = created.body.id as number;

    const confirmed = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: 0
      })
      .expect(200);

    await request()
      .post(`/api/v1/orders/${orderId}/assign`)
      .set(merchantHeaders())
      .send({
        courierId: 501,
        expectedVersion: confirmed.body.version
      })
      .expect(409);
  });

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

    const orderId = created.body.id as number;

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

    const orderId = created.body.id as number;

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
          courierId: 501,
          expectedVersion: nextVersion
        }),
      request()
        .post(`/api/v1/orders/${orderId}/assign`)
        .set(merchantHeaders())
        .send({
          courierId: 501,
          expectedVersion: nextVersion
        })
    ]);

    const statuses = [first.status, second.status];
    expect(statuses.filter(status => status === 200).length).toBe(1);
    expect(statuses.filter(status => status === 409).length).toBe(1);
  });
});
