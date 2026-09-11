import type { OrderStatus } from '#prisma/client';
import { ORDER_STATUS_TERMINAL_VALUES } from '@apipedidos/shared';

export const DEFAULT_ESTIMATED_DELIVERY_MINUTES = 30;

const FINAL_ORDER_STATUSES = new Set<OrderStatus>(
  ORDER_STATUS_TERMINAL_VALUES as readonly OrderStatus[],
);

export const initialEstimatedDeliveryAt = (
  createdAt: Date,
  minutes = DEFAULT_ESTIMATED_DELIVERY_MINUTES,
): Date => new Date(createdAt.getTime() + minutes * 60_000);

export const isFinalOrderStatus = (status: OrderStatus): boolean =>
  FINAL_ORDER_STATUSES.has(status);
