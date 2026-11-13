import {
  DeliveryRouteStatus,
  Prisma,
  ShipmentStatus,
  type PrismaClient,
} from '#prisma/client';

import {
  assertRouteAccess,
  lockFor,
  logisticsError,
  notFound,
  requireAdmin,
  runInTransaction,
  writeAudit,
  type LogisticsActor,
  type LogisticsTransaction,
} from './logistics-common';
import { persistRouteAssignedEvent, persistRouteClosedEvent } from './logistics-events';
import {
  presentRoute,
  presentRouteListItem,
  routeInclude,
  type RouteRecord,
} from './logistics-presenter';
import {
  calculateSettlement,
  closingStatusOf,
  mergeSettlements,
  type SettlementSnapshot,
} from './settlement';

/** One courier's part of a split sheet, inside the sheet's settlement. */
export interface ImportSettlementPart {
  routeId: number;
  courierId: number;
  status: DeliveryRouteStatus;
  closedAt: string | null;
  /** True when the route is closed and its figures are frozen; false while they still change. */
  final: boolean;
  expectedAmount: number;
  collectedAmount: number;
  differenceAmount: number;
  counts: SettlementSnapshot['counts'];
}

/** The sheet as the carrier settles it: every route of the sheet added up. */
export interface ImportSettlementView {
  importId: number;
  sheetNumber: string;
  sheetDate: string | null;
  carrierName: string;
  currency: string;
  /** Every route closed: the totals no longer change. */
  closed: boolean;
  routes: ImportSettlementPart[];
  snapshot: SettlementSnapshot;
}

export interface ListRoutesFilters {
  status?: DeliveryRouteStatus;
  businessDate?: string;
  courierId?: number;
  /** Sheet number fragment, or a route number ("31" or "#31"). */
  search?: string;
  /** In progress with every guide resolved (true) or with guides still to do (false). */
  finished?: boolean;
  /** Only routes closed at or after this instant. */
  closedSince?: string;
  limit: number;
  cursor?: number;
  /** Numbered pages with a total, for tables; when absent the cursor is used. */
  page?: number;
  pageSize?: number;
}

/** Guides that still need work; a route without any of them has finished its deliveries. */
const UNRESOLVED_SHIPMENT_STATUSES = [
  ShipmentStatus.PENDING_RECEIPT,
  ShipmentStatus.RECEIVED,
  ShipmentStatus.FAILED,
];

const MAX_INT = 2_147_483_647;

/** Matches the sheet number, or the route id when the text is a number ("31" or "#31"). */
export const routeSearchWhere = (search: string): Prisma.DeliveryRouteWhereInput => {
  const text = search.trim();
  const asId = /^#?\d+$/.test(text) ? Number(text.replace('#', '')) : null;
  return {
    OR: [
      { import: { sheetNumber: { contains: text, mode: 'insensitive' } } },
      ...(asId !== null && asId > 0 && asId <= MAX_INT ? [{ id: asId }] : []),
    ],
  };
};

export type ListPage<T> =
  | { data: T[]; nextCursor: number | null }
  | { data: T[]; nextCursor: null; total: number; page: number; pageSize: number };

export interface ReceiveRouteInput {
  missingShipmentIds: number[];
  expectedVersion?: number;
}

export interface SettlementView {
  routeId: number;
  generatedAt: string;
  generatedBy: number;
  currency: string;
  expectedAmount: string;
  collectedAmount: string;
  differenceAmount: string;
  snapshot: SettlementSnapshot;
}

const OPEN_STATUSES = [DeliveryRouteStatus.ASSIGNED, DeliveryRouteStatus.IN_PROGRESS];

const routeVersionConflict = (): Error =>
  logisticsError(409, 'VERSION_CONFLICT', 'Version conflict', 'El recorrido cambió; recargalo.');

export class DeliveryRouteService {
  constructor(private readonly prisma: PrismaClient) {}

  private async loadRoute(
    routeId: number,
    client: LogisticsTransaction | PrismaClient = this.prisma,
  ): Promise<RouteRecord> {
    const route = await client.deliveryRoute.findUnique({
      where: { id: routeId },
      include: routeInclude,
    });
    if (!route) throw notFound('Route');
    return route;
  }

  async getRoute(routeId: number, actor: LogisticsActor): Promise<Record<string, unknown>> {
    const route = await this.loadRoute(routeId);
    assertRouteAccess(actor, route);
    return presentRoute(route);
  }

