import {
  CourierOfferStatus,
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PriceStatus,
  type PrismaClient,
} from '#prisma/client';
import type { Logger } from '@apipedidos/shared';
import { describe, expect, it, vi } from 'vitest';

import { OrderService } from '../../src/modules/orders/order-service';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const timestamp = new Date('2026-08-31T12:00:00.000Z');

const makeOrder = () => ({
  id: 8301,
  customerId: 201,
  merchantId: 101,
  courierId: null as number | null,
  orderType: OrderType.CATALOG,
  fulfillmentType: OrderFulfillmentType.DELIVERY,
  status: OrderStatus.CONFIRMED as OrderStatus,
  items: [],
  total: null,
  currency: 'PYG',
  address: 'Av. Principal 123',
  notes: null,
  customRequest: null,
  estimatedDeliveryCost: null,
  estimatedDeliveryAt: new Date(timestamp.getTime() + 30 * 60_000),
  priceStatus: PriceStatus.CONFIRMED,
  automaticConfirmationEnabled: true,
  version: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
  statusHistory: [],
});

const makeGateway = (): OrdersGateway =>
  ({
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitCourierOfferToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
  }) as unknown as OrdersGateway;

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

describe('OrderService courier offers', () => {
  it('keeps the persistent cycle alive when no courier is currently online', async () => {
    const order = makeOrder();
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
      },
      courierOffer: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const loadCandidates = vi.fn().mockResolvedValue([]);
    const service = new OrderService(
      prisma,
      logger,
      makeGateway(),
      { noCourierRetryMs: 12_345 },
      loadCandidates,
    );

    await expect(
      service.processAutomaticAssignmentJob(order.id, order.customerId, 1),
    ).resolves.toEqual({ outcome: 'reschedule', delayMs: 12_345 });
    expect(loadCandidates).toHaveBeenCalledWith(order.merchantId);
  });

  it('creates a persistent timed offer without assigning the order', async () => {
    const order = makeOrder();
    const offer = {
      id: 71,
      orderId: order.id,
      courierId: 501,
      courierUserId: 401,
      round: 1,
      sequence: 1,
      merchantFavorite: true,
      status: CourierOfferStatus.PENDING,
      offeredAt: timestamp,
      expiresAt: new Date(timestamp.getTime() + 20_000),
      respondedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const findOffers = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        groupBy: vi.fn().mockResolvedValue([]),
      },
      courierOffer: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: findOffers,
        create: vi.fn().mockResolvedValue(offer),
      },
      outboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const gateway = makeGateway();
    const loadCandidates = vi.fn().mockResolvedValue([
      { id: 501, userId: 401, isFavorite: true },
    ]);
    const service = new OrderService(
      prisma,
      logger,
      gateway,
      { offerTimeoutMs: 20_000 },
      loadCandidates,
    );

    const result = await service.processAutomaticAssignmentJob(order.id, order.customerId, 1);

    expect(result).toMatchObject({ outcome: 'reschedule' });
    expect(transaction.courierOffer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: order.id,
        courierId: 501,
        courierUserId: 401,
        round: 1,
        sequence: 1,
      }),
    });
    expect(transaction.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'orders.order.offer_created' }),
    });
    expect(gateway.emitCourierOfferToCourier).toHaveBeenCalledWith(
      501,
      'order.offer.created',
      expect.objectContaining({ id: offer.id, status: CourierOfferStatus.PENDING }),
    );
  });

  it('atomically accepts an active offer and assigns its order', async () => {
    let order = makeOrder();
    const offer = {
      id: 72,
      orderId: order.id,
      courierId: 501,
      courierUserId: 401,
      round: 1,
      sequence: 1,
      merchantFavorite: false,
      status: CourierOfferStatus.PENDING,
      offeredAt: new Date(),
      expiresAt: new Date(Date.now() + 20_000),
      respondedAt: null as Date | null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const acceptedOffer = {
      ...offer,
      status: CourierOfferStatus.ACCEPTED,
      respondedAt: new Date(),
    };
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn(async () => order),
        update: vi.fn(async () => {
          order = {
            ...order,
            courierId: offer.courierId,
            status: OrderStatus.ASSIGNED,
            version: order.version + 1,
          };
          return order;
        }),
      },
      courierOffer: {
        findUnique: vi.fn().mockResolvedValue(offer),
        update: vi.fn().mockResolvedValue(acceptedOffer),
      },
      automaticAssignmentJob: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      outboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const gateway = makeGateway();
    const service = new OrderService(prisma, logger, gateway);

    const result = await service.acceptCourierOffer({
      offerId: offer.id,
      actorId: 401,
      courierId: offer.courierId,
    });

    expect(result).toMatchObject({
      id: order.id,
      status: OrderStatus.ASSIGNED,
      courierId: offer.courierId,
    });
    expect(transaction.courierOffer.update).toHaveBeenCalledWith({
      where: { id: offer.id },
      data: expect.objectContaining({ status: CourierOfferStatus.ACCEPTED }),
    });
    expect(transaction.order.update).toHaveBeenCalled();
    expect(transaction.automaticAssignmentJob.deleteMany).toHaveBeenCalledWith({
      where: { orderId: order.id },
    });
    expect(transaction.outboxEvent.create).toHaveBeenCalledTimes(2);
    expect(gateway.emitCourierOfferToCourier).toHaveBeenCalledWith(
      offer.courierId,
      'order.offer.closed',
      expect.objectContaining({ status: CourierOfferStatus.ACCEPTED }),
    );
    expect(gateway.emitToUser).toHaveBeenCalledWith(
      order.customerId,
      'order.assigned',
      expect.objectContaining({ status: OrderStatus.ASSIGNED }),
    );
  });

  it('rejects an offer and makes its assignment job immediately due', async () => {
    const order = makeOrder();
    const offer = {
      id: 73,
      orderId: order.id,
      courierId: 501,
      courierUserId: 401,
      round: 2,
      sequence: 1,
      merchantFavorite: false,
      status: CourierOfferStatus.PENDING,
      offeredAt: new Date(),
      expiresAt: new Date(Date.now() + 20_000),
      respondedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const rejectedOffer = {
      ...offer,
      status: CourierOfferStatus.REJECTED,
      respondedAt: new Date(),
    };
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      courierOffer: {
        findUnique: vi.fn().mockResolvedValue(offer),
        update: vi.fn().mockResolvedValue(rejectedOffer),
      },
      automaticAssignmentJob: {
        upsert: vi.fn().mockResolvedValue({ orderId: order.id }),
      },
      outboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const gateway = makeGateway();
    const service = new OrderService(prisma, logger, gateway);

    const result = await service.rejectCourierOffer({
      offerId: offer.id,
      actorId: 401,
      courierId: offer.courierId,
    });

    expect(result.status).toBe(CourierOfferStatus.REJECTED);
    expect(transaction.automaticAssignmentJob.upsert).toHaveBeenCalledWith({
      where: { orderId: order.id },
      create: expect.objectContaining({
        orderId: order.id,
        changedBy: 401,
        round: offer.round,
      }),
      update: expect.objectContaining({
        changedBy: 401,
        round: offer.round,
        attempts: 0,
        lockedAt: null,
        lockToken: null,
      }),
    });
    expect(transaction.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'orders.order.offer_closed' }),
    });
    expect(gateway.emitCourierOfferToCourier).toHaveBeenCalledWith(
      offer.courierId,
      'order.offer.closed',
      expect.objectContaining({ status: CourierOfferStatus.REJECTED }),
    );
  });
});
