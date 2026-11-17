import { LOGISTICS_CONTRACT } from '@apipedidos/shared';
import {
  DeliveryAttemptResult,
  DeliveryRouteStatus,
  Prisma,
  ShipmentCollectionStatus,
  ShipmentImportStatus,
  ShipmentStatus,
  type PrismaClient,
} from '#prisma/client';

import {
  isUniqueViolation,
  lockFor,
  logisticsError,
  notFound,
  requireAdmin,
  runInTransaction,
  writeAudit,
  type LogisticsActor,
} from './logistics-common';
import { persistRouteAssignedEvent } from './logistics-events';
import {
  analyzeImportRows,
  compareTotals,
  computeTotals,
  groupStops,
  previousShipmentIssue,
  type DeclaredTotals,
  type ExistingShipmentReference,
  type ImportRowInput,
  type NormalizedShipmentRow,
  type RowIssue,
  type ShipmentTotals,
  type TotalsMismatch,
} from './shipment-normalizer';

export const MAX_IMPORT_ROWS = 800;

export type ImportSourceFormat = 'XLSX' | 'XLS' | 'CSV' | 'PDF' | 'JSON';

export interface CreateImportInput {
  carrierId: number;
  sheetNumber: string;
  sheetDate?: string | null;
  sourceFormat: ImportSourceFormat;
  fileSha256?: string | null;
  declaredTotals?: DeclaredTotals | null;
  rows: ImportRowInput[];
}

/** Which stops a courier takes. `stopKeys: null` means every stop (a single courier). */
export interface StopAssignment {
  courierId: number;
  courierUserId: number | null;
  stopKeys: string[] | null;
}

export interface ConfirmImportInput {
  /** One route per assignment; the stops of the sheet are split among them. */
  assignments: StopAssignment[];
  businessDate: string;
  acceptTotalsMismatch: boolean;
  expectedVersion?: number;
}

/**
 * A stop of the draft (rows sharing an address), the unit the sheet is split by so an address is
 * never shared by two couriers. `key` is stable while the included rows do not change.
 */
export interface DraftStop {
  key: string;
  sequence: number;
  addressText: string | null;
  locality: string | null;
  hasCoordinates: boolean;
  rowNumbers: number[];
  shipments: number;
  packages: number;
  amountToCollect: number;
}

export interface ImportRowView {
  rowNumber: number;
  sourceOrder: string | null;
  raw: unknown;
  normalized: NormalizedShipmentRow | null;
  errors: RowIssue[];
  warnings: RowIssue[];
  excluded: boolean;
}

export interface ImportDetail {
  id: number;
  carrier: { id: number; code: string; name: string; currency: string };
  sheetNumber: string;
  sheetDate: string | null;
  sourceFormat: string;
  fileSha256: string | null;
  status: ShipmentImportStatus;
  version: number;
  createdBy: number;
  createdAt: Date;
  confirmedBy: number | null;
  confirmedAt: Date | null;
  discardedAt: Date | null;
  /** First route of the sheet; kept for clients that expect a single one. */
  routeId: number | null;
  /** Every route created from the sheet, one per courier. */
  routeIds: number[];
  piiErased: boolean;
  summary: {
    totalRows: number;
    rowsWithErrors: number;
    rowsWithWarnings: number;
    excludedRows: number;
    includedRows: number;
  };
  totals: {
    declared: DeclaredTotals | null;
    parsed: ShipmentTotals;
    included: ShipmentTotals;
    mismatches: TotalsMismatch[];
  };
  importWarnings: RowIssue[];
  canConfirm: boolean;
  /** Stops of the included rows without errors, in sheet order. */
  stops: DraftStop[];
  rows: ImportRowView[];
}

const asIssues = (value: Prisma.JsonValue): RowIssue[] =>
  Array.isArray(value) ? (value as unknown as RowIssue[]) : [];

const asNormalized = (value: Prisma.JsonValue | null): NormalizedShipmentRow | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as unknown as NormalizedShipmentRow)
    : null;

const asDeclared = (value: Prisma.JsonValue | null): DeclaredTotals | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as unknown as DeclaredTotals)
    : null;

