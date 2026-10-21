import { normalizeOrderStatus } from '@apipedidos/shared';

export type OrderNotificationAudience = 'customer' | 'merchant' | 'courier';

export interface OrderStatusNotificationCopy {
  title: string;
  body: string;
}

type FulfillmentContext = 'delivery' | 'pickup' | 'service' | 'unknown';

const normalizeStatus = (rawStatus: string): string => {
  const normalized = rawStatus
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  // These aliases represent intermediate UI copy and are intentionally kept
  // outside the persisted contract. The shared normalizer handles all
  // canonical and unambiguous legacy values below.
  switch (normalized) {
    case 'PENDING':
    case 'ORDER_CREATED':
      return 'PLACED';
    case 'READY':
    case 'AVAILABLE':
    case 'READY_FOR_PICKUP':
    case 'READY_FOR_DELIVERY':
      return 'READY_FOR_PICKUP';
    default: {
      return normalizeOrderStatus(normalized) ?? normalized;
    }
  }
};

const fulfillmentContext = (rawFulfillmentType?: string): FulfillmentContext => {
  switch (rawFulfillmentType?.trim().toUpperCase()) {
    case 'DELIVERY':
      return 'delivery';
    case 'PICKUP':
      return 'pickup';
    case 'SERVICE':
      return 'service';
    default:
      return 'unknown';
  }
};

const customerServiceCopy = (status: string): OrderStatusNotificationCopy => {
  switch (status) {
    case 'PLACED':
      return {
        title: '¡Recibimos tu pedido!',
        body: 'El comercio lo revisará y te contactará para coordinar el servicio.',
      };
    case 'DELIVERED':
      return {
        title: '¡Servicio realizado!',
        body: 'El comercio marcó tu servicio como realizado.',
      };
    case 'CANCELED':
      return customerCopy(status, 'unknown');
    default:
      return {
        title: '¡Tu servicio fue confirmado!',
        body: 'El comercio te contactará para acordar el día y la hora.',
      };
  }
};

const merchantServiceCopy = (status: string): OrderStatusNotificationCopy => {
  switch (status) {
    case 'PLACED':
      return {
        title: '¡Tienes un nuevo pedido de servicio!',
        body: 'Revísalo y llama al cliente para coordinar el día, la hora y el lugar.',
      };
    case 'DELIVERED':
      return {
        title: 'Servicio realizado',
        body: 'El servicio quedó registrado como realizado.',
      };
    case 'CANCELED':
      return merchantCopy(status, 'unknown');
    default:
      return {
        title: 'Servicio confirmado',
        body: 'Coordina con el cliente el día y la hora del servicio.',
      };
  }
};

const customerCopy = (
  status: string,
  fulfillment: FulfillmentContext,
): OrderStatusNotificationCopy => {
  const isPickup = fulfillment === 'pickup';

  switch (status) {
    case 'PLACED':
      return {
        title: '¡Recibimos tu pedido!',
        body: 'El comercio lo revisará en breve. Te avisaremos cuando lo confirme.',
      };
    case 'CONFIRMED':
      return {
        title: '¡Tu pedido fue confirmado!',
        body: isPickup
          ? 'El comercio ya lo está preparando para que puedas retirarlo.'
          : 'El comercio ya está preparando tu pedido.',
      };
    case 'READY_FOR_PICKUP':
      return {
        title: isPickup ? '¡Tu pedido está listo para retirar!' : '¡Tu pedido está listo!',
        body: isPickup
          ? 'Ya puedes acercarte al comercio para retirar tu pedido.'
          : 'El comercio terminó de prepararlo y pronto será retirado.',
      };
    case 'ASSIGNED':
      return isPickup
        ? {
            title: 'Tu pedido sigue en preparación',
            body: 'El comercio continúa preparando tu pedido para que puedas retirarlo.',
          }
        : {
            title: '¡Tu pedido ya tiene repartidor!',
            body: 'Un repartidor fue asignado y pronto pasará a retirarlo.',
          };
    case 'PICKED_UP':
      return isPickup
        ? {
            title: '¡Tu pedido está listo para retirar!',
            body: 'Ya puedes acercarte al comercio para retirar tu pedido.',
          }
        : {
            title: '¡Tu pedido está en camino!',
            body: 'El repartidor ya lo retiró y va hacia la dirección de entrega.',
          };
    case 'DELIVERED':
      if (fulfillment === 'unknown') {
        return {
          title: '¡Pedido completado!',
          body: 'Tu pedido se completó correctamente.',
        };
      }
      return isPickup
        ? {
            title: '¡Pedido retirado!',
            body: 'Tu pedido fue retirado correctamente en el local.',
          }
        : {
            title: '¡Pedido entregado!',
            body: 'Tu pedido llegó a destino. ¡Que lo disfrutes!',
          };
    case 'CANCELED':
      return {
        title: 'Tu pedido fue cancelado',
        body: 'Este pedido ya no seguirá en curso. Revisa el detalle para más información.',
      };
    default:
      return {
        title: 'Hay novedades sobre tu pedido',
        body: 'Tu pedido recibió una actualización. Revisa el detalle para obtener más información.',
      };
  }
};

