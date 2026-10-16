import { OrderStatus, type PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { CustomerDataEraser } from '../../src/modules/privacy/customer-data-eraser';
import { UserDeletionConsumer } from '../../src/workers/user-deletion-consumer';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;

const buildPrisma = (finishedOrderIds: number[]) => {
  const prisma = {
    deletedCustomer: {
      upsert: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([{ userId: 40 }, { userId: 41 }]),
    },
    order: {
      findMany: vi.fn().mockResolvedValue(finishedOrderIds.map(id => ({ id }))),
      updateMany: vi.fn().mockReturnValue('order.updateMany'),
    },
    orderOperationalMessage: {
      deleteMany: vi.fn().mockReturnValue('orderOperationalMessage.deleteMany'),
    },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  return prisma;
};

describe('customer data erasure', () => {
  it('records the deletion and erases contact data of finished orders', async () => {
    const prisma = buildPrisma([7, 9]);
    const eraser = new CustomerDataEraser(prisma as unknown as PrismaClient, logger);
    const deletedAt = new Date('2026-10-17T12:00:00.000Z');

    const erased = await eraser.forgetCustomer(40, deletedAt);

    expect(erased).toBe(2);
    expect(prisma.deletedCustomer.upsert).toHaveBeenCalledWith({
      where: { userId: 40 },
      update: {},
      create: { userId: 40, deletedAt },
    });
    expect(prisma.order.findMany).toHaveBeenCalledWith({
      where: {
        customerId: { in: [40] },
        status: { in: [OrderStatus.DELIVERED, OrderStatus.CANCELED] },
        piiErasedAt: null,
      },
      select: { id: true },
    });
    expect(prisma.orderOperationalMessage.deleteMany).toHaveBeenCalledWith({
      where: { orderId: { in: [7, 9] } },
    });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 9] }, piiErasedAt: null },
      data: expect.objectContaining({
        address: null,
        addressReference: null,
        deliveryLatitude: null,
        deliveryLongitude: null,
        contactPhone: null,
        notes: null,
        customRequest: { piiErased: true },
        piiErasedAt: expect.any(Date),
      }),
    });
    expect(prisma.$transaction).toHaveBeenCalledWith([
      'orderOperationalMessage.deleteMany',
      'order.updateMany',
    ]);
  });

  it('does not touch anything when no finished order is left', async () => {
    const prisma = buildPrisma([]);
    const eraser = new CustomerDataEraser(prisma as unknown as PrismaClient, logger);

    const erased = await eraser.forgetCustomer(40, new Date());

    expect(erased).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('the sweep erases orders that finished after the deletion', async () => {
    const prisma = buildPrisma([12]);
    const eraser = new CustomerDataEraser(prisma as unknown as PrismaClient, logger);

    const erased = await eraser.sweep();

    expect(erased).toBe(1);
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ customerId: { in: [40, 41] } }),
      }),
    );
  });
});

describe('user deletion consumer', () => {
  const buildConsumer = (forgetCustomer = vi.fn().mockResolvedValue(1), xautoclaim = vi.fn()) => {
    const redis = { xack: vi.fn().mockResolvedValue(1), xautoclaim };
    const consumer = new UserDeletionConsumer(
      redis as unknown as Redis,
      { forgetCustomer, sweep: vi.fn() } as unknown as CustomerDataEraser,
      logger,
      'auth.events',
      60_000,
    );
    return { consumer, redis, forgetCustomer };
  };

  it('erases the customer and acknowledges auth.user.deleted', async () => {
    const { consumer, redis, forgetCustomer } = buildConsumer();

    const handled = await consumer.handleEntry([
      '1-0',
      [
        'type',
        'auth.user.deleted',
        'payload',
        JSON.stringify({ userId: 40, deletedAt: '2026-10-17T12:00:00.000Z' }),
      ],
    ]);

    expect(handled).toBe(true);
    expect(forgetCustomer).toHaveBeenCalledWith(40, new Date('2026-10-17T12:00:00.000Z'));
    expect(redis.xack).toHaveBeenCalledWith('auth.events', 'orders-svc:cg', '1-0');
  });

  it('acknowledges other auth events without erasing anything', async () => {
    const { consumer, redis, forgetCustomer } = buildConsumer();

    await consumer.handleEntry(['2-0', ['type', 'auth.user.registered', 'payload', '{}']]);

    expect(forgetCustomer).not.toHaveBeenCalled();
    expect(redis.xack).toHaveBeenCalledWith('auth.events', 'orders-svc:cg', '2-0');
  });

  it('leaves the entry pending when the erasure fails', async () => {
    const { consumer, redis } = buildConsumer(vi.fn().mockRejectedValue(new Error('db down')));

    const handled = await consumer.handleEntry([
      '3-0',
      ['type', 'auth.user.deleted', 'payload', JSON.stringify({ userId: 40 })],
    ]);

    expect(handled).toBe(false);
    expect(redis.xack).not.toHaveBeenCalled();
  });

  it('takes over entries left pending by a previous process', async () => {
    const xautoclaim = vi
      .fn()
      .mockResolvedValueOnce([
        '9-0',
        [['4-0', ['type', 'auth.user.deleted', 'payload', JSON.stringify({ userId: 40 })]]],
        [],
      ])
      .mockResolvedValueOnce(['0-0', [], []]);
    const { consumer, redis, forgetCustomer } = buildConsumer(undefined, xautoclaim);

    await (consumer as unknown as { retryPending: () => Promise<void> }).retryPending();

    expect(xautoclaim).toHaveBeenNthCalledWith(
      1,
      'auth.events',
      'orders-svc:cg',
      expect.stringMatching(/^orders-svc:consumer:/),
      60_000,
      '0-0',
      'COUNT',
      20,
    );
    expect(xautoclaim).toHaveBeenNthCalledWith(
      2,
      'auth.events',
      'orders-svc:cg',
      expect.any(String),
      60_000,
      '9-0',
      'COUNT',
      20,
    );
    expect(forgetCustomer).toHaveBeenCalledWith(40, expect.any(Date));
    expect(redis.xack).toHaveBeenCalledWith('auth.events', 'orders-svc:cg', '4-0');
  });
});