  /** Courier ownership check without loading the whole route, for idempotent replays. */
  async assertCanAccessRoute(routeId: number, actor: LogisticsActor): Promise<void> {
    const route = await this.prisma.deliveryRoute.findUnique({
      where: { id: routeId },
      select: { courierId: true },
    });
    if (!route) throw notFound('Route');
    assertRouteAccess(actor, route);
  }

  async assertCanAccessShipment(shipmentId: number, actor: LogisticsActor): Promise<void> {
    const shipment = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      select: { route: { select: { courierId: true } } },
    });
    if (!shipment) throw notFound('Shipment');
    if (shipment.route) assertRouteAccess(actor, shipment.route);
    else requireAdmin(actor);
  }

  async assertCanAccessCollection(collectionId: number, actor: LogisticsActor): Promise<void> {
    const collection = await this.prisma.collection.findUnique({
      where: { id: collectionId },
      select: { route: { select: { courierId: true } } },
    });
    if (!collection) throw notFound('Collection');
    assertRouteAccess(actor, collection.route);
  }

  async listRoutes(
    actor: LogisticsActor,
    filters: ListRoutesFilters,
  ): Promise<ListPage<Record<string, unknown>>> {
    const where: Prisma.DeliveryRouteWhereInput = {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.businessDate ? { businessDate: filters.businessDate } : {}),
      ...(filters.closedSince ? { closedAt: { gte: new Date(filters.closedSince) } } : {}),
      ...(filters.finished === undefined
        ? {}
        : {
            status: DeliveryRouteStatus.IN_PROGRESS,
            shipments: filters.finished
              ? { none: { status: { in: UNRESOLVED_SHIPMENT_STATUSES } } }
              : { some: { status: { in: UNRESOLVED_SHIPMENT_STATUSES } } },
          }),
    };
    const and: Prisma.DeliveryRouteWhereInput[] = [];
    if (filters.search) and.push(routeSearchWhere(filters.search));
    if (actor.role === 'ADMIN') {
      if (filters.courierId) where.courierId = filters.courierId;
    } else {
      // The owner scope is part of every page, so neither a cursor nor a page can widen it.
      where.courierId = actor.courierId ?? -1;
    }
    if (and.length > 0) where.AND = and;

    if (filters.page !== undefined) {
      const pageSize = filters.pageSize ?? filters.limit;
      const [routes, total] = await Promise.all([
        this.prisma.deliveryRoute.findMany({
          where,
          orderBy: { id: 'desc' },
          skip: (filters.page - 1) * pageSize,
          take: pageSize,
          include: routeInclude,
        }),
        this.prisma.deliveryRoute.count({ where }),
      ]);
      return { data: routes.map(presentRouteListItem), nextCursor: null, total, page: filters.page, pageSize };
    }

    if (filters.cursor) where.id = { lt: filters.cursor };
    const routes = await this.prisma.deliveryRoute.findMany({
      where,
      orderBy: { id: 'desc' },
      take: filters.limit + 1,
      include: routeInclude,
    });
    const page = routes.slice(0, filters.limit);
    return {
      data: page.map(presentRouteListItem),
      nextCursor: routes.length > filters.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** The courier's oldest open route, plus the ids of any other open ones. */
  async getCurrentRoute(
    actor: LogisticsActor,
  ): Promise<{ data: Record<string, unknown> | null; openRouteIds: number[] }> {
    if (actor.courierId === null) {
      throw logisticsError(
        403,
        'COURIER_PROFILE_REQUIRED',
        'Forbidden',
        'Solo un repartidor tiene recorrido actual.',
      );
    }
    const open = await this.prisma.deliveryRoute.findMany({
      where: { courierId: actor.courierId, status: { in: OPEN_STATUSES } },
      orderBy: [{ businessDate: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const first = open[0];
    return {
      data: first ? presentRoute(await this.loadRoute(first.id)) : null,
      openRouteIds: open.map(route => route.id),
    };
  }

  async reassign(
    routeId: number,
    input: { courierId: number; courierUserId: number | null; expectedVersion?: number },
    actor: LogisticsActor,
  ): Promise<Record<string, unknown>> {
    requireAdmin(actor);
    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-route', routeId);
      const route = await tx.deliveryRoute.findUnique({
        where: { id: routeId },
        include: { carrier: true, _count: { select: { shipments: true, stops: true } } },
      });
      if (!route) throw notFound('Route');
      if (route.courierId === input.courierId) return;
      if (route.status !== DeliveryRouteStatus.ASSIGNED) {
        throw logisticsError(
          409,
          'ROUTE_ALREADY_STARTED',
          'Route already started',
          'Solo se puede cambiar el repartidor antes de que reciba los paquetes.',
          { status: route.status },
        );
      }
      if (input.expectedVersion !== undefined && input.expectedVersion !== route.version) {
        throw routeVersionConflict();
      }
      await tx.deliveryRoute.update({
        where: { id: routeId },
        data: { courierId: input.courierId, version: { increment: 1 } },
      });
      await writeAudit(tx, actor, [
        {
          entityType: 'ROUTE',
          entityId: routeId,
          routeId,
          action: 'ROUTE_REASSIGNED',
          data: { fromCourierId: route.courierId, toCourierId: input.courierId },
        },
      ]);
      await persistRouteAssignedEvent(tx, {
        routeId,
        courierId: input.courierId,
        courierUserId: input.courierUserId,
        carrierName: route.carrier.name,
        businessDate: route.businessDate,
        shipmentCount: route._count.shipments,
        stopCount: route._count.stops,
        assignedBy: actor.userId,
        assignedAt: new Date().toISOString(),
      });
    });
    return presentRoute(await this.loadRoute(routeId));
  }

  /**
   * The courier confirms what the carrier handed over. Everything not listed as missing is
   * received. Repeating the same confirmation is a no-op; a different one is rejected.
   */
  async receive(
    routeId: number,
    input: ReceiveRouteInput,
    actor: LogisticsActor,
  ): Promise<Record<string, unknown>> {
    const missing = new Set(input.missingShipmentIds);
    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-route', routeId);
      const route = await tx.deliveryRoute.findUnique({
        where: { id: routeId },
        include: { shipments: { select: { id: true, status: true } } },
      });
      if (!route) throw notFound('Route');
      assertRouteAccess(actor, route);

      const unknown = [...missing].filter(id => !route.shipments.some(shipment => shipment.id === id));
      if (unknown.length > 0) {
        throw logisticsError(
          400,
          'SHIPMENT_NOT_IN_ROUTE',
          'Unknown shipments',
          'Algunas guías marcadas como faltantes no pertenecen al recorrido.',
          { shipmentIds: unknown },
        );
      }

      if (route.status !== DeliveryRouteStatus.ASSIGNED) {
        const previouslyMissing = new Set(
          route.shipments
            .filter(shipment => shipment.status === ShipmentStatus.MISSING)
            .map(shipment => shipment.id),
        );
        const sameReceipt =
          route.status === DeliveryRouteStatus.IN_PROGRESS &&
          previouslyMissing.size === missing.size &&
          [...missing].every(id => previouslyMissing.has(id));
        if (sameReceipt) return;
        throw logisticsError(
          409,
          'ROUTE_ALREADY_RECEIVED',
          'Route already received',
          'La recepción de este recorrido ya fue confirmada.',
          { status: route.status },
        );
      }
      if (input.expectedVersion !== undefined && input.expectedVersion !== route.version) {
        throw routeVersionConflict();
      }

      const now = new Date();
      const missingIds = route.shipments.filter(shipment => missing.has(shipment.id)).map(s => s.id);
      const receivedIds = route.shipments.filter(shipment => !missing.has(shipment.id)).map(s => s.id);
      if (receivedIds.length > 0) {
        await tx.shipment.updateMany({
          where: { id: { in: receivedIds } },
          data: { status: ShipmentStatus.RECEIVED, version: { increment: 1 } },
        });
      }
      if (missingIds.length > 0) {
        await tx.shipment.updateMany({
          where: { id: { in: missingIds } },
          data: { status: ShipmentStatus.MISSING, version: { increment: 1 } },
        });
      }
      await tx.deliveryRoute.update({
        where: { id: routeId },
        data: {
          status: DeliveryRouteStatus.IN_PROGRESS,
          receivedAt: now,
          receivedBy: actor.userId,
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actor, [
        {
          entityType: 'ROUTE',
          entityId: routeId,
          routeId,
          action: 'ROUTE_RECEIVED',
          fromStatus: DeliveryRouteStatus.ASSIGNED,
          toStatus: DeliveryRouteStatus.IN_PROGRESS,
          data: { received: receivedIds.length, missing: missingIds.length },
        },
        ...route.shipments.map(shipment => ({
          entityType: 'SHIPMENT' as const,
          entityId: shipment.id,
          routeId,
          action: missing.has(shipment.id) ? 'SHIPMENT_MISSING' : 'SHIPMENT_RECEIVED',
          fromStatus: shipment.status,
          toStatus: missing.has(shipment.id) ? ShipmentStatus.MISSING : ShipmentStatus.RECEIVED,
        })),
      ]);
    });
    return presentRoute(await this.loadRoute(routeId));
  }

  /**
   * Freezes the settlement. Attempts and collections take the same route lock, so every
   * collection either commits before the close and is counted, or is rejected afterwards.
   */
  async close(routeId: number, actor: LogisticsActor): Promise<SettlementView> {
    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-route', routeId);
      const route = await tx.deliveryRoute.findUnique({
        where: { id: routeId },
        include: {
          carrier: true,
          shipments: {
            include: {
              collections: { select: { amount: true, status: true } },
              attempts: {
                orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
                take: 1,
                select: { reason: true },
              },
            },
          },
        },
      });
      if (!route) throw notFound('Route');
      assertRouteAccess(actor, route);
      if (route.status === DeliveryRouteStatus.CLOSED) return;
      if (route.status !== DeliveryRouteStatus.IN_PROGRESS) {
        throw logisticsError(
          409,
          'ROUTE_NOT_RECEIVED',
          'Route not received',
          'Confirmá la recepción de los paquetes antes de cerrar el recorrido.',
          { status: route.status },
        );
      }

      const snapshot = calculateSettlement(
        route.shipments.map(shipment => ({
          id: shipment.id,
          trackingNumber: shipment.trackingNumber,
          senderName: shipment.senderName,
          remito: shipment.remito,
          packages: shipment.packages,
          amountToCollect: shipment.amountToCollect.toNumber(),
          status: shipment.status,
          lastFailureReason: shipment.attempts[0]?.reason ?? null,
          collections: shipment.collections.map(collection => ({
            amount: collection.amount.toNumber(),
            status: collection.status,
          })),
        })),
        route.carrier.currency,
      );

      const returning = route.shipments.filter(
        shipment => closingStatusOf(shipment.status) !== shipment.status,
      );
      if (returning.length > 0) {
        await tx.shipment.updateMany({
          where: { id: { in: returning.map(shipment => shipment.id) } },
          data: { status: ShipmentStatus.RETURN_PENDING, version: { increment: 1 } },
        });
      }

      const now = new Date();
      await tx.routeSettlement.create({
        data: {
          routeId,
          currency: snapshot.currency,
          expectedAmount: new Prisma.Decimal(snapshot.expectedAmount),
          collectedAmount: new Prisma.Decimal(snapshot.collectedAmount),
          differenceAmount: new Prisma.Decimal(snapshot.differenceAmount),
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          generatedBy: actor.userId,
          generatedAt: now,
        },
      });
      await tx.deliveryRoute.update({
        where: { id: routeId },
        data: {
          status: DeliveryRouteStatus.CLOSED,
          closedAt: now,
          closedBy: actor.userId,
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actor, [
        {
          entityType: 'ROUTE',
          entityId: routeId,
          routeId,
          action: 'ROUTE_CLOSED',
          fromStatus: DeliveryRouteStatus.IN_PROGRESS,
          toStatus: DeliveryRouteStatus.CLOSED,
          data: {
            expectedAmount: snapshot.expectedAmount,
            collectedAmount: snapshot.collectedAmount,
            differenceAmount: snapshot.differenceAmount,
            delivered: snapshot.counts.delivered,
            returnPending: snapshot.counts.returnPending,
            missing: snapshot.counts.missing,
          },
        },
        ...returning.map(shipment => ({
          entityType: 'SHIPMENT' as const,
          entityId: shipment.id,
          routeId,
          action: 'SHIPMENT_RETURN_PENDING',
          fromStatus: shipment.status,
          toStatus: ShipmentStatus.RETURN_PENDING,
        })),
      ]);
      await persistRouteClosedEvent(tx, {
        routeId,
        courierId: route.courierId,
        businessDate: route.businessDate,
        deliveredCount: snapshot.counts.delivered,
        returnPendingCount: snapshot.counts.returnPending,
        missingCount: snapshot.counts.missing,
        closedBy: actor.userId,
        closedAt: now.toISOString(),
      });
    });
    return this.getSettlement(routeId, actor);
  }

  async getSettlement(routeId: number, actor: LogisticsActor): Promise<SettlementView> {
    const route = await this.prisma.deliveryRoute.findUnique({
      where: { id: routeId },
      select: { courierId: true, settlement: true },
    });
    if (!route) throw notFound('Route');
    assertRouteAccess(actor, route);
    if (!route.settlement) {
      throw logisticsError(
        404,
        'SETTLEMENT_NOT_FOUND',
        'Not found',
        'El recorrido todavía no está cerrado.',
      );
    }
    const settlement = route.settlement;
    return {
      routeId,
      generatedAt: settlement.generatedAt.toISOString(),
      generatedBy: settlement.generatedBy,
      currency: settlement.currency,
      expectedAmount: settlement.expectedAmount.toFixed(0),
      collectedAmount: settlement.collectedAmount.toFixed(0),
      differenceAmount: settlement.differenceAmount.toFixed(0),
      snapshot: settlement.snapshot as unknown as SettlementSnapshot,
    };
  }

  /** Live figures of an open route, the same calculation the close will freeze. */
  async previewSettlement(routeId: number, actor: LogisticsActor): Promise<SettlementSnapshot> {
    const route = await this.loadRoute(routeId);
    assertRouteAccess(actor, route);
    return this.liveSnapshot(route);
  }

  /**
   * Settlement of a whole sheet, adding up the routes it was split into: closed routes count with
   * their frozen settlement and open ones with their live figures, so the merchant can reconcile
   * with the carrier, which settles per sheet.
   */
  async getImportSettlement(importId: number, actor: LogisticsActor): Promise<ImportSettlementView> {
    requireAdmin(actor);
    const record = await this.prisma.shipmentImport.findUnique({
      where: { id: importId },
      select: {
        id: true,
        sheetNumber: true,
        sheetDate: true,
        carrier: { select: { name: true, currency: true } },
        routes: { select: { id: true }, orderBy: { id: 'asc' } },
      },
    });
    if (!record) throw notFound('Import');

    const parts: (ImportSettlementPart & { snapshot: SettlementSnapshot })[] = [];
    for (const { id } of record.routes) {
      const route = await this.loadRoute(id);
      const stored = route.settlement
        ? await this.prisma.deliveryRoute.findUnique({
            where: { id },
            select: { settlement: { select: { snapshot: true } } },
          })
        : null;
      const frozen = stored?.settlement?.snapshot as unknown as SettlementSnapshot | undefined;
      const snapshot = frozen ?? this.liveSnapshot(route);
      parts.push({
        routeId: id,
        courierId: route.courierId,
        status: route.status,
        closedAt: route.closedAt ? route.closedAt.toISOString() : null,
        final: frozen !== undefined,
        expectedAmount: snapshot.expectedAmount,
        collectedAmount: snapshot.collectedAmount,
        differenceAmount: snapshot.differenceAmount,
        counts: snapshot.counts,
        snapshot,
      });
    }

    return {
      importId: record.id,
      sheetNumber: record.sheetNumber,
      sheetDate: record.sheetDate,
      carrierName: record.carrier.name,
      currency: record.carrier.currency,
      closed: parts.length > 0 && parts.every(part => part.final),
      routes: parts.map(({ snapshot: _snapshot, ...part }) => part),
      snapshot: mergeSettlements(
        parts.map(part => part.snapshot),
        record.carrier.currency,
      ),
    };
  }

  /** The settlement calculation over a loaded route, exactly what closing it would freeze. */
  private liveSnapshot(route: RouteRecord): SettlementSnapshot {
    return calculateSettlement(
      route.shipments.map(shipment => ({
        id: shipment.id,
        trackingNumber: shipment.trackingNumber,
        senderName: shipment.senderName,
        remito: shipment.remito,
        packages: shipment.packages,
        amountToCollect: shipment.amountToCollect.toNumber(),
        status: shipment.status,
        lastFailureReason: shipment.attempts[shipment.attempts.length - 1]?.reason ?? null,
        collections: shipment.collections.map(collection => ({
          amount: collection.amount.toNumber(),
          status: collection.status,
        })),
      })),
      route.carrier.currency,
    );
  }

  async getHistory(
    target: { routeId: number } | { shipmentId: number },
    actor: LogisticsActor,
  ): Promise<Record<string, unknown>[]> {
    let where: Prisma.LogisticsAuditLogWhereInput;
    if ('routeId' in target) {
      await this.assertCanAccessRoute(target.routeId, actor);
      where = { routeId: target.routeId, entityType: { in: ['ROUTE', 'IMPORT'] } };
    } else {
      const shipment = await this.prisma.shipment.findUnique({
        where: { id: target.shipmentId },
        select: { routeId: true },
      });
      if (!shipment) throw notFound('Shipment');
      if (shipment.routeId !== null) await this.assertCanAccessRoute(shipment.routeId, actor);
      else requireAdmin(actor);
      where = { entityType: 'SHIPMENT', entityId: target.shipmentId };
    }
    const entries = await this.prisma.logisticsAuditLog.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return entries.map(entry => ({
      id: entry.id,
      entityType: entry.entityType,
      entityId: entry.entityId,
      routeId: entry.routeId,
      action: entry.action,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      actorUserId: entry.actorUserId,
      actorRole: entry.actorRole,
      data: entry.data,
      createdAt: entry.createdAt.toISOString(),
    }));
  }
}
