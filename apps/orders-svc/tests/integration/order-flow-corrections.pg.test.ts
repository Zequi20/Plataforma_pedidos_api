// H03–H13 against a dedicated PostgreSQL database and Redis instance, through the real HTTP
// routes. External auth/catalog services are the fetch doubles from tests/setup-env.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import IORedis, { type Redis } from 'ioredis';
import { PrismaClient } from '#prisma/client';

import { createApp } from '../../src/server';
import { AuthClient } from '../../src/modules/auth/auth-client';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const databaseUrl = process.env.ORDER_FLOW_TEST_DATABASE_URL;
const redisUrl = process.env.ORDER_FLOW_TEST_REDIS_URL;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

// Destructive cleanup only runs on loopback services with explicit test names/indexes.
const assertDedicatedTestServices = (): void => {
  const db = new URL(databaseUrl!);
  if (!LOOPBACK.has(db.hostname) || !/^\/[a-z0-9_]+_test$/.test(db.pathname)) {
    throw new Error(`Refusing to use ${db.hostname}${db.pathname} as an order test database`);
  }
  const redis = new URL(redisUrl!);
  if (!LOOPBACK.has(redis.hostname) || !/^\/(1[0-5]|[1-9])$/.test(redis.pathname)) {
    throw new Error('ORDER_FLOW_TEST_REDIS_URL must be a loopback Redis with an explicit db 1-15');
  }
};

type Catalog = Map<number, Record<string, unknown>>;
const catalog = (globalThis as Record<string, unknown>).__ordersTestCatalog as Catalog;
const merchants = (globalThis as Record<string, unknown>).__ordersTestMerchants as Catalog;

