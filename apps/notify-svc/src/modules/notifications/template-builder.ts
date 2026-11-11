import { NOTIFICATION_CHANNEL, type NotificationChannel } from './notification-service';
import {
  LOGISTICS_EVENT_TYPES,
  ORDER_EVENT_TYPES,
  type LogisticsRouteAssignedPayload,
  type OrderEstimatedDeliveryUpdatedPayload,
  type OrderOperationalMessageCreatedPayload,
} from '@apipedidos/shared';
import {
  getOrderStatusNotificationCopy,
  isServiceOrder,
  orderStatusProfile,
  type OrderNotificationAudience,
} from './order-status-copy';

export interface StreamEvent<TPayload = unknown> {
  id: string;
  type: string;
  payload: TPayload;
  createdAt?: string;
}

export interface NotificationJob {
  userId: number;
  template: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  data?: Record<string, string>;
}

interface OrderCreatedPayload {
  orderId: string;
  customerId: number | string;
  merchantId?: number | string | null;
  merchantUserId?: number | string | null;
  orderType?: 'CATALOG' | 'CUSTOM';
  fulfillmentType?: string;
  items?: unknown;
  status: string;
  total: string | null;
  currency: string;
  createdAt?: string;
}

interface OrderAssignedPayload {
  orderId: string;
  courierId: number | string;
  courierUserId?: number | string;
  customerId?: number | string;
  merchantId?: number | string | null;
  merchantUserId?: number | string | null;
  fulfillmentType?: string;
  assignedBy: number | string;
  assignedAt: string;
}

interface OrderOfferCreatedPayload {
  offerId: number | string;
  orderId: string;
  courierUserId: number | string;
  expiresAt: string;
  fulfillmentType?: string;
}

interface OrderStatusChangedPayload {
  orderId: string;
  customerId?: number | string;
  merchantId?: number | string | null;
  courierId?: number | string | null;
  merchantUserId?: number | string | null;
  courierUserId?: number | string | null;
  fulfillmentType?: string;
  items?: unknown;
  fromStatus: string;
  toStatus: string;
  changedBy: number | string;
  changedAt: string;
  automatic?: boolean;
}

interface OrderPriceConfirmedPayload {
  orderId: string;
  customerId: number | string;
  total: string;
  currency: string;
  paymentStatus?: string;
}

interface OrderItemsUpdatedPayload {
  orderId: string;
  customerId: number | string;
  total: string;
  currency: string;
  paymentStatus?: string;
  updatedByRole?: string;
}

interface OrderPaymentUpdatedPayload {
  orderId: string;
  courierUserId?: number | string | null;
  paymentMethod?: string | null;
  cashAmount?: string | null;
  changeDue?: string | null;
  paymentStatus?: string;
}

// The declared cash no longer covers the total: the customer has to update it in the app.
const CASH_PENDING = 'CASH_AMOUNT_PENDING';
const CASH_PENDING_TEXT = 'El efectivo que indicaste no alcanza; actualízalo en la app.';

interface PasswordResetPayload {
  userId: number | string;
  expiresAt: string;
}

export const buildNotificationsForEvent = (event: StreamEvent): NotificationJob[] => {
  if (event.type.startsWith('orders.order')) {
    return buildOrderNotifications(event);
  }

  if (event.type.startsWith('auth.user')) {
    return buildAuthNotifications(event);
  }

  if (event.type === LOGISTICS_EVENT_TYPES.ROUTE_ASSIGNED) {
    return buildLogisticsRouteAssigned(event as StreamEvent<LogisticsRouteAssignedPayload>);
  }

  return [];
};

/** Tells the courier a carrier route is waiting; ids and counts only, no recipient data. */
const buildLogisticsRouteAssigned = ({
  payload,
}: StreamEvent<LogisticsRouteAssignedPayload>): NotificationJob[] => {
  const courierUserId = Number(payload.courierUserId);
  const routeId = Number(payload.routeId);
  const shipmentCount = Number(payload.shipmentCount);
  if (!Number.isInteger(courierUserId) || courierUserId <= 0 || !Number.isInteger(routeId)) {
    return [];
  }
  const carrier = typeof payload.carrierName === 'string' ? payload.carrierName.trim() : '';
  const count =
    Number.isInteger(shipmentCount) && shipmentCount > 0
      ? `${shipmentCount} ${shipmentCount === 1 ? 'entrega' : 'entregas'}`
      : 'entregas';

  return [
    {
      userId: courierUserId,
      template: 'logistics.route_assigned.courier',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Nuevo recorrido asignado',
      body: `Tenés un recorrido de ${count}${carrier ? ` de ${carrier}` : ''}. Confirmá los paquetes recibidos para empezar.`,
      data: {
        routeId: String(routeId),
        businessDate: typeof payload.businessDate === 'string' ? payload.businessDate : '',
        shipmentCount: String(Number.isInteger(shipmentCount) ? shipmentCount : 0),
      },
    },
  ];
};

