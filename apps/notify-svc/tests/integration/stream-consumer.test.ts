import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import Redis from 'ioredis-mock';
import pino from 'pino';

import { NotificationService } from '../../src/modules/notifications/notification-service';
import { StreamConsumer } from '../../src/workers/stream-consumer';
import { resetDatabase, shutdown, getPrisma } from '../helpers/test-app';

const logger = pino({ level: 'silent' });

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await shutdown();
});

describe('StreamConsumer', () => {
  it('enqueues push jobs and deduplicates repeated events', async () => {
    const prisma = await getPrisma();
    const notificationService = new NotificationService(prisma);
    const enqueue = vi.fn();
    const consumer = new StreamConsumer(
      new Redis(),
      notificationService,
      { enqueue } as unknown as any,
      { emitToUser: vi.fn() } as unknown as any,
      logger
    );

    const payload = {
      orderId: 'order-1',
      courierId: 'courier-1',
      customerId: 'customer-1',
      merchantId: 'merchant-1',
      assignedBy: 'merchant-1',
      assignedAt: new Date().toISOString()
    };

    await (consumer as unknown as { handleEvent: (stream: string, entry: any) => Promise<void> }).handleEvent(
      'orders.events',
      {
        id: '1-0',
        values: {
          id: 'evt-123',
          type: 'orders.order.assigned',
          payload: JSON.stringify(payload)
        }
      }
    );

    await (consumer as unknown as { handleEvent: (stream: string, entry: any) => Promise<void> }).handleEvent(
      'orders.events',
      {
        id: '1-0',
        values: {
          id: 'evt-123',
          type: 'orders.order.assigned',
          payload: JSON.stringify(payload)
        }
      }
    );

    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
