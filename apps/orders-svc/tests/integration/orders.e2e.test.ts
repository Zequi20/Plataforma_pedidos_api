import { describe, beforeAll, afterAll, beforeEach, it, expect } from 'vitest';

import {
  OperationalMessageType,
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PriceStatus,
} from '#prisma/client';

import type { Redis } from 'ioredis';

import {
  makeCourierToken,
  makeAdminToken,
  makeCustomerToken,
  makeOtherCustomerToken,
  makeIdempotencyKey,
  makeMerchantToken,
  makeOtherMerchantToken,
  makeOtherCourierToken,
} from '../setup-env';
import { createTestApp, getPrisma, resetState, shutdown } from '../helpers/test-context';

let request: Awaited<ReturnType<typeof createTestApp>>['request'];
let redis: Redis;

beforeAll(async () => {
  const app = await createTestApp();
  request = app.request;
  redis = app.redis;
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
      quantity: 2,
    },
  ],
});

const createPickupOrderPayload = () => ({
  merchantId: 101,
  fulfillmentType: OrderFulfillmentType.PICKUP,
  currency: 'PYG',
  items: [
    {
      productId: 1001,
      quantity: 1,
    },
  ],
});

const customerHeaders = () => ({
  authorization: `Bearer ${makeCustomerToken()}`,
  'content-type': 'application/json',
});

const otherCustomerHeaders = () => ({
  authorization: `Bearer ${makeOtherCustomerToken()}`,
  'content-type': 'application/json',
});

const merchantHeaders = () => ({
  authorization: `Bearer ${makeMerchantToken()}`,
  'content-type': 'application/json',
});

const otherMerchantHeaders = () => ({
  authorization: `Bearer ${makeOtherMerchantToken()}`,
  'content-type': 'application/json',
});

const adminHeaders = () => ({
  authorization: `Bearer ${makeAdminToken()}`,
  'content-type': 'application/json',
});

const courierHeaders = (token = makeCourierToken()) => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

const createCustomOrderPayload = () => ({
  origin: {
    label: 'Negocio externo X',
    address: 'Av. España 123, Asunción',
    latitude: -25.2822,
    longitude: -57.6351,
  },
  productDescription: 'Una estufa; consultar antes si cambia la marca',
  destination: {
    address: 'Tte. Fariña 456, Asunción',
    latitude: -25.29,
    longitude: -57.62,
  },
  notes: 'Si no hay en color negro, consultar',
  contactPhone: '+595981123456',
  currency: 'PYG',
});

interface AssignedOrderReference {
  id: number;
  version: number;
  courierId: number;
  courierToken: string;
  otherCourierToken: string;
}

interface CourierOfferReference {
  id: number;
  orderId: number;
  courierId: number;
  round: number;
  sequence: number;
  merchantFavorite: boolean;
  status: string;
  offeredAt: string;
  expiresAt: string;
  order: {
    status: OrderStatus;
    courier: { id: number } | null;
  };
}

const waitForOrderStatus = async (
  orderId: number,
  status: OrderStatus,
  headers = customerHeaders(),
) => {
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    const response = await request()
      .get(`/api/v1/orders/${String(orderId)}`)
      .set(headers)
      .expect(200);

    if (response.body.status === status) {
      return response;
    }

    if (status === OrderStatus.ASSIGNED) {
      for (const token of [makeCourierToken(), makeOtherCourierToken()]) {
        const currentOffer = await request()
          .get('/api/v1/courier-offers/current')
          .set(courierHeaders(token))
          .expect(200);
        if (currentOffer.body.data?.orderId !== orderId) {
          continue;
        }

        const accepted = await request()
          .post(`/api/v1/courier-offers/${String(currentOffer.body.data.id)}/accept`)
          .set(courierHeaders(token));
        if (accepted.status === 200) {
          return accepted;
        }
      }
    }

    await new Promise(resolve => setTimeout(resolve, 10));
  }

  throw new Error(`Timed out waiting for order ${String(orderId)} to reach ${status}`);
};

const waitForCourierOffer = async (
  orderId: number,
  minimumRound = 1,
): Promise<{ offer: CourierOfferReference; token: string }> => {
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    for (const token of [makeCourierToken(), makeOtherCourierToken()]) {
      const response = await request()
        .get('/api/v1/courier-offers/current')
        .set(courierHeaders(token))
        .expect(200);
      if (
        response.body.data?.orderId === orderId &&
        Number(response.body.data.round) >= minimumRound
      ) {
        return { offer: response.body.data as CourierOfferReference, token };
      }
    }

    await new Promise(resolve => setTimeout(resolve, 10));
  }

  throw new Error(
    `Timed out waiting for a courier offer for order ${String(orderId)} in round ${String(minimumRound)}`,
  );
};

