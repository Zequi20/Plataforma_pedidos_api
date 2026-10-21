import contractJson from './order-status-contract.json';

export type CanonicalOrderStatus =
  | 'PLACED'
  | 'CONFIRMED'
  | 'ASSIGNED'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELED';
export type OrderFulfillmentType = 'DELIVERY' | 'PICKUP';
/**
 * How an order is presented. SERVICE is not a fulfillment type: service orders are PICKUP and
 * follow its workflow, but read as a service the merchant arranges with the customer.
 */
export type OrderStatusProfile = OrderFulfillmentType | 'SERVICE';
export type OrderStatusAudience = 'customer' | 'merchant' | 'courier';

type StatusLabels = Record<CanonicalOrderStatus, string>;
type ContractLabels = Record<OrderStatusAudience, Record<OrderStatusProfile, StatusLabels>>;
export type OrderStatusContract = {
  readonly schemaVersion: number;
  readonly canonicalStatuses: readonly CanonicalOrderStatus[];
  readonly fulfillmentTypes: readonly OrderFulfillmentType[];
  readonly aliases: Readonly<Record<string, CanonicalOrderStatus>>;
  readonly workflows: Readonly<Record<OrderFulfillmentType, readonly CanonicalOrderStatus[]>>;
  readonly visualTimelines: Readonly<
    Record<OrderStatusAudience, Readonly<Record<OrderStatusProfile, readonly string[]>>>
  >;
  readonly terminalStatuses: readonly CanonicalOrderStatus[];
  readonly courierTrackingStatuses: readonly CanonicalOrderStatus[];
  readonly labels: ContractLabels;
};

export const ORDER_STATUS_CONTRACT = contractJson as OrderStatusContract;

export const ORDER_STATUS_CONTRACT_VERSION = ORDER_STATUS_CONTRACT.schemaVersion;
export const ORDER_STATUS_VALUES = ORDER_STATUS_CONTRACT.canonicalStatuses;
export const ORDER_FULFILLMENT_VALUES = ORDER_STATUS_CONTRACT.fulfillmentTypes;
export const ORDER_STATUS_ALIASES = ORDER_STATUS_CONTRACT.aliases;
export const ORDER_STATUS_WORKFLOWS = ORDER_STATUS_CONTRACT.workflows;
export const ORDER_STATUS_TERMINAL_VALUES = ORDER_STATUS_CONTRACT.terminalStatuses;
export const ORDER_STATUS_COURIER_TRACKING_VALUES =
  ORDER_STATUS_CONTRACT.courierTrackingStatuses;

const canonicalStatuses = new Set<string>(ORDER_STATUS_VALUES);

export const isCanonicalOrderStatus = (value: unknown): value is CanonicalOrderStatus =>
  typeof value === 'string' && canonicalStatuses.has(value);

export const normalizeOrderStatus = (value: unknown): CanonicalOrderStatus | undefined => {
  if (typeof value !== 'string') return undefined;

  const normalized = value.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (isCanonicalOrderStatus(normalized)) return normalized;

  const alias = ORDER_STATUS_ALIASES[normalized];
  return alias;
};

export const orderStatusLabel = (
  status: unknown,
  audience: OrderStatusAudience = 'merchant',
  profile: OrderStatusProfile = 'DELIVERY',
): string => {
  const canonical = normalizeOrderStatus(status) ?? 'PLACED';
  return ORDER_STATUS_CONTRACT.labels[audience][profile][canonical];
};

export const orderStatusContractPayload = (): OrderStatusContract => ORDER_STATUS_CONTRACT;
