declare module '@apipedidos/shared' {
  export type RoleName = 'ADMIN' | 'MERCHANT' | 'COURIER' | 'CUSTOMER';

  export type Permission =
    | 'auth.users:read'
    | 'auth.users:manage'
    | 'auth.sessions:revoke'
    | 'orders:create'
    | 'orders:read'
    | 'orders:manage'
    | 'orders:assign'
    | 'orders:update-status'
    | 'notifications:send'
    | 'notifications:read';

  export interface AuthenticatedUser {
    id: string;
    role: RoleName;
    roles: RoleName[];
    permissions: Permission[];
    merchantId?: string;
    courierId?: string;
    email?: string;
  }

  export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';

  export interface OutboxEvent<TPayload = unknown> {
    id: string;
    aggregateId: string;
    type: string;
    eventType: string;
    payload: TPayload;
    createdAt: string;
    processedAt?: string | null;
    status: OutboxStatus;
    retries: number;
  }

  export const AUTH_EVENT_TYPES: {
    readonly USER_REGISTERED: 'auth.user.registered';
    readonly USER_ROLE_CHANGED: 'auth.user.role_changed';
    readonly PASSWORD_RESET_REQUESTED: 'auth.user.password_reset_requested';
  };

  export const ORDER_EVENT_TYPES: {
    readonly ORDER_CREATED: 'orders.order.created';
    readonly ORDER_ASSIGNED: 'orders.order.assigned';
    readonly ORDER_STATUS_CHANGED: 'orders.order.status_changed';
  };

  export type AuthEventType = (typeof AUTH_EVENT_TYPES)[keyof typeof AUTH_EVENT_TYPES];
  export type OrderEventType = (typeof ORDER_EVENT_TYPES)[keyof typeof ORDER_EVENT_TYPES];

  export function createOutboxEvent<TPayload>(
    type: string,
    aggregateId: string,
    payload: TPayload
  ): OutboxEvent<TPayload>;

  export interface HttpErrorOptions {
    type?: string;
    title?: string;
    detail?: string;
    instance?: string;
    extensions?: Record<string, unknown>;
  }

  export interface ProblemDetails {
    type: string;
    title: string;
    status: number;
    detail?: string;
    instance?: string;
    [key: string]: unknown;
  }

  export class HttpError extends Error {
    readonly status: number;
    readonly type: string;
    readonly title: string;
    readonly detail?: string;
    readonly instance?: string;
    readonly extensions: Record<string, unknown>;

    constructor(status: number, options?: HttpErrorOptions);
    toProblem(): ProblemDetails;
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: import('@apipedidos/shared').AuthenticatedUser;
  }
}
