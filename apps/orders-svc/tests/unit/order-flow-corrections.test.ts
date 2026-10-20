// H04–H13 regressions. Each scenario reproduced a defect in the 2026-10-19 audit
// (y4pido_repartidor/docs/auditoria-pedidos-2026-10-19/api-reproducciones.test.ts.txt);
// here it asserts the corrected behavior instead.
import 'express-async-errors';
import express from 'express';
import request from 'supertest';
import pino from 'pino';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '#prisma/client';
import { createErrorHandler, type AuthenticatedUser } from '@apipedidos/shared';

import { AuthClient } from '../../src/modules/auth/auth-client';
import { businessDay, currentBusinessDay } from '../../src/modules/orders/business-day';
import { compatibleOrderFulfillmentTypes } from '../../src/modules/orders/order-fulfillment';
import {
  decodeOrderListCursor,
  encodeOrderListCursor,
} from '../../src/modules/orders/order-list-cursor';
import { presentOrder } from '../../src/modules/orders/order-presenter';
import { OrderService, type OrderWithHistory } from '../../src/modules/orders/order-service';
import { ProductsClient } from '../../src/modules/products/products-client';
import { registerOrderRoutes } from '../../src/routes/orders';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const logger = pino({ level: 'silent' });
const gateway = {
  emitToOrder: vi.fn(),
  emitToUser: vi.fn(),
  emitToMerchant: vi.fn(),
  emitToCourier: vi.fn(),
  emitToAdmins: vi.fn(),
  emitCourierOfferToCourier: vi.fn(),
} as unknown as OrdersGateway;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StoredOrder = Record<string, any> & { version: number };

const fixture = (extra: Record<string, unknown> = {}) => {
  let order: StoredOrder = {
    id: 9001,
    customerId: 201,
    merchantId: 101,
    courierId: null,
    orderType: 'CATALOG',
    fulfillmentType: 'DELIVERY',
    status: 'PLACED',
    items: [{ productId: 1, sku: 'P1', name: 'Producto', quantity: 2, unitPrice: 5000 }],
    total: new Prisma.Decimal(17000),
    deliveryFee: new Prisma.Decimal(7000),
    currency: 'PYG',
    address: 'Dirección de prueba',
    addressReference: 'Portón verde',
    deliveryLatitude: null,
    deliveryLongitude: null,
    contactPhone: '0981000000',
    paymentMethod: 'CASH',
    cashAmount: new Prisma.Decimal(20000),
    notes: null,
    customRequest: null,
    estimatedDeliveryCost: null,
    estimatedDeliveryAt: new Date('2026-10-19T15:00:00Z'),
    priceStatus: 'CONFIRMED',
    automaticConfirmationEnabled: false,
    version: 0,
    createdAt: new Date('2026-10-19T12:00:00Z'),
    updatedAt: new Date('2026-10-19T12:00:00Z'),
    statusHistory: [],
    ...extra,
  };
  const outbox: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const tx = {
    $executeRaw: vi.fn(),
    order: {
      findUnique: vi.fn(async () => order),
      update: vi.fn(async ({ where, data }) => {
        if (where.id_version.version !== order.version) {
          throw new Prisma.PrismaClientKnownRequestError('stale', {
            code: 'P2025',
            clientVersion: 'test',
          });
        }
        const { version: _version, statusHistory: _history, ...rest } = data;
        order = { ...order, ...rest, version: order.version + 1 };
        return order;
      }),
    },
    outboxEvent: {
      create: vi.fn(async ({ data }) => {
        outbox.push({ type: data.type, payload: data.payload });
        return { id: outbox.length };
      }),
    },
    automaticAssignmentJob: { upsert: vi.fn(), deleteMany: vi.fn() },
    courierOffer: { findMany: vi.fn(async () => []) },
  };
  const prisma = {
    ...tx,
    $transaction: async (callback: (client: typeof tx) => unknown) => callback(tx),
  } as unknown as PrismaClient;
  const service = new OrderService(prisma, logger, gateway);
  return { service, prisma, tx, outbox, current: () => order };
};

const customer = { actorId: 201, actorRoles: ['CUSTOMER' as const] };
const merchant = { actorId: 301, actorRoles: ['MERCHANT' as const], merchantId: 101 };

