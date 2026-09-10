import {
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

describe('OrderService deletion realtime events', () => {
  it('persists a deletion event and publishes a tombstone to every original scope', async () => {
    const timestamp = new Date('2026-08-15T12:00:00.000Z');
    const order = {
      id: 9001,
      customerId: 201,
      merchantId: 101,
      courierId: 501,
      orderType: OrderType.CATALOG,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      status: OrderStatus.ASSIGNED,
      items: [],
      total: null,
      currency: 'PYG',
      address: null,
      notes: null,
      customRequest: null,
      estimatedDeliveryCost: null,
      estimatedDeliveryAt: new Date(timestamp.getTime() + 30 * 60_000),
      priceStatus: PriceStatus.CONFIRMED,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      statusHistory: [],
    };
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        delete: vi.fn().mockResolvedValue(order),
      },
      outboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
      courierOffer: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const logger = { info: vi.fn() } as unknown as Logger;
    const emitToOrder = vi.fn();
    const gateway = {
      emitToOrder,
      emitToUser: vi.fn(),
      emitToMerchant: vi.fn(),
      emitToCourier: vi.fn(),
      emitToAdmins: vi.fn(),
    } as unknown as OrdersGateway;
    const service = new OrderService(prisma, logger, gateway);

    await service.deleteOrder(order.id);

    expect(transaction.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        aggregateId: String(order.id),
        type: 'orders.order.deleted',
        payload: expect.objectContaining({
          orderId: String(order.id),
          customerId: order.customerId,
          merchantId: order.merchantId,
          courierId: order.courierId,
        }),
      }),
    });

    const tombstone = expect.objectContaining({
      id: String(order.id),
      deleted: true,
      snapshot: null,
      customerId: order.customerId,
      merchantId: order.merchantId,
      courierId: order.courierId,
    });
    expect(gateway.emitToOrder).toHaveBeenCalledWith(String(order.id), 'order.deleted', tombstone);
    expect(gateway.emitToUser).toHaveBeenCalledWith(order.customerId, 'order.deleted', tombstone);
    expect(gateway.emitToMerchant).toHaveBeenCalledWith(
      order.merchantId,
      'order.deleted',
      tombstone,
    );
    expect(gateway.emitToCourier).toHaveBeenCalledWith(order.courierId, 'order.deleted', tombstone);
    expect(gateway.emitToAdmins).toHaveBeenCalledWith('order.deleted', tombstone);
    expect(transaction.order.delete.mock.invocationCallOrder[0]).toBeLessThan(
      emitToOrder.mock.invocationCallOrder[0]!,
    );
  });
});
