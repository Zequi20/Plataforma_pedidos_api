import { randomUUID } from 'node:crypto';

export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';

export interface OutboxEvent<TPayload = unknown> {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: TPayload;
  occurredAt: string;
  processedAt?: string | null;
  status: OutboxStatus;
  retries: number;
}

export const AUTH_EVENT_TYPES = {
  USER_REGISTERED: 'auth.user.registered',
  PASSWORD_RESET_REQUESTED: 'auth.user.password_reset_requested'
} as const;

export const ORDER_EVENT_TYPES = {
  ORDER_CREATED: 'orders.order.created',
  ORDER_ASSIGNED: 'orders.order.assigned',
  ORDER_STATUS_CHANGED: 'orders.order.status_changed'
} as const;

export type AuthEventType = (typeof AUTH_EVENT_TYPES)[keyof typeof AUTH_EVENT_TYPES];
export type OrderEventType = (typeof ORDER_EVENT_TYPES)[keyof typeof ORDER_EVENT_TYPES];

export const createOutboxEvent = <TPayload>(
  eventType: string,
  aggregateId: string,
  payload: TPayload
): OutboxEvent<TPayload> => ({
  id: randomUUID(),
  aggregateId,
  eventType,
  payload,
  occurredAt: new Date().toISOString(),
  status: 'PENDING',
  processedAt: null,
  retries: 0
});

export interface OutboxDispatcher {
  dispatch(events: OutboxEvent[]): Promise<void>;
}
