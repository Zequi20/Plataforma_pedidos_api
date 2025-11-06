import { NOTIFICATION_CHANNEL, type NotificationChannel } from './notification-service';

export interface StreamEvent<TPayload = unknown> {
  id: string;
  type: string;
  payload: TPayload;
  createdAt?: string;
}

export interface NotificationJob {
  userId: string;
  template: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  data?: Record<string, string>;
}

interface OrderCreatedPayload {
  orderId: string;
  customerId: string;
  merchantId: string;
  status: string;
  total: string;
  currency: string;
  createdAt?: string;
}

interface OrderAssignedPayload {
  orderId: string;
  courierId: string;
  customerId?: string;
  merchantId?: string;
  assignedBy: string;
  assignedAt: string;
}

interface OrderStatusChangedPayload {
  orderId: string;
  customerId?: string;
  merchantId?: string;
  courierId?: string | null;
  fromStatus: string;
  toStatus: string;
  changedBy: string;
  changedAt: string;
}

interface PasswordResetPayload {
  userId: string;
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
    return [
      {
        userId: payload.userId,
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

  return [
    {
      userId: payload.merchantId,
      template: 'order.created.merchant',
      channel: NOTIFICATION_CHANNEL.push,
      title,
      body: bodyMerchant,
      data: {
        orderId: payload.orderId,
        status: payload.status
      }
    },
    {
      userId: payload.customerId,
      template: 'order.created.customer',
      channel: NOTIFICATION_CHANNEL.push,
      title: 'Pedido recibido',
      body: bodyCustomer,
      data: {
        orderId: payload.orderId,
        status: payload.status
      }
    }
  ];
};

const buildOrderAssigned = ({ payload }: StreamEvent<OrderAssignedPayload>): NotificationJob[] => {
  const jobs: NotificationJob[] = [];

  jobs.push({
    userId: payload.courierId,
    template: 'order.assigned.courier',
    channel: NOTIFICATION_CHANNEL.push,
    title: 'Nuevo pedido asignado',
    body: 'Se te asignó un pedido. Confirma la recogida cuando estés listo.',
    data: {
      orderId: payload.orderId
    }
  });

  if (payload.customerId) {
    jobs.push({
      userId: payload.customerId,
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

  if (payload.merchantId) {
    jobs.push({
      userId: payload.merchantId,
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

  return jobs;
};

const buildOrderStatusChanged = ({ payload }: StreamEvent<OrderStatusChangedPayload>): NotificationJob[] => {
  const title = `Pedido ${payload.toStatus.toLowerCase()}`;
  const body = `El pedido cambió de estado: ${payload.fromStatus} → ${payload.toStatus}`;

  const targets = [payload.customerId, payload.merchantId, payload.courierId].filter(
    (value): value is string => Boolean(value)
  );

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
