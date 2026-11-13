import {
  DeliveryRouteStatus,
  Prisma,
  ShipmentImportStatus,
  type PrismaClient,
} from '#prisma/client';
import type { Logger } from '@apipedidos/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 50;
const ERASED_ROW = { piiErased: true } satisfies Prisma.InputJsonValue;

/**
 * Recipients of carrier shipments have no Y4pido account, so nothing else ever deletes their data.
 * Once every route of a sheet has been closed for the retention period, names, phones, addresses, coordinates and
 * free-text notes are erased. Guide numbers, senders, amounts, statuses and dates stay for the
 * settlement with the carrier. Drafts never confirmed are erased (and discarded) on the same clock.
 */
export class LogisticsDataEraser {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly retentionDays: number,
  ) {}

  async sweep(now = new Date()): Promise<{ routes: number; imports: number }> {
    const cutoff = new Date(now.getTime() - this.retentionDays * DAY_MS);
    const routes = await this.eraseClosedRoutes(cutoff, now);
    const imports = await this.eraseUnconfirmedImports(cutoff, now);
    if (routes > 0 || imports > 0) {
      this.logger.info({ routes, imports }, 'Erased recipient data of logistics shipments');
    }
    return { routes, imports };
  }

  /**
   * A sheet split among couriers is erased as a whole, once every one of its routes has been closed
   * for the retention period: erasing it with the first closed route would leave the other routes'
   * recipients behind for good, since the sheet would already count as erased. Returns the number
   * of routes erased.
   */
  private async eraseClosedRoutes(cutoff: Date, now: Date): Promise<number> {
    const imports = await this.prisma.shipmentImport.findMany({
      where: {
        piiErasedAt: null,
        status: ShipmentImportStatus.CONFIRMED,
        routes: {
          some: {},
          every: { status: DeliveryRouteStatus.CLOSED, closedAt: { lt: cutoff } },
        },
      },
      select: { id: true, routes: { select: { id: true } } },
      orderBy: { confirmedAt: 'asc' },
      take: BATCH_SIZE,
    });

    let routes = 0;
    for (const record of imports) {
      const routeIds = record.routes.map(route => route.id);
      await this.prisma.$transaction([
        this.prisma.shipment.updateMany({
          where: { routeId: { in: routeIds }, piiErasedAt: null },
          data: {
            recipientName: null,
            recipientPhone: null,
            addressText: null,
            plusCode: null,
            latitude: null,
            longitude: null,
            notes: null,
            piiErasedAt: now,
          },
        }),
        this.prisma.routeStop.updateMany({
          where: { routeId: { in: routeIds } },
          data: {
            addressKey: 'erased',
            addressText: null,
            plusCode: null,
            latitude: null,
            longitude: null,
          },
        }),
        this.prisma.deliveryAttempt.updateMany({
          where: { routeId: { in: routeIds } },
          data: { note: null, latitude: null, longitude: null },
        }),
        this.prisma.collection.updateMany({ where: { routeId: { in: routeIds } }, data: { note: null } }),
        this.prisma.shipmentImportRow.updateMany({
          where: { importId: record.id },
          data: { raw: ERASED_ROW, normalized: Prisma.DbNull },
        }),
        this.prisma.shipmentImport.update({
          where: { id: record.id },
          data: { piiErasedAt: now },
        }),
      ]);
      routes += routeIds.length;
    }
    return routes;
  }

  private async eraseUnconfirmedImports(cutoff: Date, now: Date): Promise<number> {
    const imports = await this.prisma.shipmentImport.findMany({
      where: {
        piiErasedAt: null,
        status: { in: [ShipmentImportStatus.DRAFT, ShipmentImportStatus.DISCARDED] },
        createdAt: { lt: cutoff },
      },
      select: { id: true, status: true },
      take: BATCH_SIZE,
    });

    for (const record of imports) {
      await this.prisma.$transaction([
        this.prisma.shipmentImportRow.updateMany({
          where: { importId: record.id },
          data: { raw: ERASED_ROW, normalized: Prisma.DbNull },
        }),
        this.prisma.shipmentImport.update({
          where: { id: record.id },
          data: {
            piiErasedAt: now,
            ...(record.status === ShipmentImportStatus.DRAFT
              ? { status: ShipmentImportStatus.DISCARDED, discardedAt: now }
              : {}),
          },
        }),
      ]);
    }
    return imports.length;
  }
}

export const startLogisticsDataEraser = (
  eraser: LogisticsDataEraser,
  logger: Logger,
  intervalMs: number,
): { stop: () => void } => {
  const run = (): void => {
    eraser.sweep().catch((error: unknown) => {
      logger.error({ error }, 'Logistics recipient data sweep failed');
    });
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
};
