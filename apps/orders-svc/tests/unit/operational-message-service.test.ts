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
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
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
  });

  it('rejects a courier who is not assigned to the order', async () => {
    const order = makeOrder();
    const createMessage = vi.fn();
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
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
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(order) },
      orderOperationalMessage: { create: createMessage },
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
});