const importWithRows = {
  carrier: true,
  routes: { select: { id: true }, orderBy: { id: 'asc' as const } },
  rows: { orderBy: { rowNumber: 'asc' as const } },
} satisfies Prisma.ShipmentImportInclude;

type ImportWithRows = Prisma.ShipmentImportGetPayload<{ include: typeof importWithRows }>;

const toDetail = (record: ImportWithRows): ImportDetail => {
  const rows: ImportRowView[] = record.rows.map(row => ({
    rowNumber: row.rowNumber,
    sourceOrder: row.sourceOrder,
    raw: row.raw,
    normalized: asNormalized(row.normalized),
    errors: asIssues(row.errors),
    warnings: asIssues(row.warnings),
    excluded: row.excluded,
  }));
  const parsedRows = rows.flatMap(row => (row.normalized ? [row.normalized] : []));
  const includedRows = rows.filter(row => !row.excluded);
  const included = includedRows.flatMap(row => (row.normalized ? [row.normalized] : []));
  const declared = asDeclared(record.declaredTotals);
  const includedTotals = computeTotals(included);
  const includedWithErrors = includedRows.filter(row => row.errors.length > 0).length;

  const importWarnings: RowIssue[] = [
    {
      code: 'CURRENCY_ASSUMED',
      message: `Los importes se leen en ${record.carrier.currency}.`,
      details: { currency: record.carrier.currency },
    },
  ];
  if (parsedRows.some(row => row.weightRaw)) {
    importWarnings.push({
      code: 'WEIGHT_UNIT_UNKNOWN',
      message: 'La planilla no indica la unidad del peso; se guarda tal cual.',
    });
  }

  return {
    id: record.id,
    carrier: {
      id: record.carrier.id,
      code: record.carrier.code,
      name: record.carrier.name,
      currency: record.carrier.currency,
    },
    sheetNumber: record.sheetNumber,
    sheetDate: record.sheetDate,
    sourceFormat: record.sourceFormat,
    fileSha256: record.fileSha256,
    status: record.status,
    version: record.version,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    confirmedBy: record.confirmedBy,
    confirmedAt: record.confirmedAt,
    discardedAt: record.discardedAt,
    routeId: record.routes[0]?.id ?? null,
    routeIds: record.routes.map(route => route.id),
    piiErased: record.piiErasedAt !== null,
    summary: {
      totalRows: rows.length,
      rowsWithErrors: rows.filter(row => row.errors.length > 0).length,
      rowsWithWarnings: rows.filter(row => row.warnings.length > 0).length,
      excludedRows: rows.length - includedRows.length,
      includedRows: includedRows.length,
    },
    totals: {
      declared,
      parsed: computeTotals(parsedRows),
      included: includedTotals,
      mismatches: compareTotals(declared, includedTotals),
    },
    importWarnings,
    canConfirm:
      record.status === ShipmentImportStatus.DRAFT &&
      includedRows.length > 0 &&
      includedWithErrors === 0,
    stops: groupStops(
      includedRows.flatMap(row =>
        row.normalized && row.errors.length === 0
          ? [{ rowNumber: row.rowNumber, normalized: row.normalized }]
          : [],
      ),
    ).map(group => ({
      key: group.addressKey,
      sequence: group.sequence,
      addressText: group.addressText,
      locality: group.locality,
      hasCoordinates: group.latitude !== null,
      rowNumbers: group.items.map(item => item.rowNumber),
      shipments: group.items.length,
      packages: group.items.reduce((sum, item) => sum + item.normalized.packages, 0),
      amountToCollect: group.items.reduce((sum, item) => sum + item.normalized.amountToCollect, 0),
    })),
    rows,
  };
};

/**
 * Splits the stops among the assignments. Every stop goes to exactly one courier, no stop is
 * unknown or repeated and every courier gets at least one; otherwise nothing is created.
 */
