import {
  OperationalMessageType,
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

const makeOrder = (overrides: Record<string, unknown> = {}) => {
  const timestamp = new Date('2026-09-11T12:00:00.000Z');
  return {
    id: 9301,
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
    estimatedDeliveryAt: new Date('2026-09-11T13:00:00.000Z'),
    priceStatus: PriceStatus.CONFIRMED,
    automaticConfirmationEnabled: true,
    version: 2,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
};

const makeGateway = () => ({}) as OrdersGateway;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;

describe('OrderService operational messages', () => {
  it('stores a trimmed message for the assigned courier', async () => {
    const order = makeOrder();
    const createdAt = new Date('2026-09-11T12:05:00.000Z');
    const createMessage = vi.fn().mockResolvedValue({
      id: 1,
      orderId: order.id,
      senderId: 401,
      courierId: 501,
      type: OperationalMessageType.OTHER,
      text: 'Estoy en la entrada',
      createdAt,
    });
    const outboxCreate = vi.fn().mockResolvedValue({ id: 1 });
    const transaction = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
      outboxEvent: { create: outboxCreate },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    const result = await service.sendOperationalMessage({
      orderId: order.id,
      senderId: 401,
      courierId: 501,
      type: OperationalMessageType.OTHER,
      text: '  Estoy en la entrada  ',
    });

    expect(createMessage).toHaveBeenCalledWith({
      data: {
        orderId: order.id,
        senderId: 401,
        courierId: 501,
        type: OperationalMessageType.OTHER,
        text: 'Estoy en la entrada',
      },
    });
    expect(result.text).toBe('Estoy en la entrada');
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        aggregateId: String(order.id),
        type: 'orders.order.operational_message_created',
        payload: expect.objectContaining({
          orderId: String(order.id),
          messageId: 1,
          customerId: order.customerId,
          courierId: order.courierId,
          senderId: 401,
          messageType: OperationalMessageType.OTHER,
          text: 'Estoy en la entrada',
        }),
      }),
    });
  });

  it('rejects a courier who is not assigned to the order', async () => {
    const order = makeOrder();
    const createMessage = vi.fn();
    const transaction = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
      outboxEvent: { create: vi.fn() },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await expect(
      service.sendOperationalMessage({
        orderId: order.id,
        senderId: 402,
        courierId: 502,
        type: OperationalMessageType.ARRIVING,
        text: 'Estoy llegando.',
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(createMessage).not.toHaveBeenCalled();
  });

  it('rejects messages after delivery is complete', async () => {
    const order = makeOrder({ status: OrderStatus.DELIVERED });
    const createMessage = vi.fn();
    const transaction = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
      outboxEvent: { create: vi.fn() },
    };
    const prisma = {
      ...transaction,
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
      ),
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await expect(
      service.sendOperationalMessage({
        orderId: order.id,
        senderId: 401,
        courierId: 501,
        type: OperationalMessageType.DELIVERY_ISSUE,
        text: 'Tengo un inconveniente con la entrega.',
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(createMessage).not.toHaveBeenCalled();
  });

  it('returns customer history with a cursor when another page exists', async () => {
    const order = makeOrder();
    const messages = [
      {
        id: 11,
        orderId: order.id,
        senderId: 401,
        courierId: 501,
        type: OperationalMessageType.ARRIVING,
        text: 'Estoy llegando.',
        createdAt: new Date('2026-09-11T12:05:00.000Z'),
      },
      {
        id: 12,
        orderId: order.id,
        senderId: 401,
        courierId: 501,
        type: OperationalMessageType.TRAFFIC_DELAY,
        text: 'Hay mucho tráfico, voy a demorarme.',
        createdAt: new Date('2026-09-11T12:06:00.000Z'),
      },
    ];
    const listMessages = vi.fn().mockResolvedValue(messages);
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { findMany: listMessages },
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    const result = await service.listOperationalMessages({
      orderId: order.id,
      actorId: order.customerId,
      actorRoles: ['CUSTOMER'],
      limit: 1,
    });

    expect(listMessages).toHaveBeenCalledWith({
      where: { orderId: order.id },
      take: 2,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(result.messages).toEqual([messages[0]]);
    expect(result.cursor).toBe(messages[0]?.id);
  });

  it('does not expose history to a non-owner or accept a cursor from another order', async () => {
    const order = makeOrder();
    const listMessages = vi.fn().mockResolvedValue([]);
    const findCursor = vi.fn().mockResolvedValue(null);
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { findMany: listMessages, findFirst: findCursor },
    } as unknown as PrismaClient;
    const service = new OrderService(prisma, logger, makeGateway());

    await expect(
      service.listOperationalMessages({
        orderId: order.id,
        actorId: 401,
        actorRoles: ['COURIER'],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(listMessages).not.toHaveBeenCalled();

    await expect(
      service.listOperationalMessages({
        orderId: order.id,
        actorId: order.customerId,
        actorRoles: ['CUSTOMER'],
        cursor: 99,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(listMessages).not.toHaveBeenCalled();
  });
});
