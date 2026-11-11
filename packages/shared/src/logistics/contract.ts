/**
 * Logistics distribution contract: external shipments (guías) that a carrier such as Fixy hands to
 * a distributor, grouped in delivery routes. Values match the Prisma enums of orders-svc; labels are
 * the Spanish copy the courier app and the portal show.
 */

export const LOGISTICS_CONTRACT_VERSION = 1;

export const SHIPMENT_STATUS_VALUES = [
  'PENDING_RECEIPT',
  'RECEIVED',
  'MISSING',
  'DELIVERED',
  'FAILED',
  'RETURN_PENDING',
] as const;
export type ShipmentStatusValue = (typeof SHIPMENT_STATUS_VALUES)[number];

export const SHIPMENT_COLLECTION_STATUS_VALUES = [
  'NOT_REQUIRED',
  'PENDING',
  'PARTIAL',
  'COLLECTED',
] as const;
export type ShipmentCollectionStatusValue = (typeof SHIPMENT_COLLECTION_STATUS_VALUES)[number];

export const DELIVERY_ROUTE_STATUS_VALUES = ['ASSIGNED', 'IN_PROGRESS', 'CLOSED'] as const;
export type DeliveryRouteStatusValue = (typeof DELIVERY_ROUTE_STATUS_VALUES)[number];

export const DELIVERY_FAILURE_REASON_VALUES = [
  'RECIPIENT_ABSENT',
  'REJECTED',
  'ADDRESS_NOT_FOUND',
  'NO_MONEY',
  'RESCHEDULED',
  'OTHER',
] as const;
export type DeliveryFailureReasonValue = (typeof DELIVERY_FAILURE_REASON_VALUES)[number];

export const COLLECTION_METHOD_VALUES = ['CASH'] as const;
export type CollectionMethodValue = (typeof COLLECTION_METHOD_VALUES)[number];

/** Reasons whose attempt must carry a free-text note. */
export const DELIVERY_FAILURE_REASONS_REQUIRING_NOTE: readonly DeliveryFailureReasonValue[] = [
  'OTHER',
];

/** Shipment statuses in which the courier can still register an attempt. */
export const SHIPMENT_ATTEMPTABLE_STATUSES: readonly ShipmentStatusValue[] = ['RECEIVED', 'FAILED'];

export interface LogisticsContract {
  readonly schemaVersion: number;
  readonly shipmentStatuses: readonly ShipmentStatusValue[];
  readonly collectionStatuses: readonly ShipmentCollectionStatusValue[];
  readonly routeStatuses: readonly DeliveryRouteStatusValue[];
  readonly failureReasons: readonly {
    readonly code: DeliveryFailureReasonValue;
    readonly label: string;
    readonly requiresNote: boolean;
  }[];
  readonly collectionMethods: readonly { readonly code: CollectionMethodValue; readonly label: string }[];
  readonly attemptableStatuses: readonly ShipmentStatusValue[];
  readonly labels: {
    readonly shipmentStatus: Readonly<Record<ShipmentStatusValue, string>>;
    readonly collectionStatus: Readonly<Record<ShipmentCollectionStatusValue, string>>;
    readonly routeStatus: Readonly<Record<DeliveryRouteStatusValue, string>>;
  };
}

const FAILURE_REASON_LABELS: Record<DeliveryFailureReasonValue, string> = {
  RECIPIENT_ABSENT: 'Destinatario ausente',
  REJECTED: 'Rechazó el paquete',
  ADDRESS_NOT_FOUND: 'Dirección no encontrada',
  NO_MONEY: 'No tenía el dinero',
  RESCHEDULED: 'Pidió otra fecha',
  OTHER: 'Otro motivo',
};

export const LOGISTICS_CONTRACT: LogisticsContract = {
  schemaVersion: LOGISTICS_CONTRACT_VERSION,
  shipmentStatuses: SHIPMENT_STATUS_VALUES,
  collectionStatuses: SHIPMENT_COLLECTION_STATUS_VALUES,
  routeStatuses: DELIVERY_ROUTE_STATUS_VALUES,
  failureReasons: DELIVERY_FAILURE_REASON_VALUES.map(code => ({
    code,
    label: FAILURE_REASON_LABELS[code],
    requiresNote: DELIVERY_FAILURE_REASONS_REQUIRING_NOTE.includes(code),
  })),
  collectionMethods: [{ code: 'CASH', label: 'Efectivo' }],
  attemptableStatuses: SHIPMENT_ATTEMPTABLE_STATUSES,
  labels: {
    shipmentStatus: {
      PENDING_RECEIPT: 'Por recibir',
      RECEIVED: 'Recibido',
      MISSING: 'Faltante',
      DELIVERED: 'Entregado',
      FAILED: 'No entregado',
      RETURN_PENDING: 'A devolver',
    },
    collectionStatus: {
      NOT_REQUIRED: 'Sin cobro',
      PENDING: 'Por cobrar',
      PARTIAL: 'Cobro parcial',
      COLLECTED: 'Cobrado',
    },
    routeStatus: {
      ASSIGNED: 'Asignado',
      IN_PROGRESS: 'En curso',
      CLOSED: 'Cerrado',
    },
  },
};

export const logisticsContractPayload = (): LogisticsContract => LOGISTICS_CONTRACT;
