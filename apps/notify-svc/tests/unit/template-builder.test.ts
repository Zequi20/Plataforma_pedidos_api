import { describe, expect, it } from 'vitest';

import { buildNotificationsForEvent } from '../../src/modules/notifications/template-builder';

describe('order notification templates', () => {
  it('notifies only the customer when a custom order has no merchant', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-1',
      type: 'orders.order.created',
      payload: {
        orderId: '101',
        orderType: 'CUSTOM',
        customerId: 201,
        merchantId: null,
        status: 'PLACED',
        total: null,
        currency: 'PYG',
      },
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.userId).toBe(201);
    expect(jobs[0]?.body).toContain('precio final está pendiente');
  });

  it('notifies the customer when the final custom order price is confirmed', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-2',
      type: 'orders.order.price_confirmed',
      payload: {
        orderId: '101',
        customerId: 201,
        total: '350000',
        currency: 'PYG',
      },
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.template).toBe('order.price_confirmed.customer');
    expect(jobs[0]?.body).toContain('350000 PYG');
  });

  it('targets the courier user instead of the courier profile', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-3',
      type: 'orders.order.assigned',
      payload: {
        orderId: '101',
        courierId: 501,
        courierUserId: 401,
        customerId: 201,
        merchantId: 101,
        assignedBy: 301,
        assignedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toContainEqual(
      expect.objectContaining({
        userId: 401,
        template: 'order.assigned.courier',
      }),
    );
    expect(
      jobs.some(
        job => job.userId === 501 && job.template === 'order.assigned.courier',
      ),
    ).toBe(false);
  });
});
