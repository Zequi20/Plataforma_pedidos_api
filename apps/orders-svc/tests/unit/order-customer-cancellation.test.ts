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

const CUSTOMER_ID = 201;

const buildService = (initialStatus: OrderStatus) => {
  const timestamp = new Date('2026-10-15T12:00:00.000Z');
  let order = {
    id: 8001,
    customerId: CUSTOMER_ID,
    merchantId: 101,
    courierId: null as number | null,
    orderType: OrderType.CATALOG,
    fulfillmentType: OrderFulfillmentType.DELIVERY,
    status: initialStatus,
    items: [],
    total: null,
    currency: 'PYG',
    address: 'Av. Principal 123',
    notes: null,
    customRequest: null,
    estimatedDeliveryCost: null,
    estimatedDeliveryAt: new Date(timestamp.getTime() + 30 * 60_000),
    priceStatus: PriceStatus.CONFIRMED,
    version: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    statusHistory: [],
  };

  const updateOrder = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    order = {
      ...order,
      status: typeof data.status === 'string' ? (data.status as OrderStatus) : order.status,
      version: order.version + 1,
    };
    return order;
  });
  const transaction = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    order: {
      findUnique: vi.fn(async () => order),
      update: updateOrder,
    },
    outboxEvent: { create: vi.fn().mockResolvedValue({ id: 1 }) },
    courierOffer: { findMany: vi.fn().mockResolvedValue([]) },
    automaticAssignmentJob: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    ...transaction,
    $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) =>
      callback(transaction),
    ),
  } as unknown as PrismaClient;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
  const gateway = {
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitCourierOfferToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
  } as unknown as OrdersGateway;

  return {
    service: new OrderService(prisma, logger, gateway),
    updateOrder,
    transaction,
    gateway,
  };
};

describe('OrderService customer cancellation', () => {
  it('lets the customer cancel an order the merchant has not confirmed', async () => {
    const { service, transaction } = buildService(OrderStatus.PLACED);

    const result = await service.updateStatus({
      orderId: 8001,
      toStatus: OrderStatus.CANCELED,
      expectedVersion: 0,
      actorId: CUSTOMER_ID,
      actorRoles: ['CUSTOMER'],
    });

    expect(result.status).toBe(OrderStatus.CANCELED);
    expect(transaction.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(transaction.automaticAssignmentJob.deleteMany).toHaveBeenCalledWith({
      where: { orderId: 8001 },
    });
  });

  it('rejects customer cancellation once the merchant confirmed the order', async () => {
    const { service, updateOrder } = buildService(OrderStatus.CONFIRMED);

    await expect(
      service.updateStatus({
        orderId: 8001,
        toStatus: OrderStatus.CANCELED,
        expectedVersion: 0,
        actorId: CUSTOMER_ID,
        actorRoles: ['CUSTOMER'],
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(updateOrder).not.toHaveBeenCalled();
  });

  it('does not let customers advance their own order', async () => {
    const { service, updateOrder } = buildService(OrderStatus.PLACED);

    await expect(
      service.updateStatus({
        orderId: 8001,
        toStatus: OrderStatus.CONFIRMED,
        expectedVersion: 0,
        actorId: CUSTOMER_ID,
        actorRoles: ['CUSTOMER'],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(updateOrder).not.toHaveBeenCalled();
  });

  it('does not let a customer cancel someone else’s order', async () => {
    const { service, updateOrder } = buildService(OrderStatus.PLACED);

    await expect(
      service.updateStatus({
        orderId: 8001,
        toStatus: OrderStatus.CANCELED,
        expectedVersion: 0,
        actorId: 999,
        actorRoles: ['CUSTOMER'],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(updateOrder).not.toHaveBeenCalled();
  });
});

describe('same-status authorization (H01)', () => {
  it.each([
    { actorRoles: ['COURIER'] as const, courierId: 999 },
    { actorRoles: ['MERCHANT'] as const, merchantId: 999 },
    { actorRoles: ['CUSTOMER'] as const },
  ])('rejects unrelated $actorRoles before returning the unchanged order', async actor => {
    const { service, transaction, gateway } = buildService(OrderStatus.PLACED);
    await expect(
      service.updateStatus({
        orderId: 8001,
        toStatus: OrderStatus.PLACED,
        expectedVersion: 999,
        actorId: 999,
        ...actor,
        actorRoles: [...actor.actorRoles],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(transaction.order.update).not.toHaveBeenCalled();
    expect(gateway.emitToOrder).not.toHaveBeenCalled();
  });

  it('does not return a later snapshot after ownership changed', async () => {
    const { service, transaction, gateway } = buildService(OrderStatus.CANCELED);
    const original = await transaction.order.findUnique();
    transaction.order.findUnique
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ ...original, customerId: 999 });
    await expect(
      service.updateStatus({
        orderId: 8001,
        toStatus: OrderStatus.CANCELED,
        expectedVersion: 0,
        actorId: CUSTOMER_ID,
        actorRoles: ['CUSTOMER'],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(gateway.emitToOrder).not.toHaveBeenCalled();
  });

  it('repeats an own completed cancellation with an old version without effects', async () => {
    const { service, transaction, gateway } = buildService(OrderStatus.PLACED);
    const input = {
      orderId: 8001,
      toStatus: OrderStatus.CANCELED,
      expectedVersion: 0,
      actorId: CUSTOMER_ID,
      actorRoles: ['CUSTOMER'] as const,
    };
    await service.updateStatus({ ...input, actorRoles: [...input.actorRoles] });
    vi.clearAllMocks();
    const result = await service.updateStatus({ ...input, actorRoles: [...input.actorRoles] });
    expect(result.status).toBe(OrderStatus.CANCELED);
    expect(transaction.order.update).not.toHaveBeenCalled();
    expect(transaction.outboxEvent.create).not.toHaveBeenCalled();
    expect(transaction.courierOffer.findMany).not.toHaveBeenCalled();
    expect(transaction.automaticAssignmentJob.deleteMany).not.toHaveBeenCalled();
    expect(gateway.emitToOrder).not.toHaveBeenCalled();
  });
});
