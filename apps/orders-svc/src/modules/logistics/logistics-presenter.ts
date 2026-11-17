import {
  CollectionStatus,
  ShipmentStatus,
  type Prisma,
} from '#prisma/client';
import { SHIPMENT_ATTEMPTABLE_STATUSES, type ShipmentStatusValue } from '@apipedidos/shared';

export const shipmentInclude = {
  attempts: { orderBy: [{ occurredAt: 'asc' as const }, { id: 'asc' as const }] },
  collections: { orderBy: [{ recordedAt: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.ShipmentInclude;

export type ShipmentRecord = Prisma.ShipmentGetPayload<{ include: typeof shipmentInclude }>;

export const routeInclude = {
  carrier: true,
  import: { select: { id: true, sheetNumber: true, sheetDate: true } },
  stops: { orderBy: { sequence: 'asc' as const } },
  shipments: {
    include: shipmentInclude,
    orderBy: [{ importRowNumber: 'asc' as const }],
  },
  settlement: { select: { id: true, generatedAt: true } },
} satisfies Prisma.DeliveryRouteInclude;

export type RouteRecord = Prisma.DeliveryRouteGetPayload<{ include: typeof routeInclude }>;

const money = (value: Prisma.Decimal | number): string =>
  typeof value === 'number' ? String(value) : value.toFixed(0);

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export const recordedTotal = (collections: { amount: Prisma.Decimal; status: CollectionStatus }[]): number =>
  collections
    .filter(collection => collection.status === CollectionStatus.RECORDED)
    .reduce((sum, collection) => sum + collection.amount.toNumber(), 0);

export const presentAttempt = (
  attempt: ShipmentRecord['attempts'][number],
): Record<string, unknown> => ({
  id: attempt.id,
  result: attempt.result,
  reason: attempt.reason,
  note: attempt.note,
  courierId: attempt.courierId,
  actorUserId: attempt.actorUserId,
  actorRole: attempt.actorRole,
  occurredAt: attempt.occurredAt.toISOString(),
  recordedAt: attempt.recordedAt.toISOString(),
  clientOperationId: attempt.clientOperationId,
});

export const presentCollection = (
  collection: ShipmentRecord['collections'][number],
): Record<string, unknown> => ({
  id: collection.id,
  shipmentId: collection.shipmentId,
  attemptId: collection.attemptId,
  method: collection.method,
  amount: money(collection.amount),
  currency: collection.currency,
  status: collection.status,
  note: collection.note,
  recordedBy: collection.recordedBy,
  actorRole: collection.actorRole,
  occurredAt: collection.occurredAt.toISOString(),
  recordedAt: collection.recordedAt.toISOString(),
  clientOperationId: collection.clientOperationId,
  voidedBy: collection.voidedBy,
  voidedAt: iso(collection.voidedAt),
  voidReason: collection.voidReason,
});

export const presentShipment = (shipment: ShipmentRecord): Record<string, unknown> => {
  const lastAttempt = shipment.attempts[shipment.attempts.length - 1];
  return {
    id: shipment.id,
    routeId: shipment.routeId,
    stopId: shipment.stopId,
    trackingNumber: shipment.trackingNumber,
    // 1 the first time; 2 or more when the carrier sent the guide again after a failed day.
    retryNumber: shipment.retryNumber,
    sourceOrder: shipment.sourceOrder,
    senderName: shipment.senderName,
    serviceName: shipment.serviceName,
    remito: shipment.remito,
    recipientName: shipment.recipientName,
    recipientPhone: shipment.recipientPhone,
    addressText: shipment.addressText,
    locality: shipment.locality,
    plusCode: shipment.plusCode,
    latitude: shipment.latitude,
    longitude: shipment.longitude,
    locationSource: shipment.locationSource,
    notes: shipment.notes,
    packages: shipment.packages,
    weightRaw: shipment.weightRaw,
    amountToCollect: money(shipment.amountToCollect),
    collectedAmount: money(recordedTotal(shipment.collections)),
    currency: shipment.currency,
    status: shipment.status,
    collectionStatus: shipment.collectionStatus,
    canAttempt: SHIPMENT_ATTEMPTABLE_STATUSES.includes(shipment.status as ShipmentStatusValue),
    deliveredAt: iso(shipment.deliveredAt),
    piiErased: shipment.piiErasedAt !== null,
    version: shipment.version,
    lastAttempt: lastAttempt ? presentAttempt(lastAttempt) : null,
    attempts: shipment.attempts.map(presentAttempt),
    collections: shipment.collections.map(presentCollection),
  };
};

interface SummaryInput {
  status: ShipmentStatus;
  packages: number;
  amountToCollect: Prisma.Decimal;
  collections: { amount: Prisma.Decimal; status: CollectionStatus }[];
}

export const summarizeShipments = (
  shipments: readonly SummaryInput[],
  stopCount: number,
): Record<string, unknown> => {
  const byStatus = Object.fromEntries(Object.values(ShipmentStatus).map(status => [status, 0])) as Record<
    ShipmentStatus,
    number
  >;
  let expected = 0;
  let deliveredExpected = 0;
  let collected = 0;
  let packages = 0;
  for (const shipment of shipments) {
    byStatus[shipment.status] += 1;
    const amount = shipment.amountToCollect.toNumber();
    expected += amount;
    if (shipment.status === ShipmentStatus.DELIVERED) deliveredExpected += amount;
    collected += recordedTotal(shipment.collections);
    packages += shipment.packages;
  }
  const pending =
    byStatus.PENDING_RECEIPT + byStatus.RECEIVED + byStatus.FAILED;
  return {
    shipments: shipments.length,
    packages,
    stops: stopCount,
    byStatus,
    pending,
    expectedAmount: money(expected),
    deliveredExpectedAmount: money(deliveredExpected),
    collectedAmount: money(collected),
  };
};

const presentRouteHeader = (route: RouteRecord): Record<string, unknown> => ({
  id: route.id,
  status: route.status,
  version: route.version,
  businessDate: route.businessDate,
  courierId: route.courierId,
  carrier: {
    id: route.carrier.id,
    code: route.carrier.code,
    name: route.carrier.name,
    currency: route.carrier.currency,
  },
  import: route.import,
  assignedBy: route.assignedBy,
  receivedAt: iso(route.receivedAt),
  receivedBy: route.receivedBy,
  closedAt: iso(route.closedAt),
  closedBy: route.closedBy,
  createdAt: route.createdAt.toISOString(),
  hasSettlement: route.settlement !== null,
});

export const presentRoute = (route: RouteRecord): Record<string, unknown> => {
  const shipmentsByStop = new Map<number | null, ShipmentRecord[]>();
  for (const shipment of route.shipments) {
    const list = shipmentsByStop.get(shipment.stopId) ?? [];
    list.push(shipment);
    shipmentsByStop.set(shipment.stopId, list);
  }

  return {
    ...presentRouteHeader(route),
    summary: summarizeShipments(route.shipments, route.stops.length),
    stops: route.stops.map(stop => {
      const shipments = shipmentsByStop.get(stop.id) ?? [];
      return {
        id: stop.id,
        sequence: stop.sequence,
        addressText: stop.addressText,
        locality: stop.locality,
        latitude: stop.latitude,
        longitude: stop.longitude,
        plusCode: stop.plusCode,
        pending: shipments.some(shipment =>
          SHIPMENT_ATTEMPTABLE_STATUSES.includes(shipment.status as ShipmentStatusValue) ||
          shipment.status === ShipmentStatus.PENDING_RECEIPT,
        ),
        amountToCollect: money(
          shipments.reduce((sum, shipment) => sum + shipment.amountToCollect.toNumber(), 0),
        ),
        shipments: shipments.map(presentShipment),
      };
    }),
  };
};

/** Route without its stops, for lists. */
export const presentRouteListItem = (route: RouteRecord): Record<string, unknown> => ({
  ...presentRouteHeader(route),
  summary: summarizeShipments(route.shipments, route.stops.length),
});
