import { randomUUID } from 'node:crypto';

import type { RoleName } from '../rbac/roles';

export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';

export interface OutboxEvent<TPayload = unknown> {
  id: string;
  aggregateId: string;
  type: string;
  /**
   * @deprecated Use `type` instead. Kept for backward compatibility.
   */
  eventType: string;
  payload: TPayload;
  createdAt: string;
  processedAt?: string | null;
  status: OutboxStatus;
  retries: number;
}

export const AUTH_EVENT_TYPES = {
  USER_REGISTERED: 'auth.user.registered',
  USER_ROLE_CHANGED: 'auth.user.role_changed',
  PASSWORD_RESET_REQUESTED: 'auth.user.password_reset_requested',
  USER_DELETED: 'auth.user.deleted',
} as const;

export const ORDER_EVENT_TYPES = {
  ORDER_CREATED: 'orders.order.created',
  ORDER_ASSIGNED: 'orders.order.assigned',
  ORDER_OFFER_CREATED: 'orders.order.offer_created',
  ORDER_OFFER_CLOSED: 'orders.order.offer_closed',
  ORDER_DELETED: 'orders.order.deleted',
  ORDER_ITEMS_UPDATED: 'orders.order.items_updated',
  ORDER_ESTIMATED_DELIVERY_UPDATED: 'orders.order.estimated_delivery_updated',
  ORDER_PRICE_CONFIRMED: 'orders.order.price_confirmed',
  ORDER_PAYMENT_UPDATED: 'orders.order.payment_updated',
  ORDER_STATUS_CHANGED: 'orders.order.status_changed',
  ORDER_OPERATIONAL_MESSAGE_CREATED: 'orders.order.operational_message_created',
} as const;

/** Published on orders.events; payloads carry ids and counts only, never recipient data. */
export const LOGISTICS_EVENT_TYPES = {
  ROUTE_ASSIGNED: 'orders.logistics.route_assigned',
  ROUTE_CLOSED: 'orders.logistics.route_closed',
} as const;

export type LogisticsRouteAssignedPayload = {
  routeId: number;
  courierId: number;
  courierUserId: number | null;
  carrierName: string;
  businessDate: string;
  shipmentCount: number;
  stopCount: number;
  assignedBy: number;
  assignedAt: string;
};

export type AuthEventType = (typeof AUTH_EVENT_TYPES)[keyof typeof AUTH_EVENT_TYPES];
export type OrderEventType = (typeof ORDER_EVENT_TYPES)[keyof typeof ORDER_EVENT_TYPES];

export type OrderEstimatedDeliveryUpdaterRole = Extract<RoleName, 'ADMIN' | 'MERCHANT' | 'COURIER'>;

export type OrderEstimatedDeliveryUpdatedPayload = {
  orderId: string;
  customerId: number;
  merchantId: number | null;
  courierId: number | null;
  previousEstimatedDeliveryAt: string;
  estimatedDeliveryAt: string;
  updatedBy: number;
  updatedByRole: OrderEstimatedDeliveryUpdaterRole;
  updatedAt: string;
};

export type OrderOperationalMessageCreatedPayload = {
  orderId: string;
  messageId: number;
  customerId: number;
  courierId: number;
  senderId: number;
  messageType: string;
  text: string;
  createdAt: string;
};

export const createOutboxEvent = <TPayload>(
  type: string,
  aggregateId: string,
  payload: TPayload,
): OutboxEvent<TPayload> => ({
  id: randomUUID(),
  aggregateId,
  type,
  eventType: type,
  payload,
  createdAt: new Date().toISOString(),
  status: 'PENDING',
  processedAt: null,
  retries: 0,
});

export interface OutboxDispatcher {
  dispatch(events: OutboxEvent[]): Promise<void>;
}
