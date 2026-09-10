import {
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PriceStatus,
  Prisma,
  type PrismaClient,
} from '#prisma/client';
import type { Logger } from '@apipedidos/shared';
import { describe, expect, it, vi } from 'vitest';

import { OrderService } from '../../src/modules/orders/order-service';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const makeOrder = () => {
  const createdAt = new Date('2026-09-10T12:00:00.000Z');
  return {
    id: 9101,
    customerId: 201,
    merchantId: 101,
    courierId: 501,
    orderType: OrderType.CATALOG,
    fulfillmentType: OrderFulfillmentType.DELIVERY,
    status: OrderStatus.ASSIGNED,
    items: [],
    total: null,
    currency: 'PYG',
    address: 'Av. Principal 123',
    notes: null,
    customRequest: null,
    estimatedDeliveryCost: null,
    estimatedDeliveryAt: new Date('2026-09-10T13:00:00.000Z'),
    priceStatus: PriceStatus.CONFIRMED,
    automaticConfirmationEnabled: true,
    version: 2,
    createdAt,
    updatedAt: createdAt,
    statusHistory: [],
  };
};

const makeGateway = () =>
  ({
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
  }) as unknown as OrdersGateway;

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;

describe('OrderService estimated delivery audit', () => {
  it('updates the estimate and records the merchant audit and outbox payload atomically', async () => {
    const order = makeOrder();
    const estimatedDeliveryAt = new Date('2099-09-10T14:00:00.000Z');
    const updatedOrder = {
      ...order,
      estimatedDeliveryAt,
      version: order.version + 1,
      updatedAt: new Date('2099-09-10T13:00:00.000Z'),
    };
    const historyCreate = vi.fn().mockResolvedValue({ id: 1 });
    const outboxCreate = vi.fn().mockResolvedValue({ id: 1 });
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        update: vi.fn().mockResolvedValue(updatedOrder),
      },
      orderEstimatedDeliveryHistory: { create: historyCreate },
      outboxEvent: { create: outboxCreate },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
      order: { findUnique: vi.fn().mockResolvedValue(updatedOrder) },
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await service.updateEstimatedDelivery({
      orderId: order.id,
      estimatedDeliveryAt,
      expectedVersion: order.version,
      actorId: 301,
      actorRoles: ['MERCHANT'],
      merchantId: order.merchantId,
    });

    expect(historyCreate).toHaveBeenCalledWith({
      data: {
        orderId: order.id,
        previousEstimatedDeliveryAt: order.estimatedDeliveryAt,
        estimatedDeliveryAt,
        changedBy: 301,
        changedByRole: 'MERCHANT',
        changedAt: expect.any(Date),
      },
    });
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        aggregateId: String(order.id),
        type: 'orders.order.estimated_delivery_updated',
        payload: expect.objectContaining({
          orderId: String(order.id),
          customerId: order.customerId,
          previousEstimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
          estimatedDeliveryAt: estimatedDeliveryAt.toISOString(),
          updatedBy: 301,
          updatedByRole: 'MERCHANT',
        }),
      }),
    });

    const changedAt = historyCreate.mock.calls[0]?.[0].data.changedAt as Date;
    const payload = outboxCreate.mock.calls[0]?.[0].data.payload as { updatedAt: string };
    expect(payload.updatedAt).toBe(changedAt.toISOString());
  });

  it('does not update or audit a change attempted by another merchant', async () => {
    const order = makeOrder();
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        update: vi.fn(),
      },
      orderEstimatedDeliveryHistory: { create: vi.fn() },
      outboxEvent: { create: vi.fn() },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await expect(
      service.updateEstimatedDelivery({
        orderId: order.id,
        estimatedDeliveryAt: new Date('2099-09-10T14:00:00.000Z'),
        expectedVersion: order.version,
        actorId: 302,
        actorRoles: ['MERCHANT'],
        merchantId: 102,
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(transaction.order.update).not.toHaveBeenCalled();
    expect(transaction.orderEstimatedDeliveryHistory.create).not.toHaveBeenCalled();
    expect(transaction.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('does not create history or an event when the optimistic version conflicts', async () => {
    const order = makeOrder();
    const versionConflict = new Prisma.PrismaClientKnownRequestError('Version conflict', {
      code: 'P2025',
      clientVersion: '5.22.0',
    });
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        update: vi.fn().mockRejectedValue(versionConflict),
      },
      orderEstimatedDeliveryHistory: { create: vi.fn() },
      outboxEvent: { create: vi.fn() },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await expect(
      service.updateEstimatedDelivery({
        orderId: order.id,
        estimatedDeliveryAt: new Date('2099-09-10T14:00:00.000Z'),
        expectedVersion: order.version - 1,
        actorId: 1,
        actorRoles: ['ADMIN'],
      }),
    ).rejects.toMatchObject({ status: 409, title: 'Version conflict' });

    expect(transaction.orderEstimatedDeliveryHistory.create).not.toHaveBeenCalled();
    expect(transaction.outboxEvent.create).not.toHaveBeenCalled();
  });
});