export const planRoutes = <G extends { addressKey: string }>(
  groups: readonly G[],
  assignments: readonly StopAssignment[],
): { assignment: StopAssignment; groups: G[] }[] => {
  if (assignments.length === 1 && assignments[0].stopKeys === null) {
    return [{ assignment: assignments[0], groups: [...groups] }];
  }
  const known = new Set(groups.map(group => group.addressKey));
  const owner = new Map<string, number>();
  const unknownStops: string[] = [];
  const duplicatedStops: string[] = [];
  assignments.forEach((assignment, index) => {
    for (const key of assignment.stopKeys ?? []) {
      if (!known.has(key)) unknownStops.push(key);
      else if (owner.has(key)) duplicatedStops.push(key);
      else owner.set(key, index);
    }
  });
  const unassignedStops = groups.filter(group => !owner.has(group.addressKey)).map(group => group.addressKey);
  const plan = assignments.map((assignment, index) => ({
    assignment,
    groups: groups.filter(group => owner.get(group.addressKey) === index),
  }));
  const emptyCouriers = plan.filter(item => item.groups.length === 0).map(item => item.assignment.courierId);
  if (
    assignments.some(assignment => assignment.stopKeys === null) ||
    unknownStops.length > 0 ||
    duplicatedStops.length > 0 ||
    unassignedStops.length > 0 ||
    emptyCouriers.length > 0
  ) {
    throw logisticsError(
      409,
      'ASSIGNMENT_INVALID',
      'Invalid stop assignment',
      unassignedStops.length > 0
        ? unassignedStops.length === 1
          ? 'Queda 1 parada sin repartidor. Asignala antes de crear los recorridos.'
          : `Quedan ${unassignedStops.length} paradas sin repartidor. Asignalas antes de crear los recorridos.`
        : 'El reparto no coincide con las paradas de la planilla. Recargá la importación y volvé a repartir.',
      { unknownStops, duplicatedStops, unassignedStops, emptyCouriers },
    );
  }
  return plan;
};

const sheetAlreadyExists = (importId: number, status: ShipmentImportStatus): Error =>
  logisticsError(
    409,
    'IMPORT_SHEET_ALREADY_EXISTS',
    'Sheet already imported',
    'Esta planilla ya fue cargada. Descartá el borrador anterior para volver a importarla.',
    { importId, status },
  );

const versionConflict = (): Error =>
  logisticsError(409, 'VERSION_CONFLICT', 'Version conflict', 'La importación cambió; recargala.');

export class ShipmentImportService {
  constructor(private readonly prisma: PrismaClient) {}

