import { describe, expect, it } from 'vitest';

import { buildNotificationsForEvent } from '../../src/modules/notifications/template-builder';

describe('order notification templates', () => {
  it('uses merchantUserId instead of merchant profile ID', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-created-merchant',
      type: 'orders.order.created',
      payload: {
        orderId: '100',
        orderType: 'CATALOG',
        customerId: 201,
        merchantId: 901,
        merchantUserId: 301,
        status: 'PLACED',
        total: '50000',
        currency: 'PYG',
      },
    });

    expect(jobs.map(job => job.userId)).toEqual(expect.arrayContaining([201, 301]));
    expect(jobs.map(job => job.userId)).not.toContain(901);
  });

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

  it('notifies only the customer when a courier sends an operational message', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-operational-message',
      type: 'orders.order.operational_message_created',
      payload: {
        orderId: '101',
        messageId: 17,
        customerId: 201,
        courierId: 501,
        senderId: 401,
        messageType: 'TRAFFIC_DELAY',
        text: 'Hay mucho tráfico, voy a demorarme.',
        createdAt: '2026-09-11T21:00:00.000Z',
      },
    });

    expect(jobs).toEqual([
      {
        userId: 201,
        template: 'order.operational_message.customer',
        channel: 'push',
        title: 'Mensaje del repartidor',
        body: 'Hay mucho tráfico, voy a demorarme.',
        data: {
          orderId: '101',
          messageId: '17',
          messageType: 'TRAFFIC_DELAY',
          createdAt: '2026-09-11T21:00:00.000Z',
        },
      },
    ]);
  });

  it('ignores malformed operational message events', () => {
    expect(
      buildNotificationsForEvent({
        id: 'event-invalid-operational-message',
        type: 'orders.order.operational_message_created',
        payload: {
          orderId: '101',
          messageId: 'invalid',
          customerId: 201,
          messageType: 'OTHER',
          text: 'Mensaje',
        },
      }),
    ).toEqual([]);
  });

  it('notifies only the customer when the estimated delivery changes', () => {
    const previousEstimatedDeliveryAt = '2026-09-10T18:00:00.000Z';
    const estimatedDeliveryAt = '2026-09-10T18:30:00.000Z';
    const updatedAt = '2026-09-10T17:00:00.000Z';
    const jobs = buildNotificationsForEvent({
      id: 'event-estimated-delivery',
      type: 'orders.order.estimated_delivery_updated',
      payload: {
        orderId: '101',
        customerId: 201,
        merchantId: 101,
        courierId: 501,
        previousEstimatedDeliveryAt,
        estimatedDeliveryAt,
        updatedBy: 301,
        updatedByRole: 'MERCHANT',
        updatedAt,
      },
    });

    expect(jobs).toEqual([
      {
        userId: 201,
        template: 'order.estimated_delivery_updated.customer',
        channel: 'push',
        title: 'Cambió la hora estimada',
        body: 'La hora estimada de tu pedido fue actualizada. Toca para ver los detalles.',
        data: {
          orderId: '101',
          previousEstimatedDeliveryAt,
          estimatedDeliveryAt,
          updatedAt,
        },
      },
    ]);
  });

  it('ignores estimated delivery events without a valid customer or order', () => {
    const payload = {
      orderId: '101',
      customerId: 'invalid',
      merchantId: 101,
      courierId: null,
      previousEstimatedDeliveryAt: '2026-09-10T18:00:00.000Z',
      estimatedDeliveryAt: '2026-09-10T18:30:00.000Z',
      updatedBy: 301,
      updatedByRole: 'MERCHANT',
      updatedAt: '2026-09-10T17:00:00.000Z',
    };

    expect(
      buildNotificationsForEvent({
        id: 'event-invalid-customer',
        type: 'orders.order.estimated_delivery_updated',
        payload,
      }),
    ).toEqual([]);
    expect(
      buildNotificationsForEvent({
        id: 'event-invalid-order',
        type: 'orders.order.estimated_delivery_updated',
        payload: { ...payload, customerId: 201, orderId: ' ' },
      }),
    ).toEqual([]);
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
        merchantUserId: 301,
        fulfillmentType: 'DELIVERY',
        assignedBy: 301,
        assignedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toContainEqual(
      expect.objectContaining({
        userId: 401,
        template: 'order.assigned.courier',
        title: 'Nueva entrega asignada',
        body: 'Tienes una nueva entrega. Revisa los detalles para comenzar.',
        data: expect.objectContaining({
          status: 'ASSIGNED',
          fulfillmentType: 'DELIVERY',
        }),
      }),
    );
    expect(jobs.some(job => job.userId === 501 && job.template === 'order.assigned.courier')).toBe(
      false,
    );
    expect(jobs.some(job => job.userId === 101 && job.template === 'order.assigned.merchant')).toBe(
      false,
    );
  });

  it('notifies the selected courier about a time-limited order offer', () => {
    const expiresAt = new Date(Date.now() + 20_000).toISOString();
    const jobs = buildNotificationsForEvent({
      id: 'event-offer',
      type: 'orders.order.offer_created',
      payload: {
        offerId: 91,
        orderId: '101',
        courierId: 501,
        courierUserId: 401,
        fulfillmentType: 'DELIVERY',
        expiresAt,
      },
    });

    expect(jobs).toEqual([
      expect.objectContaining({
        userId: 401,
        template: 'order.offer.courier',
        title: 'Nuevo pedido disponible',
        data: {
          offerId: '91',
          orderId: '101',
          status: 'PENDING',
          expiresAt,
          fulfillmentType: 'DELIVERY',
        },
      }),
    ]);
  });

  it('does not notify the intermediate automatic confirmation', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-auto-confirmed',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '101',
        customerId: 201,
        merchantId: 101,
        merchantUserId: 302,
        courierId: null,
        fulfillmentType: 'DELIVERY',
        fromStatus: 'PLACED',
        toStatus: 'CONFIRMED',
        changedBy: 201,
        changedAt: new Date().toISOString(),
        automatic: true,
      },
    });

    expect(jobs).toEqual([]);
  });

  it('keeps notifications for a manual confirmation', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-manual-confirmed',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '102',
        customerId: 202,
        merchantId: 102,
        merchantUserId: 302,
        courierId: null,
        fulfillmentType: 'DELIVERY',
        fromStatus: 'PLACED',
        toStatus: 'CONFIRMED',
        changedBy: 302,
        changedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toHaveLength(2);
    expect(jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 202,
          title: '¡Tu pedido fue confirmado!',
          body: 'El comercio ya está preparando tu pedido.',
        }),
        expect.objectContaining({
          userId: 302,
          title: 'Pedido confirmado',
          body: 'El pedido ya puede comenzar a prepararse.',
        }),
      ]),
    );
  });

  it('uses audience-specific natural copy for delivery status changes', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-4',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '101',
        customerId: 201,
        merchantId: 101,
        courierId: 401,
        merchantUserId: 301,
        courierUserId: 404,
        fulfillmentType: 'DELIVERY',
        fromStatus: 'ASSIGNED',
        toStatus: 'PICKED_UP',
        changedBy: 401,
        changedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 201,
          title: '¡Tu pedido está en camino!',
          body: 'El repartidor ya lo retiró y va hacia la dirección de entrega.',
        }),
        expect.objectContaining({
          userId: 301,
          title: 'Pedido retirado por el repartidor',
          body: 'El repartidor ya retiró el pedido y va hacia el cliente.',
        }),
        expect.objectContaining({
          userId: 404,
          title: 'Entrega en curso',
          body: 'El pedido ya fue retirado. Continúa hacia la dirección de entrega.',
        }),
      ]),
    );
    expect(jobs.every(job => job.data?.status === 'PICKED_UP')).toBe(true);
    expect(jobs.every(job => job.data?.fulfillmentType === 'DELIVERY')).toBe(true);
    expect(jobs.map(job => `${job.title} ${job.body}`).join(' ')).not.toContain('PICKED_UP');
  });

  it('uses pickup wording when a local order is completed', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-5',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '102',
        customerId: 202,
        merchantId: 102,
        merchantUserId: 302,
        courierId: null,
        fulfillmentType: 'PICKUP',
        fromStatus: 'CONFIRMED',
        toStatus: 'DELIVERED',
        changedBy: 102,
        changedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toContainEqual(
      expect.objectContaining({
        userId: 202,
        title: '¡Pedido retirado!',
        body: 'Tu pedido fue retirado correctamente en el local.',
      }),
    );
    expect(jobs).toContainEqual(
      expect.objectContaining({
        userId: 302,
        title: 'Pedido retirado',
        body: 'El cliente retiró el pedido correctamente.',
      }),
    );
    expect(jobs.map(job => `${job.title} ${job.body}`).join(' ')).not.toContain('repartidor');
  });

  it('uses service wording for a pickup order with service lines', () => {
    const items = [{ productId: 1004, name: 'Plomería', type: 'SERVICE' }];
    const created = buildNotificationsForEvent({
      id: 'event-service-created',
      type: 'orders.order.created',
      payload: {
        orderId: '110',
        orderType: 'CATALOG',
        customerId: 210,
        merchantId: 110,
        merchantUserId: 310,
        fulfillmentType: 'PICKUP',
        items,
        status: 'PLACED',
        total: '150000',
        currency: 'PYG',
      },
    });
    const completed = buildNotificationsForEvent({
      id: 'event-service-done',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '110',
        customerId: 210,
        merchantId: 110,
        merchantUserId: 310,
        courierId: null,
        fulfillmentType: 'PICKUP',
        items,
        fromStatus: 'CONFIRMED',
        toStatus: 'DELIVERED',
        changedBy: 110,
        changedAt: new Date().toISOString(),
      },
    });

    expect(created).toContainEqual(
      expect.objectContaining({ userId: 310, title: '¡Tienes un nuevo pedido de servicio!' }),
    );
    expect(completed).toContainEqual(
      expect.objectContaining({ userId: 210, title: '¡Servicio realizado!' }),
    );
    const jobs = [...created, ...completed];
    expect(jobs.every(job => job.data?.serviceOrder === 'true')).toBe(true);
    expect(jobs.map(job => `${job.title} ${job.body}`).join(' ')).not.toMatch(/retir|repartidor/i);
  });

  it('keeps courier wording for an older delivery order with services', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-legacy-service',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '111',
        customerId: 211,
        merchantId: 111,
        courierId: null,
        fulfillmentType: 'DELIVERY',
        items: [{ productId: 1004, type: 'SERVICE' }],
        fromStatus: 'PICKED_UP',
        toStatus: 'DELIVERED',
        changedBy: 111,
        changedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toEqual([
      expect.objectContaining({
        title: '¡Pedido entregado!',
        data: expect.not.objectContaining({ serviceOrder: 'true' }),
      }),
    ]);
  });

  it('never exposes an unknown order status', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-6',
      type: 'orders.order.status_changed',
      payload: {
        orderId: '103',
        customerId: 203,
        merchantId: 103,
        courierId: 403,
        merchantUserId: 303,
        courierUserId: 404,
        fulfillmentType: 'DELIVERY',
        fromStatus: 'PLACED',
        toStatus: 'WAITING_FOR_DRONE',
        changedBy: 103,
        changedAt: new Date().toISOString(),
      },
    });

    expect(jobs).toHaveLength(3);
    expect(jobs.map(job => `${job.title} ${job.body}`).join(' ')).not.toContain(
      'WAITING_FOR_DRONE',
    );
    expect(jobs[0]).toMatchObject({
      title: 'Hay novedades sobre tu pedido',
      body: 'Tu pedido recibió una actualización. Revisa el detalle para obtener más información.',
    });
    expect(jobs[1]).toMatchObject({
      title: 'Hay novedades sobre un pedido',
      body: 'Un pedido recibió una actualización. Revisa el detalle para obtener más información.',
    });
    expect(jobs[2]).toMatchObject({
      title: 'Hay novedades sobre una entrega',
      body: 'Una entrega recibió una actualización. Revisa los detalles para obtener más información.',
    });
  });

  describe('payment pending after a total change (H08)', () => {
    it('asks the customer to update cash when a custom price exceeds it', () => {
      const jobs = buildNotificationsForEvent({
        id: 'event-price-pending',
        type: 'orders.order.price_confirmed',
        payload: {
          orderId: '101',
          customerId: 201,
          total: '50000',
          currency: 'PYG',
          paymentStatus: 'CASH_AMOUNT_PENDING',
        },
      });

      expect(jobs[0]?.body).toContain('no alcanza');
      expect(jobs[0]?.data).toMatchObject({ paymentStatus: 'CASH_AMOUNT_PENDING' });
    });

    it('tells the customer about a merchant change and the pending cash', () => {
      const jobs = buildNotificationsForEvent({
        id: 'event-items-merchant',
        type: 'orders.order.items_updated',
        payload: {
          orderId: '101',
          customerId: 201,
          total: '25000',
          currency: 'PYG',
          paymentStatus: 'CASH_AMOUNT_PENDING',
          updatedByRole: 'MERCHANT',
        },
      });

      expect(jobs).toEqual([
        expect.objectContaining({
          userId: 201,
          template: 'order.items_updated.payment_pending.customer',
          body: expect.stringContaining('25000 PYG'),
        }),
      ]);
    });

    it('does not echo the customer own additions', () => {
      expect(
        buildNotificationsForEvent({
          id: 'event-items-customer',
          type: 'orders.order.items_updated',
          payload: {
            orderId: '101',
            customerId: 201,
            total: '25000',
            currency: 'PYG',
            updatedByRole: 'CUSTOMER',
          },
        }),
      ).toEqual([]);
    });

    it('sends the new cash amount to the assigned courier', () => {
      const jobs = buildNotificationsForEvent({
        id: 'event-payment',
        type: 'orders.order.payment_updated',
        payload: {
          orderId: '101',
          courierUserId: 401,
          paymentMethod: 'CASH',
          cashAmount: '30000',
          changeDue: '5000',
          paymentStatus: 'CASH_COVERED',
        },
      });

      expect(jobs).toEqual([
        expect.objectContaining({
          userId: 401,
          template: 'order.payment_updated.courier',
          data: expect.objectContaining({ cashAmount: '30000', changeDue: '5000' }),
        }),
      ]);
    });
  });
});

