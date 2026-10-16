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

  it('forgets device tokens, feedback and notification log of deleted users', async () => {
    const enqueue = vi.fn();
    const removeAllForUser = vi.fn().mockResolvedValue(2);
    const forgetUser = vi.fn().mockResolvedValue({ feedback: 1, notificationLogs: 3 });
    const consumer = new StreamConsumer(
      new Redis(),
      { isDeduplicated: vi.fn(), markDeduplicated: vi.fn() } as never,
      { enqueue } as never,
      { emitToUser: vi.fn() } as never,
      pino({ level: 'silent' }),
      undefined,
      { removeAllForUser },
      undefined,
      { forgetUser },
    );

    await (
      consumer as unknown as { handleEvent: (stream: string, entry: unknown) => Promise<void> }
    ).handleEvent('auth.events', {
      id: '2-0',
      values: {
        id: 'event-user-deleted',
        type: 'auth.user.deleted',
        payload: JSON.stringify({ userId: 40, deletedAt: new Date().toISOString() }),
      },
    });

    expect(removeAllForUser).toHaveBeenCalledWith(40);
    expect(forgetUser).toHaveBeenCalledWith(40);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('emails the password reset code once and still notifies by push', async () => {
    const enqueue = vi.fn();
    const send = vi.fn().mockResolvedValue(undefined);
    const dedup = new Set<string>();
    const consumer = new StreamConsumer(
      new Redis(),
      {
        isDeduplicated: vi.fn(async (eventId: string, userId: number) =>
          dedup.has(`${eventId}|${userId}`),
        ),
        markDeduplicated: vi.fn(async (eventId: string, userId: number) => {
          dedup.add(`${eventId}|${userId}`);
          return true;
        }),
      } as never,
      { enqueue } as never,
      { emitToUser: vi.fn() } as never,
      pino({ level: 'silent' }),
      undefined,
      undefined,
      { send },
    );
    const entry = {
      id: '3-0',
      values: {
        id: 'event-reset',
        type: 'auth.user.password_reset_requested',
        payload: JSON.stringify({
          userId: 40,
          email: 'ana@example.com',
          resetCode: '042817',
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        }),
      },
    };
    const handle = (
      consumer as unknown as { handleEvent: (stream: string, entry: unknown) => Promise<void> }
    ).handleEvent.bind(consumer);

    await handle('auth.events', entry);
    await handle('auth.events', entry);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ana@example.com',
        subject: expect.stringContaining('042817'),
        text: expect.stringContaining('Vence en 30 minutos'),
      }),
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]?.[0]).toMatchObject({ userId: 40 });
    // The push is only a warning: the code must not reach FCM or the notification log.
    expect(JSON.stringify(enqueue.mock.calls[0]?.[0])).not.toContain('042817');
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
