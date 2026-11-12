import {
  CollectionStatus,
  DeliveryAttemptResult,
  DeliveryRouteStatus,
  Prisma,
  ShipmentStatus,
  type CollectionMethod,
  type DeliveryFailureReason,
  type PrismaClient,
} from '#prisma/client';
import {
  DELIVERY_FAILURE_REASONS_REQUIRING_NOTE,
  SHIPMENT_ATTEMPTABLE_STATUSES,
  type DeliveryFailureReasonValue,
  type ShipmentStatusValue,
} from '@apipedidos/shared';

import {
  assertRouteAccess,
  isUniqueViolation,
  lockFor,
  logisticsError,
  notFound,
  operationHash,
  runInTransaction,
  writeAudit,
  type AuditEntry,
  type LogisticsActor,
  type LogisticsTransaction,
} from './logistics-common';
import { presentShipment, recordedTotal, shipmentInclude } from './logistics-presenter';
import { collectionStatusFor } from './settlement';

export interface CollectionInput {
  amount: number;
  method: CollectionMethod;
  note?: string | null;
}

export interface RecordAttemptInput {
  clientOperationId: string;
  result: DeliveryAttemptResult;
  reason?: DeliveryFailureReason | null;
  note?: string | null;
  occurredAt: Date;
  latitude?: number | null;
  longitude?: number | null;
  collection?: CollectionInput | null;
}

export interface RecordCollectionInput extends CollectionInput {
  clientOperationId: string;
  occurredAt: Date;
}

const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const operationReused = (): Error =>
  logisticsError(
    409,
    'OPERATION_ID_REUSED',
    'Operation id reused',
    'Este identificador de operación ya se usó con otros datos.',
  );

const assertReasonableTime = (occurredAt: Date): void => {
  const age = Date.now() - occurredAt.getTime();
  if (age < -MAX_FUTURE_SKEW_MS || age > MAX_AGE_MS) {
    throw logisticsError(
      400,
      'OCCURRED_AT_OUT_OF_RANGE',
      'Invalid time',
      'La hora informada está en el futuro o es demasiado antigua.',
    );
  }
};

const assertRouteOpen = (route: { status: DeliveryRouteStatus }): void => {
  if (route.status === DeliveryRouteStatus.IN_PROGRESS) return;
  if (route.status === DeliveryRouteStatus.CLOSED) {
    throw logisticsError(409, 'ROUTE_CLOSED', 'Route closed', 'El recorrido ya está cerrado.');
  }
  throw logisticsError(
    409,
    'ROUTE_NOT_RECEIVED',
    'Route not received',
    'Confirmá la recepción de los paquetes antes de registrar entregas.',
  );
};

export class ShipmentExecutionService {
  constructor(private readonly prisma: PrismaClient) {}

