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

describe('OrderService preparation assignment', () => {
  it('queues courier offers when the merchant marks a catalog delivery prepared', async () => {
    const timestamp = new Date('2026-08-27T12:00:00.000Z');
    let order = {
      id: 7001,
      customerId: 201,
      merchantId: 101,
      courierId: null as number | null,
      orderType: OrderType.CATALOG,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      status: OrderStatus.PLACED as OrderStatus,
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
      statusHistory: [] as Array<{
        id: number;
        orderId: number;
        fromStatus: OrderStatus | null;
        toStatus: OrderStatus;
        changedBy: number;
        changedAt: Date;
        createdAt: Date;
        updatedAt: Date;
        metadata: unknown;
      }>,
    };

    const updateOrder = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const history = (data.statusHistory as { create?: Record<string, unknown> } | undefined)
        ?.create;
      const nextVersion = order.version + 1;
      const nextTimestamp = new Date(timestamp.getTime() + nextVersion);

      order = {
        ...order,
        courierId: typeof data.courierId === 'number' ? data.courierId : order.courierId,
        status: typeof data.status === 'string' ? (data.status as OrderStatus) : order.status,
        version: nextVersion,
        updatedAt: nextTimestamp,
        statusHistory: history
          ? [
              ...order.statusHistory,
              {
                id: nextVersion,
                orderId: order.id,
                fromStatus: (history.fromStatus as OrderStatus | null) ?? null,
                toStatus: history.toStatus as OrderStatus,
                changedBy: history.changedBy as number,
                changedAt: nextTimestamp,
                createdAt: nextTimestamp,
                updatedAt: nextTimestamp,
                metadata: history.metadata ?? null,
              },
            ]
          : order.statusHistory,
      };
      return order;
    });
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: {
        findUnique: vi.fn(async () => order),
        groupBy: vi.fn().mockResolvedValue([]),
        update: updateOrder,
      },
      outboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
      automaticAssignmentJob: {
        upsert: vi.fn().mockResolvedValue({ orderId: order.id }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      ...transaction,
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
      emitCourierOfferToCourier: vi.fn(),
      emitToAdmins: vi.fn(),
    } as unknown as OrdersGateway;
    const loadCandidates = vi.fn().mockResolvedValue([{ id: 501, userId: 401, isFavorite: true }]);
    const service = new OrderService(
      prisma,
      logger,
      gateway,
      { confirmationDelayMs: 100, assignmentDelayMs: 100 },
      loadCandidates,
    );

    const result = await service.updateStatus({
      orderId: order.id,
      toStatus: OrderStatus.CONFIRMED,
      expectedVersion: 0,
      actorId: 301,
      actorRoles: ['MERCHANT'],
      merchantId: 101,
    });

    expect(loadCandidates).not.toHaveBeenCalled();
    expect(result.status).toBe(OrderStatus.CONFIRMED);
    expect(result.courierId).toBeNull();
    expect(result.statusHistory.map(history => history.toStatus)).toEqual([
      OrderStatus.CONFIRMED,
    ]);
    expect(transaction.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(transaction.automaticAssignmentJob.upsert).toHaveBeenCalledWith({
      where: { orderId: order.id },
      create: expect.objectContaining({ orderId: order.id, changedBy: 301 }),
      update: expect.objectContaining({ changedBy: 301, attempts: 0 }),
    });
    expect(transaction.automaticAssignmentJob.deleteMany).not.toHaveBeenCalled();
    expect(gateway.emitToMerchant).toHaveBeenCalledWith(
      101,
      'order.updated',
      expect.objectContaining({ status: OrderStatus.CONFIRMED, courierId: null }),
    );
  });
});
