import type {
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PriceStatus,
} from '#prisma/client';

import type { OrderWithHistory } from './order-service';

export interface EntityReference {
  id: number;
  email?: string;
  nickname?: string;
  name?: string;
  phone?: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  autoConfirmOrders?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface CourierReference {
  id: number;
  name?: string;
  user?: EntityReference;
}

export interface OrderReferenceLookup {
  users?: Record<number, EntityReference>;
  merchants?: Record<number, EntityReference>;
  couriers?: Record<number, CourierReference>;
}

export interface OrderHistoryEntryResponse {
  id: number;
  fromStatus?: OrderStatus | null;
  toStatus: OrderStatus;
  changedBy: EntityReference;
  changedAt: string;
}

export interface OrderItemResponse {
  productId: number;
  sku?: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface OrderResponse {
  id: number;
  customer: EntityReference;
  merchant: EntityReference | null;
  courier: CourierReference | null;
  orderType: OrderType;
  fulfillmentType: OrderFulfillmentType;
  status: OrderStatus;
  items: OrderItemResponse[];
  subtotal: string | null;
  deliveryFee: string | null;
  total: string | null;
  paymentMethod: PaymentMethod | null;
  cashAmount: string | null;
  changeDue: string | null;
  currency: string;
  address: string | null;
  addressReference: string | null;
  deliveryLocation: { latitude: number; longitude: number } | null;
  contactPhone: string | null;
  notes: string | null;
  customRequest: Record<string, unknown> | null;
  estimatedDeliveryCost: string | null;
  estimatedDeliveryAt: string;
  priceStatus: PriceStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  history: OrderHistoryEntryResponse[];
}

const resolveReference = (
  id: number | null | undefined,
  map?: Record<number, EntityReference>,
): EntityReference | null => {
  if (id === null || id === undefined) {
    return null;
  }

  return map?.[id] ?? { id };
};

const resolveCourierReference = (
  id: number | null | undefined,
  map?: Record<number, CourierReference>,
): CourierReference | null => {
  if (id === null || id === undefined) {
    return null;
  }

  return map?.[id] ?? { id };
};

// Catalog totals include the delivery fee; legacy orders stored without a fee count it as 0.
const presentAmounts = (
  order: OrderWithHistory,
): Pick<OrderResponse, 'subtotal' | 'deliveryFee'> => {
  if (order.orderType !== 'CATALOG' || order.total === null) {
    return { subtotal: null, deliveryFee: null };
  }

  const deliveryFee = order.deliveryFee ?? 0;
  return {
    subtotal: order.total.sub(deliveryFee).toString(),
    deliveryFee: deliveryFee.toString(),
  };
};

// Change is only known once the total is final and covered by the cash the customer has.
const presentPayment = (
  order: OrderWithHistory,
): Pick<OrderResponse, 'paymentMethod' | 'cashAmount' | 'changeDue'> => {
  const cashAmount = order.cashAmount;
  const changeDue =
    cashAmount && order.total && cashAmount.greaterThanOrEqualTo(order.total)
      ? cashAmount.sub(order.total).toString()
      : null;

  return {
    paymentMethod: order.paymentMethod ?? null,
    cashAmount: cashAmount?.toString() ?? null,
    changeDue,
  };
};

export const presentOrder = (
  order: OrderWithHistory,
  refs?: OrderReferenceLookup,
): OrderResponse => {
  return {
    id: order.id,
    customer: resolveReference(order.customerId, refs?.users) ?? { id: order.customerId },
    merchant: resolveReference(order.merchantId, refs?.merchants),
    courier: resolveCourierReference(order.courierId, refs?.couriers),
    orderType: order.orderType,
    fulfillmentType: order.fulfillmentType,
    status: order.status,
    items: (order.items as unknown as OrderItemResponse[]) ?? [],
    ...presentAmounts(order),
    total: order.total?.toString() ?? null,
    ...presentPayment(order),
    currency: order.currency,
    address: order.address ?? null,
    addressReference: order.addressReference ?? null,
    deliveryLocation:
      order.deliveryLatitude !== null && order.deliveryLongitude !== null
        ? { latitude: order.deliveryLatitude, longitude: order.deliveryLongitude }
        : null,
    contactPhone: order.contactPhone ?? null,
    notes: order.notes ?? null,
    customRequest: (order.customRequest as Record<string, unknown> | null) ?? null,
    estimatedDeliveryCost: order.estimatedDeliveryCost?.toString() ?? null,
    estimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
    priceStatus: order.priceStatus,
    version: order.version,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    history: order.statusHistory
      .slice()
      .sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime())
      .map(history => ({
        id: history.id,
        fromStatus: history.fromStatus,
        toStatus: history.toStatus,
        changedBy: resolveReference(history.changedBy, refs?.users) ?? { id: history.changedBy },
        changedAt: history.changedAt.toISOString(),
      })),
  };
};

export const presentOrders = (
  orders: OrderWithHistory[],
  refs?: OrderReferenceLookup,
): OrderResponse[] => {
  return orders.map(order => presentOrder(order, refs));
};
