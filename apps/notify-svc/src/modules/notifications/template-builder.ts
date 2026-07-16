import { NOTIFICATION_CHANNEL, type NotificationChannel } from './notification-service';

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
  orderType?: 'CATALOG' | 'CUSTOM';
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
  assignedBy: number | string;
  assignedAt: string;
}

interface OrderStatusChangedPayload {
  orderId: string;
  customerId?: number | string;
  merchantId?: number | string | null;
  courierId?: number | string | null;
  fromStatus: string;
  toStatus: string;
  changedBy: number | string;
  changedAt: string;
}

interface OrderPriceConfirmedPayload {
  orderId: string;
  customerId: number | string;
  total: string;
  currency: string;
}

interface PasswordResetPayload {
  userId: number | string;
  email: string;
  resetToken: string;
  expiresAt: string;
}

export const buildNotificationsForEvent = (event: StreamEvent): NotificationJob[] => {
  if (event.type.startsWith('orders.order')) {
    return buildOrderNotifications(event);
  }

  if (event.type.startsWith('auth.user')) {
    return buildAuthNotifications(event);
  }

  return [];
};

const buildOrderNotifications = (event: StreamEvent): NotificationJob[] => {
  switch (event.type) {
    case 'orders.order.created':
      return buildOrderCreated(event as StreamEvent<OrderCreatedPayload>);
    case 'orders.order.assigned':
      return buildOrderAssigned(event as StreamEvent<OrderAssignedPayload>);
    case 'orders.order.status_changed':
      return buildOrderStatusChanged(event as StreamEvent<OrderStatusChangedPayload>);
    case 'orders.order.price_confirmed':
      return buildOrderPriceConfirmed(event as StreamEvent<OrderPriceConfirmedPayload>);
    default:
      return [];
  }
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
        body: 'Solicitaste un enlace para restablecer tu contraseña. Úsalo antes de que expire.',
        data: {
          resetToken: payload.resetToken,
          expiresAt: payload.expiresAt
        }
      }
    ];
  }

  return [];
};

const buildOrderCreated = ({ payload }: StreamEvent<OrderCreatedPayload>): NotificationJob[] => {
  const title = 'Nuevo pedido recibido';
  const bodyMerchant = 'Tienes un nuevo pedido pendiente de confirmar.';
  const bodyCustomer =
    payload.orderType === 'CUSTOM'
      ? 'Tu pedido libre fue registrado. El precio final está pendiente de confirmación.'
      : 'Tu pedido fue registrado. Te avisaremos cuando sea confirmado.';
  const merchantId =
    payload.merchantId === null || payload.merchantId === undefined
      ? null
      : Number(payload.merchantId);
  const customerId = Number(payload.customerId);

  return [
    merchantId !== null && Number.isFinite(merchantId)
      ? {
          userId: merchantId,
          template: 'order.created.merchant',
          channel: NOTIFICATION_CHANNEL.push,
          title,
          body: bodyMerchant,
          data: {
            orderId: payload.orderId,
            status: payload.status
          }
        }
      : null,
    Number.isFinite(customerId)
      ? {
          userId: customerId,
          template: 'order.created.customer',
          channel: NOTIFICATION_CHANNEL.push,
          title: 'Pedido recibido',
          body: bodyCustomer,
          data: {
            orderId: payload.orderId,
            status: payload.status
          }
        }
      : null
  ].filter(Boolean) as NotificationJob[];
};

const buildOrderPriceConfirmed = ({
  payload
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
      body: `El precio final de tu pedido es ${payload.total} ${payload.currency}.`,
      data: {
        orderId: payload.orderId,
        total: payload.total,
        currency: payload.currency
      }
    }
  ];
};

const buildOrderAssigned = ({ payload }: StreamEvent<OrderAssignedPayload>): NotificationJob[] => {
  const jobs: NotificationJob[] = [];
  const courierUserId = Number(payload.courierUserId);

  if (Number.isFinite(courierUserId)) {
    jobs.push({
      userId: courierUserId,
      template: 'order.assigned.courier',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Nuevo pedido asignado',
      body: 'Se te asignó un pedido. Confirma la recogida cuando estés listo.',
      data: {
        orderId: payload.orderId
      }
    });
  }

  if (payload.customerId) {
    const customerId = Number(payload.customerId);
    if (Number.isFinite(customerId)) {
      jobs.push({
        userId: customerId,
        template: 'order.assigned.customer',
        channel: NOTIFICATION_CHANNEL.push,
        title: 'Pedido en camino',
        body: 'Tu pedido fue asignado a un repartidor. Te avisaremos cuando se recoja.',
        data: {
          orderId: payload.orderId,
          courierId: String(payload.courierId)
        }
      });
    }
  }

  if (payload.merchantId) {
    const merchantId = Number(payload.merchantId);
    if (Number.isFinite(merchantId)) {
      jobs.push({
        userId: merchantId,
        template: 'order.assigned.merchant',
        channel: NOTIFICATION_CHANNEL.push,
        title: 'Pedido asignado',
        body: 'El pedido fue asignado a un repartidor.',
        data: {
          orderId: payload.orderId,
          courierId: String(payload.courierId)
        }
      });
    }
  }

  return jobs;
};

const buildOrderStatusChanged = ({ payload }: StreamEvent<OrderStatusChangedPayload>): NotificationJob[] => {
  const title = `Pedido ${payload.toStatus.toLowerCase()}`;
  const body = `El pedido cambió de estado: ${payload.fromStatus} → ${payload.toStatus}`;

  const targets = [payload.customerId, payload.merchantId, payload.courierId]
    .map(value => (value === null || value === undefined ? null : Number(value)))
    .filter((value): value is number => Number.isFinite(value));

  return targets.map(userId => ({
    userId,
    template: 'order.status_changed',
    channel: NOTIFICATION_CHANNEL.push,
    title,
    body,
    data: {
      orderId: payload.orderId,
      status: payload.toStatus
    }
  }));
};