const createAssignedOrder = async (): Promise<AssignedOrderReference> => {
  const created = await request()
    .post('/api/v1/orders')
    .set(customerHeaders())
    .set('idempotency-key', makeIdempotencyKey())
    .send(createOrderPayload())
    .expect(201);

  const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
  const courierId = assigned.body.courier.id as number;
  return {
    id: assigned.body.id as number,
    version: assigned.body.version as number,
    courierId,
    courierToken: courierId === 501 ? makeCourierToken() : makeOtherCourierToken(),
    otherCourierToken: courierId === 501 ? makeOtherCourierToken() : makeCourierToken(),
  };
};

describe('Orders API', () => {
  it('creates one concrete estimated delivery time for the complete order', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        ...createPickupOrderPayload(),
        items: [
          { productId: 1001, quantity: 1 },
          { productId: 1002, quantity: 2 },
        ],
      })
      .expect(201);

    const createdAt = Date.parse(created.body.createdAt as string);
    const estimatedDeliveryAt = Date.parse(created.body.estimatedDeliveryAt as string);

    expect(Number.isFinite(estimatedDeliveryAt)).toBe(true);
    expect(estimatedDeliveryAt - createdAt).toBe(30 * 60_000);
    expect(created.body.items).toHaveLength(2);
    expect(created.body.items[0]).not.toHaveProperty('estimatedDeliveryAt');
    expect(created.body.items[1]).not.toHaveProperty('estimatedDeliveryAt');
  });

  it('allows the owning merchant and an admin to update the estimate', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);
    const merchantEstimate = new Date(Date.now() + 45 * 60_000).toISOString();

    const merchantUpdated = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(merchantHeaders())
      .send({
        estimatedDeliveryAt: merchantEstimate,
        expectedVersion: created.body.version,
      })
      .expect(200);

    expect(merchantUpdated.body.estimatedDeliveryAt).toBe(merchantEstimate);
    expect(merchantUpdated.body.version).toBe(created.body.version + 1);

    const adminEstimate = new Date(Date.now() + 60 * 60_000).toISOString();
    const adminUpdated = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(adminHeaders())
      .send({
        estimatedDeliveryAt: adminEstimate,
        expectedVersion: merchantUpdated.body.version,
      })
      .expect(200);

    expect(adminUpdated.body.estimatedDeliveryAt).toBe(adminEstimate);
    const prisma = await getPrisma();
    const event = await prisma.outboxEvent.findFirst({
      where: {
        aggregateId: String(created.body.id),
        type: 'orders.order.estimated_delivery_updated',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(event?.payload).toMatchObject({
      orderId: String(created.body.id),
      customerId: 201,
      previousEstimatedDeliveryAt: merchantEstimate,
      estimatedDeliveryAt: adminEstimate,
      updatedBy: 1,
      updatedByRole: 'ADMIN',
    });

    const history = await prisma.orderEstimatedDeliveryHistory.findMany({
      where: { orderId: created.body.id as number },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
    });
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      previousEstimatedDeliveryAt: new Date(created.body.estimatedDeliveryAt as string),
      estimatedDeliveryAt: new Date(merchantEstimate),
      changedBy: 301,
      changedByRole: 'MERCHANT',
    });
    expect(history[1]).toMatchObject({
      previousEstimatedDeliveryAt: new Date(merchantEstimate),
      estimatedDeliveryAt: new Date(adminEstimate),
      changedBy: 1,
      changedByRole: 'ADMIN',
    });
    expect((event?.payload as { updatedAt?: string } | undefined)?.updatedAt).toBe(
      history[1]?.changedAt.toISOString(),
    );

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(adminHeaders())
      .send({
        estimatedDeliveryAt: new Date(Date.now() + 90 * 60_000).toISOString(),
        expectedVersion: merchantUpdated.body.version,
      })
      .expect(409);
    await expect(
      prisma.orderEstimatedDeliveryHistory.count({ where: { orderId: created.body.id as number } }),
    ).resolves.toBe(2);
  });

  it('allows only the assigned courier to update the estimate', async () => {
    const order = await createAssignedOrder();
    const estimate = new Date(Date.now() + 40 * 60_000).toISOString();

    await request()
      .patch(`/api/v1/orders/${String(order.id)}/estimated-delivery`)
      .set(courierHeaders(order.otherCourierToken))
      .send({ estimatedDeliveryAt: estimate, expectedVersion: order.version })
      .expect(403);

    const updated = await request()
      .patch(`/api/v1/orders/${String(order.id)}/estimated-delivery`)
      .set(courierHeaders(order.courierToken))
      .send({ estimatedDeliveryAt: estimate, expectedVersion: order.version })
      .expect(200);

    expect(updated.body.estimatedDeliveryAt).toBe(estimate);
    const history = await (
      await getPrisma()
    ).orderEstimatedDeliveryHistory.findFirst({
      where: { orderId: order.id },
      orderBy: { changedAt: 'desc' },
    });
    expect(history).toMatchObject({
      estimatedDeliveryAt: new Date(estimate),
      changedBy: order.courierToken === makeCourierToken() ? 401 : 402,
      changedByRole: 'COURIER',
    });
  });

  it('rejects estimate changes from another merchant, invalid dates and past dates', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);
    const future = new Date(Date.now() + 45 * 60_000).toISOString();

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(otherMerchantHeaders())
      .send({ estimatedDeliveryAt: future, expectedVersion: created.body.version })
      .expect(403);

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(merchantHeaders())
      .send({ estimatedDeliveryAt: 'en 30 minutos', expectedVersion: created.body.version })
      .expect(400);

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(merchantHeaders())
      .send({
        estimatedDeliveryAt: '2099-09-10T14:00:00.000',
        expectedVersion: created.body.version,
      })
      .expect(400);

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/estimated-delivery`)
      .set(merchantHeaders())
      .send({
        estimatedDeliveryAt: new Date(Date.now() - 60_000).toISOString(),
        expectedVersion: created.body.version,
      })
      .expect(400);

    await expect(
      (await getPrisma()).orderEstimatedDeliveryHistory.count({
        where: { orderId: created.body.id as number },
      }),
    ).resolves.toBe(0);
  });

  it('rejects estimate changes after delivery or cancellation', async () => {
    const createFinalOrder = async (finalStatus: OrderStatus) => {
      const created = await request()
        .post('/api/v1/orders')
        .set(customerHeaders())
        .set('idempotency-key', makeIdempotencyKey())
        .send(createPickupOrderPayload())
        .expect(201);
      let current = created;
      if (finalStatus === OrderStatus.DELIVERED) {
        current = await request()
          .patch(`/api/v1/orders/${String(created.body.id)}/status`)
          .set(adminHeaders())
          .send({ toStatus: OrderStatus.CONFIRMED, expectedVersion: created.body.version })
          .expect(200);
      }
      return request()
        .patch(`/api/v1/orders/${String(created.body.id)}/status`)
        .set(adminHeaders())
        .send({ toStatus: finalStatus, expectedVersion: current.body.version })
        .expect(200);
    };

    for (const status of [OrderStatus.DELIVERED, OrderStatus.CANCELED]) {
      const finalized = await createFinalOrder(status);
      await request()
        .patch(`/api/v1/orders/${String(finalized.body.id)}/estimated-delivery`)
        .set(adminHeaders())
        .send({
          estimatedDeliveryAt: new Date(Date.now() + 45 * 60_000).toISOString(),
          expectedVersion: finalized.body.version,
        })
        .expect(409);
    }
  });

  it('includes the backend courier availability in the existing dashboard response', async () => {
    const response = await request()
      .get('/api/v1/orders?roleScope=courier')
      .set(courierHeaders())
      .expect(200);

    expect(response.body.summary).toMatchObject({
      available: true,
      isOnline: true,
      todayDeliveries: 0,
      todayEarnings: null,
      todayEarningsStatus: 'NOT_TRACKED',
    });
  });

  it('lists only orders associated with the authenticated customer', async () => {
    const ownOrder = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const otherCustomerOrder = await request()
      .post('/api/v1/orders')
      .set(otherCustomerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const response = await request()
      .get('/api/v1/orders?roleScope=customer')
      .set(customerHeaders())
      .expect(200);

    const orderIds = (response.body.data as Array<{ id: number }>).map(order => order.id);
    expect(orderIds).toContain(ownOrder.body.id);
    expect(orderIds).not.toContain(otherCustomerOrder.body.id);
  });

  it('rejects a global orders query from a customer', async () => {
    const response = await request()
      .get('/api/v1/orders?roleScope=admin')
      .set(customerHeaders())
      .expect(403);

    expect(response.body.detail).toBe('Only admins can query all orders');
  });

  it('offers catalog delivery orders and assigns only after courier acceptance', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    expect(created.body.courier).toBeNull();
    expect(created.body.fulfillmentType).toBe(OrderFulfillmentType.DELIVERY);
    expect(created.body.status).toBe(OrderStatus.PLACED);
    expect(created.body.version).toBe(0);
    expect(created.body.history).toMatchObject([
      { fromStatus: null, toStatus: OrderStatus.PLACED },
    ]);

    const confirmed = await waitForOrderStatus(created.body.id as number, OrderStatus.CONFIRMED);
    expect(confirmed.body.courier).toBeNull();
    expect(confirmed.body.version).toBe(1);

    const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
    const assignedCourierId = assigned.body.courier.id as number;
    expect([501, 502]).toContain(assignedCourierId);
    expect(assigned.body.version).toBe(2);
    expect(assigned.body.history).toMatchObject([
      { fromStatus: null, toStatus: OrderStatus.PLACED },
      {
        fromStatus: OrderStatus.PLACED,
        toStatus: OrderStatus.CONFIRMED,
      },
      {
        fromStatus: OrderStatus.CONFIRMED,
        toStatus: OrderStatus.ASSIGNED,
      },
    ]);

    const assignmentEvent = await (
      await getPrisma()
    ).outboxEvent.findFirst({
      where: { aggregateId: String(created.body.id), type: 'orders.order.assigned' },
    });
    expect(assignmentEvent?.payload).toMatchObject({
      courierId: assignedCourierId,
      courierUserId: assignedCourierId === 501 ? 401 : 402,
      merchantId: 101,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      automatic: true,
      merchantFavorite: true,
    });
  });

  it('lets only the selected courier reject an offer and immediately advances to the next one', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const first = await waitForCourierOffer(created.body.id as number);
    expect(first.offer).toMatchObject({
      orderId: created.body.id,
      status: 'PENDING',
      round: 1,
      sequence: 1,
      order: {
        status: OrderStatus.CONFIRMED,
        courier: null,
      },
    });
    expect(Date.parse(first.offer.expiresAt)).toBeGreaterThan(Date.parse(first.offer.offeredAt));

    const otherToken =
      first.token === makeCourierToken() ? makeOtherCourierToken() : makeCourierToken();
    const forbidden = await request()
      .post(`/api/v1/courier-offers/${String(first.offer.id)}/accept`)
      .set(courierHeaders(otherToken))
      .expect(403);
    expect(forbidden.body.code).toBe('OFFER_NOT_OWNED');

    const rejected = await request()
      .post(`/api/v1/courier-offers/${String(first.offer.id)}/reject`)
      .set(courierHeaders(first.token))
      .expect(200);
    expect(rejected.body.data.status).toBe('REJECTED');

    const second = await waitForCourierOffer(created.body.id as number);
    expect(second.offer.id).not.toBe(first.offer.id);
    expect(second.offer.courierId).not.toBe(first.offer.courierId);
    expect(second.offer).toMatchObject({ round: 1, sequence: 2, status: 'PENDING' });

    const assigned = await request()
      .post(`/api/v1/courier-offers/${String(second.offer.id)}/accept`)
      .set(courierHeaders(second.token))
      .expect(200);
    expect(assigned.body.status).toBe(OrderStatus.ASSIGNED);
    expect(assigned.body.courier.id).toBe(second.offer.courierId);
  });

  it('expires unanswered offers and starts another round after every courier was tried', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const firstRoundOffer = await waitForCourierOffer(created.body.id as number);
    const secondRoundOffer = await waitForCourierOffer(created.body.id as number, 2);

    expect(secondRoundOffer.offer.round).toBe(2);
    expect(secondRoundOffer.offer.sequence).toBe(1);

    const prisma = await getPrisma();
    const firstRound = await prisma.courierOffer.findMany({
      where: { orderId: created.body.id as number, round: 1 },
      orderBy: { sequence: 'asc' },
    });
    expect(firstRound).toHaveLength(2);
    expect(firstRound.every(offer => offer.status === 'EXPIRED')).toBe(true);
    expect(firstRound[0]?.id).toBe(firstRoundOffer.offer.id);

    await request()
      .post(`/api/v1/courier-offers/${String(secondRoundOffer.offer.id)}/accept`)
      .set(courierHeaders(secondRoundOffer.token))
      .expect(200);
  });

  it('waits for preparation before assigning orders for merchants using the manual flow', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        merchantId: 102,
        address: 'Slow kitchen, Asunción',
        currency: 'PYG',
        items: [{ productId: 1007, quantity: 1 }],
      })
      .expect(201);

    await new Promise(resolve => setTimeout(resolve, 300));

    const stillPlaced = await request()
      .get(`/api/v1/orders/${String(created.body.id)}`)
      .set(customerHeaders())
      .expect(200);
    expect(stillPlaced.body.status).toBe(OrderStatus.PLACED);
    expect(stillPlaced.body.courier).toBeNull();

    const prepared = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/status`)
      .set(adminHeaders())
      .send({
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: created.body.version,
      })
      .expect(200);

    expect(prepared.body.status).toBe(OrderStatus.CONFIRMED);
    expect(prepared.body.courier).toBeNull();

    const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
    expect([501, 502]).toContain(assigned.body.courier.id);
    expect(assigned.body.history).toMatchObject([
      { fromStatus: null, toStatus: OrderStatus.PLACED },
      { fromStatus: OrderStatus.PLACED, toStatus: OrderStatus.CONFIRMED },
      { fromStatus: OrderStatus.CONFIRMED, toStatus: OrderStatus.ASSIGNED },
    ]);
  });

  it('creates a custom delivery without catalog or merchant data', async () => {
    const created = await request()
      .post('/api/v1/orders/custom')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createCustomOrderPayload())
      .expect(201);

    expect(created.body.orderType).toBe(OrderType.CUSTOM);
    expect(created.body.fulfillmentType).toBe(OrderFulfillmentType.DELIVERY);
    expect(created.body.merchant).toBeNull();
    expect(created.body.courier).toBeNull();
    expect(created.body.status).toBe(OrderStatus.PLACED);
    expect(created.body.items).toEqual([]);
    expect(created.body.total).toBeNull();
    expect(created.body.priceStatus).toBe(PriceStatus.PENDING);
    expect(Number(created.body.estimatedDeliveryCost)).toBeGreaterThan(0);
    expect(created.body.customRequest.productDescription).toBe(
      createCustomOrderPayload().productDescription,
    );

    const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
    expect([501, 502]).toContain(assigned.body.courier.id);
  });

  it('accepts, confirms the price and picks up a custom delivery', async () => {
    const created = await request()
      .post('/api/v1/orders/custom')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createCustomOrderPayload())
      .expect(201);

    const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
    const assignedCourierId = assigned.body.courier.id as number;
    const assignedCourierToken =
      assignedCourierId === 501 ? makeCourierToken() : makeOtherCourierToken();
    const otherCourierToken =
      assignedCourierId === 501 ? makeOtherCourierToken() : makeCourierToken();

    expect(assigned.body.status).toBe(OrderStatus.ASSIGNED);
    const assignmentEvent = await (
      await getPrisma()
    ).outboxEvent.findFirst({
      where: { type: 'orders.order.assigned' },
    });
    expect(assignmentEvent?.payload).toMatchObject({
      courierId: assignedCourierId,
      courierUserId: assignedCourierId === 501 ? 401 : 402,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      automatic: true,
      merchantFavorite: false,
    });

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/status`)
      .set(courierHeaders(assignedCourierToken))
      .send({ toStatus: OrderStatus.PICKED_UP, expectedVersion: assigned.body.version })
      .expect(409);

    await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/price`)
      .set(courierHeaders(otherCourierToken))
      .send({ total: 350000, expectedVersion: assigned.body.version })
      .expect(403);

    const priced = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/price`)
      .set(courierHeaders(assignedCourierToken))
      .send({ total: 350000, expectedVersion: assigned.body.version })
      .expect(200);

    expect(priced.body.total).toBe('350000');
    expect(priced.body.priceStatus).toBe(PriceStatus.CONFIRMED);

    const pickedUp = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/status`)
      .set(courierHeaders(assignedCourierToken))
      .send({ toStatus: OrderStatus.PICKED_UP, expectedVersion: priced.body.version })
      .expect(200);

    expect(pickedUp.body.status).toBe(OrderStatus.PICKED_UP);
  });

  it('assigns a custom delivery to the active courier with fewer orders', async () => {
    const existingOrder = await createAssignedOrder();

    const created = await request()
      .post('/api/v1/orders/custom')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createCustomOrderPayload())
      .expect(201);

    const assigned = await waitForOrderStatus(created.body.id as number, OrderStatus.ASSIGNED);
    expect(assigned.body.courier.id).not.toBe(existingOrder.courierId);
    expect(assigned.body.status).toBe(OrderStatus.ASSIGNED);
  });

  it('creates pickup orders without address', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createPickupOrderPayload())
      .expect(201);

    expect(created.body.fulfillmentType).toBe(OrderFulfillmentType.PICKUP);
    expect(created.body.address).toBeNull();
    expect(created.body.courier).toBeNull();
    expect(created.body.status).toBe(OrderStatus.PLACED);
  });

  it('creates a mixed product and service order when delivery is shared', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        ...createOrderPayload(),
        items: [
          { productId: 1001, quantity: 1 },
          { productId: 1004, quantity: 1 },
        ],
      })
      .expect(201);

    expect(created.body.fulfillmentType).toBe(OrderFulfillmentType.DELIVERY);
    expect(created.body.items).toHaveLength(2);
  });

  it('rejects a mixed order when the selected fulfillment type is not shared', async () => {
    const response = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        ...createPickupOrderPayload(),
        items: [
          { productId: 1001, quantity: 1 },
          { productId: 1004, quantity: 1 },
        ],
      })
      .expect(409);

    expect(response.body).toMatchObject({
      title: 'Incompatible fulfillment',
    });
    expect(response.body.detail).toContain('allowed: DELIVERY');
  });

  it('rejects mixed items without a shared fulfillment type', async () => {
    const response = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        ...createOrderPayload(),
        items: [
          { productId: 1004, quantity: 1 },
          { productId: 1006, quantity: 1 },
        ],
      })
      .expect(409);

    expect(response.body).toMatchObject({
      title: 'Incompatible fulfillment',
    });
    expect(response.body.detail).toContain('split them into separate orders');
  });

  it('rejects items whose canonical availability status is not available', async () => {
    const response = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send({
        ...createPickupOrderPayload(),
        items: [{ productId: 1003, quantity: 1 }],
      })
      .expect(409);

    expect(response.body.title).toBe('Productos no disponibles');
    expect(response.body.detail).toContain('Out of stock item');
    expect(response.body.detail).toContain('Sin stock');
    expect(response.body.detail).toContain('Actualiza el carrito');
    expect(response.body.detail).not.toContain('Catalog items not available');
    expect(response.body).toMatchObject({
      code: 'CART_PRODUCTS_UNAVAILABLE',
      unavailableProducts: [
        {
          productId: 1003,
          name: 'Out of stock item',
          availabilityStatus: 'OUT_OF_STOCK',
        },
      ],
    });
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
        expectedVersion: created.body.version,
      })
      .expect(200);

    expect(confirmed.body.status).toBe(OrderStatus.CONFIRMED);
    expect(confirmed.body.courier).toBeNull();

    const delivered = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(merchantHeaders())
      .send({
        toStatus: OrderStatus.DELIVERED,
        expectedVersion: confirmed.body.version,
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
        expectedVersion: created.body.version,
      })
      .expect(200);

    await request()
      .post(`/api/v1/orders/${orderId}/assign`)
      .set(merchantHeaders())
      .send({
        courierId: 501,
        expectedVersion: confirmed.body.version,
      })
      .expect(409)
      .expect(response => {
        expect(response.body.detail).toBe('Pickup orders do not require courier assignment');
      });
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

  it('adds products to an existing order and recalculates totals', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const orderId = created.body.id as number;

    const updated = await request()
      .patch(`/api/v1/orders/${orderId}/items`)
      .set(customerHeaders())
      .send({
        expectedVersion: created.body.version,
        items: [{ productId: 1002, quantity: 1 }],
      })
      .expect(200);

    expect(updated.body.version).toBe(created.body.version + 1);
    expect(Number(updated.body.total)).toBe(49.9);

    const items = updated.body.items as Array<{ productId: number; quantity: number }>;
    const existingItem = items.find(item => item.productId === 1001);
    const appendedItem = items.find(item => item.productId === 1002);

    expect(existingItem?.quantity).toBe(2);
    expect(appendedItem?.quantity).toBe(1);
  });

  it('rejects adding an item incompatible with the existing order fulfillment', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const response = await request()
      .patch(`/api/v1/orders/${String(created.body.id)}/items`)
      .set(customerHeaders())
      .send({
        expectedVersion: created.body.version,
        items: [{ productId: 1005, quantity: 1 }],
      })
      .expect(409);

    expect(response.body).toMatchObject({
      title: 'Incompatible fulfillment',
    });
    expect(response.body.detail).toContain('allowed: PICKUP');
  });

  it('rejects adding items once a courier has been assigned', async () => {
    const created = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const orderId = created.body.id as number;

    const assigned = await waitForOrderStatus(orderId, OrderStatus.ASSIGNED);
    const response = await request()
      .patch(`/api/v1/orders/${orderId}/items`)
      .set(customerHeaders())
      .send({
        expectedVersion: assigned.body.version,
        items: [{ productId: 1002, quantity: 1 }],
      })
      .expect(409);

    expect(response.body).toMatchObject({
      title: 'Order cannot be updated',
      detail: 'Order status ASSIGNED does not allow adding items',
    });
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

    const assigned = await waitForOrderStatus(orderId, OrderStatus.ASSIGNED);
    const assignedCourierId = assigned.body.courier.id as number;
    const assignedCourierToken =
      assignedCourierId === 501 ? makeCourierToken() : makeOtherCourierToken();
    const pickedUp = await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(courierHeaders(assignedCourierToken))
      .send({
        toStatus: OrderStatus.PICKED_UP,
        expectedVersion: assigned.body.version,
      })
      .expect(200);

    expect(pickedUp.body.status).toBe(OrderStatus.PICKED_UP);

    await request()
      .patch(`/api/v1/orders/${orderId}/status`)
      .set(courierHeaders(assignedCourierToken))
      .send({
        toStatus: OrderStatus.DELIVERED,
        expectedVersion: assigned.body.version,
      })
      .expect(409);
  });

  it('balances automatic delivery assignments between active couriers', async () => {
    const first = await request()
      .post('/api/v1/orders')
      .set(customerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const second = await request()
      .post('/api/v1/orders')
      .set(otherCustomerHeaders())
      .set('idempotency-key', makeIdempotencyKey())
      .send(createOrderPayload())
      .expect(201);

    const firstAssigned = await waitForOrderStatus(first.body.id as number, OrderStatus.ASSIGNED);
    const secondAssigned = await waitForOrderStatus(
      second.body.id as number,
      OrderStatus.ASSIGNED,
      otherCustomerHeaders(),
    );

    expect(new Set([firstAssigned.body.courier.id, secondAssigned.body.courier.id])).toEqual(
      new Set([501, 502]),
    );
  });

  it('stores only the latest courier location in Redis and exposes it to the customer', async () => {
    const order = await createAssignedOrder();
    const capturedAt = new Date().toISOString();

    const updated = await request()
      .put(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(courierHeaders(order.courierToken))
      .send({
        latitude: -25.28646,
        longitude: -57.647,
        accuracyMeters: 8.4,
        heading: 145.2,
        speedMetersPerSecond: 6.1,
        capturedAt,
      })
      .expect(200);

    expect(updated.body.accepted).toBe(true);
    expect(updated.body.data).toMatchObject({
      orderId: String(order.id),
      courierId: order.courierId,
      latitude: -25.28646,
      longitude: -57.647,
      capturedAt,
    });

    const key = `orders-svc:tracking:order:${String(order.id)}`;
    expect(await redis.ttl(key)).toBeGreaterThan(0);

    const location = await request()
      .get(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(customerHeaders())
      .expect(200);

    expect(location.body.data).toMatchObject({
      courierId: order.courierId,
      latitude: -25.28646,
      longitude: -57.647,
    });
  });

  it('rejects location updates from a courier who is not assigned to the order', async () => {
    const order = await createAssignedOrder();

    await request()
      .put(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(courierHeaders(order.otherCourierToken))
      .send({
        latitude: -25.28646,
        longitude: -57.647,
        capturedAt: new Date().toISOString(),
      })
      .expect(403);
  });

  it('does not replace a current location with an older sample', async () => {
    const order = await createAssignedOrder();
    const currentTime = new Date();

    await request()
      .put(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(courierHeaders(order.courierToken))
      .send({
        latitude: -25.28,
        longitude: -57.64,
        capturedAt: currentTime.toISOString(),
      })
      .expect(200);

    const stale = await request()
      .put(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(courierHeaders(order.courierToken))
      .send({
        latitude: -25.29,
        longitude: -57.65,
        capturedAt: new Date(currentTime.getTime() - 1000).toISOString(),
      })
      .expect(200);

    expect(stale.body.accepted).toBe(false);
    expect(stale.body.data.latitude).toBe(-25.28);
    expect(stale.body.data.longitude).toBe(-57.64);
  });

  it('removes the courier location when the order is delivered', async () => {
    const order = await createAssignedOrder();
    const key = `orders-svc:tracking:order:${String(order.id)}`;

    await request()
      .put(`/api/v1/orders/${String(order.id)}/courier-location`)
      .set(courierHeaders(order.courierToken))
      .send({
        latitude: -25.28646,
        longitude: -57.647,
        capturedAt: new Date().toISOString(),
      })
      .expect(200);

    const pickedUp = await request()
      .patch(`/api/v1/orders/${String(order.id)}/status`)
      .set(courierHeaders(order.courierToken))
      .send({
        toStatus: OrderStatus.PICKED_UP,
        expectedVersion: order.version,
      })
      .expect(200);

    await request()
      .patch(`/api/v1/orders/${String(order.id)}/status`)
      .set(courierHeaders(order.courierToken))
      .send({
        toStatus: OrderStatus.DELIVERED,
        expectedVersion: pickedUp.body.version,
      })
      .expect(200);

    expect(await redis.exists(key)).toBe(0);
  });

  it('allows the assigned courier to send a predefined operational message', async () => {
    const order = await createAssignedOrder();

    const response = await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.ARRIVING })
      .expect(201);

    expect(response.body.data).toMatchObject({
      orderId: order.id,
      senderId: order.courierId === 501 ? 401 : 402,
      courierId: order.courierId,
      type: OperationalMessageType.ARRIVING,
      text: 'Estoy llegando.',
    });

    const stored = await (
      await getPrisma()
    ).orderOperationalMessage.findUnique({
      where: { id: response.body.data.id as number },
    });
    expect(stored).toMatchObject({
      orderId: order.id,
      courierId: order.courierId,
      type: OperationalMessageType.ARRIVING,
      text: 'Estoy llegando.',
    });

    const event = await (
      await getPrisma()
    ).outboxEvent.findFirst({
      where: {
        aggregateId: String(order.id),
        type: 'orders.order.operational_message_created',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(event?.payload).toMatchObject({
      orderId: String(order.id),
      messageId: response.body.data.id,
      customerId: 201,
      courierId: order.courierId,
      messageType: OperationalMessageType.ARRIVING,
      text: 'Estoy llegando.',
    });
  });

  it('validates custom operational messages and only accepts up to 300 characters', async () => {
    const order = await createAssignedOrder();
    const customText = 'x'.repeat(300);

    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.OTHER, text: customText })
      .expect(201);

    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.OTHER, text: 'x'.repeat(301) })
      .expect(400);

    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.OTHER })
      .expect(400);
  });

  it('rejects messages from a courier who is not assigned to the order', async () => {
    const order = await createAssignedOrder();

    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.otherCourierToken))
      .send({ type: OperationalMessageType.TRAFFIC_DELAY })
      .expect(403);
  });

  it('returns the customer message history in chronological pages', async () => {
    const order = await createAssignedOrder();

    const firstMessage = await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.ARRIVING })
      .expect(201);
    const secondMessage = await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({
        type: OperationalMessageType.OTHER,
        text: '  Estoy en la entrada lateral.  ',
      })
      .expect(201);

    const firstPage = await request()
      .get(`/api/v1/orders/${String(order.id)}/messages`)
      .query({ limit: 1 })
      .set(customerHeaders())
      .expect(200);
    expect(firstPage.body.data).toHaveLength(1);
    expect(firstPage.body.data[0]).toMatchObject({
      id: firstMessage.body.data.id,
      type: OperationalMessageType.ARRIVING,
      text: 'Estoy llegando.',
    });
    expect(firstPage.body.cursor).toBe(firstMessage.body.data.id);

    const secondPage = await request()
      .get(`/api/v1/orders/${String(order.id)}/messages`)
      .query({ limit: 1, cursor: firstPage.body.cursor })
      .set(customerHeaders())
      .expect(200);
    expect(secondPage.body.data).toHaveLength(1);
    expect(secondPage.body.data[0]).toMatchObject({
      id: secondMessage.body.data.id,
      type: OperationalMessageType.OTHER,
      text: 'Estoy en la entrada lateral.',
    });
    expect(secondPage.body.cursor).toBeNull();
  });

  it('restricts history to the customer who owns the order and does not allow customer replies', async () => {
    const order = await createAssignedOrder();

    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .send({ type: OperationalMessageType.ADDRESS_NOT_FOUND })
      .expect(201);

    await request()
      .get(`/api/v1/orders/${String(order.id)}/messages`)
      .set(otherCustomerHeaders())
      .expect(403);
    await request()
      .get(`/api/v1/orders/${String(order.id)}/messages`)
      .set(courierHeaders(order.courierToken))
      .expect(403);
    await request()
      .get(`/api/v1/orders/${String(order.id)}/messages`)
      .set(adminHeaders())
      .expect(403);
    await request()
      .post(`/api/v1/orders/${String(order.id)}/messages`)
      .set(customerHeaders())
      .send({ type: OperationalMessageType.OTHER, text: '¿Dónde estás?' })
      .expect(403);
  });
});
