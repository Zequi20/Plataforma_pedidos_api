import { describe, expect, it, vi } from 'vitest';

import { dispatchOutboxBatch, purgeExpiredEvents } from '../src/workers/outbox-dispatcher';

const makeDispatcher = (overrides: { xadd?: ReturnType<typeof vi.fn> } = {}) => {
  const event = {
    id: 7,
    aggregateId: '42',
    type: 'auth.user.deleted',
    payload: { userId: 42, deletedAt: '2026-10-16T12:00:00.000Z' },
    status: 'PENDING',
    retries: 0,
    createdAt: new Date('2026-10-16T12:00:00.000Z'),
    updatedAt: new Date('2026-10-16T12:00:00.000Z'),
    processedAt: null,
    error: null,
  };
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const tx = {
    outboxEvent: {
      updateMany,
      findMany: vi.fn(async () => [event]),
    },
  };
  const update = vi.fn(async () => event);
  const xadd = overrides.xadd ?? vi.fn(async () => '1-0');
  const prisma = {
    $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    outboxEvent: { update },
  };
  const logger = { info: vi.fn(), error: vi.fn() };
  const redis = { xadd };

  return { update, xadd, logger, redis, prisma };
};

describe('auth outbox dispatcher', () => {
  it('publishes events to the auth stream and marks them processed', async () => {
    const dependencies = makeDispatcher();

    const processed = await dispatchOutboxBatch({
      ...dependencies,
      maxRetries: 3,
      processingTimeoutMs: 60_000,
    } as never);

    expect(processed).toBe(1);
    expect(dependencies.xadd).toHaveBeenCalledWith(
      'auth.events',
      '*',
      'id',
      'auth-7',
      'type',
      'auth.user.deleted',
      'aggregateId',
      '42',
      'payload',
      JSON.stringify({ userId: 42, deletedAt: '2026-10-16T12:00:00.000Z' }),
      'createdAt',
      '2026-10-16T12:00:00.000Z',
    );
    expect(dependencies.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: expect.objectContaining({ status: 'PROCESSED', error: null }),
    });
  });

  it('marks the event FAILED when Redis rejects it so a later tick retries it', async () => {
    const xadd = vi.fn(async () => {
      throw new Error('Redis unavailable');
    });
    const dependencies = makeDispatcher({ xadd });

    await dispatchOutboxBatch({
      ...dependencies,
      maxRetries: 3,
      processingTimeoutMs: 60_000,
    } as never);

    expect(dependencies.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { status: 'FAILED', error: 'Redis unavailable' },
    });
    expect(dependencies.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSED' }) }),
    );
    expect(dependencies.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ terminal: false, attempt: 1 }),
      'Outbox event dispatch failed; it will be retried',
    );
  });
});

describe('auth outbox purge', () => {
  it('deletes finished events and stream entries older than the retention', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-16T12:00:00.000Z'));
    try {
      const deleteMany = vi.fn(async () => ({ count: 3 }));
      const xtrim = vi.fn(async () => 5);

      const purged = await purgeExpiredEvents({
        prisma: { outboxEvent: { deleteMany } },
        redis: { xtrim },
        maxRetries: 8,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
      } as never);

      const cutoff = new Date('2026-10-09T12:00:00.000Z');
      expect(purged).toEqual({ outbox: 3, stream: 5 });
      // Pending and still-retryable events stay, whatever their age.
      expect(deleteMany).toHaveBeenCalledWith({
        where: {
          createdAt: { lt: cutoff },
          OR: [{ status: 'PROCESSED' }, { status: 'FAILED', retries: { gte: 8 } }],
        },
      });
      expect(xtrim).toHaveBeenCalledWith('auth.events', 'MINID', `${cutoff.getTime()}-0`);
    } finally {
      vi.useRealTimers();
    }
  });
});