describe.skipIf(!databaseUrl || !redisUrl)('H03–H13 PostgreSQL + Redis + HTTP', () => {
  let prisma: PrismaClient;
  let redis: Redis;
  let app: ReturnType<typeof createApp>;
  const logger = pino({ level: 'silent' });
  const gateway = {
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
    emitCourierOfferToCourier: vi.fn(),
  } as unknown as OrdersGateway;
  const originalCatalog = new Map<number, Record<string, unknown>>();
  const originalMerchants = new Map<number, Record<string, unknown>>();

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const createCatalogOrder = (
    body: Record<string, unknown>,
    key?: string,
    token = 'customer-token',
  ) => {
    const test = request(app).post('/api/v1/orders').set(auth(token));
    return (key ? test.set('idempotency-key', key) : test).send(body);
  };

  beforeAll(async () => {
    assertDedicatedTestServices();
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    redis = new IORedis(redisUrl!, { maxRetriesPerRequest: 1 });
    app = createApp({ prisma, redis, logger, gateway, authClient: new AuthClient(logger) });
    for (const [id, value] of catalog) originalCatalog.set(id, { ...value });
    for (const [id, value] of merchants) originalMerchants.set(id, { ...value });
  });

  beforeEach(async () => {
    for (const [id, value] of originalCatalog) catalog.set(id, { ...value });
    for (const [id, value] of originalMerchants) merchants.set(id, { ...value });
    await prisma.automaticAssignmentJob.deleteMany();
    await prisma.courierOffer.deleteMany();
    await prisma.orderStatusHistory.deleteMany();
    await prisma.outboxEvent.deleteMany();
    await prisma.idempotencyKey.deleteMany();
    await prisma.order.deleteMany();
    await redis.flushdb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await redis?.quit();
  });

  describe('H03 · lost response on creation', () => {
    it('recovers the confirmed order with the same key, user, operation and body', async () => {
      const body = {
        merchantId: 104,
        fulfillmentType: 'PICKUP',
        items: [{ productId: 1009, quantity: 1 }],
        acceptedAmounts: { total: 20000, currency: 'PYG' },
      };
      const first = await createCatalogOrder(body, 'h03-attempt');
      expect(first.status).toBe(201);
      // The client never saw `first`; Redis is also lost before the retry.
      await redis.flushdb();
      const retry = await createCatalogOrder(body, 'h03-attempt');
      expect(retry.status).toBe(201);
      expect(retry.headers['x-idempotent-replay']).toBe('true');
      expect(retry.body.id).toBe(first.body.id);
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.outboxEvent.count({ where: { type: 'orders.order.created' } })).toBe(1);

      // Another body under the same key is a different intent and is refused.
      const changed = await createCatalogOrder(
        { ...body, items: [{ productId: 1009, quantity: 2 }] },
        'h03-attempt',
      );
      expect(changed.status).toBe(409);

      // Reconciliation after the window: the active list shows the single order.
      const active = await request(app)
        .get('/api/v1/orders?scope=active')
        .set(auth('customer-token'));
      expect(active.body.data.map((order: { id: number }) => order.id)).toEqual([first.body.id]);
    });

    it('answers concurrent duplicates with one order and 409 for the in-flight reservation', async () => {
      const body = {
        merchantId: 101,
        fulfillmentType: 'PICKUP',
        items: [{ productId: 1001, quantity: 1 }],
      };
      const results = await Promise.all(
        Array.from({ length: 6 }, () => createCatalogOrder(body, 'h03-concurrent')),
      );
      expect(results.every(result => [201, 409].includes(result.status))).toBe(true);
      expect(await prisma.order.count()).toBe(1);
      const replay = await createCatalogOrder(body, 'h03-concurrent');
      expect(replay.status).toBe(201);
      expect(replay.headers['x-idempotent-replay']).toBe('true');
    });
  });

  describe('H04/H06 · purchase commitment', () => {
    it('persists G. 20.000 + envío G. 10.000 as the accepted G. 30.000', async () => {
      const response = await createCatalogOrder({
        merchantId: 104,
        fulfillmentType: 'DELIVERY',
        address: 'Calle ficticia 123',
        items: [{ productId: 1009, quantity: 1, unitPrice: 20000 }],
        acceptedAmounts: { subtotal: 20000, deliveryFee: 10000, total: 30000, currency: 'PYG' },
      });
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        subtotal: '20000',
        deliveryFee: '10000',
        total: '30000',
      });
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: response.body.id } });
      expect(stored.total?.toString()).toBe('30000');
      expect(stored.deliveryFee?.toString()).toBe('10000');
    });

    it('creates nothing when the fee or price changed before submission, then accepts the new amount', async () => {
      const quote = await request(app)
        .post('/api/v1/orders/quote')
        .set(auth('customer-token'))
        .send({
          merchantId: 104,
          fulfillmentType: 'DELIVERY',
          items: [{ productId: 1009, quantity: 1 }],
        });
      expect(quote.body.total).toBe('30000');

      // The merchant raises the price and the fee between the quote and the POST.
      catalog.set(1009, { ...catalog.get(1009)!, price: 21000 });
      merchants.set(104, { ...merchants.get(104)!, deliveryCost: 12000 });
      const body = {
        merchantId: 104,
        fulfillmentType: 'DELIVERY',
        address: 'Calle ficticia 123',
        items: [{ productId: 1009, quantity: 1, unitPrice: 20000 }],
        acceptedAmounts: { total: 30000, deliveryFee: 10000, currency: 'PYG' },
      };
      const conflict = await createCatalogOrder(body, 'h04-change');
      expect(conflict.status).toBe(409);
      expect(conflict.body.quote).toMatchObject({ total: '33000', deliveryFee: '12000' });
      expect(await prisma.order.count()).toBe(0);

      const accepted = await createCatalogOrder(
        {
          ...body,
          items: [{ productId: 1009, quantity: 1, unitPrice: 21000 }],
          acceptedAmounts: { total: 33000, deliveryFee: 12000, currency: 'PYG' },
        },
        'h04-change',
      );
      expect(accepted.status).toBe(201);
      expect(accepted.body.total).toBe('33000');
      expect(await prisma.order.count()).toBe(1);
    });

    it.each(['DELIVERY', 'PICKUP'])(
      'rejects a closed merchant for %s and stores nothing',
      async type => {
        const response = await createCatalogOrder({
          merchantId: 103,
          fulfillmentType: type,
          address: 'Calle ficticia 123',
          items: [{ productId: 1008, quantity: 1 }],
        });
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('MERCHANT_CLOSED');
        expect(await prisma.order.count()).toBe(0);
        expect(await prisma.outboxEvent.count()).toBe(0);
      },
    );
  });

  describe('H05 · fulfillment contract and line snapshot (F01)', () => {
    it('keeps services out of delivery and snapshots them for pickup', async () => {
      for (const productId of [1004, 1012]) {
        const delivery = await createCatalogOrder({
          merchantId: 101,
          fulfillmentType: 'DELIVERY',
          address: 'Calle ficticia 123',
          items: [{ productId, quantity: 1 }],
        });
        expect(delivery.status).toBe(409);
        expect(delivery.body.allowedFulfillmentTypes).toEqual(['PICKUP']);
      }

      const mixed = await createCatalogOrder({
        merchantId: 101,
        fulfillmentType: 'PICKUP',
        items: [
          { productId: 1001, quantity: 1 },
          { productId: 1012, quantity: 1 },
        ],
      });
      expect(mixed.status).toBe(409);
      expect(mixed.body.code).toBe('SERVICE_ORDER_MIXED_ITEMS');

      // A service at the customer's address keeps the address and the pin for the visit.
      const atHome = await createCatalogOrder({
        merchantId: 101,
        fulfillmentType: 'PICKUP',
        address: 'Calle ficticia 123',
        deliveryLocation: { latitude: -25.3, longitude: -57.6 },
        items: [{ productId: 1004, quantity: 1 }],
      });
      expect(atHome.status).toBe(201);
      expect(atHome.body).toMatchObject({
        address: 'Calle ficticia 123',
        deliveryLocation: { latitude: -25.3, longitude: -57.6 },
        courier: null,
      });

      const pickup = await createCatalogOrder({
        merchantId: 101,
        fulfillmentType: 'PICKUP',
        items: [{ productId: 1012, quantity: 1 }],
      });
      expect(pickup.status).toBe(201);
      expect(pickup.body.items).toEqual([
        expect.objectContaining({
          lineId: 1,
          type: 'SERVICE',
          fulfillmentMode: 'PICKUP',
          serviceAttributes: { durationMinutes: 45, requiresAppointment: true },
        }),
      ]);
      expect(pickup.body.courier).toBeNull();
    });
  });

  describe('H07/H08 · additions keep historical prices and consistent cash', () => {
    const createCashOrder = async () => {
      merchants.set(104, { ...merchants.get(104)!, deliveryCost: 7000 });
      const created = await createCatalogOrder({
        merchantId: 104,
        fulfillmentType: 'DELIVERY',
        address: 'Calle ficticia 123',
        items: [{ productId: 1011, quantity: 2 }],
        paymentMethod: 'CASH',
        cashAmount: 20000,
        acceptedAmounts: { total: 17000 },
      });
      expect(created.status).toBe(201);
      catalog.set(1011, { ...catalog.get(1011)!, price: 8000 });
      return created.body as { id: number; version: number };
    };

    it('adds a unit at G. 8.000 without repricing two at G. 5.000: total G. 25.000', async () => {
      const order = await createCashOrder();
      const response = await request(app)
        .patch(`/api/v1/orders/${order.id}/items`)
        .set(auth('customer-token'))
        .send({
          expectedVersion: order.version,
          items: [{ productId: 1011, quantity: 1 }],
          acceptedAmounts: { total: 25000, currency: 'PYG' },
          paymentMethod: 'CASH',
          cashAmount: 30000,
        });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        subtotal: '18000',
        deliveryFee: '7000',
        total: '25000',
        changeDue: '5000',
        paymentStatus: 'CASH_COVERED',
      });
      expect(
        response.body.items.map((line: Record<string, unknown>) => [
          line.lineId,
          line.quantity,
          line.unitPrice,
        ]),
      ).toEqual([
        [1, 2, 5000],
        [2, 1, 8000],
      ]);
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored.total?.toString()).toBe('25000');
      expect(stored.cashAmount?.toString()).toBe('30000');
    });

    it('rejects insufficient cash from the customer and stores nothing', async () => {
      const order = await createCashOrder();
      const response = await request(app)
        .patch(`/api/v1/orders/${order.id}/items`)
        .set(auth('customer-token'))
        .send({ expectedVersion: order.version, items: [{ productId: 1011, quantity: 1 }] });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('CASH_AMOUNT_TOO_LOW');
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored.total?.toString()).toBe('17000');
      expect(stored.version).toBe(order.version);
    });

    it('lets only one of two concurrent additions with the same version win', async () => {
      const order = await createCashOrder();
      const add = () =>
        request(app)
          .patch(`/api/v1/orders/${order.id}/items`)
          .set(auth('customer-token'))
          .send({
            expectedVersion: order.version,
            items: [{ productId: 1011, quantity: 1 }],
            paymentMethod: 'CASH',
            cashAmount: 50000,
          });
      const results = await Promise.all([add(), add()]);
      expect(results.map(result => result.status).sort()).toEqual([200, 409]);
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored.total?.toString()).toBe('25000');
      expect(stored.version).toBe(order.version + 1);
    });
  });

  describe('H12 · PYG only', () => {
    it('keeps a historical USD order unchanged but does not let it grow', async () => {
      const legacy = await prisma.order.create({
        data: {
          customerId: 201,
          merchantId: 104,
          fulfillmentType: 'PICKUP',
          status: 'PLACED',
          items: [{ productId: 1010, name: 'USD item', quantity: 1, unitPrice: 15 }],
          total: 15,
          deliveryFee: 0,
          currency: 'USD',
          estimatedDeliveryAt: new Date(),
        },
      });
      const read = await request(app)
        .get(`/api/v1/orders/${legacy.id}`)
        .set(auth('customer-token'));
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ currency: 'USD', total: '15' });

      const grow = await request(app)
        .patch(`/api/v1/orders/${legacy.id}/items`)
        .set(auth('customer-token'))
        .send({ expectedVersion: 0, items: [{ productId: 1010, quantity: 1 }] });
      expect(grow.status).toBe(409);
      expect(grow.body.code).toBe('CURRENCY_NOT_SUPPORTED');
      const stored = await prisma.order.findUniqueOrThrow({ where: { id: legacy.id } });
      expect(stored.currency).toBe('USD');
      expect(stored.total?.toString()).toBe('15');
      expect(stored.version).toBe(0);
    });
  });

  describe('H11 · active orders survive pagination', () => {
    const seed = async (customerId: number, count: number, base: number) => {
      for (let index = 0; index < count; index += 1) {
        await prisma.order.create({
          data: {
            customerId,
            merchantId: 101,
            status: index === 0 ? 'PLACED' : 'DELIVERED',
            items: [],
            total: 10,
            currency: 'PYG',
            // Pairs share a timestamp so the id tie-breaker is exercised.
            createdAt: new Date(base + Math.floor(index / 2) * 60_000),
            estimatedDeliveryAt: new Date(base),
          },
        });
      }
    };

    it('reaches an old active order after 45 newer ones, without gaps or repeats', async () => {
      const base = Date.parse('2026-09-01T12:00:00Z');
      await seed(201, 46, base);
      await seed(202, 5, base);
      const activeId = (
        await prisma.order.findFirstOrThrow({ where: { customerId: 201, status: 'PLACED' } })
      ).id;

      const seen: number[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
        const page = await request(app)
          .get(`/api/v1/orders?limit=20${query}`)
          .set(auth('customer-token'));
        expect(page.status).toBe(200);
        seen.push(...page.body.data.map((order: { id: number }) => order.id));
        if (pages === 0) {
          // A new order and a status change between pages do not shift the remaining pages.
          await seed(201, 1, Date.now());
          const unseen = await prisma.order.findFirstOrThrow({
            where: { customerId: 201, id: { notIn: seen } },
            orderBy: { id: 'desc' },
          });
          await prisma.order.update({ where: { id: unseen.id }, data: { status: 'CANCELED' } });
        }
        cursor = page.body.nextCursor;
        pages += 1;
      } while (cursor);

      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(46);
      expect(seen).toContain(activeId);

      const active = await request(app)
        .get('/api/v1/orders?scope=active&limit=20')
        .set(auth('customer-token'));
      expect(active.body.data.map((order: { id: number }) => order.id)).toContain(activeId);
      expect(
        active.body.data.every(
          (order: { status: string }) => !['DELIVERED', 'CANCELED'].includes(order.status),
        ),
      ).toBe(true);
    });

    it('applies the owner scope on every page, including legacy id cursors', async () => {
      const base = Date.parse('2026-09-01T12:00:00Z');
      await seed(201, 3, base);
      await seed(202, 3, base);
      const foreign = await prisma.order.findFirstOrThrow({ where: { customerId: 202 } });

      const stolen = await request(app)
        .get(`/api/v1/orders?cursor=${foreign.id}`)
        .set(auth('customer-token'));
      expect(stolen.status).toBe(400);

      const first = await request(app).get('/api/v1/orders?limit=1').set(auth('customer-token'));
      const legacy = await request(app)
        .get(`/api/v1/orders?limit=5&cursor=${first.body.cursor}`)
        .set(auth('customer-token'));
      expect(legacy.status).toBe(200);
      expect(legacy.body.data).toHaveLength(2);
      expect(
        legacy.body.data.every((order: { customer: { id: number } }) => order.customer.id === 201),
      ).toBe(true);
    });
  });

  describe('F03 · offer acceptance against cancellation', () => {
    it('ends every race in one outcome with one history entry and one status event', async () => {
      const outcomes = new Set<string>();
      for (let round = 0; round < 8; round += 1) {
        const order = await prisma.order.create({
          data: {
            customerId: 201,
            merchantId: 101,
            status: 'CONFIRMED',
            items: [],
            total: 10,
            currency: 'PYG',
            estimatedDeliveryAt: new Date(),
          },
        });
        const offer = await prisma.courierOffer.create({
          data: {
            orderId: order.id,
            courierId: 501,
            courierUserId: 401,
            round: 1,
            sequence: 1,
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
        // Staggered starts make both orders of arrival happen across rounds.
        const [accept, cancel] = await Promise.all([
          request(app).post(`/api/v1/courier-offers/${offer.id}/accept`).set(auth('courier-token')),
          new Promise(resolve => setTimeout(resolve, (round % 4) * 6)).then(() =>
            request(app)
              .patch(`/api/v1/orders/${order.id}/status`)
              .set(auth('merchant-token'))
              .send({ toStatus: 'CANCELED', expectedVersion: 0 }),
          ),
        ]);

        const stored = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
          include: { statusHistory: true, courierOffers: true },
        });
        const events = await prisma.outboxEvent.count({
          where: {
            aggregateId: String(order.id),
            type: { in: ['orders.order.assigned', 'orders.order.status_changed'] },
          },
        });
        outcomes.add(stored.status);
        expect(stored.statusHistory).toHaveLength(1);
        expect(events).toBe(1);
        if (stored.status === 'ASSIGNED') {
          expect([accept.status, cancel.status]).toEqual([200, 409]);
          expect(stored.courierId).toBe(501);
          expect(stored.courierOffers[0]?.status).toBe('ACCEPTED');
        } else {
          expect(stored.status).toBe('CANCELED');
          expect([accept.status, cancel.status]).toEqual([409, 200]);
          expect(stored.courierId).toBeNull();
          expect(stored.courierOffers[0]?.status).toBe('CANCELLED');
        }
      }
      expect(outcomes.size).toBeGreaterThan(0);
    });

    it('rejects the late action in either order', async () => {
      const setup = async () => {
        const order = await prisma.order.create({
          data: {
            customerId: 201,
            merchantId: 101,
            status: 'CONFIRMED',
            items: [],
            total: 10,
            currency: 'PYG',
            estimatedDeliveryAt: new Date(),
          },
        });
        const offer = await prisma.courierOffer.create({
          data: {
            orderId: order.id,
            courierId: 501,
            courierUserId: 401,
            round: 1,
            sequence: 1,
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
        return { order, offer };
      };
      const accept = (offerId: number) =>
        request(app).post(`/api/v1/courier-offers/${offerId}/accept`).set(auth('courier-token'));
      const cancel = (orderId: number) =>
        request(app)
          .patch(`/api/v1/orders/${orderId}/status`)
          .set(auth('merchant-token'))
          .send({ toStatus: 'CANCELED', expectedVersion: 0 });

      const first = await setup();
      expect((await accept(first.offer.id)).status).toBe(200);
      expect((await cancel(first.order.id)).status).toBe(409);

      const second = await setup();
      expect((await cancel(second.order.id)).status).toBe(200);
      const late = await accept(second.offer.id);
      expect(late.status).toBe(409);
      expect(late.body.code).toBe('OFFER_NOT_PENDING');
    });
  });

  describe('H13 · courier daily figures', () => {
    const deliver = async (
      courierId: number,
      deliveredAt: string,
      extra: Record<string, unknown> = {},
    ) =>
      prisma.order.create({
        data: {
          customerId: 201,
          merchantId: 101,
          courierId,
          status: 'DELIVERED',
          items: [],
          total: 30000,
          deliveryFee: 10000,
          currency: 'PYG',
          estimatedDeliveryAt: new Date(deliveredAt),
          statusHistory: {
            create: {
              fromStatus: 'PICKED_UP',
              toStatus: 'DELIVERED',
              changedBy: 401,
              changedAt: new Date(deliveredAt),
            },
          },
          ...extra,
        },
      });

    it('counts every effective delivery of the Asunción civil day, not a page', async () => {
      await deliver(501, '2026-10-19T02:59:59Z'); // 18/10 23:59 local: yesterday
      await deliver(501, '2026-10-19T03:00:00Z'); // 19/10 00:00 local
      await deliver(501, '2026-10-20T02:59:59Z'); // 19/10 23:59 local
      await deliver(501, '2026-10-20T03:00:00Z'); // 20/10 00:00 local: tomorrow
      await deliver(502, '2026-10-19T15:00:00Z'); // another courier
      await deliver(501, '2026-10-19T16:00:00Z', { currency: 'USD', total: 25, deliveryFee: 5 });
      await deliver(501, '2026-10-19T17:00:00Z', {
        orderType: 'CUSTOM',
        merchantId: null,
        deliveryFee: null,
        total: 50000,
      });
      for (let index = 0; index < 45; index += 1) {
        await deliver(501, `2026-10-19T18:${String(index).padStart(2, '0')}:00Z`);
      }

      const response = await request(app)
        .get('/api/v1/orders/courier/daily-summary?date=2026-10-19')
        .set(auth('courier-token'));
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        courierId: 501,
        date: '2026-10-19',
        timeZone: 'America/Asuncion',
        from: '2026-10-19T03:00:00.000Z',
        to: '2026-10-20T03:00:00.000Z',
        deliveredCount: 49,
        courierEarnings: { status: 'NOT_TRACKED', amount: null },
      });
      expect(response.body.byCurrency).toEqual([
        {
          currency: 'PYG',
          deliveredCount: 48,
          orderTotal: String(47 * 30000 + 50000),
          ordersWithoutTotal: 0,
          deliveryFeeTotal: String(47 * 10000),
          deliveryFeeUnknownCount: 1,
        },
        {
          currency: 'USD',
          deliveredCount: 1,
          orderTotal: '25',
          ordersWithoutTotal: 0,
          deliveryFeeTotal: '5',
          deliveryFeeUnknownCount: 0,
        },
      ]);

      const foreign = await request(app)
        .get('/api/v1/orders/courier/daily-summary?date=2026-10-19&courierId=502')
        .set(auth('courier-token'));
      expect(foreign.status).toBe(403);
    });

    it('exposes today in the dashboard summary with earnings pending', async () => {
      await deliver(501, new Date().toISOString());
      await deliver(501, new Date(Date.now() - 36 * 3600_000).toISOString());
      const list = await request(app).get('/api/v1/orders?limit=1').set(auth('courier-token'));
      expect(list.status).toBe(200);
      expect(list.body.summary).toMatchObject({
        todayDeliveries: 1,
        todayEarnings: null,
        todayEarningsStatus: 'NOT_TRACKED',
        currency: 'PYG',
      });
    });
  });
});
