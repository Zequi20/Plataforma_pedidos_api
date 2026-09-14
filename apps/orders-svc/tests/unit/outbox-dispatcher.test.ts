import { describe, expect, it, vi } from 'vitest';

import { dispatchOutboxBatch } from '../../src/workers/outbox-dispatcher';

const makeDispatcher = (overrides: { xadd?: ReturnType<typeof vi.fn> } = {}) => {
  const event = {
    id: 7,
    aggregateId: 'order-7',
    type: 'orders.order.created',
    payload: { orderId: 'order-7' },
    status: 'FAILED',
    retries: 1,
    createdAt: new Date('2026-09-14T12:00:00.000Z'),
    updatedAt: new Date('2026-09-14T12:00:00.000Z'),
    processedAt: null,
    error: 'Redis unavailable',
  };
  const updateMany = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    if (data.status === 'PROCESSING') {
      event.status = 'PROCESSING';
    }
    return { count: 1 };
  });
  const tx = {
    outboxEvent: {
      updateMany,
      findMany: vi.fn(async () => [event]),
    },
  };
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    event.status = data.status as string;
    return event;
  });
  const xadd = overrides.xadd ?? vi.fn(async () => '1-0');
  const prisma = {
    $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    outboxEvent: { update },
  };
  const logger = { info: vi.fn(), error: vi.fn() };
  const redis = { xadd };

  return { event, updateMany, update, xadd, logger, redis, prisma };
};

describe('dispatchOutboxBatch', () => {
  it('retries FAILED events and marks them processed after publishing', async () => {
    const dependencies = makeDispatcher();

    const processed = await dispatchOutboxBatch({
      ...dependencies,
      maxRetries: 3,
      processingTimeoutMs: 60_000,
    } as never);

    expect(processed).toBe(1);
    expect(dependencies.xadd).toHaveBeenCalledWith(
      'orders.events',
      '*',
      'id',
      '7',
      'type',
      'orders.order.created',
      'aggregateId',
      'order-7',
      'payload',
      JSON.stringify({ orderId: 'order-7' }),
      'createdAt',
      '2026-09-14T12:00:00.000Z',
    );
    expect(dependencies.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PROCESSED', error: null }),
      }),
    );
    expect(dependencies.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 2 }),
      'Dispatching outbox event',
    );
  });

  it('keeps a failed event marked FAILED and records the retry limit', async () => {
    const xadd = vi.fn(async () => {
      throw new Error('Redis unavailable');
    });
    const dependencies = makeDispatcher({ xadd });

    await dispatchOutboxBatch({
      ...dependencies,
      maxRetries: 2,
      processingTimeoutMs: 60_000,
    } as never);

    expect(dependencies.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          error: 'Retry limit reached: Redis unavailable',
        }),
      }),
    );
    expect(dependencies.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ terminal: true, attempt: 2 }),
      'Outbox event exhausted dispatch attempts',
    );
  });
});