const buildOrderNotifications = (event: StreamEvent): NotificationJob[] => {
  switch (event.type) {
    case 'orders.order.created':
      return buildOrderCreated(event as StreamEvent<OrderCreatedPayload>);
    case 'orders.order.assigned':
      return buildOrderAssigned(event as StreamEvent<OrderAssignedPayload>);
    case 'orders.order.offer_created':
      return buildOrderOfferCreated(event as StreamEvent<OrderOfferCreatedPayload>);
    case 'orders.order.status_changed':
      return buildOrderStatusChanged(event as StreamEvent<OrderStatusChangedPayload>);
    case 'orders.order.estimated_delivery_updated':
      return buildOrderEstimatedDeliveryUpdated(
        event as StreamEvent<OrderEstimatedDeliveryUpdatedPayload>,
      );
    case ORDER_EVENT_TYPES.ORDER_OPERATIONAL_MESSAGE_CREATED:
      return buildOrderOperationalMessageCreated(
        event as StreamEvent<OrderOperationalMessageCreatedPayload>,
      );
    case 'orders.order.price_confirmed':
      return buildOrderPriceConfirmed(event as StreamEvent<OrderPriceConfirmedPayload>);
    case ORDER_EVENT_TYPES.ORDER_ITEMS_UPDATED:
      return buildOrderItemsUpdated(event as StreamEvent<OrderItemsUpdatedPayload>);
    case ORDER_EVENT_TYPES.ORDER_PAYMENT_UPDATED:
      return buildOrderPaymentUpdated(event as StreamEvent<OrderPaymentUpdatedPayload>);
    default:
      return [];
  }
};

const buildOrderOperationalMessageCreated = ({
  payload,
}: StreamEvent<OrderOperationalMessageCreatedPayload>): NotificationJob[] => {
  const customerId = Number(payload.customerId);
  const messageId = Number(payload.messageId);
  const orderId = typeof payload.orderId === 'string' ? payload.orderId.trim() : '';
  const messageType = typeof payload.messageType === 'string' ? payload.messageType.trim() : '';
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const createdAt = typeof payload.createdAt === 'string' ? payload.createdAt.trim() : '';

  if (
    !Number.isInteger(customerId) ||
    customerId <= 0 ||
    !Number.isInteger(messageId) ||
    messageId <= 0 ||
    !orderId ||
    !messageType ||
    !text ||
    !createdAt
  ) {
    return [];
  }

  return [
    {
      userId: customerId,
      template: 'order.operational_message.customer',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Mensaje del repartidor',
      body: text,
      data: {
        orderId,
        messageId: String(messageId),
        messageType,
        createdAt,
      },
    },
  ];
};

const buildOrderEstimatedDeliveryUpdated = ({
  payload,
}: StreamEvent<OrderEstimatedDeliveryUpdatedPayload>): NotificationJob[] => {
  const customerId = Number(payload.customerId);
  const orderId = typeof payload.orderId === 'string' ? payload.orderId.trim() : '';
  if (!Number.isFinite(customerId) || !orderId) {
    return [];
  }

  return [
    {
      userId: customerId,
      template: 'order.estimated_delivery_updated.customer',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Cambió la hora estimada',
      body: 'La hora estimada de tu pedido fue actualizada. Toca para ver los detalles.',
      data: {
        orderId,
        previousEstimatedDeliveryAt: payload.previousEstimatedDeliveryAt,
        estimatedDeliveryAt: payload.estimatedDeliveryAt,
        updatedAt: payload.updatedAt,
      },
    },
  ];
};

const buildOrderOfferCreated = ({
  payload,
}: StreamEvent<OrderOfferCreatedPayload>): NotificationJob[] => {
  const courierUserId = Number(payload.courierUserId);
  if (!Number.isFinite(courierUserId)) {
    return [];
  }

  return [
    {
      userId: courierUserId,
      template: 'order.offer.courier',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Nuevo pedido disponible',
      body: 'Tienes una oferta de entrega. Acéptala antes de que expire.',
      data: {
        offerId: String(payload.offerId),
        orderId: payload.orderId,
        status: 'PENDING',
        expiresAt: payload.expiresAt,
        ...(payload.fulfillmentType ? { fulfillmentType: payload.fulfillmentType } : {}),
      },
    },
  ];
};