describe('H07 · adding units keeps the historical price', () => {
  it('2 × G. 5.000 + envío G. 7.000 + 1 × G. 8.000 = G. 25.000', async () => {
    const f = fixture({ paymentMethod: null, cashAmount: null });
    await f.service.addItems({
      orderId: 9001,
      expectedVersion: 0,
      ...customer,
      items: [{ productId: 1, sku: 'P1', name: 'Producto', quantity: 1, unitPrice: 8000 }],
    });

    expect(f.current().total.toString()).toBe('25000');
    const lines = presentOrder(f.current() as unknown as OrderWithHistory).items;
    expect(lines.map(line => [line.lineId, line.quantity, line.unitPrice, line.lineTotal])).toEqual(
      [
        [1, 2, 5000, '10000'],
        [2, 1, 8000, '8000'],
      ],
    );
    expect(f.current().deliveryFee.toString()).toBe('7000');
    expect(f.outbox[0]).toMatchObject({
      type: 'orders.order.items_updated',
      payload: {
        previousTotal: '17000',
        total: '25000',
        addedItems: [expect.objectContaining({ lineId: 2, quantity: 1, unitPrice: 8000 })],
      },
    });
  });

  it('merges units only into a line with the identical snapshot', async () => {
    const f = fixture({ paymentMethod: null, cashAmount: null });
    await f.service.addItems({
      orderId: 9001,
      expectedVersion: 0,
      ...customer,
      items: [{ productId: 1, sku: 'P1', name: 'Producto', quantity: 3, unitPrice: 5000 }],
    });

    expect(f.current().items).toEqual([
      { lineId: 1, productId: 1, sku: 'P1', name: 'Producto', quantity: 5, unitPrice: 5000 },
    ]);
    expect(f.current().total.toString()).toBe('32000');
  });

  it('rejects a total the customer did not accept and keeps the order unchanged', async () => {
    const f = fixture({ paymentMethod: null, cashAmount: null });
    await expect(
      f.service.addItems({
        orderId: 9001,
        expectedVersion: 0,
        ...customer,
        acceptedAmounts: { total: 31000 },
        items: [{ productId: 1, name: 'Producto', quantity: 1, unitPrice: 8000 }],
      }),
    ).rejects.toMatchObject({
      status: 409,
      extensions: expect.objectContaining({
        code: 'ORDER_AMOUNTS_CHANGED',
        preview: expect.objectContaining({ total: '25000' }),
      }),
    });
    expect(f.tx.order.update).not.toHaveBeenCalled();
  });

  it('requires accepted amounts when the rollout flag is on', async () => {
    const f = fixture();
    await expect(
      f.service.addItems({
        orderId: 9001,
        expectedVersion: 0,
        ...customer,
        requireAcceptedAmounts: true,
        items: [{ productId: 1, name: 'Producto', quantity: 1, unitPrice: 8000 }],
      }),
    ).rejects.toMatchObject({ status: 428 });
  });
});

