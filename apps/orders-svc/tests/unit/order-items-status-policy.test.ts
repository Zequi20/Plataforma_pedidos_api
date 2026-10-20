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

describe('OrderService item update status policy', () => {
  it('rejects item updates after courier assignment', async () => {
    const timestamp = new Date('2026-08-31T12:00:00.000Z');
    const order = {
      id: 8201,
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
      priceStatus: PriceStatus.CONFIRMED,
      automaticConfirmationEnabled: true,
      version: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const update = vi.fn();
    const transaction = {
      $executeRaw: vi.fn(),
      order: {
        findUnique: vi.fn().mockResolvedValue(order),
        update,
      },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as Logger;
    const gateway = {
      emitToOrder: vi.fn(),
      emitToUser: vi.fn(),
      emitToMerchant: vi.fn(),
      emitToCourier: vi.fn(),
      emitToAdmins: vi.fn(),
    } as unknown as OrdersGateway;
    const service = new OrderService(prisma, logger, gateway);

    await expect(
      service.addItems({
        orderId: order.id,
        expectedVersion: order.version,
        items: [{ productId: 1002, name: 'Producto', quantity: 1, unitPrice: 10 }],
        actorId: order.customerId,
        actorRoles: ['CUSTOMER'],
      }),
    ).rejects.toMatchObject({
      status: 409,
      title: 'Order cannot be updated',
      detail: 'Order status ASSIGNED does not allow adding items',
    });

    expect(update).not.toHaveBeenCalled();
  });
});
