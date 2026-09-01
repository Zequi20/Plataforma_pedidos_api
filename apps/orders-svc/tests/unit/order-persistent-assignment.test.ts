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

describe('OrderService persistent automatic assignment', () => {
  it('propagates auth-svc failures so the persistent worker can retry the job', async () => {
    const timestamp = new Date('2026-08-30T12:00:00.000Z');
    const order = {
      id: 8101,
      customerId: 201,
      merchantId: 101,
      courierId: null,
      orderType: OrderType.CATALOG,
      fulfillmentType: OrderFulfillmentType.DELIVERY,
      status: OrderStatus.CONFIRMED,
      items: [],
      total: null,
      currency: 'PYG',
      address: 'Av. Principal 123',
      notes: null,
      customRequest: null,
      estimatedDeliveryCost: null,
      priceStatus: PriceStatus.CONFIRMED,
      automaticConfirmationEnabled: true,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      statusHistory: [],
    };
    const findUnique = vi.fn().mockResolvedValue(order);
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      order: { findUnique },
      automaticAssignmentJob: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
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
    const authFailure = new Error('auth-svc unavailable');
    const loadCandidates = vi.fn().mockRejectedValue(authFailure);
    const service = new OrderService(
      prisma,
      logger,
      gateway,
      { confirmationDelayMs: 100, assignmentDelayMs: 100 },
      loadCandidates,
    );

    await expect(service.processAutomaticAssignmentJob(order.id, 201)).rejects.toBe(authFailure);

    expect(loadCandidates).toHaveBeenCalledWith(order.merchantId);
    expect(transaction.automaticAssignmentJob.deleteMany).not.toHaveBeenCalled();
  });
});
