import { describe, expect, it } from 'vitest';

import {
  getOrderStatusNotificationCopy,
  type OrderNotificationAudience,
} from '../../src/modules/notifications/order-status-copy';

describe('order status notification copy', () => {
  it('humanizes every orders service status for every audience', () => {
    const statuses = ['PLACED', 'CONFIRMED', 'ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELED'];
    const audiences: OrderNotificationAudience[] = ['customer', 'merchant', 'courier'];

    for (const status of statuses) {
      for (const audience of audiences) {
        const copy = getOrderStatusNotificationCopy(status, audience, 'DELIVERY');

        expect(copy.title).not.toHaveLength(0);
        expect(copy.body).not.toHaveLength(0);
        expect(`${copy.title} ${copy.body}`).not.toContain(status);
      }
    }
  });

  it('normalizes legacy aliases without displaying them', () => {
    const aliases = ['READY_FOR_PICKUP', 'ORDER_ACCEPTED', 'IN_TRANSIT', 'COMPLETED', 'CANCELLED'];

    for (const status of aliases) {
      const copy = getOrderStatusNotificationCopy(status, 'customer', 'DELIVERY');
      expect(`${copy.title} ${copy.body}`).not.toContain(status);
    }
  });

  it('uses a neutral completion message when fulfillment context is absent', () => {
    expect(getOrderStatusNotificationCopy('DELIVERED', 'customer')).toEqual({
      title: '¡Pedido completado!',
      body: 'Tu pedido se completó correctamente.',
    });
  });
});
