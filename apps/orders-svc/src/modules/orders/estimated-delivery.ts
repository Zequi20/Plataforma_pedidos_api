import { OrderStatus } from '#prisma/client';

export const DEFAULT_ESTIMATED_DELIVERY_MINUTES = 30;

const FINAL_ORDER_STATUSES = new Set<OrderStatus>([OrderStatus.DELIVERED, OrderStatus.CANCELED]);

export const initialEstimatedDeliveryAt = (
  createdAt: Date,
  minutes = DEFAULT_ESTIMATED_DELIVERY_MINUTES,
): Date => new Date(createdAt.getTime() + minutes * 60_000);

export const isFinalOrderStatus = (status: OrderStatus): boolean =>
  FINAL_ORDER_STATUSES.has(status);
