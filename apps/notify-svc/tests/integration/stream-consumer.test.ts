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
    const emitToUser = vi.fn();
    const consumer = new StreamConsumer(
      new Redis(),
      notificationService,
      { enqueue } as unknown as any,
      { emitToUser } as unknown as any,
      logger,
    );

    const payload = {
      orderId: 'order-1',
      courierId: 501,
      courierUserId: 401,
      customerId: 201,
      merchantId: 101,
      merchantUserId: 301,
      fulfillmentType: 'DELIVERY',
      assignedBy: 101,
      assignedAt: new Date().toISOString(),
    };

    await (
      consumer as unknown as { handleEvent: (stream: string, entry: any) => Promise<void> }
    ).handleEvent('orders.events', {
      id: '1-0',
      values: {
        id: 'evt-123',
        type: 'orders.order.assigned',
        payload: JSON.stringify(payload),
      },
    });

    await (
      consumer as unknown as { handleEvent: (stream: string, entry: any) => Promise<void> }
    ).handleEvent('orders.events', {
      id: '1-0',
      values: {
        id: 'evt-123',
        type: 'orders.order.assigned',
        payload: JSON.stringify(payload),
      },
    });

    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 401,
        template: 'order.assigned.courier',
        payload: expect.objectContaining({
          data: expect.objectContaining({
            template: 'order.assigned.courier',
            source: 'orders.order.assigned',
            status: 'ASSIGNED',
            fulfillmentType: 'DELIVERY',
          }),
        }),
      }),
    );

    const estimatedDeliveryPayload = {
      orderId: 'order-1',
      customerId: 201,
      merchantId: 101,
      courierId: 501,
      previousEstimatedDeliveryAt: '2026-09-10T18:00:00.000Z',
      estimatedDeliveryAt: '2026-09-10T18:30:00.000Z',
      updatedBy: 301,
      updatedByRole: 'MERCHANT',
      updatedAt: '2026-09-10T17:00:00.000Z',
    };
    const estimatedDeliveryEntry = {
      id: '2-0',
      values: {
        id: 'evt-estimated-delivery',
        type: 'orders.order.estimated_delivery_updated',
        payload: JSON.stringify(estimatedDeliveryPayload),
      },
    };

    await (
      consumer as unknown as {
        handleEvent: (stream: string, entry: any) => Promise<void>;
      }
    ).handleEvent('orders.events', estimatedDeliveryEntry);
    await (
      consumer as unknown as {
        handleEvent: (stream: string, entry: any) => Promise<void>;
      }
    ).handleEvent('orders.events', estimatedDeliveryEntry);

    expect(enqueue).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenCalledWith({
      jobId: 'evt-estimated-delivery:201',
      userId: 201,
      template: 'order.estimated_delivery_updated.customer',
      payload: {
        title: 'Cambió la hora estimada',
        body: 'La hora estimada de tu pedido fue actualizada. Toca para ver los detalles.',
        data: {
          orderId: 'order-1',
          previousEstimatedDeliveryAt: '2026-09-10T18:00:00.000Z',
          estimatedDeliveryAt: '2026-09-10T18:30:00.000Z',
          updatedAt: '2026-09-10T17:00:00.000Z',
          template: 'order.estimated_delivery_updated.customer',
          source: 'orders.order.estimated_delivery_updated',
        },
      },
    });
    expect(emitToUser).toHaveBeenCalledWith(201, 'notifications.push', {
      template: 'order.estimated_delivery_updated.customer',
      title: 'Cambió la hora estimada',
      body: 'La hora estimada de tu pedido fue actualizada. Toca para ver los detalles.',
      data: {
        orderId: 'order-1',
        previousEstimatedDeliveryAt: '2026-09-10T18:00:00.000Z',
        estimatedDeliveryAt: '2026-09-10T18:30:00.000Z',
        updatedAt: '2026-09-10T17:00:00.000Z',
      },
      source: 'orders.order.estimated_delivery_updated',
    });

    const operationalMessageEntry = {
      id: '3-0',
      values: {
        id: 'evt-operational-message',
        type: 'orders.order.operational_message_created',
        payload: JSON.stringify({
          orderId: 'order-1',
          messageId: 17,
          customerId: 201,
          courierId: 501,
          senderId: 401,
          messageType: 'TRAFFIC_DELAY',
          text: 'Hay mucho tráfico, voy a demorarme.',
          createdAt: '2026-09-10T18:00:00.000Z',
        }),
      },
    };

    await (
      consumer as unknown as {
        handleEvent: (stream: string, entry: any) => Promise<void>;
      }
    ).handleEvent('orders.events', operationalMessageEntry);
    await (
      consumer as unknown as {
        handleEvent: (stream: string, entry: any) => Promise<void>;
      }
    ).handleEvent('orders.events', operationalMessageEntry);

    expect(enqueue).toHaveBeenCalledTimes(5);
    expect(enqueue).toHaveBeenCalledWith({
      jobId: 'evt-operational-message:201',
      userId: 201,
      template: 'order.operational_message.customer',
      payload: {
        title: 'Mensaje del repartidor',
        body: 'Hay mucho tráfico, voy a demorarme.',
        data: {
          orderId: 'order-1',
          messageId: '17',
          messageType: 'TRAFFIC_DELAY',
          createdAt: '2026-09-10T18:00:00.000Z',
          template: 'order.operational_message.customer',
          source: 'orders.order.operational_message_created',
        },
      },
    });
    expect(emitToUser).toHaveBeenCalledWith(201, 'notifications.push', {
      template: 'order.operational_message.customer',
      title: 'Mensaje del repartidor',
      body: 'Hay mucho tráfico, voy a demorarme.',
      data: {
        orderId: 'order-1',
        messageId: '17',
        messageType: 'TRAFFIC_DELAY',
        createdAt: '2026-09-10T18:00:00.000Z',
      },
      source: 'orders.order.operational_message_created',
    });
  });
});