const buildAuthNotifications = (event: StreamEvent): NotificationJob[] => {
  if (event.type === 'auth.user.password_reset_requested') {
    const payload = event.payload as PasswordResetPayload;
    const userId = Number(payload.userId);
    if (!Number.isFinite(userId)) {
      return [];
    }
    return [
      {
        userId,
        template: 'auth.password_reset',
        channel: NOTIFICATION_CHANNEL.push,
        title: 'Restablecer contraseña',
        body: 'Recibimos un pedido para restablecer tu contraseña. Si no fuiste tú, ignora este aviso.',
        // Only a warning: the code travels by email, never in push data or the notification log.
        data: {
          expiresAt: payload.expiresAt,
        },
      },
    ];
  }

  return [];
};

// Lets the apps pick the same service copy when they render the notification themselves.
const serviceOrderData = (payload: {
  fulfillmentType?: string;
  items?: unknown;
}): Record<string, string> => (isServiceOrder(payload) ? { serviceOrder: 'true' } : {});

const buildOrderCreated = ({ payload }: StreamEvent<OrderCreatedPayload>): NotificationJob[] => {
  const profile = orderStatusProfile(payload);
  const merchantCopy = getOrderStatusNotificationCopy(payload.status, 'merchant', profile);
  const customerCopy = getOrderStatusNotificationCopy(payload.status, 'customer', profile);
  const bodyCustomer =
    payload.orderType === 'CUSTOM'
      ? 'Tu pedido libre fue registrado. El precio final está pendiente de confirmación.'
      : customerCopy.body;
  const merchantUserId =
    payload.merchantUserId === null || payload.merchantUserId === undefined
      ? null
      : Number(payload.merchantUserId);
  const customerId = Number(payload.customerId);

  return [
    merchantUserId !== null && Number.isFinite(merchantUserId)
      ? {
          userId: merchantUserId,
          template: 'order.created.merchant',
          channel: NOTIFICATION_CHANNEL.push,
          title: merchantCopy.title,
          body: merchantCopy.body,
          data: {
            orderId: payload.orderId,
            status: payload.status,
            ...(payload.fulfillmentType ? { fulfillmentType: payload.fulfillmentType } : {}),
            ...serviceOrderData(payload),
          },
        }
      : null,
    Number.isFinite(customerId)
      ? {
          userId: customerId,
          template: 'order.created.customer',
          channel: NOTIFICATION_CHANNEL.push,
          title: customerCopy.title,
          body: bodyCustomer,
          data: {
            orderId: payload.orderId,
            status: payload.status,
            ...(payload.fulfillmentType ? { fulfillmentType: payload.fulfillmentType } : {}),
            ...serviceOrderData(payload),
          },
        }
      : null,
  ].filter(Boolean) as NotificationJob[];
};

const buildOrderPriceConfirmed = ({
  payload,
}: StreamEvent<OrderPriceConfirmedPayload>): NotificationJob[] => {
  const customerId = Number(payload.customerId);
  if (!Number.isFinite(customerId)) {
    return [];
  }

  return [
    {
      userId: customerId,
      template: 'order.price_confirmed.customer',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Precio confirmado',
      body:
        payload.paymentStatus === CASH_PENDING
          ? `El precio final de tu pedido es ${payload.total} ${payload.currency}. ${CASH_PENDING_TEXT}`
          : `El precio final de tu pedido es ${payload.total} ${payload.currency}.`,
      data: {
        orderId: payload.orderId,
        total: payload.total,
        currency: payload.currency,
        ...(payload.paymentStatus ? { paymentStatus: payload.paymentStatus } : {}),
      },
    },
  ];
};

// Customers are told when the merchant or an admin changes their order; their own changes are not
// echoed back.
const buildOrderItemsUpdated = ({
  payload,
}: StreamEvent<OrderItemsUpdatedPayload>): NotificationJob[] => {
  const customerId = Number(payload.customerId);
  if (!Number.isFinite(customerId) || payload.updatedByRole === 'CUSTOMER') {
    return [];
  }

  const pending = payload.paymentStatus === CASH_PENDING;
  return [
    {
      userId: customerId,
      template: pending
        ? 'order.items_updated.payment_pending.customer'
        : 'order.items_updated.customer',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Tu pedido cambió',
      body: `El comercio actualizó tu pedido. Nuevo total: ${payload.total} ${payload.currency}.${
        pending ? ` ${CASH_PENDING_TEXT}` : ''
      }`,
      data: {
        orderId: payload.orderId,
        total: payload.total,
        currency: payload.currency,
        ...(payload.paymentStatus ? { paymentStatus: payload.paymentStatus } : {}),
      },
    },
  ];
};

