import type { OrderStatus } from '#prisma/client';

import type { OrderWithHistory } from './order-service';

export interface OrderHistoryEntryResponse {
  id: string;
  fromStatus?: OrderStatus | null;
  toStatus: OrderStatus;
  changedBy: string;
  changedAt: string;
}

export interface OrderResponse {
  id: string;
  customerId: string;
  merchantId: string;
  courierId: string | null;
  status: OrderStatus;
  items: unknown;
  total: string;
  currency: string;
  address: string;
  notes: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  history: OrderHistoryEntryResponse[];
}

export const presentOrder = (order: OrderWithHistory): OrderResponse => {
  return {
    id: order.id.toString(),
    customerId: order.customerId,
    merchantId: order.merchantId,
    courierId: order.courierId,
    status: order.status,
    items: order.items,
    total: order.total.toString(),
    currency: order.currency,
    address: order.address,
    notes: order.notes ?? null,
    version: order.version,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    history: order.statusHistory
      .slice()
      .sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime())
      .map(history => ({
        id: history.id.toString(),
        fromStatus: history.fromStatus,
        toStatus: history.toStatus,
        changedBy: history.changedBy,
        changedAt: history.changedAt.toISOString()
      }))
  };
};

export const presentOrders = (orders: OrderWithHistory[]): OrderResponse[] => {
  return orders.map(presentOrder);
};
