import { describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import pino from 'pino';

import { StreamConsumer } from '../../src/workers/stream-consumer';

describe('StreamConsumer recipient normalization', () => {
  it('resolves profile IDs to user IDs before enqueueing push jobs', async () => {
    const enqueue = vi.fn();
    const consumer = new StreamConsumer(
      new Redis(),
      {
        isDeduplicated: vi.fn().mockResolvedValue(false),
        markDeduplicated: vi.fn().mockResolvedValue(true),
      } as never,
      { enqueue } as never,
      { emitToUser: vi.fn() } as never,
      pino({ level: 'silent' }),
      {
        lookupReferences: vi.fn().mockResolvedValue({
          users: [],
          merchants: [{ id: 901, userId: 301 }],
          couriers: [{ id: 902, user: { id: 401 } }],
        }),
      } as never,
    );

    await (
      consumer as unknown as { handleEvent: (stream: string, entry: unknown) => Promise<void> }
    ).handleEvent('orders.events', {
      id: '1-0',
      values: {
        id: 'event-normalized',
        type: 'orders.order.status_changed',
        payload: JSON.stringify({
          orderId: 'order-1',
          customerId: 201,
          merchantId: 901,
          courierId: 902,
          fromStatus: 'ASSIGNED',
          toStatus: 'PICKED_UP',
          changedBy: 401,
          changedAt: new Date().toISOString(),
        }),
      },
    });

    expect(enqueue.mock.calls.map(([job]) => job.userId)).toEqual(
      expect.arrayContaining([201, 301, 401]),
    );
    expect(enqueue.mock.calls.map(([job]) => job.userId)).not.toEqual(
      expect.arrayContaining([901, 902]),
    );
  });

  it('does not mark deduplication when BullMQ enqueue fails', async () => {
    const markDeduplicated = vi.fn();
    const consumer = new StreamConsumer(
      new Redis(),
      {
        isDeduplicated: vi.fn().mockResolvedValue(false),
        markDeduplicated,
      } as never,
      { enqueue: vi.fn().mockRejectedValue(new Error('Redis unavailable')) } as never,
      { emitToUser: vi.fn() } as never,
      pino({ level: 'silent' }),
    );

    await (
      consumer as unknown as { processEntry: (stream: string, entry: unknown) => Promise<void> }
    ).processEntry('orders.events', [
      '1-0',
      [
        'id',
        'event-failed',
        'type',
        'orders.order.created',
        'payload',
        JSON.stringify({
          orderId: 'order-1',
          customerId: 201,
          status: 'PLACED',
          total: '100',
          currency: 'PYG',
        }),
      ],
    ]);

    expect(markDeduplicated).not.toHaveBeenCalled();
  });

  it('recovers an abandoned pending stream entry with XAUTOCLAIM', async () => {
    const xack = vi.fn().mockResolvedValue(1);
    const xautoclaim = vi
      .fn()
      .mockResolvedValueOnce([
        '0-0',
        [
          [
            '9-0',
            [
              'id',
              'event-pending',
              'type',
              'orders.order.status_changed',
              'payload',
              JSON.stringify({
                orderId: 'order-1',
                customerId: 201,
                merchantUserId: 301,
                courierUserId: 401,
                fromStatus: 'ASSIGNED',
                toStatus: 'PICKED_UP',
                changedBy: 401,
                changedAt: new Date().toISOString(),
              }),
            ],
          ],
        ],
      ])
      .mockResolvedValue(['0-0', []]);
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const consumer = new StreamConsumer(
      { xautoclaim, xack, del: vi.fn().mockResolvedValue(1) } as never,
      {
        isDeduplicated: vi.fn().mockResolvedValue(false),
        markDeduplicated: vi.fn().mockResolvedValue(true),
      } as never,
      { enqueue } as never,
      { emitToUser: vi.fn() } as never,
      pino({ level: 'silent' }),
    );

    await (
      consumer as unknown as { recoverPendingMessages: () => Promise<void> }
    ).recoverPendingMessages();

    expect(xautoclaim).toHaveBeenCalled();
    expect(xack).toHaveBeenCalledWith('orders.events', expect.any(String), '9-0');
    expect(enqueue).toHaveBeenCalledTimes(3);
  });
});