describe('H08 · cash stays consistent when the total grows', () => {
  it('rejects a customer addition that leaves the declared cash short', async () => {
    const f = fixture();
    await expect(
      f.service.addItems({
        orderId: 9001,
        expectedVersion: 0,
        ...customer,
        items: [{ productId: 2, name: 'Extra', quantity: 1, unitPrice: 8000 }],
      }),
    ).rejects.toMatchObject({
      status: 400,
      extensions: expect.objectContaining({ code: 'CASH_AMOUNT_TOO_LOW', total: '25000' }),
    });
    expect(f.current().total.toString()).toBe('17000');
  });

  it('accepts the addition with a new cash amount from the customer', async () => {
    const f = fixture();
    await f.service.addItems({
      orderId: 9001,
      expectedVersion: 0,
      ...customer,
      payment: { method: 'CASH', cashAmount: 30000 },
      items: [{ productId: 2, name: 'Extra', quantity: 1, unitPrice: 8000 }],
    });
    const presented = presentOrder(f.current() as unknown as OrderWithHistory);
    expect(presented).toMatchObject({
      total: '25000',
      cashAmount: '30000',
      changeDue: '5000',
      paymentStatus: 'CASH_COVERED',
    });
  });

  it('marks a merchant addition as pending payment without raising the cash', async () => {
    const f = fixture();
    await f.service.addItems({
      orderId: 9001,
      expectedVersion: 0,
      ...merchant,
      items: [{ productId: 2, name: 'Extra', quantity: 1, unitPrice: 8000 }],
    });
    const presented = presentOrder(f.current() as unknown as OrderWithHistory);
    expect(presented).toMatchObject({
      total: '25000',
      cashAmount: '20000',
      changeDue: null,
      paymentStatus: 'CASH_AMOUNT_PENDING',
    });
    expect(f.outbox[0]?.payload).toMatchObject({ paymentStatus: 'CASH_AMOUNT_PENDING' });
    // Realtime consumers get the same shape as GET /orders/:id.
    expect(gateway.emitToCourier).not.toHaveBeenCalled();
    expect(gateway.emitToUser).toHaveBeenCalledWith(
      201,
      'order.items_updated',
      expect.objectContaining({
        snapshot: expect.objectContaining({
          response: expect.objectContaining({
            paymentStatus: 'CASH_AMOUNT_PENDING',
            contactPhone: '0981000000',
            addressReference: 'Portón verde',
          }),
        }),
      }),
    );
  });

  it('blocks pickup of a pending-cash order until the customer updates the payment', async () => {
    const f = fixture({
      status: 'ASSIGNED',
      courierId: 501,
      total: new Prisma.Decimal(25000),
      version: 3,
    });
    const courier = {
      orderId: 9001,
      actorId: 401,
      actorRoles: ['COURIER' as const],
      courierId: 501,
    };

    await expect(
      f.service.updateStatus({ ...courier, toStatus: 'PICKED_UP', expectedVersion: 3 }),
    ).rejects.toMatchObject({
      status: 409,
      extensions: expect.objectContaining({ code: 'PAYMENT_UPDATE_REQUIRED' }),
    });

    await expect(
      f.service.updatePayment({
        orderId: 9001,
        expectedVersion: 3,
        ...customer,
        payment: { method: 'CASH', cashAmount: 24000 },
      }),
    ).rejects.toMatchObject({ status: 400 });

    await f.service.updatePayment({
      orderId: 9001,
      expectedVersion: 3,
      ...customer,
      payment: { method: 'CASH', cashAmount: 30000 },
    });
    expect(f.outbox.at(-1)).toMatchObject({
      type: 'orders.order.payment_updated',
      payload: { paymentStatus: 'CASH_COVERED', previousPaymentStatus: 'CASH_AMOUNT_PENDING' },
    });

    await f.service.updateStatus({ ...courier, toStatus: 'PICKED_UP', expectedVersion: 4 });
    expect(f.current().status).toBe('PICKED_UP');
  });

  it('keeps a custom price above the declared cash as pending, not covered', async () => {
    const f = fixture({
      orderType: 'CUSTOM',
      merchantId: null,
      status: 'ASSIGNED',
      courierId: 501,
      total: null,
      deliveryFee: null,
      priceStatus: 'PENDING',
      items: [],
    });
    await f.service.confirmCustomPrice({
      orderId: 9001,
      expectedVersion: 0,
      actorId: 401,
      actorRoles: ['COURIER'],
      courierId: 501,
      total: 50000,
    });

    expect(f.current().cashAmount.toString()).toBe('20000');
    expect(presentOrder(f.current() as unknown as OrderWithHistory).paymentStatus).toBe(
      'CASH_AMOUNT_PENDING',
    );
    expect(f.outbox[0]?.payload).toMatchObject({ paymentStatus: 'CASH_AMOUNT_PENDING' });
    await expect(
      f.service.updateStatus({
        orderId: 9001,
        expectedVersion: 1,
        actorId: 401,
        actorRoles: ['COURIER'],
        courierId: 501,
        toStatus: 'PICKED_UP',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe('H09/H10 · payment and contact fields for older and newer orders', () => {
  it.each([
    [{ paymentMethod: null, cashAmount: null }, 'NOT_SPECIFIED'],
    [{ paymentMethod: 'TRANSFER', cashAmount: null }, 'TRANSFER_SELECTED'],
    [{ paymentMethod: 'CASH', cashAmount: null }, 'CASH_AMOUNT_NOT_DECLARED'],
    [{ paymentMethod: 'CASH', cashAmount: new Prisma.Decimal(20000) }, 'CASH_COVERED'],
  ])('derives the payment status of %j', (payment, status) => {
    const f = fixture(payment);
    expect(presentOrder(f.current() as unknown as OrderWithHistory)).toMatchObject({
      paymentStatus: status,
      contactPhone: '0981000000',
      addressReference: 'Portón verde',
    });
  });

  it('presents legacy lines without type or line id', () => {
    const f = fixture({ items: [{ productId: 1, name: 'Viejo', quantity: 1, unitPrice: 100 }] });
    expect(presentOrder(f.current() as unknown as OrderWithHistory).items).toEqual([
      expect.objectContaining({ lineId: 1, type: null, fulfillmentMode: null, lineTotal: '100' }),
    ]);
  });
});

describe('H05 · one fulfillment contract for every catalog item', () => {
  it('reads the legacy local value as pickup only, never as both', () => {
    expect(compatibleOrderFulfillmentTypes([{ metadata: { serviceMode: 'local' } }])).toEqual([
      'PICKUP',
    ]);
    expect(compatibleOrderFulfillmentTypes([{ metadata: { serviceMode: 'PICKUP' } }])).toEqual([
      'PICKUP',
    ]);
    expect(compatibleOrderFulfillmentTypes([{ metadata: { serviceMode: 'nowhere' } }])).toEqual([]);
  });

  it('rejects a mixed cart whose modes do not intersect', () => {
    expect(
      compatibleOrderFulfillmentTypes([
        { metadata: { serviceMode: 'DELIVERY' } },
        { metadata: { serviceMode: 'local' } },
      ]),
    ).toEqual([]);
  });
});

describe('H11 · list cursor', () => {
  it('round-trips an opaque cursor and accepts legacy ids', () => {
    const cursor = encodeOrderListCursor({ createdAt: new Date('2026-10-19T12:00:00Z'), id: 42 });
    expect(decodeOrderListCursor(cursor)).toEqual({
      createdAt: new Date('2026-10-19T12:00:00Z'),
      id: 42,
    });
    expect(decodeOrderListCursor('17')).toEqual({ legacyId: 17 });
    expect(() => decodeOrderListCursor('v1.bm9wZQ')).toThrow();
  });
});

describe('H13 · civil day in America/Asuncion', () => {
  it('uses the zone database instead of a fixed offset', () => {
    expect(businessDay('2026-10-19', 'America/Asuncion')).toMatchObject({
      start: new Date('2026-10-19T03:00:00.000Z'),
      end: new Date('2026-10-20T03:00:00.000Z'),
    });
    // 2023-10-01: clocks jumped from 00:00 to 01:00 (UTC-3); the previous day was UTC-4.
    expect(businessDay('2023-09-30', 'America/Asuncion')).toMatchObject({
      start: new Date('2023-09-30T04:00:00.000Z'),
      end: new Date('2023-10-01T04:00:00.000Z'),
    });
  });

  it('places 23:30 local on the same civil day even when UTC already changed date', () => {
    expect(currentBusinessDay('America/Asuncion', new Date('2026-10-20T02:30:00Z')).date).toBe(
      '2026-10-19',
    );
    expect(currentBusinessDay('America/Asuncion', new Date('2026-10-20T03:00:00Z')).date).toBe(
      '2026-10-20',
    );
  });
});

describe('H04/H06/H12 · catalog checkout guards', () => {
  const actor: AuthenticatedUser = {
    id: 201,
    role: 'CUSTOMER',
    roles: ['CUSTOMER'],
    permissions: ['orders:create', 'orders:read'],
  };
  const buildApp = () => {
    const createOrder = vi.fn();
    const createCustomOrder = vi.fn();
    const app = express();
    app.use(express.json());
    registerOrderRoutes(app, {
      logger,
      prisma: {} as PrismaClient,
      redis: new Redis() as unknown as RedisClient,
      gateway,
      authenticate: (req, _res, next) => {
        req.user = actor;
        next();
      },
      productsClient: new ProductsClient(logger),
      authClient: new AuthClient(logger),
      orderService: { createOrder, createCustomOrder } as unknown as OrderService,
    });
    app.use(createErrorHandler(logger));
    return { app, createOrder, createCustomOrder };
  };
  const post = (app: express.Express, path: string, body: Record<string, unknown>) =>
    request(app).post(path).set('Authorization', 'Bearer customer-token').send(body);

  it.each(['DELIVERY', 'PICKUP'])('rejects a closed merchant for %s', async fulfillmentType => {
    const { app, createOrder } = buildApp();
    const response = await post(app, '/api/v1/orders', {
      merchantId: 103,
      fulfillmentType,
      address: 'Dirección de prueba',
      items: [{ productId: 1008, quantity: 1 }],
    });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'MERCHANT_CLOSED', merchantId: 103 });
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('does not treat a failed merchant lookup as open', async () => {
    const { app, createOrder } = buildApp();
    const response = await post(app, '/api/v1/orders', {
      merchantId: 105,
      fulfillmentType: 'PICKUP',
      items: [{ productId: 1008, quantity: 1 }],
    });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects G. 27.000 shown with a fixed fee when the merchant charges G. 10.000', async () => {
    const { app, createOrder } = buildApp();
    const response = await post(app, '/api/v1/orders', {
      merchantId: 104,
      fulfillmentType: 'DELIVERY',
      address: 'Dirección de prueba',
      items: [{ productId: 1009, quantity: 1, unitPrice: 20000 }],
      acceptedAmounts: { deliveryFee: 7000, total: 27000, currency: 'PYG' },
    });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'ORDER_AMOUNTS_CHANGED',
      deliveryFee: 10000,
      quote: { subtotal: '20000', deliveryFee: '10000', total: '30000', currency: 'PYG' },
    });
    expect(response.body.changes).toEqual(
      expect.arrayContaining([
        { field: 'deliveryFee', accepted: '7000', current: '10000' },
        { field: 'total', accepted: '27000', current: '30000' },
      ]),
    );
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects a price that changed after the customer saw it', async () => {
    const { app, createOrder } = buildApp();
    const response = await post(app, '/api/v1/orders', {
      merchantId: 104,
      fulfillmentType: 'PICKUP',
      items: [{ productId: 1009, quantity: 1, unitPrice: 18000 }],
    });
    expect(response.status).toBe(409);
    expect(response.body.changes).toEqual([
      { field: 'unitPrice', productId: 1009, accepted: '18000', current: '20000' },
    ]);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('quotes the authoritative amounts without reserving stock', async () => {
    const { app } = buildApp();
    const response = await post(app, '/api/v1/orders/quote', {
      merchantId: 104,
      fulfillmentType: 'DELIVERY',
      items: [{ productId: 1009, quantity: 1 }],
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      subtotal: '20000',
      deliveryFee: '10000',
      total: '30000',
      currency: 'PYG',
      stockReservation: 'NONE',
      lines: [{ productId: 1009, unitPrice: 20000, lineTotal: '20000', type: 'PRODUCT' }],
    });
  });

  // Y4pido operates only in PYG: a product stored in USD stays listed but cannot be ordered.
  it.each(['DELIVERY', 'PICKUP'])(
    'rejects a USD catalog item for %s without creating anything',
    async fulfillmentType => {
      const { app, createOrder } = buildApp();
      for (const path of ['/api/v1/orders/quote', '/api/v1/orders']) {
        const response = await post(app, path, {
          merchantId: 104,
          fulfillmentType,
          address: 'Dirección de prueba',
          items: [{ productId: 1010, quantity: 1 }],
        });
        expect(response.status).toBe(409);
        expect(response.body).toMatchObject({
          code: 'CURRENCY_NOT_SUPPORTED',
          currency: 'USD',
          supportedCurrencies: ['PYG'],
        });
      }
      expect(createOrder).not.toHaveBeenCalled();
    },
  );

  it('rejects a requested currency other than PYG', async () => {
    const { app } = buildApp();
    const response = await post(app, '/api/v1/orders/quote', {
      merchantId: 104,
      fulfillmentType: 'PICKUP',
      currency: 'usd',
      items: [{ productId: 1009, quantity: 1 }],
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CURRENCY_NOT_SUPPORTED');
  });

  it('rejects a custom order labelled in another currency', async () => {
    const { app, createCustomOrder } = buildApp();
    const response = await post(app, '/api/v1/orders/custom', {
      origin: { label: 'Origen', latitude: -25.3, longitude: -57.6 },
      destination: { latitude: -25.31, longitude: -57.61 },
      productDescription: 'Encargo de prueba',
      contactPhone: '0981000000',
      currency: 'USD',
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CURRENCY_NOT_SUPPORTED');
    expect(createCustomOrder).not.toHaveBeenCalled();
  });

  it('rejects an item whose stored mode is unknown', async () => {
    const { app } = buildApp();
    const response = await post(app, '/api/v1/orders/quote', {
      merchantId: 101,
      fulfillmentType: 'PICKUP',
      items: [{ productId: 1013, quantity: 1 }],
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PRODUCT_FULFILLMENT_MODE_INVALID');
  });
});