describe('logistics notification templates', () => {
  it('tells the courier about an assigned route without recipient data', () => {
    const jobs = buildNotificationsForEvent({
      id: 'event-route-assigned',
      type: 'orders.logistics.route_assigned',
      payload: {
        routeId: 9,
        courierId: 501,
        courierUserId: 401,
        carrierName: 'Fixy Logística',
        businessDate: '2026-10-29',
        shipmentCount: 115,
        stopCount: 113,
        assignedBy: 1,
        assignedAt: '2026-10-29T10:00:00.000Z',
      },
    });

    expect(jobs).toEqual([
      expect.objectContaining({
        userId: 401,
        template: 'logistics.route_assigned.courier',
        title: 'Nuevo recorrido asignado',
        body: 'Tenés un recorrido de 115 entregas de Fixy Logística. Confirmá los paquetes recibidos para empezar.',
        data: { routeId: '9', businessDate: '2026-10-29', shipmentCount: '115' },
      }),
    ]);
  });

  it('ignores a route event without a courier user', () => {
    expect(
      buildNotificationsForEvent({
        id: 'event-route-no-user',
        type: 'orders.logistics.route_assigned',
        payload: { routeId: 9, courierId: 501, courierUserId: null, shipmentCount: 1 },
      }),
    ).toEqual([]);
  });

  it('does not notify on route close', () => {
    expect(
      buildNotificationsForEvent({
        id: 'event-route-closed',
        type: 'orders.logistics.route_closed',
        payload: { routeId: 9, courierId: 501 },
      }),
    ).toEqual([]);
  });
});