const merchantCopy = (
  status: string,
  fulfillment: FulfillmentContext,
): OrderStatusNotificationCopy => {
  const isPickup = fulfillment === 'pickup';

  switch (status) {
    case 'PLACED':
      return {
        title: '¡Tienes un nuevo pedido!',
        body: 'Revísalo y confírmalo para comenzar a prepararlo.',
      };
    case 'CONFIRMED':
      return {
        title: 'Pedido confirmado',
        body: 'El pedido ya puede comenzar a prepararse.',
      };
    case 'READY_FOR_PICKUP':
      return {
        title: 'Pedido listo para retirar',
        body: isPickup
          ? 'El cliente ya puede acercarse a retirar su pedido.'
          : 'El repartidor ya puede pasar a retirar el pedido.',
      };
    case 'ASSIGNED':
      return isPickup
        ? {
            title: 'Pedido en preparación',
            body: 'Continúa preparando el pedido para el retiro del cliente.',
          }
        : {
            title: 'Repartidor asignado',
            body: 'Un repartidor pasará a retirar el pedido cuando esté listo.',
          };
    case 'PICKED_UP':
      return isPickup
        ? {
            title: 'Pedido retirado',
            body: 'El cliente retiró el pedido en el local.',
          }
        : {
            title: 'Pedido retirado por el repartidor',
            body: 'El repartidor ya retiró el pedido y va hacia el cliente.',
          };
    case 'DELIVERED':
      if (fulfillment === 'unknown') {
        return {
          title: 'Pedido completado',
          body: 'El pedido se completó correctamente.',
        };
      }
      return isPickup
        ? {
            title: 'Pedido retirado',
            body: 'El cliente retiró el pedido correctamente.',
          }
        : {
            title: 'Pedido entregado',
            body: 'El pedido fue entregado correctamente al cliente.',
          };
    case 'CANCELED':
      return {
        title: 'Pedido cancelado',
        body: 'Este pedido ya no seguirá en curso.',
      };
    default:
      return {
        title: 'Hay novedades sobre un pedido',
        body: 'Un pedido recibió una actualización. Revisa el detalle para obtener más información.',
      };
  }
};

const courierCopy = (status: string): OrderStatusNotificationCopy => {
  switch (status) {
    case 'PLACED':
    case 'CONFIRMED':
    case 'READY_FOR_PICKUP':
      return {
        title: 'Pedido listo para retirar',
        body: 'El pedido está listo en el comercio. Revisa los detalles antes de comenzar.',
      };
    case 'ASSIGNED':
      return {
        title: 'Nueva entrega asignada',
        body: 'Tienes una nueva entrega. Revisa los detalles para comenzar.',
      };
    case 'PICKED_UP':
      return {
        title: 'Entrega en curso',
        body: 'El pedido ya fue retirado. Continúa hacia la dirección de entrega.',
      };
    case 'DELIVERED':
      return {
        title: 'Entrega completada',
        body: 'El pedido fue entregado correctamente.',
      };
    case 'CANCELED':
      return {
        title: 'Entrega cancelada',
        body: 'Este pedido ya no debe entregarse. Revisa el detalle para más información.',
      };
    default:
      return {
        title: 'Hay novedades sobre una entrega',
        body: 'Una entrega recibió una actualización. Revisa los detalles para obtener más información.',
      };
  }
};

/** `rawProfile` is the fulfillment type, or SERVICE for a service order (see `orderStatusProfile`). */
export const getOrderStatusNotificationCopy = (
  rawStatus: string,
  audience: OrderNotificationAudience,
  rawProfile?: string,
): OrderStatusNotificationCopy => {
  const status = normalizeStatus(rawStatus);
  const fulfillment = fulfillmentContext(rawProfile);

  switch (audience) {
    case 'customer':
      return fulfillment === 'service'
        ? customerServiceCopy(status)
        : customerCopy(status, fulfillment);
    case 'merchant':
      return fulfillment === 'service'
        ? merchantServiceCopy(status)
        : merchantCopy(status, fulfillment);
    case 'courier':
      return courierCopy(status);
  }
};

/**
 * Service orders are PICKUP orders with service lines; the merchant arranges them with the
 * customer, so they get their own copy. Older DELIVERY orders with services keep the courier copy.
 */
export const isServiceOrder = (payload: { fulfillmentType?: string; items?: unknown }): boolean =>
  payload.fulfillmentType?.trim().toUpperCase() === 'PICKUP' &&
  Array.isArray(payload.items) &&
  payload.items.some(
    item =>
      Boolean(item) &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).type === 'SERVICE',
  );

export const orderStatusProfile = (payload: {
  fulfillmentType?: string;
  items?: unknown;
}): string | undefined => (isServiceOrder(payload) ? 'SERVICE' : payload.fulfillmentType);
