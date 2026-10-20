import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { PrismaClient, OrderType } from '#prisma/client';
import { createApp } from '../../src/server';
import { AuthClient } from '../../src/modules/auth/auth-client';
import type { OrdersGateway } from '../../src/ws/orders-gateway';
import {
  NamespacedIdempotencyStore,
  namespacedIdempotencyKey,
} from '../../src/infra/idempotency-store';

// Never run destructive fixture cleanup against an ambient or production database.
const databaseUrl = process.env.IDEMPOTENCY_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('H01/H02 real PostgreSQL and HTTP regression', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const redis = new RedisMock() as unknown as Redis;
  const logger = pino({ level: 'silent' });
  const gateway = {
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
    emitCourierOfferToCourier: vi.fn(),
  } as unknown as OrdersGateway;
  const app = createApp({ prisma, redis, logger, gateway, authClient: new AuthClient(logger) });
  const body = {
    merchantId: 101,
    fulfillmentType: 'PICKUP',
    items: [{ productId: 1001, quantity: 1 }],
  };
  const create = (token = 'customer-token', key = 'shared-key', payload = body) =>
    request(app)
      .post('/api/v1/orders')
      .set('authorization', `Bearer ${token}`)
      .set('idempotency-key', key)
      .send(payload);
  beforeAll(() => {
    const url = new URL(databaseUrl!);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/h01_h02_orders_test');
  });
  beforeEach(async () => {
    await prisma.idempotencyKey.deleteMany();
    await prisma.order.deleteMany();
    await prisma.outboxEvent.deleteMany();
    await redis.flushall();
    vi.clearAllMocks();
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await redis.quit();
  });

  it.each([OrderType.CATALOG, OrderType.CUSTOM])(
    'H01 blocks unrelated actors on unchanged %s orders with stale versions',
    async orderType => {
      const order = await prisma.order.create({
        data: {
          customerId: 201,
          merchantId: orderType === 'CATALOG' ? 101 : null,
          orderType,
          status: 'PLACED',
          items: [],
          currency: 'PYG',
          estimatedDeliveryAt: new Date(),
        },
      });
      for (const token of ['other-customer-token', 'other-merchant-token', 'other-courier-token']) {
        const res = await request(app)
          .patch(`/api/v1/orders/${order.id}/status`)
          .set('authorization', `Bearer ${token}`)
          .send({ toStatus: 'PLACED', expectedVersion: 999 });
        expect(res.status).toBe(403);
        expect(res.body.id).toBeUndefined();
      }
      expect(await prisma.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(0);
      expect(await prisma.outboxEvent.count()).toBe(0);
      expect(gateway.emitToOrder).not.toHaveBeenCalled();
    },
  );

  it('repeats an own cancellation with any version without history/outbox/realtime effects', async () => {
    const first = await create();
    expect(first.status).toBe(201);
    const cancel = () =>
      request(app)
        .post(`/api/v1/orders/${first.body.id}/cancel`)
        .set('authorization', 'Bearer customer-token')
        .send({ expectedVersion: 0 });
    expect((await cancel()).status).toBe(200);
    const count = await prisma.outboxEvent.count();
    const history = await prisma.orderStatusHistory.count();
    vi.clearAllMocks();
    expect((await cancel()).status).toBe(200);
    expect(await prisma.outboxEvent.count()).toBe(count);
    expect(await prisma.orderStatusHistory.count()).toBe(history);
    expect(gateway.emitToOrder).not.toHaveBeenCalled();
  });

  it('authenticates before replay and isolates users sharing key/body', async () => {
    const first = await create();
    expect(first.status).toBe(201);
    for (const token of [undefined, 'invalid-session']) {
      let test = request(app)
        .post('/api/v1/orders')
        .set('idempotency-key', 'shared-key')
        .send(body);
      if (token) test = test.set('authorization', `Bearer ${token}`);
      const res = await test;
      expect(res.status).toBe(401);
      expect(res.body.id).toBeUndefined();
    }
    const other = await create('other-customer-token');
    expect(other.status).toBe(201);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: other.body.id } })).customerId,
    ).toBe(202);
    expect(other.body.id).not.toBe(first.body.id);
    expect(
      (
        await create('customer-token', 'shared-key', {
          ...body,
          items: [{ productId: 1001, quantity: 2 }],
        })
      ).status,
    ).toBe(409);
    expect(await prisma.order.count()).toBe(2);
  });

  it('recovers exactly the committed response after Redis loss and rechecks current ownership', async () => {
    const first = await create();
    expect(first.status).toBe(201);
    await redis.flushall();
    const retry = await create();
    expect(retry.status).toBe(201);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await prisma.order.count()).toBe(1);
    await prisma.order.update({ where: { id: first.body.id }, data: { customerId: 202 } });
    expect((await create()).status).toBe(403);
  });

  it.each(['catalog', 'custom'])(
    'recovers a committed %s order when sending the first response fails',
    async kind => {
      vi.mocked(gateway.emitToAdmins).mockImplementationOnce(() => {
        throw new Error('Simulated process failure after commit');
      });
      const attempt = () =>
        kind === 'catalog'
          ? create()
          : request(app)
              .post('/api/v1/orders/custom')
              .set('authorization', 'Bearer customer-token')
              .set('idempotency-key', 'custom-crash')
              .send({
                origin: { label: 'Fictitious shop', latitude: -25.28, longitude: -57.63 },
                destination: { latitude: -25.29, longitude: -57.62 },
                productDescription: 'Fictitious product',
                contactPhone: '+595981000000',
              });
      expect((await attempt()).status).toBe(500);
      expect(await prisma.order.count()).toBe(1);
      await redis.flushall();
      const recovered = await attempt();
      expect(recovered.status).toBe(201);
      expect(recovered.headers['x-idempotent-replay']).toBe('true');
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.orderStatusHistory.count()).toBe(1);
      expect(await prisma.outboxEvent.count()).toBe(1);
    },
  );

  it('admits one operation under concurrent HTTP attempts', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => create()));
    expect(results.map(r => r.status).every(status => [201, 409].includes(status))).toBe(true);
    expect(results.some(r => r.status === 201)).toBe(true);
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.orderStatusHistory.count()).toBe(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
    expect((await create()).headers['x-idempotent-replay']).toBe('true');
  });

  it('does not revive expired records or legacy ownerless records', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: namespacedIdempotencyKey('shared-key'),
        requestHash: 'legacy',
        responseBody: { id: 999, secret: 'legacy' },
        statusCode: 201,
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const first = await create();
    expect(first.status).toBe(201);
    expect(first.body.secret).toBeUndefined();
    await prisma.idempotencyKey.updateMany({
      where: { key: { contains: ':v2:' } },
      data: { expiresAt: new Date(0) },
    });
    await redis.flushall();
    const next = await create();
    expect(next.status).toBe(201);
    expect(next.body.id).not.toBe(first.body.id);
    expect(await prisma.order.count()).toBe(2);
  });

  it('keeps reservations across store restart and protects a replacement lock from its old owner', async () => {
    const store = new NamespacedIdempotencyStore(prisma, redis);
    expect(await store.acquireLock('v2:reservation', 60, 'old-owner')).toBe(true);
    await redis.flushall();
    const restarted = new NamespacedIdempotencyStore(prisma, redis);
    expect(await restarted.get('v2:reservation')).toBeNull();
    expect(await restarted.acquireLock('v2:reservation', 60, 'new-owner')).toBe(false);
    await prisma.idempotencyKey.update({
      where: { key: namespacedIdempotencyKey('v2:reservation') },
      data: { expiresAt: new Date(0) },
    });
    expect(await restarted.acquireLock('v2:reservation', 60, 'new-owner')).toBe(true);
    await store.releaseLock('v2:reservation', 'old-owner');
    expect(await restarted.acquireLock('v2:reservation', 60, 'third-owner')).toBe(false);
  });
});
