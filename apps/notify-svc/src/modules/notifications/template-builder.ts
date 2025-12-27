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
  merchantId: number | string;
  status: string;
  total: string;
  currency: string;
  createdAt?: string;
}

interface OrderAssignedPayload {
  orderId: string;
  courierId: number | string;
  customerId?: number | string;
  merchantId?: number | string;
  assignedBy: number | string;
  assignedAt: string;
}

interface OrderStatusChangedPayload {
  orderId: string;
  customerId?: number | string;
  merchantId?: number | string;
  courierId?: number | string | null;
  fromStatus: string;
  toStatus: string;
  changedBy: number | string;
  changedAt: string;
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
  const bodyCustomer = 'Tu pedido fue registrado. Te avisaremos cuando sea confirmado.';
  const merchantId = Number(payload.merchantId);
  const customerId = Number(payload.customerId);

  return [
    Number.isFinite(merchantId)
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

const buildOrderAssigned = ({ payload }: StreamEvent<OrderAssignedPayload>): NotificationJob[] => {
  const jobs: NotificationJob[] = [];
  const courierId = Number(payload.courierId);

  if (Number.isFinite(courierId)) {
    jobs.push({
      userId: courierId,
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
        courierId: payload.courierId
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
        courierId: payload.courierId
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