  async listCarriers(): Promise<{ id: number; code: string; name: string; currency: string }[]> {
    return this.prisma.logisticsCarrier.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: { id: true, code: true, name: true, currency: true },
    });
  }

  async listImports(
    actor: LogisticsActor,
    filters: {
      status?: ShipmentImportStatus;
      /** Sheet number fragment. */
      search?: string;
      limit: number;
      cursor?: number;
      /** Numbered pages with a total, for tables; when absent the cursor is used. */
      page?: number;
      pageSize?: number;
    },
  ): Promise<
    | { data: Omit<ImportDetail, 'rows' | 'stops'>[]; nextCursor: number | null }
    | { data: Omit<ImportDetail, 'rows' | 'stops'>[]; nextCursor: null; total: number; page: number; pageSize: number }
  > {
    requireAdmin(actor);
    const where = {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.search
        ? { sheetNumber: { contains: filters.search.trim(), mode: 'insensitive' as const } }
        : {}),
    };
    const withoutRows = (record: Parameters<typeof toDetail>[0]): Omit<ImportDetail, 'rows' | 'stops'> => {
      const { rows: _rows, stops: _stops, ...detail } = toDetail(record);
      return detail;
    };

    if (filters.page !== undefined) {
      const pageSize = filters.pageSize ?? filters.limit;
      const [records, total] = await Promise.all([
        this.prisma.shipmentImport.findMany({
          where,
          orderBy: { id: 'desc' },
          skip: (filters.page - 1) * pageSize,
          take: pageSize,
          include: importWithRows,
        }),
        this.prisma.shipmentImport.count({ where }),
      ]);
      return { data: records.map(withoutRows), nextCursor: null, total, page: filters.page, pageSize };
    }

    const records = await this.prisma.shipmentImport.findMany({
      where: { ...where, ...(filters.cursor ? { id: { lt: filters.cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: filters.limit + 1,
      include: importWithRows,
    });
    const page = records.slice(0, filters.limit);
    return {
      data: page.map(withoutRows),
      nextCursor: records.length > filters.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async getImport(importId: number, actor: LogisticsActor): Promise<ImportDetail> {
    requireAdmin(actor);
    const record = await this.prisma.shipmentImport.findUnique({
      where: { id: importId },
      include: importWithRows,
    });
    if (!record) throw notFound('Import');
    return toDetail(record);
  }

  private async findExistingShipments(
    client: Prisma.TransactionClient | PrismaClient,
    carrierId: number,
    trackingNumbers: string[],
  ): Promise<Map<string, ExistingShipmentReference>> {
    if (trackingNumbers.length === 0) return new Map();
    // Newest first: only the last try of each guide matters to decide what a new sheet may do.
    const shipments = await client.shipment.findMany({
      where: { carrierId, trackingNumber: { in: trackingNumbers } },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        trackingNumber: true,
        status: true,
        retryNumber: true,
        import: { select: { id: true, sheetNumber: true } },
        route: { select: { status: true } },
        attempts: {
          where: { result: DeliveryAttemptResult.FAILED },
          orderBy: { occurredAt: 'desc' },
          take: 1,
          select: { reason: true },
        },
      },
    });
    const latest = new Map<string, ExistingShipmentReference>();
    for (const shipment of shipments) {
      if (latest.has(shipment.trackingNumber)) continue;
      const reason = shipment.attempts[0]?.reason ?? null;
      latest.set(shipment.trackingNumber, {
        shipmentId: shipment.id,
        importId: shipment.import.id,
        sheetNumber: shipment.import.sheetNumber,
        status: shipment.status,
        routeOpen:
          shipment.route?.status === DeliveryRouteStatus.ASSIGNED ||
          shipment.route?.status === DeliveryRouteStatus.IN_PROGRESS,
        retryNumber: shipment.retryNumber,
        lastFailureLabel: reason
          ? (LOGISTICS_CONTRACT.failureReasons.find(item => item.code === reason)?.label ?? null)
          : null,
      });
    }
    return latest;
  }

  async createDraft(input: CreateImportInput, actor: LogisticsActor): Promise<ImportDetail> {
    requireAdmin(actor);
    if (input.rows.length === 0 || input.rows.length > MAX_IMPORT_ROWS) {
      throw logisticsError(
        400,
        'IMPORT_ROW_COUNT_INVALID',
        'Invalid import',
        `La planilla debe tener entre 1 y ${MAX_IMPORT_ROWS} filas.`,
      );
    }

    const carrier = await this.prisma.logisticsCarrier.findUnique({
      where: { id: input.carrierId },
    });
    if (!carrier || !carrier.active) throw notFound('Carrier');

    const active = await this.prisma.shipmentImport.findFirst({
      where: {
        carrierId: carrier.id,
        sheetNumber: input.sheetNumber,
        status: { not: ShipmentImportStatus.DISCARDED },
      },
      select: { id: true, status: true },
    });
    if (active) throw sheetAlreadyExists(active.id, active.status);

    // First pass only to learn the normalized guide numbers to look up.
    const preview = analyzeImportRows(input.rows);
    const existing = await this.findExistingShipments(
      this.prisma,
      carrier.id,
      preview.flatMap(row => (row.normalized ? [row.normalized.trackingNumber] : [])),
    );
    const analyses = analyzeImportRows(input.rows, existing);
    const rawByRow = new Map(input.rows.map(row => [row.rowNumber, row]));

    try {
      const importId = await runInTransaction(this.prisma, async tx => {
        const created = await tx.shipmentImport.create({
          data: {
            carrierId: carrier.id,
            sheetNumber: input.sheetNumber,
            sheetDate: input.sheetDate ?? null,
            sourceFormat: input.sourceFormat,
            fileSha256: input.fileSha256 ?? null,
            declaredTotals: input.declaredTotals
              ? (input.declaredTotals as Prisma.InputJsonValue)
              : Prisma.DbNull,
            createdBy: actor.userId,
            rows: {
              createMany: {
                data: analyses.map(analysis => ({
                  rowNumber: analysis.rowNumber,
                  sourceOrder: analysis.normalized?.sourceOrder ?? null,
                  raw: (rawByRow.get(analysis.rowNumber) ?? {}) as Prisma.InputJsonValue,
                  normalized: analysis.normalized
                    ? (analysis.normalized as unknown as Prisma.InputJsonValue)
                    : Prisma.DbNull,
                  errors: analysis.errors as unknown as Prisma.InputJsonValue,
                  warnings: analysis.warnings as unknown as Prisma.InputJsonValue,
                })),
              },
            },
          },
        });
        await writeAudit(tx, actor, [
          {
            entityType: 'IMPORT',
            entityId: created.id,
            action: 'IMPORT_CREATED',
            toStatus: ShipmentImportStatus.DRAFT,
            data: {
              sheetNumber: input.sheetNumber,
              rows: analyses.length,
              rowsWithErrors: analyses.filter(analysis => analysis.errors.length > 0).length,
              sourceFormat: input.sourceFormat,
            },
          },
        ]);
        return created.id;
      });
      return this.getImport(importId, actor);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const current = await this.prisma.shipmentImport.findFirst({
          where: {
            carrierId: carrier.id,
            sheetNumber: input.sheetNumber,
            status: { not: ShipmentImportStatus.DISCARDED },
          },
          select: { id: true, status: true },
        });
        if (current) throw sheetAlreadyExists(current.id, current.status);
      }
      throw error;
    }
  }

  async setRowExcluded(
    importId: number,
    rowNumber: number,
    excluded: boolean,
    actor: LogisticsActor,
  ): Promise<ImportDetail> {
    requireAdmin(actor);
    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-import', importId);
      const record = await tx.shipmentImport.findUnique({ where: { id: importId } });
      if (!record) throw notFound('Import');
      if (record.status !== ShipmentImportStatus.DRAFT) {
        throw logisticsError(
          409,
          'IMPORT_NOT_DRAFT',
          'Import is not a draft',
          'Solo se pueden modificar filas de una importación en borrador.',
          { status: record.status },
        );
      }
      const row = await tx.shipmentImportRow.findUnique({
        where: { importId_rowNumber: { importId, rowNumber } },
      });
      if (!row) throw notFound('Row');
      if (row.excluded === excluded) return;

      await tx.shipmentImportRow.update({ where: { id: row.id }, data: { excluded } });
      await tx.shipmentImport.update({
        where: { id: importId },
        data: { version: { increment: 1 } },
      });
      await writeAudit(tx, actor, [
        {
          entityType: 'IMPORT',
          entityId: importId,
          action: excluded ? 'IMPORT_ROW_EXCLUDED' : 'IMPORT_ROW_INCLUDED',
          data: { rowNumber },
        },
      ]);
    });
    return this.getImport(importId, actor);
  }

  async discard(importId: number, actor: LogisticsActor): Promise<ImportDetail> {
    requireAdmin(actor);
    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-import', importId);
      const record = await tx.shipmentImport.findUnique({ where: { id: importId } });
      if (!record) throw notFound('Import');
      if (record.status === ShipmentImportStatus.DISCARDED) return;
      if (record.status !== ShipmentImportStatus.DRAFT) {
        throw logisticsError(
          409,
          'IMPORT_NOT_DRAFT',
          'Import is not a draft',
          'Una importación confirmada no se puede descartar.',
          { status: record.status },
        );
      }
      await tx.shipmentImport.update({
        where: { id: importId },
        data: {
          status: ShipmentImportStatus.DISCARDED,
          discardedBy: actor.userId,
          discardedAt: new Date(),
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actor, [
        {
          entityType: 'IMPORT',
          entityId: importId,
          action: 'IMPORT_DISCARDED',
          fromStatus: ShipmentImportStatus.DRAFT,
          toStatus: ShipmentImportStatus.DISCARDED,
        },
      ]);
    });
    return this.getImport(importId, actor);
  }

  /**
   * Turns a reviewed draft into shipments, one route and its stops. Everything is validated again
   * inside the transaction: a guide confirmed by another sheet meanwhile is rejected here, and the
   * unique (carrier, guide) index is the last guard.
   */
  async confirm(
    importId: number,
    input: ConfirmImportInput,
    actor: LogisticsActor,
  ): Promise<{ routeIds: number[] }> {
    requireAdmin(actor);
    try {
      return await runInTransaction(this.prisma, async tx => {
        await lockFor(tx, 'logistics-import', importId);
        const record = await tx.shipmentImport.findUnique({
          where: { id: importId },
          include: importWithRows,
        });
        if (!record) throw notFound('Import');
        if (record.status === ShipmentImportStatus.CONFIRMED) {
          throw logisticsError(
            409,
            'IMPORT_ALREADY_CONFIRMED',
            'Import already confirmed',
            'Esta planilla ya fue confirmada.',
            { routeId: record.routes[0]?.id ?? null, routeIds: record.routes.map(route => route.id) },
          );
        }
        if (record.status !== ShipmentImportStatus.DRAFT) {
          throw logisticsError(
            409,
            'IMPORT_NOT_DRAFT',
            'Import is not a draft',
            'Solo se puede confirmar una importación en borrador.',
            { status: record.status },
          );
        }
        if (input.expectedVersion !== undefined && input.expectedVersion !== record.version) {
          throw versionConflict();
        }

        const detail = toDetail(record);
        const included = detail.rows.filter(row => !row.excluded);
        if (included.length === 0) {
          throw logisticsError(409, 'IMPORT_EMPTY', 'Nothing to confirm', 'No hay filas incluidas.');
        }
        const withErrors = included.filter(row => row.errors.length > 0 || !row.normalized);
        if (withErrors.length > 0) {
          throw logisticsError(
            409,
            'IMPORT_HAS_ERRORS',
            'Import has errors',
            'Hay filas con errores. Corregilas en el archivo o excluilas antes de confirmar.',
            { rows: withErrors.map(row => row.rowNumber) },
          );
        }
        if (detail.totals.mismatches.length > 0 && !input.acceptTotalsMismatch) {
          throw logisticsError(
            409,
            'TOTALS_MISMATCH',
            'Totals do not match',
            'Los totales no coinciden con el encabezado de la planilla. Confirmá que lo aceptás.',
            { mismatches: detail.totals.mismatches },
          );
        }

        const rows = included.map(row => ({
          rowNumber: row.rowNumber,
          normalized: row.normalized as NormalizedShipmentRow,
        }));
        // One confirmation per carrier at a time, so two sheets cannot both take the same guide.
        await lockFor(tx, 'logistics-carrier', record.carrierId);
        const previous = await this.findExistingShipments(
          tx,
          record.carrierId,
          rows.map(row => row.normalized.trackingNumber),
        );
        // Checked again here: since the draft was analysed another sheet may have taken a guide.
        const blocked = Array.from(previous.entries()).filter(
          ([, reference]) => previousShipmentIssue(reference).blocking,
        );
        if (blocked.length > 0) {
          throw logisticsError(
            409,
            'TRACKING_ALREADY_IMPORTED',
            'Guides already taken',
            'Algunas guías ya se entregaron o siguen en un recorrido abierto de otra planilla. Recargá la importación.',
            {
              shipments: blocked.map(([trackingNumber, reference]) => ({
                trackingNumber,
                importId: reference.importId,
                sheetNumber: reference.sheetNumber,
                status: reference.status,
              })),
            },
          );
        }

        const plan = planRoutes(groupStops(rows), input.assignments);
        const assignedAt = new Date().toISOString();
        const created: {
          routeId: number;
          assignment: StopAssignment;
          stops: number;
          shipments: { id: number; trackingNumber: string }[];
          status: string;
        }[] = [];

        for (const { assignment, groups } of plan) {
          const route = await tx.deliveryRoute.create({
            data: {
              importId,
              carrierId: record.carrierId,
              courierId: assignment.courierId,
              businessDate: input.businessDate,
              assignedBy: actor.userId,
            },
          });

          // Stops are numbered again within each route, keeping the order of the sheet.
          const stops = await tx.routeStop.createManyAndReturn({
            data: groups.map((group, index) => ({
              routeId: route.id,
              sequence: index + 1,
              addressKey: group.addressKey,
              addressText: group.addressText,
              locality: group.locality,
              latitude: group.latitude,
              longitude: group.longitude,
              plusCode: group.plusCode,
            })),
            select: { id: true, sequence: true },
          });
          const stopIdBySequence = new Map(stops.map(stop => [stop.sequence, stop.id]));

          const shipments = await tx.shipment.createManyAndReturn({
            data: groups.flatMap((group, index) =>
              group.items.map(({ rowNumber, normalized }) => ({
                carrierId: record.carrierId,
                importId,
                importRowNumber: rowNumber,
                trackingNumber: normalized.trackingNumber,
                sourceOrder: normalized.sourceOrder,
                senderName: normalized.senderName,
                serviceName: normalized.serviceName,
                remito: normalized.remito,
                recipientName: normalized.recipientName,
                recipientPhone: normalized.recipientPhone,
                addressText: normalized.addressText,
                locality: normalized.locality,
                plusCode: normalized.plusCode,
                latitude: normalized.latitude,
                longitude: normalized.longitude,
                locationSource: normalized.locationSource,
                notes: normalized.notes,
                packages: normalized.packages,
                weightRaw: normalized.weightRaw,
                amountToCollect: new Prisma.Decimal(normalized.amountToCollect),
                currency: record.carrier.currency,
                status: ShipmentStatus.PENDING_RECEIPT,
                collectionStatus:
                  normalized.amountToCollect > 0
                    ? ShipmentCollectionStatus.PENDING
                    : ShipmentCollectionStatus.NOT_REQUIRED,
                routeId: route.id,
                stopId: stopIdBySequence.get(index + 1) ?? null,
                // A guide the carrier sent again: link it to its last try.
                retryOfShipmentId: previous.get(normalized.trackingNumber)?.shipmentId ?? null,
                retryNumber: (previous.get(normalized.trackingNumber)?.retryNumber ?? 0) + 1,
              })),
            ),
            select: { id: true, trackingNumber: true },
          });
          created.push({ routeId: route.id, assignment, stops: stops.length, shipments, status: route.status });
        }

        await tx.shipmentImport.update({
          where: { id: importId },
          data: {
            status: ShipmentImportStatus.CONFIRMED,
            confirmedBy: actor.userId,
            confirmedAt: new Date(),
            version: { increment: 1 },
          },
        });

        const totals = computeTotals(rows.map(row => row.normalized));
        const routeIds = created.map(route => route.routeId);
        await writeAudit(tx, actor, [
          {
            entityType: 'IMPORT',
            entityId: importId,
            routeId: routeIds[0],
            action: 'IMPORT_CONFIRMED',
            fromStatus: ShipmentImportStatus.DRAFT,
            toStatus: ShipmentImportStatus.CONFIRMED,
            data: {
              shipments: totals.shipments,
              packages: totals.packages,
              amount: totals.amount,
              excludedRows: detail.summary.excludedRows,
              acceptedTotalsMismatch: detail.totals.mismatches.length > 0,
              routeIds,
            },
          },
          ...created.flatMap(route => [
            {
              entityType: 'ROUTE' as const,
              entityId: route.routeId,
              routeId: route.routeId,
              action: 'ROUTE_CREATED',
              toStatus: route.status,
              data: {
                courierId: route.assignment.courierId,
                businessDate: input.businessDate,
                stops: route.stops,
                splitOf: routeIds.length > 1 ? routeIds.length : undefined,
              },
            },
            ...route.shipments.map(shipment => ({
              entityType: 'SHIPMENT' as const,
              entityId: shipment.id,
              routeId: route.routeId,
              action: 'SHIPMENT_CREATED',
              toStatus: ShipmentStatus.PENDING_RECEIPT,
              data: { importId, sheetNumber: record.sheetNumber },
            })),
          ]),
        ]);

        // Each courier is told about their own part of the sheet.
        for (const route of created) {
          await persistRouteAssignedEvent(tx, {
            routeId: route.routeId,
            courierId: route.assignment.courierId,
            courierUserId: route.assignment.courierUserId,
            carrierName: record.carrier.name,
            businessDate: input.businessDate,
            shipmentCount: route.shipments.length,
            stopCount: route.stops,
            assignedBy: actor.userId,
            assignedAt,
          });
        }

        return { routeIds };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw logisticsError(
          409,
          'TRACKING_ALREADY_IMPORTED',
          'Guides already imported',
          'Otra planilla confirmó alguna de estas guías al mismo tiempo. Recargá la importación.',
        );
      }
      throw error;
    }
  }
}
