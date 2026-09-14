import { describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import pino from 'pino';

import { StreamConsumer } from '../../src/workers/stream-consumer';

describe('StreamConsumer recipient normalization', () => {
  it('resolves profile IDs to user IDs before enqueueing push jobs', async () => {
    const enqueue = vi.fn();
    const consumer = new StreamConsumer(
      new Redis(),
      { ensureDedup: vi.fn().mockResolvedValue(true) } as never,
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
});
