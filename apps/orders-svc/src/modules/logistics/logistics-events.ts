import type { Prisma } from '#prisma/client';
import {
  createOutboxEvent,
  LOGISTICS_EVENT_TYPES,
  type LogisticsRouteAssignedPayload,
} from '@apipedidos/shared';

import type { LogisticsTransaction } from './logistics-common';

const persist = async (
  tx: LogisticsTransaction,
  type: string,
  routeId: number,
  payload: Prisma.InputJsonValue,
): Promise<void> => {
  const event = createOutboxEvent<Prisma.InputJsonValue>(type, `route:${routeId}`, payload);
  await tx.outboxEvent.create({
    data: {
      aggregateId: event.aggregateId,
      type: event.type,
      payload: event.payload,
      status: event.status,
      createdAt: new Date(event.createdAt),
      processedAt: null,
      retries: event.retries,
      error: null,
    },
  });
};

/** Ids and counts only: outbox events are not the record of anything and carry no recipient data. */
export const persistRouteAssignedEvent = (
  tx: LogisticsTransaction,
  payload: LogisticsRouteAssignedPayload,
): Promise<void> =>
  persist(tx, LOGISTICS_EVENT_TYPES.ROUTE_ASSIGNED, payload.routeId, payload as Prisma.InputJsonValue);

export const persistRouteClosedEvent = (
  tx: LogisticsTransaction,
  payload: {
    routeId: number;
    courierId: number;
    businessDate: string;
    deliveredCount: number;
    returnPendingCount: number;
    missingCount: number;
    closedBy: number;
    closedAt: string;
  },
): Promise<void> =>
  persist(tx, LOGISTICS_EVENT_TYPES.ROUTE_CLOSED, payload.routeId, payload as Prisma.InputJsonValue);