  private async routeIdOfShipment(shipmentId: number): Promise<number> {
    const shipment = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      select: { routeId: true },
    });
    if (!shipment) throw notFound('Shipment');
    if (shipment.routeId === null) {
      throw logisticsError(409, 'SHIPMENT_NOT_IN_ROUTE', 'No route', 'La guía no tiene recorrido.');
    }
    return shipment.routeId;
  }

  private async loadForUpdate(
    tx: LogisticsTransaction,
    shipmentId: number,
    actor: LogisticsActor,
  ): Promise<{
    shipment: Prisma.ShipmentGetPayload<{ include: { route: true } }>;
    alreadyCollected: number;
  }> {
    const shipment = await tx.shipment.findUnique({
      where: { id: shipmentId },
      include: { route: true },
    });
    if (!shipment || !shipment.route) throw notFound('Shipment');
    assertRouteAccess(actor, shipment.route);
    const collections = await tx.collection.findMany({
      where: { shipmentId, status: CollectionStatus.RECORDED },
      select: { amount: true, status: true },
    });
    return { shipment, alreadyCollected: recordedTotal(collections) };
  }

  private async refreshCollectionStatus(
    tx: LogisticsTransaction,
    shipmentId: number,
    amountToCollect: Prisma.Decimal,
  ): Promise<void> {
    const collections = await tx.collection.findMany({
      where: { shipmentId, status: CollectionStatus.RECORDED },
      select: { amount: true, status: true },
    });
    await tx.shipment.update({
      where: { id: shipmentId },
      data: {
        collectionStatus: collectionStatusFor(amountToCollect.toNumber(), recordedTotal(collections)),
      },
    });
  }

  private async presentShipmentById(shipmentId: number): Promise<Record<string, unknown>> {
    const shipment = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: shipmentInclude,
    });
    if (!shipment) throw notFound('Shipment');
    return presentShipment(shipment);
  }

  /** Validates a collection against what is still owed; a different amount needs a note. */
  private validateCollection(
    collection: CollectionInput,
    amountToCollect: number,
    alreadyCollected: number,
    fallbackNote: string | null | undefined,
  ): void {
    if (amountToCollect <= 0) {
      throw logisticsError(
        409,
        'COLLECTION_NOT_EXPECTED',
        'Nothing to collect',
        'Esta guía no tiene importe a cobrar.',
      );
    }
    if (!Number.isInteger(collection.amount) || collection.amount <= 0) {
      throw logisticsError(
        400,
        'COLLECTION_AMOUNT_INVALID',
        'Invalid amount',
        'El importe cobrado debe ser un entero mayor que 0.',
      );
    }
    const remaining = amountToCollect - alreadyCollected;
    if (collection.amount !== remaining && !collection.note?.trim() && !fallbackNote?.trim()) {
      throw logisticsError(
        400,
        'COLLECTION_NOTE_REQUIRED',
        'Note required',
        'El importe cobrado no coincide con el pendiente; agregá una nota.',
        { expected: remaining, received: collection.amount },
      );
    }
  }

  async recordAttempt(
    shipmentId: number,
    input: RecordAttemptInput,
    actor: LogisticsActor,
  ): Promise<{ replayed: boolean; shipment: Record<string, unknown> }> {
    assertReasonableTime(input.occurredAt);
    if (input.result === DeliveryAttemptResult.FAILED) {
      if (!input.reason) {
        throw logisticsError(400, 'REASON_REQUIRED', 'Reason required', 'Indicá el motivo de la no entrega.');
      }
      if (
        DELIVERY_FAILURE_REASONS_REQUIRING_NOTE.includes(input.reason as DeliveryFailureReasonValue) &&
        !input.note?.trim()
      ) {
        throw logisticsError(400, 'NOTE_REQUIRED', 'Note required', 'Este motivo necesita una nota.');
      }
      if (input.collection) {
        throw logisticsError(
          400,
          'COLLECTION_NOT_ALLOWED',
          'Collection not allowed',
          'No se registra cobro en una entrega fallida.',
        );
      }
    } else if (input.reason) {
      throw logisticsError(400, 'REASON_NOT_ALLOWED', 'Reason not allowed', 'Una entrega exitosa no lleva motivo.');
    }

    const requestHash = operationHash({
      shipmentId,
      result: input.result,
      reason: input.reason ?? null,
      note: input.note ?? null,
      occurredAt: input.occurredAt.toISOString(),
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      collection: input.collection ?? null,
    });
    const routeId = await this.routeIdOfShipment(shipmentId);

    try {
      const replayed = await runInTransaction(this.prisma, async tx => {
        await lockFor(tx, 'logistics-route', routeId);

        const previous = await tx.deliveryAttempt.findUnique({
          where: { clientOperationId: input.clientOperationId },
        });
        if (previous) {
          if (previous.requestHash !== requestHash || previous.shipmentId !== shipmentId) {
            throw operationReused();
          }
          return true;
        }

        const { shipment, alreadyCollected } = await this.loadForUpdate(tx, shipmentId, actor);
        const route = shipment.route as NonNullable<typeof shipment.route>;
        assertRouteOpen(route);
        if (!SHIPMENT_ATTEMPTABLE_STATUSES.includes(shipment.status as ShipmentStatusValue)) {
          throw logisticsError(
            409,
            'SHIPMENT_NOT_ATTEMPTABLE',
            'Shipment not attemptable',
            'Esta guía no admite un nuevo intento.',
            { status: shipment.status },
          );
        }
        const amountToCollect = shipment.amountToCollect.toNumber();
        if (input.collection) {
          this.validateCollection(input.collection, amountToCollect, alreadyCollected, input.note);
        }

        const attempt = await tx.deliveryAttempt.create({
          data: {
            shipmentId,
            routeId,
            result: input.result,
            reason: input.reason ?? null,
            note: input.note?.trim() || null,
            courierId: route.courierId,
            actorUserId: actor.userId,
            actorRole: actor.role,
            occurredAt: input.occurredAt,
            latitude: input.latitude ?? null,
            longitude: input.longitude ?? null,
            clientOperationId: input.clientOperationId,
            requestHash,
          },
        });

        const toStatus =
          input.result === DeliveryAttemptResult.DELIVERED
            ? ShipmentStatus.DELIVERED
            : ShipmentStatus.FAILED;
        await tx.shipment.update({
          where: { id: shipmentId },
          data: {
            status: toStatus,
            ...(toStatus === ShipmentStatus.DELIVERED ? { deliveredAt: input.occurredAt } : {}),
            version: { increment: 1 },
          },
        });

        const audit: AuditEntry[] = [
          {
            entityType: 'SHIPMENT',
            entityId: shipmentId,
            routeId,
            action: input.result === DeliveryAttemptResult.DELIVERED ? 'ATTEMPT_DELIVERED' : 'ATTEMPT_FAILED',
            fromStatus: shipment.status,
            toStatus,
            data: { attemptId: attempt.id, reason: input.reason ?? null },
          },
        ];

        if (input.collection) {
          const collection = await tx.collection.create({
            data: {
              shipmentId,
              routeId,
              attemptId: attempt.id,
              method: input.collection.method,
              amount: new Prisma.Decimal(input.collection.amount),
              currency: shipment.currency,
              note: input.collection.note?.trim() || null,
              recordedBy: actor.userId,
              actorRole: actor.role,
              occurredAt: input.occurredAt,
              // Derived from the attempt id, so the device sends a single operation id.
              clientOperationId: `${input.clientOperationId}:collection`,
              requestHash,
            },
          });
          audit.push({
            entityType: 'SHIPMENT',
            entityId: shipmentId,
            routeId,
            action: 'COLLECTION_RECORDED',
            data: {
              attemptId: attempt.id,
              collectionId: collection.id,
              amount: input.collection.amount,
              method: input.collection.method,
            },
          });
          await this.refreshCollectionStatus(tx, shipmentId, shipment.amountToCollect);
        }

        await writeAudit(tx, actor, audit);
        return false;
      });
      return { replayed, shipment: await this.presentShipmentById(shipmentId) };
    } catch (error) {
      if (isUniqueViolation(error)) throw operationReused();
      throw error;
    }
  }

  async recordCollection(
    shipmentId: number,
    input: RecordCollectionInput,
    actor: LogisticsActor,
  ): Promise<{ replayed: boolean; shipment: Record<string, unknown> }> {
    assertReasonableTime(input.occurredAt);
    const requestHash = operationHash({
      shipmentId,
      amount: input.amount,
      method: input.method,
      note: input.note ?? null,
      occurredAt: input.occurredAt.toISOString(),
    });
    const routeId = await this.routeIdOfShipment(shipmentId);

    try {
      const replayed = await runInTransaction(this.prisma, async tx => {
        await lockFor(tx, 'logistics-route', routeId);
        const previous = await tx.collection.findUnique({
          where: { clientOperationId: input.clientOperationId },
        });
        if (previous) {
          if (previous.requestHash !== requestHash || previous.shipmentId !== shipmentId) {
            throw operationReused();
          }
          return true;
        }

        const { shipment, alreadyCollected } = await this.loadForUpdate(tx, shipmentId, actor);
        assertRouteOpen(shipment.route as NonNullable<typeof shipment.route>);
        if (shipment.status !== ShipmentStatus.DELIVERED) {
          throw logisticsError(
            409,
            'SHIPMENT_NOT_DELIVERED',
            'Shipment not delivered',
            'Solo se registra un cobro de una guía entregada.',
            { status: shipment.status },
          );
        }
        this.validateCollection(input, shipment.amountToCollect.toNumber(), alreadyCollected, null);

        const collection = await tx.collection.create({
          data: {
            shipmentId,
            routeId,
            method: input.method,
            amount: new Prisma.Decimal(input.amount),
            currency: shipment.currency,
            note: input.note?.trim() || null,
            recordedBy: actor.userId,
            actorRole: actor.role,
            occurredAt: input.occurredAt,
            clientOperationId: input.clientOperationId,
            requestHash,
          },
        });
        await this.refreshCollectionStatus(tx, shipmentId, shipment.amountToCollect);
        await writeAudit(tx, actor, [
          {
            entityType: 'SHIPMENT',
            entityId: shipmentId,
            routeId,
            action: 'COLLECTION_RECORDED',
            data: { collectionId: collection.id, amount: input.amount, method: input.method },
          },
        ]);
        return false;
      });
      return { replayed, shipment: await this.presentShipmentById(shipmentId) };
    } catch (error) {
      if (isUniqueViolation(error)) throw operationReused();
      throw error;
    }
  }

  /** A wrong collection is voided with a reason and recorded again; it is never edited. */
  async voidCollection(
    collectionId: number,
    input: { reason: string },
    actor: LogisticsActor,
  ): Promise<Record<string, unknown>> {
    const reason = input.reason.trim();
    const existing = await this.prisma.collection.findUnique({
      where: { id: collectionId },
      select: { routeId: true, shipmentId: true },
    });
    if (!existing) throw notFound('Collection');

    await runInTransaction(this.prisma, async tx => {
      await lockFor(tx, 'logistics-route', existing.routeId);
      const collection = await tx.collection.findUnique({
        where: { id: collectionId },
        include: { route: true, shipment: { select: { amountToCollect: true } } },
      });
      if (!collection) throw notFound('Collection');
      assertRouteAccess(actor, collection.route);
      if (collection.status === CollectionStatus.VOIDED) {
        if (collection.voidReason === reason) return;
        throw logisticsError(
          409,
          'COLLECTION_ALREADY_VOIDED',
          'Already voided',
          'Este cobro ya fue anulado.',
        );
      }
      assertRouteOpen(collection.route);

      await tx.collection.update({
        where: { id: collectionId },
        data: {
          status: CollectionStatus.VOIDED,
          voidedBy: actor.userId,
          voidedAt: new Date(),
          voidReason: reason,
        },
      });
      await this.refreshCollectionStatus(tx, collection.shipmentId, collection.shipment.amountToCollect);
      await writeAudit(tx, actor, [
        {
          entityType: 'SHIPMENT',
          entityId: collection.shipmentId,
          routeId: collection.routeId,
          action: 'COLLECTION_VOIDED',
          data: { collectionId, amount: collection.amount.toNumber() },
        },
      ]);
    });
    return this.presentShipmentById(existing.shipmentId);
  }
}