// The assigned courier needs the new cash amount to bring change.
const buildOrderPaymentUpdated = ({
  payload,
}: StreamEvent<OrderPaymentUpdatedPayload>): NotificationJob[] => {
  const courierUserId = Number(payload.courierUserId);
  if (
    payload.courierUserId === null ||
    payload.courierUserId === undefined ||
    !Number.isFinite(courierUserId)
  ) {
    return [];
  }

  return [
    {
      userId: courierUserId,
      template: 'order.payment_updated.courier',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Cambió el pago del pedido',
      body: payload.cashAmount
        ? `El cliente pagará con ${payload.cashAmount}. Revisa el vuelto en la app.`
        : 'El cliente actualizó la forma de pago. Revisa el pedido en la app.',
      data: {
        orderId: payload.orderId,
        ...(payload.paymentMethod ? { paymentMethod: payload.paymentMethod } : {}),
        ...(payload.cashAmount ? { cashAmount: payload.cashAmount } : {}),
        ...(payload.changeDue ? { changeDue: payload.changeDue } : {}),
        ...(payload.paymentStatus ? { paymentStatus: payload.paymentStatus } : {}),
      },
    },
  ];
};

const buildOrderAssigned = ({ payload }: StreamEvent<OrderAssignedPayload>): NotificationJob[] => {
  const jobs: NotificationJob[] = [];
  const courierUserId = Number(payload.courierUserId);
  const courierCopy = getOrderStatusNotificationCopy(
    'ASSIGNED',
    'courier',
    payload.fulfillmentType,
  );
  const customerCopy = getOrderStatusNotificationCopy(
    'ASSIGNED',
    'customer',
    payload.fulfillmentType,
  );
  const merchantCopy = getOrderStatusNotificationCopy(
    'ASSIGNED',
    'merchant',
    payload.fulfillmentType,
  );
  const assignmentData = {
    orderId: payload.orderId,
    status: 'ASSIGNED',
    ...(payload.fulfillmentType ? { fulfillmentType: payload.fulfillmentType } : {}),
  };

  if (Number.isFinite(courierUserId)) {
    jobs.push({
      userId: courierUserId,
      template: 'order.assigned.courier',
      channel: NOTIFICATION_CHANNEL.push,
      title: courierCopy.title,
      body: courierCopy.body,
      data: assignmentData,
    });
  }

  if (payload.customerId) {
    const customerId = Number(payload.customerId);
    if (Number.isFinite(customerId)) {
      jobs.push({
        userId: customerId,
        template: 'order.assigned.customer',
        channel: NOTIFICATION_CHANNEL.push,
        title: customerCopy.title,
        body: customerCopy.body,
        data: {
          ...assignmentData,
          courierId: String(payload.courierId),
        },
      });
    }
  }

  if (payload.merchantUserId) {
    const merchantUserId = Number(payload.merchantUserId);
    if (Number.isFinite(merchantUserId)) {
      jobs.push({
        userId: merchantUserId,
        template: 'order.assigned.merchant',
        channel: NOTIFICATION_CHANNEL.push,
        title: merchantCopy.title,
        body: merchantCopy.body,
        data: {
          ...assignmentData,
          courierId: String(payload.courierId),
        },
      });
    }
  }

  return jobs;
};

const buildOrderStatusChanged = ({
  payload,
}: StreamEvent<OrderStatusChangedPayload>): NotificationJob[] => {
  const isAutomaticConfirmation =
    payload.automatic === true && payload.toStatus.trim().toUpperCase() === 'CONFIRMED';
  if (isAutomaticConfirmation) {
    return [];
  }

  const jobs: NotificationJob[] = [];
  const targets: Array<{
    audience: OrderNotificationAudience;
    value: number | string | null | undefined;
  }> = [
    { audience: 'customer', value: payload.customerId },
    { audience: 'merchant', value: payload.merchantUserId },
    { audience: 'courier', value: payload.courierUserId },
  ];

  for (const target of targets) {
    const userId = Number(target.value);
    if (target.value === null || target.value === undefined || !Number.isFinite(userId)) {
      continue;
    }

    const copy = getOrderStatusNotificationCopy(
      payload.toStatus,
      target.audience,
      orderStatusProfile(payload),
    );
    jobs.push({
      userId,
      template: 'order.status_changed',
      channel: NOTIFICATION_CHANNEL.push,
      title: copy.title,
      body: copy.body,
      data: {
        orderId: payload.orderId,
        status: payload.toStatus,
        ...(payload.fulfillmentType ? { fulfillmentType: payload.fulfillmentType } : {}),
        ...serviceOrderData(payload),
      },
    });
  }

  return jobs;
};
