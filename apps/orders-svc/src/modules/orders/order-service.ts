import { createHash } from 'node:crypto';

import {
  CourierOfferStatus,
  OrderFulfillmentType,
  OrderStatus,
  OrderType,
  PriceStatus,
  Prisma,
  type OrderOperationalMessage,
  type PrismaClient,
} from '#prisma/client';
import type { OperationalMessageType, PaymentMethod } from '#prisma/client';
import type { Logger } from '@apipedidos/shared';

import {
  HttpError,
  IDEMPOTENCY_TTL_SECONDS,
  type IdempotencyContext,
  ORDER_EVENT_TYPES,
  ORDER_STATUS_VALUES,
  ORDER_STATUS_WORKFLOWS,
  createOutboxEvent,
  type OrderEstimatedDeliveryUpdatedPayload,
  type OrderEstimatedDeliveryUpdaterRole,
  type OutboxEvent as SharedOutboxEvent,
  type RoleName,
} from '@apipedidos/shared';

import type {
  CourierOfferRealtimePayload,
  OrdersGateway,
  OrderRealtimePayload,
} from '../../ws/orders-gateway';
import { selectLeastLoadedCourier, type CourierAssignmentCandidate } from './courier-assignment';
import { initialEstimatedDeliveryAt, isFinalOrderStatus } from './estimated-delivery';
import { requiresAutomaticCourierAssignment } from './order-fulfillment';
import {
  appendOrderItems,
  calculateItemsSubtotal,
  serializeOrderItems,
  type OrderItemInput,
} from './order-items';
import {
  assertPaymentAllowsTransition,
  cashAmountTooLowError,
  derivePaymentStatus,
  paymentEventFields,
  type OrderPaymentStatus,
} from './order-payment';
import {
  acceptedAmountsRequiredError,
  amountsChangedError,
  type AmountChange,
} from './catalog-quote';
import { namespacedIdempotencyKey } from '../../infra/idempotency-store';
import { presentOrder } from './order-presenter';
import {
  decodeOrderListCursor,
  encodeOrderListCursor,
  type OrderListPosition,
} from './order-list-cursor';
import { OrderRepository } from './order-repository';

const canonicalOrderStatuses = ORDER_STATUS_VALUES as readonly OrderStatus[];
const deliveryWorkflow = ORDER_STATUS_WORKFLOWS.DELIVERY as readonly OrderStatus[];
const pickupWorkflow = ORDER_STATUS_WORKFLOWS.PICKUP as readonly OrderStatus[];

const buildWorkflowTransitions = (
  workflow: readonly OrderStatus[],
  cancelableStatuses: readonly OrderStatus[],
  blockedSequentialStatuses: readonly OrderStatus[] = [],
): Record<OrderStatus, OrderStatus[]> => {
  const transitions = {} as Record<OrderStatus, OrderStatus[]>;
  const cancelable = new Set(cancelableStatuses);
  const blockedSequential = new Set(blockedSequentialStatuses);

  for (const status of canonicalOrderStatuses) {
    transitions[status] = [];
  }

  workflow.forEach((status, index) => {
    const nextStatus = workflow[index + 1];
    if (nextStatus && !blockedSequential.has(status)) {
      transitions[status].push(nextStatus);
    }
    if (cancelable.has(status)) {
      transitions[status].push(OrderStatus.CANCELED);
    }
  });

  return transitions;
};

const DELIVERY_ORDER_TRANSITIONS = buildWorkflowTransitions(
  deliveryWorkflow,
  deliveryWorkflow.slice(0, 3),
  deliveryWorkflow.slice(1, 2),
);
const PICKUP_ORDER_TRANSITIONS = buildWorkflowTransitions(
  pickupWorkflow,
  pickupWorkflow.slice(0, 2),
);
const CUSTOM_ORDER_TRANSITIONS = buildWorkflowTransitions(
  deliveryWorkflow,
  deliveryWorkflow.slice(0, 3),
  deliveryWorkflow.slice(0, 2),
);

const ASSIGNMENT_ALLOWED_STATUSES: OrderStatus[] = [deliveryWorkflow[1]];
const ITEMS_UPDATE_ALLOWED_STATUSES: OrderStatus[] = [deliveryWorkflow[0], deliveryWorkflow[1]];
// The payment can change until the order is handed over.
const PAYMENT_UPDATE_ALLOWED_STATUSES: OrderStatus[] = [
  OrderStatus.PLACED,
  OrderStatus.CONFIRMED,
  OrderStatus.ASSIGNED,
];
const AUTO_ASSIGNMENT_LOCK_KEY = 'order-auto-assignment';
const DEFAULT_AUTO_CONFIRMATION_DELAY_MS = 1_000;
const DEFAULT_AUTO_ASSIGNMENT_DELAY_MS = 2_000;
const DEFAULT_COURIER_OFFER_TIMEOUT_MS = 20_000;
const DEFAULT_COURIER_OFFER_ROUND_DELAY_MS = 5_000;
const DEFAULT_COURIER_OFFER_NO_COURIER_RETRY_MS = 10_000;

export interface AutomaticAssignmentTiming {
  confirmationDelayMs: number;
  assignmentDelayMs: number;
  offerTimeoutMs: number;
  roundDelayMs: number;
  noCourierRetryMs: number;
}

export type CourierCandidatesProvider = (
  merchantId: number | null,
) => Promise<CourierAssignmentCandidate[]>;

export type MerchantAutomaticConfirmationProvider = (merchantId: number) => Promise<boolean>;

export type AutomaticAssignmentJobProcessingResult =
  | { outcome: 'completed' }
  | { outcome: 'reschedule'; delayMs: number; round?: number };

const advisoryKey = (orderId: number | string): bigint => {
  const hash = createHash('sha256').update(orderId.toString()).digest('hex');
  const truncated = hash.slice(0, 15);
  return BigInt(`0x${truncated}`);
};

const toCashAmount = (payment?: OrderPaymentInput | null): Prisma.Decimal | null =>
  payment?.method === 'CASH' && payment.cashAmount ? new Prisma.Decimal(payment.cashAmount) : null;

const rethrowAsVersionConflict = (error: unknown): never => {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === 'P2025' || error.code === 'P2034')
  ) {
    throw new HttpError(409, {
      title: 'Version conflict',
      detail: 'Order has been modified, please reload',
    });
  }
  throw error;
};

const formatOrderId = (orderId: number | string): string => orderId.toString();
const formatOrderTotal = (total: Prisma.Decimal | null): string | null => total?.toString() ?? null;

type OrderOutboxEvent = SharedOutboxEvent<Prisma.InputJsonValue>;

export type OrderWithHistory = Prisma.OrderGetPayload<{
  include: {
    statusHistory: {
      orderBy: {
        changedAt: 'asc';
      };
    };
  };
}>;

export type { OrderItemInput } from './order-items';

export interface CreateOrderInput {
  merchantId: number;
  merchantUserId?: number;
  customerId: number;
  autoConfirmOrders: boolean;
  fulfillmentType: OrderFulfillmentType;
  address?: string | null;
  addressReference?: string | null;
  deliveryLocation?: GeoCoordinates | null;
  contactPhone?: string | null;
  items: OrderItemInput[];
  deliveryFee: number;
  payment?: OrderPaymentInput | null;
  currency?: string;
  notes?: string | null;
  createdBy: number;
}

export interface GeoCoordinates {
  latitude: number;
  longitude: number;
}

export interface OrderPaymentInput {
  method: PaymentMethod;
  /** Cash the customer will hand over, so the courier can bring change. */
  cashAmount?: number | null;
}

export interface CustomOrderLocationInput {
  label?: string;
  address?: string;
  latitude: number;
  longitude: number;
}

export interface CustomOrderRequestInput {
  origin: CustomOrderLocationInput & { label: string };
  productDescription: string;
  destination: CustomOrderLocationInput;
  contactPhone: string;
}

export interface CreateCustomOrderInput {
  customerId: number;
  customRequest: CustomOrderRequestInput;
  estimatedDeliveryCost: number;
  payment?: OrderPaymentInput | null;
  currency?: string;
  notes?: string | null;
  createdBy: number;
}

export interface ConfirmCustomPriceInput {
  orderId: number;
  total: number;
  expectedVersion: number;
  actorId: number;
  actorRoles: RoleName[];
  courierId?: number | null;
}

export interface AssignCourierInput {
  orderId: number;
  courierId: number;
  courierUserId: number;
  assignedBy: number;
  expectedVersion: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  actorId: number;
  merchantUserId?: number;
}

export interface UpdateStatusInput {
  orderId: number;
  toStatus: OrderStatus;
  expectedVersion: number;
  actorId: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  courierId?: number | null;
  merchantUserId?: number;
  courierUserId?: number;
}

export interface UpdateEstimatedDeliveryInput {
  orderId: number;
  estimatedDeliveryAt: Date;
  expectedVersion: number;
  actorId: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  courierId?: number | null;
}

export interface AddOrderItemsInput {
  orderId: number;
  expectedVersion: number;
  items: OrderItemInput[];
  actorId: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  /** Total and currency the actor accepted for the order after the addition. */
  acceptedAmounts?: { total?: number; currency?: string };
  requireAcceptedAmounts?: boolean;
  /** New payment declared by the customer together with the addition. */
  payment?: OrderPaymentInput | null;
}

export interface UpdatePaymentInput {
  orderId: number;
  expectedVersion: number;
  actorId: number;
  actorRoles: RoleName[];
  payment: OrderPaymentInput;
}

export interface CourierOfferResponseInput {
  offerId: number;
  actorId: number;
  courierId: number;
}

export interface SendOperationalMessageInput {
  orderId: number;
  senderId: number;
  courierId: number;
  type: OperationalMessageType;
  text: string;
}

export interface ListOperationalMessagesInput {
  orderId: number;
  actorId: number;
  actorRoles: RoleName[];
  limit?: number;
  cursor?: number;
}

export interface OperationalMessagePage {
  messages: OrderOperationalMessage[];
  cursor: number | null;
}

export type OrderListScope = 'active' | 'history' | 'all';

export interface ListOrdersFilters {
  customerId?: number;
  merchantId?: number;
  courierId?: number;
  statuses?: OrderStatus[];
  /** active: not DELIVERED/CANCELED; history: DELIVERED/CANCELED; all: both. */
  scope?: OrderListScope;
  limit?: number;
  /** Opaque cursor from `nextCursor`, or the legacy numeric id of the last order read. */
  cursor?: string;
}

export interface OrderListPage {
  orders: OrderWithHistory[];
  nextCursor: string | null;
  hasMore: boolean;
}

interface OrderForAutomaticAssignment {
  id: number;
  version: number;
  customerId: number;
  merchantId: number | null;
  fulfillmentType: OrderFulfillmentType;
  status: OrderStatus;
  orderType: OrderType;
  items: Prisma.JsonValue;
  total: Prisma.Decimal | null;
  currency: string;
  paymentMethod: PaymentMethod | null;
  cashAmount: Prisma.Decimal | null;
}

const courierOfferWithOrderArgs = Prisma.validator<Prisma.CourierOfferDefaultArgs>()({
  include: {
    order: {
      include: {
        statusHistory: {
          orderBy: { changedAt: 'asc' as const },
        },
      },
    },
  },
});

export type CourierOfferWithOrder = Prisma.CourierOfferGetPayload<typeof courierOfferWithOrderArgs>;

type CourierOfferRecord = Prisma.CourierOfferGetPayload<Prisma.CourierOfferDefaultArgs>;

const defaultAutomaticAssignmentTiming: AutomaticAssignmentTiming = {
  confirmationDelayMs: DEFAULT_AUTO_CONFIRMATION_DELAY_MS,
  assignmentDelayMs: DEFAULT_AUTO_ASSIGNMENT_DELAY_MS,
  offerTimeoutMs: DEFAULT_COURIER_OFFER_TIMEOUT_MS,
  roundDelayMs: DEFAULT_COURIER_OFFER_ROUND_DELAY_MS,
  noCourierRetryMs: DEFAULT_COURIER_OFFER_NO_COURIER_RETRY_MS,
};

export class OrderService {
  private readonly automaticAssignmentTiming: AutomaticAssignmentTiming;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly gateway: OrdersGateway,
    automaticAssignmentTiming: Partial<AutomaticAssignmentTiming> = {},
    private readonly loadOperationalCourierCandidates?: CourierCandidatesProvider,
    private readonly loadMerchantAutomaticConfirmation?: MerchantAutomaticConfirmationProvider,
  ) {
    this.automaticAssignmentTiming = {
      ...defaultAutomaticAssignmentTiming,
      ...automaticAssignmentTiming,
    };
    this.repository = new OrderRepository(prisma);
  }

  private readonly repository: OrderRepository;

  private async persistOutboxEvent(
    tx: Prisma.TransactionClient,
    event: OrderOutboxEvent,
  ): Promise<void> {
    await tx.outboxEvent.create({
      data: {
        aggregateId: event.aggregateId,
        type: event.type,
        payload: event.payload,
        status: event.status,
        createdAt: new Date(event.createdAt),
        processedAt: event.processedAt ? new Date(event.processedAt) : null,
        retries: event.retries,
        error: null,
      },
    });
  }

  private async enqueueAutomaticAssignment(
    tx: Prisma.TransactionClient,
    orderId: number,
    changedBy: number,
    nextAttemptAt: Date,
  ): Promise<void> {
    await tx.automaticAssignmentJob.upsert({
      where: { orderId },
      create: {
        orderId,
        changedBy,
        nextAttemptAt,
        round: 1,
      },
      update: {
        changedBy,
        nextAttemptAt,
        round: 1,
        attempts: 0,
        lockedAt: null,
        lockToken: null,
        lastError: null,
      },
    });
  }

  private async selectCourierForOffer(
    tx: Prisma.TransactionClient,
    candidates: CourierAssignmentCandidate[],
  ): Promise<CourierAssignmentCandidate> {
    const assignmentCounts = await this.repository.countActiveAssignmentsByCourierIds(
      candidates.map(candidate => candidate.id),
      tx,
    );
    const courier = selectLeastLoadedCourier(candidates, assignmentCounts);

    if (!courier) {
      throw new HttpError(409, {
        title: 'No couriers available',
        detail: 'No eligible courier is available for this offer attempt',
      });
    }

    return courier;
  }

  private async automaticallyAssignOrder(
    tx: Prisma.TransactionClient,
    order: OrderForAutomaticAssignment,
    courier: CourierAssignmentCandidate,
    assignedBy: number,
    offerId?: number,
  ): Promise<void> {
    await this.repository.updateByIdAndVersion(
      order.id,
      order.version,
      {
        courierId: courier.id,
        status: OrderStatus.ASSIGNED,
        version: { increment: 1 },
        statusHistory: {
          create: {
            fromStatus: order.status,
            toStatus: OrderStatus.ASSIGNED,
            changedBy: assignedBy,
            metadata: {
              automatic: true,
              merchantFavorite: courier.isFavorite === true,
              ...(offerId ? { offerId } : {}),
            },
          },
        },
      },
      tx,
    );

    const assignedOutbox = createOutboxEvent<Prisma.InputJsonValue>(
      ORDER_EVENT_TYPES.ORDER_ASSIGNED,
      formatOrderId(order.id),
      {
        orderId: formatOrderId(order.id),
        courierId: courier.id,
        courierUserId: courier.userId,
        customerId: order.customerId,
        merchantId: order.merchantId,
        orderType: order.orderType,
        fulfillmentType: order.fulfillmentType,
        items: order.items as Prisma.InputJsonValue,
        total: formatOrderTotal(order.total),
        ...paymentEventFields(order),
        currency: order.currency,
        assignedBy,
        automatic: true,
        merchantFavorite: courier.isFavorite === true,
        ...(offerId ? { offerId } : {}),
        assignedAt: new Date().toISOString(),
      },
    );

    await this.persistOutboxEvent(tx, assignedOutbox);
    await tx.automaticAssignmentJob.deleteMany({ where: { orderId: order.id } });
    this.logger.info({ orderId: order.id, courierId: courier.id }, 'Order automatically assigned');
  }

  private async persistOfferCreatedEvent(
    tx: Prisma.TransactionClient,
    offer: CourierOfferRecord,
    order: OrderForAutomaticAssignment,
  ): Promise<void> {
    const event = createOutboxEvent<Prisma.InputJsonValue>(
      ORDER_EVENT_TYPES.ORDER_OFFER_CREATED,
      formatOrderId(order.id),
      {
        offerId: offer.id,
        orderId: formatOrderId(order.id),
        courierId: offer.courierId,
        courierUserId: offer.courierUserId,
        round: offer.round,
        sequence: offer.sequence,
        merchantFavorite: offer.merchantFavorite,
        status: offer.status,
        offeredAt: offer.offeredAt.toISOString(),
        expiresAt: offer.expiresAt.toISOString(),
        customerId: order.customerId,
        merchantId: order.merchantId,
        orderType: order.orderType,
        fulfillmentType: order.fulfillmentType,
        items: order.items as Prisma.InputJsonValue,
        total: formatOrderTotal(order.total),
        ...paymentEventFields(order),
        currency: order.currency,
      },
    );

    await this.persistOutboxEvent(tx, event);
  }

  private async persistOfferClosedEvent(
    tx: Prisma.TransactionClient,
    offer: CourierOfferRecord,
  ): Promise<void> {
    const event = createOutboxEvent<Prisma.InputJsonValue>(
      ORDER_EVENT_TYPES.ORDER_OFFER_CLOSED,
      formatOrderId(offer.orderId),
      {
        offerId: offer.id,
        orderId: formatOrderId(offer.orderId),
        courierId: offer.courierId,
        courierUserId: offer.courierUserId,
        status: offer.status,
        respondedAt: offer.respondedAt?.toISOString() ?? null,
      },
    );

    await this.persistOutboxEvent(tx, event);
  }

  private async cancelPendingOffers(
    tx: Prisma.TransactionClient,
    orderId: number,
    respondedAt: Date,
  ): Promise<CourierOfferRecord[]> {
    const pending = await tx.courierOffer.findMany({
      where: { orderId, status: CourierOfferStatus.PENDING },
    });

    const cancelled: CourierOfferRecord[] = [];
    for (const offer of pending) {
      const closed = await tx.courierOffer.update({
        where: { id: offer.id },
        data: {
          status: CourierOfferStatus.CANCELLED,
          respondedAt,
        },
      });
      await this.persistOfferClosedEvent(tx, closed);
      cancelled.push(closed);
    }

    return cancelled;
  }

  private async confirmOrderForAutomaticAssignment(
    orderId: number,
    changedBy: number,
  ): Promise<'confirmed' | 'ready' | 'stopped'> {
    try {
      return await this.prisma.$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order || order.courierId !== null) {
            return 'stopped';
          }
          if (order.status === OrderStatus.CONFIRMED) {
            return 'ready';
          }
          if (order.status !== OrderStatus.PLACED) {
            return 'stopped';
          }

          await this.repository.updateByIdAndVersion(
            order.id,
            order.version,
            {
              status: OrderStatus.CONFIRMED,
              version: { increment: 1 },
              statusHistory: {
                create: {
                  fromStatus: OrderStatus.PLACED,
                  toStatus: OrderStatus.CONFIRMED,
                  changedBy,
                  metadata: { automatic: true },
                },
              },
            },
            tx,
          );

          const confirmedOutbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_STATUS_CHANGED,
            formatOrderId(order.id),
            {
              orderId: formatOrderId(order.id),
              fromStatus: OrderStatus.PLACED,
              toStatus: OrderStatus.CONFIRMED,
              changedBy,
              changedAt: new Date().toISOString(),
              customerId: order.customerId,
              merchantId: order.merchantId,
              courierId: null,
              orderType: order.orderType,
              fulfillmentType: order.fulfillmentType,
              items: order.items as Prisma.InputJsonValue,
              total: formatOrderTotal(order.total),
              ...paymentEventFields(order),
              currency: order.currency,
              automatic: true,
            },
          );

          await this.persistOutboxEvent(tx, confirmedOutbox);
          return 'confirmed';
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        const currentOrder = await this.repository.findById(orderId);
        return currentOrder?.status === OrderStatus.CONFIRMED && currentOrder.courierId === null
          ? 'ready'
          : 'stopped';
      }
      throw error;
    }
  }

  private async expirePendingCourierOffer(
    orderId: number,
  ): Promise<
    | { outcome: 'none' }
    | { outcome: 'waiting'; delayMs: number }
    | { outcome: 'expired'; offer: CourierOfferRecord }
    | { outcome: 'stopped'; offers: CourierOfferRecord[] }
  > {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

      const order = await this.repository.findById(orderId, tx);
      const now = new Date();
      if (!order || order.status !== OrderStatus.CONFIRMED || order.courierId !== null) {
        const offers = await this.cancelPendingOffers(tx, orderId, now);
        return { outcome: 'stopped' as const, offers };
      }

      const pending = await tx.courierOffer.findFirst({
        where: { orderId, status: CourierOfferStatus.PENDING },
        orderBy: { offeredAt: 'desc' },
      });
      if (!pending) {
        return { outcome: 'none' as const };
      }

      const remainingMs = pending.expiresAt.getTime() - now.getTime();
      if (remainingMs > 0) {
        return { outcome: 'waiting' as const, delayMs: remainingMs };
      }

      const expired = await tx.courierOffer.update({
        where: { id: pending.id },
        data: {
          status: CourierOfferStatus.EXPIRED,
          respondedAt: now,
        },
      });
      await this.persistOfferClosedEvent(tx, expired);
      return { outcome: 'expired' as const, offer: expired };
    });
  }

  private async createCourierOffer(
    orderId: number,
    round: number,
    candidates: CourierAssignmentCandidate[],
  ): Promise<
    | { outcome: 'created'; offer: CourierOfferRecord }
    | { outcome: 'waiting'; delayMs: number }
    | { outcome: 'busy' }
    | { outcome: 'exhausted' }
    | { outcome: 'stopped' }
  > {
    return this.prisma.$transaction(
      async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

        const order = await this.repository.findById(orderId, tx);
        if (!order || order.status !== OrderStatus.CONFIRMED || order.courierId !== null) {
          return { outcome: 'stopped' as const };
        }

        const pending = await tx.courierOffer.findFirst({
          where: { orderId, status: CourierOfferStatus.PENDING },
          orderBy: { offeredAt: 'desc' },
        });
        if (pending) {
          return {
            outcome: 'waiting' as const,
            delayMs: Math.max(1, pending.expiresAt.getTime() - Date.now()),
          };
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(AUTO_ASSIGNMENT_LOCK_KEY)})`;

        if (round > 2) {
          await tx.courierOffer.deleteMany({
            where: {
              orderId,
              round: { lt: round - 1 },
            },
          });
        }

        const previousOffers = await tx.courierOffer.findMany({
          where: { orderId, round },
          select: { courierId: true, sequence: true },
        });
        const alreadyOffered = new Set(previousOffers.map(offer => offer.courierId));
        const eligibleCandidates = candidates.filter(
          candidate => !alreadyOffered.has(candidate.id),
        );
        if (eligibleCandidates.length === 0) {
          return { outcome: 'exhausted' as const };
        }

        const busyCouriers = await tx.courierOffer.findMany({
          where: {
            courierId: { in: eligibleCandidates.map(candidate => candidate.id) },
            status: CourierOfferStatus.PENDING,
          },
          select: { courierId: true },
        });
        const busyCourierIds = new Set(busyCouriers.map(offer => offer.courierId));
        const availableCandidates = eligibleCandidates.filter(
          candidate => !busyCourierIds.has(candidate.id),
        );
        if (availableCandidates.length === 0) {
          return { outcome: 'busy' as const };
        }

        const courier = await this.selectCourierForOffer(tx, availableCandidates);
        const offeredAt = new Date();
        const expiresAt = new Date(
          offeredAt.getTime() + this.automaticAssignmentTiming.offerTimeoutMs,
        );
        const sequence =
          previousOffers.reduce((maximum, offer) => Math.max(maximum, offer.sequence), 0) + 1;
        const offer = await tx.courierOffer.create({
          data: {
            orderId,
            courierId: courier.id,
            courierUserId: courier.userId,
            round,
            sequence,
            merchantFavorite: courier.isFavorite === true,
            offeredAt,
            expiresAt,
          },
        });
        await this.persistOfferCreatedEvent(tx, offer, order);
        return { outcome: 'created' as const, offer };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }

  async processAutomaticAssignmentJob(
    orderId: number,
    changedBy: number,
    round = 1,
  ): Promise<AutomaticAssignmentJobProcessingResult> {
    if (!this.loadOperationalCourierCandidates) {
      throw new Error('Operational courier provider is required for automatic assignment');
    }

    const confirmation = await this.confirmOrderForAutomaticAssignment(orderId, changedBy);
    if (confirmation === 'stopped') {
      const pending = await this.expirePendingCourierOffer(orderId);
      if (pending.outcome === 'stopped') {
        for (const offer of pending.offers) {
          this.publishCourierOfferClosed(offer);
        }
      }
      this.logger.info(
        { orderId },
        'Persistent automatic assignment job completed without changes',
      );
      return { outcome: 'completed' };
    }

    if (confirmation === 'confirmed') {
      const confirmedOrder = await this.getOrderByIdOrThrow(orderId);
      this.publishRealtimeSnapshot(confirmedOrder, 'order.updated');
      this.logger.info({ orderId }, 'Order automatically confirmed by persistent worker');
      return {
        outcome: 'reschedule',
        delayMs: this.automaticAssignmentTiming.assignmentDelayMs,
      };
    }

    const pending = await this.expirePendingCourierOffer(orderId);
    if (pending.outcome === 'waiting') {
      return { outcome: 'reschedule', delayMs: pending.delayMs };
    }
    if (pending.outcome === 'stopped') {
      for (const offer of pending.offers) {
        this.publishCourierOfferClosed(offer);
      }
      return { outcome: 'completed' };
    }
    if (pending.outcome === 'expired') {
      this.publishCourierOfferClosed(pending.offer);
    }

    const order = await this.getOrderByIdOrThrow(orderId);
    const candidates = await this.loadOperationalCourierCandidates(order.merchantId);
    if (candidates.length === 0) {
      this.logger.info(
        { orderId, round },
        'No operational courier available; offer cycle will retry',
      );
      return {
        outcome: 'reschedule',
        delayMs: this.automaticAssignmentTiming.noCourierRetryMs,
      };
    }

    const result = await this.createCourierOffer(orderId, round, candidates);
    if (result.outcome === 'stopped') {
      return { outcome: 'completed' };
    }
    if (result.outcome === 'waiting') {
      return { outcome: 'reschedule', delayMs: result.delayMs };
    }
    if (result.outcome === 'busy') {
      return {
        outcome: 'reschedule',
        delayMs: this.automaticAssignmentTiming.noCourierRetryMs,
      };
    }
    if (result.outcome === 'exhausted') {
      this.logger.info({ orderId, round }, 'Courier offer round exhausted; starting a new round');
      return {
        outcome: 'reschedule',
        delayMs: this.automaticAssignmentTiming.roundDelayMs,
        round: round + 1,
      };
    }

    this.publishCourierOfferCreated(result.offer, order);
    this.logger.info(
      {
        orderId,
        offerId: result.offer.id,
        courierId: result.offer.courierId,
        round,
      },
      'Courier offer created',
    );
    return {
      outcome: 'reschedule',
      delayMs: Math.max(1, result.offer.expiresAt.getTime() - Date.now()),
    };
  }

  async getCurrentCourierOffer(courierId: number): Promise<CourierOfferWithOrder | null> {
    return this.prisma.courierOffer.findFirst({
      where: {
        courierId,
        status: CourierOfferStatus.PENDING,
        expiresAt: { gt: new Date() },
        order: {
          status: OrderStatus.CONFIRMED,
          courierId: null,
        },
      },
      orderBy: { offeredAt: 'desc' },
      include: courierOfferWithOrderArgs.include,
    });
  }

  async sendOperationalMessage(
    input: SendOperationalMessageInput,
  ): Promise<Prisma.OrderOperationalMessageGetPayload<Prisma.OrderOperationalMessageDefaultArgs>> {
    const text = input.text.trim();
    if (!text || text.length > 300) {
      throw new HttpError(400, {
        title: 'Invalid message',
        detail: 'Message text must contain between 1 and 300 characters',
      });
    }

    const message = await this.prisma.$transaction(
      async tx => {
        const order = await this.repository.findById(input.orderId, tx);
        if (!order) {
          throw new HttpError(404, {
            title: 'Order not found',
            detail: 'Order does not exist',
          });
        }

        if (order.courierId !== input.courierId) {
          throw new HttpError(403, {
            title: 'Forbidden',
            detail: 'Only the courier assigned to the order can send messages',
          });
        }

        if (![OrderStatus.ASSIGNED, OrderStatus.PICKED_UP].includes(order.status)) {
          throw new HttpError(409, {
            title: 'Message cannot be sent',
            detail: 'Operational messages can only be sent for active deliveries',
          });
        }

        const message = await tx.orderOperationalMessage.create({
          data: {
            orderId: input.orderId,
            senderId: input.senderId,
            courierId: input.courierId,
            type: input.type,
            text,
          },
        });

        const outbox = createOutboxEvent<Prisma.InputJsonValue>(
          ORDER_EVENT_TYPES.ORDER_OPERATIONAL_MESSAGE_CREATED,
          formatOrderId(order.id),
          {
            orderId: formatOrderId(order.id),
            messageId: message.id,
            customerId: order.customerId,
            courierId: input.courierId,
            senderId: input.senderId,
            messageType: input.type,
            text: message.text,
            createdAt: message.createdAt.toISOString(),
          },
        );
        await this.persistOutboxEvent(tx, outbox);

        return message;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      },
    );

    this.logger.info(
      {
        orderId: input.orderId,
        messageId: message.id,
        courierId: input.courierId,
        type: input.type,
      },
      'Operational order message created',
    );

    return message;
  }

  async listOperationalMessages(
    input: ListOperationalMessagesInput,
  ): Promise<OperationalMessagePage> {
    const order = await this.repository.findById(input.orderId);
    if (!order) {
      throw new HttpError(404, {
        title: 'Order not found',
        detail: 'Order does not exist',
      });
    }

    if (!input.actorRoles.includes('CUSTOMER') || order.customerId !== input.actorId) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Only the customer who owns the order can view its messages',
      });
    }

    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    if (input.cursor !== undefined) {
      const cursorMessage = await this.repository.findOperationalMessageById(
        input.orderId,
        input.cursor,
      );
      if (!cursorMessage) {
        throw new HttpError(400, {
          title: 'Invalid cursor',
          detail: 'Message cursor does not belong to this order',
        });
      }
    }

    const messages = await this.repository.listOperationalMessages(input.orderId, {
      // Fetch one extra row so the response can expose a cursor only when another page exists.
      take: limit + 1,
      cursor: input.cursor,
    });
    const hasNextPage = messages.length > limit;
    const page = hasNextPage ? messages.slice(0, limit) : messages;
    const nextCursor = hasNextPage ? (page[page.length - 1]?.id ?? null) : null;

    return {
      messages: page,
      cursor: nextCursor,
    };
  }

  async acceptCourierOffer(input: CourierOfferResponseInput): Promise<OrderWithHistory> {
    const reference = await this.prisma.courierOffer.findUnique({
      where: { id: input.offerId },
      select: { orderId: true },
    });
    if (!reference) {
      throw new HttpError(404, {
        title: 'Courier offer not found',
        detail: 'Courier offer does not exist',
        extensions: { code: 'OFFER_NOT_FOUND' },
      });
    }

    let acceptedOffer: CourierOfferRecord | undefined;
    let assignmentCreated = false;
    try {
      await this.prisma.$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(reference.orderId)})`;

          const offer = await tx.courierOffer.findUnique({ where: { id: input.offerId } });
          if (!offer) {
            throw new HttpError(404, {
              title: 'Courier offer not found',
              detail: 'Courier offer does not exist',
              extensions: { code: 'OFFER_NOT_FOUND' },
            });
          }
          this.ensureCourierOwnsOffer(offer, input.courierId);

          const order = await this.repository.findById(offer.orderId, tx);
          if (
            offer.status === CourierOfferStatus.ACCEPTED &&
            order?.status === OrderStatus.ASSIGNED &&
            order.courierId === input.courierId
          ) {
            acceptedOffer = offer;
            return;
          }

          this.ensureOfferIsPending(offer);
          if (offer.expiresAt.getTime() <= Date.now()) {
            throw new HttpError(409, {
              title: 'Courier offer expired',
              detail: 'The response window for this courier offer has expired',
              extensions: { code: 'OFFER_EXPIRED', expiresAt: offer.expiresAt.toISOString() },
            });
          }
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }
          if (order.courierId !== null || order.status === OrderStatus.ASSIGNED) {
            throw new HttpError(409, {
              title: 'Order already assigned',
              detail: 'Another courier already accepted this order',
              extensions: { code: 'ORDER_ALREADY_ASSIGNED' },
            });
          }
          if (order.status !== OrderStatus.CONFIRMED) {
            throw new HttpError(409, {
              title: 'Order cannot be assigned',
              detail: `Order status ${order.status} does not allow accepting courier offers`,
              extensions: { code: 'ORDER_NOT_ASSIGNABLE' },
            });
          }

          const respondedAt = new Date();
          acceptedOffer = await tx.courierOffer.update({
            where: { id: offer.id },
            data: {
              status: CourierOfferStatus.ACCEPTED,
              respondedAt,
            },
          });
          await this.persistOfferClosedEvent(tx, acceptedOffer);
          await this.automaticallyAssignOrder(
            tx,
            order,
            {
              id: offer.courierId,
              userId: offer.courierUserId,
              isFavorite: offer.merchantFavorite,
            },
            input.actorId,
            offer.id,
          );
          assignmentCreated = true;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2025' || error.code === 'P2034')
      ) {
        throw new HttpError(409, {
          title: 'Courier offer acceptance conflict',
          detail: 'The order changed while the courier offer was being accepted',
          extensions: { code: 'OFFER_ACCEPT_CONFLICT' },
        });
      }
      throw error;
    }

    if (assignmentCreated && acceptedOffer) {
      this.publishCourierOfferClosed(acceptedOffer);
    }
    const order = await this.getOrderByIdOrThrow(reference.orderId);
    if (assignmentCreated) {
      this.publishRealtimeSnapshot(order, 'order.assigned');
    }
    return order;
  }

  async rejectCourierOffer(input: CourierOfferResponseInput): Promise<CourierOfferRecord> {
    const reference = await this.prisma.courierOffer.findUnique({
      where: { id: input.offerId },
      select: { orderId: true },
    });
    if (!reference) {
      throw new HttpError(404, {
        title: 'Courier offer not found',
        detail: 'Courier offer does not exist',
        extensions: { code: 'OFFER_NOT_FOUND' },
      });
    }

    let rejectedOffer: CourierOfferRecord | undefined;
    let rejectionCreated = false;
    await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(reference.orderId)})`;

      const offer = await tx.courierOffer.findUnique({ where: { id: input.offerId } });
      if (!offer) {
        throw new HttpError(404, {
          title: 'Courier offer not found',
          detail: 'Courier offer does not exist',
          extensions: { code: 'OFFER_NOT_FOUND' },
        });
      }
      this.ensureCourierOwnsOffer(offer, input.courierId);
      if (offer.status === CourierOfferStatus.REJECTED) {
        rejectedOffer = offer;
        return;
      }

      this.ensureOfferIsPending(offer);
      if (offer.expiresAt.getTime() <= Date.now()) {
        throw new HttpError(409, {
          title: 'Courier offer expired',
          detail: 'The response window for this courier offer has expired',
          extensions: { code: 'OFFER_EXPIRED', expiresAt: offer.expiresAt.toISOString() },
        });
      }

      const respondedAt = new Date();
      rejectedOffer = await tx.courierOffer.update({
        where: { id: offer.id },
        data: {
          status: CourierOfferStatus.REJECTED,
          respondedAt,
        },
      });
      await this.persistOfferClosedEvent(tx, rejectedOffer);
      rejectionCreated = true;
      await tx.automaticAssignmentJob.upsert({
        where: { orderId: offer.orderId },
        create: {
          orderId: offer.orderId,
          changedBy: input.actorId,
          nextAttemptAt: respondedAt,
          round: offer.round,
        },
        update: {
          changedBy: input.actorId,
          nextAttemptAt: respondedAt,
          round: offer.round,
          attempts: 0,
          lockedAt: null,
          lockToken: null,
          lastError: null,
        },
      });
    });

    if (!rejectedOffer) {
      throw new Error('Courier offer rejection completed without an offer result');
    }
    if (rejectionCreated) {
      this.publishCourierOfferClosed(rejectedOffer);
    }
    return rejectedOffer;
  }

  private ensureCourierOwnsOffer(
    offer: Pick<CourierOfferRecord, 'courierId'>,
    courierId: number,
  ): void {
    if (offer.courierId !== courierId) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Courier offer belongs to another courier',
        extensions: { code: 'OFFER_NOT_OWNED' },
      });
    }
  }

  private ensureOfferIsPending(offer: Pick<CourierOfferRecord, 'status' | 'expiresAt'>): void {
    if (offer.status === CourierOfferStatus.PENDING) {
      return;
    }

    const code =
      offer.status === CourierOfferStatus.EXPIRED ? 'OFFER_EXPIRED' : 'OFFER_NOT_PENDING';
    throw new HttpError(409, {
      title: 'Courier offer is closed',
      detail: `Courier offer is already ${offer.status.toLowerCase()}`,
      extensions: { code, expiresAt: offer.expiresAt.toISOString() },
    });
  }

  async recoverAutomaticAssignmentJobs(limit = 100): Promise<number> {
    const recoverableOrders = await this.prisma.order.findMany({
      where: {
        courierId: null,
        fulfillmentType: OrderFulfillmentType.DELIVERY,
        automaticAssignmentJob: null,
        OR: [
          { status: OrderStatus.CONFIRMED },
          { status: OrderStatus.PLACED, automaticConfirmationEnabled: true },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        id: true,
        customerId: true,
        statusHistory: {
          orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { changedBy: true },
        },
        courierOffers: {
          orderBy: [{ round: 'desc' }, { sequence: 'desc' }],
          take: 1,
          select: { round: true },
        },
      },
    });

    const recovered = recoverableOrders.map(order => ({
      orderId: order.id,
      changedBy: order.statusHistory[0]?.changedBy ?? order.customerId,
      nextAttemptAt: new Date(),
      round: order.courierOffers[0]?.round ?? 1,
    }));

    if (recovered.length > 0) {
      await this.prisma.automaticAssignmentJob.createMany({
        data: recovered,
        skipDuplicates: true,
      });
    }

    const remaining = Math.max(0, limit - recovered.length);
    if (remaining === 0 || !this.loadMerchantAutomaticConfirmation) {
      return recovered.length;
    }

    const legacyCatalogOrders = await this.prisma.order.findMany({
      where: {
        courierId: null,
        fulfillmentType: OrderFulfillmentType.DELIVERY,
        orderType: OrderType.CATALOG,
        status: OrderStatus.PLACED,
        automaticConfirmationEnabled: null,
        automaticAssignmentJob: null,
        merchantId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
      take: remaining,
      select: {
        id: true,
        customerId: true,
        merchantId: true,
        statusHistory: {
          orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { changedBy: true },
        },
        courierOffers: {
          orderBy: [{ round: 'desc' }, { sequence: 'desc' }],
          take: 1,
          select: { round: true },
        },
      },
    });

    const automaticConfirmationByMerchant = new Map<number, boolean>();
    for (const merchantId of new Set(
      legacyCatalogOrders.flatMap(order => (order.merchantId === null ? [] : [order.merchantId])),
    )) {
      automaticConfirmationByMerchant.set(
        merchantId,
        await this.loadMerchantAutomaticConfirmation(merchantId),
      );
    }

    let recoveredLegacyOrders = 0;
    for (const order of legacyCatalogOrders) {
      if (order.merchantId === null) {
        continue;
      }

      const enabled = automaticConfirmationByMerchant.get(order.merchantId) === true;
      await this.prisma.$transaction(async tx => {
        await tx.order.updateMany({
          where: { id: order.id, automaticConfirmationEnabled: null },
          data: { automaticConfirmationEnabled: enabled },
        });

        if (enabled) {
          await tx.automaticAssignmentJob.createMany({
            data: [
              {
                orderId: order.id,
                changedBy: order.statusHistory[0]?.changedBy ?? order.customerId,
                nextAttemptAt: new Date(),
                round: order.courierOffers[0]?.round ?? 1,
              },
            ],
            skipDuplicates: true,
          });
          recoveredLegacyOrders += 1;
        }
      });
    }

    return recovered.length + recoveredLegacyOrders;
  }

  private async persistCreatedOrderResponse(
    tx: Prisma.TransactionClient,
    order: OrderWithHistory,
    context: IdempotencyContext,
  ): Promise<void> {
    // Commit the order, outbox and replay response together, even if the process dies
    // before Express sends the response or Redis is repopulated.
    const saved = await tx.idempotencyKey.updateMany({
      where: {
        key: namespacedIdempotencyKey(context.key),
        statusCode: 0,
        requestHash: `pending:${context.lockToken}`,
      },
      data: {
        requestHash: context.requestHash,
        responseBody: JSON.stringify(presentOrder(order)),
        responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
        isBase64Encoded: false,
        statusCode: 201,
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_SECONDS * 1000),
      },
    });
    if (saved.count !== 1) throw new HttpError(409, { title: 'Idempotency reservation lost' });
  }

  async createOrder(
    input: CreateOrderInput,
    idempotency?: IdempotencyContext,
  ): Promise<OrderWithHistory> {
    const deliveryFee = new Prisma.Decimal(input.deliveryFee);
    const total = calculateItemsSubtotal(input.items).add(deliveryFee);
    const cashAmount = toCashAmount(input.payment);
    if (cashAmount && cashAmount.lessThan(total)) {
      throw cashAmountTooLowError(total);
    }
    const serializedItems = serializeOrderItems(input.items);
    const automaticAssignmentRequired = requiresAutomaticCourierAssignment(input.fulfillmentType);
    const createdAt = new Date();
    const estimatedDeliveryAt = initialEstimatedDeliveryAt(createdAt);

    let committedOrder: OrderWithHistory | undefined;
    const orderId = await this.prisma.$transaction(
      async tx => {
        const order = await this.repository.create(
          {
            customerId: input.customerId,
            merchantId: input.merchantId,
            courierId: null,
            fulfillmentType: input.fulfillmentType,
            status: OrderStatus.PLACED,
            items: serializedItems,
            total,
            deliveryFee,
            paymentMethod: input.payment?.method ?? null,
            cashAmount,
            currency: input.currency ?? 'PYG',
            address: input.address ?? null,
            addressReference: input.addressReference ?? null,
            deliveryLatitude: input.deliveryLocation?.latitude ?? null,
            deliveryLongitude: input.deliveryLocation?.longitude ?? null,
            contactPhone: input.contactPhone ?? null,
            notes: input.notes ?? null,
            createdAt,
            estimatedDeliveryAt,
            automaticConfirmationEnabled: input.autoConfirmOrders,
            statusHistory: {
              create: {
                fromStatus: null,
                toStatus: OrderStatus.PLACED,
                changedBy: input.createdBy,
              },
            },
          },
          tx,
        );

        const outbox = createOutboxEvent<Prisma.InputJsonValue>(
          ORDER_EVENT_TYPES.ORDER_CREATED,
          formatOrderId(order.id),
          {
            orderId: formatOrderId(order.id),
            customerId: order.customerId,
            merchantId: order.merchantId,
            ...(input.merchantUserId ? { merchantUserId: input.merchantUserId } : {}),
            status: order.status,
            fulfillmentType: order.fulfillmentType,
            items: serializedItems,
            orderType: order.orderType,
            total: total.toString(),
            deliveryFee: deliveryFee.toString(),
            ...paymentEventFields({
              paymentMethod: input.payment?.method ?? null,
              cashAmount,
              total,
            }),
            currency: order.currency,
            address: order.address,
            estimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
            createdAt: order.createdAt.toISOString(),
          },
        );

        await this.persistOutboxEvent(tx, outbox);

        if (automaticAssignmentRequired && input.autoConfirmOrders) {
          await this.enqueueAutomaticAssignment(
            tx,
            order.id,
            input.createdBy,
            new Date(Date.now() + this.automaticAssignmentTiming.confirmationDelayMs),
          );
        }

        this.logger.info(
          { orderId: order.id, fulfillmentType: order.fulfillmentType },
          automaticAssignmentRequired
            ? input.autoConfirmOrders
              ? 'Order created with delayed automatic confirmation and courier offers'
              : 'Order created awaiting merchant preparation confirmation'
            : 'Order created without courier assignment',
        );
        if (idempotency) {
          committedOrder = (await this.repository.findDetailedById(
            order.id,
            tx,
          )) as OrderWithHistory;
          await this.persistCreatedOrderResponse(tx, committedOrder, idempotency);
        }
        return order.id;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    const order = committedOrder ?? (await this.getOrderByIdOrThrow(orderId));
    this.publishRealtimeSnapshot(order, 'order.created');
    return order;
  }

  async createCustomOrder(
    input: CreateCustomOrderInput,
    idempotency?: IdempotencyContext,
  ): Promise<OrderWithHistory> {
    const customRequest = input.customRequest as unknown as Prisma.InputJsonValue;
    const estimatedDeliveryCost = new Prisma.Decimal(input.estimatedDeliveryCost);
    const createdAt = new Date();
    const estimatedDeliveryAt = initialEstimatedDeliveryAt(createdAt);

    let committedOrder: OrderWithHistory | undefined;
    const orderId = await this.prisma.$transaction(
      async tx => {
        const order = await this.repository.create(
          {
            customerId: input.customerId,
            merchantId: null,
            courierId: null,
            orderType: OrderType.CUSTOM,
            fulfillmentType: OrderFulfillmentType.DELIVERY,
            status: OrderStatus.PLACED,
            items: [],
            total: null,
            currency: input.currency ?? 'PYG',
            address: input.customRequest.destination.address ?? null,
            notes: input.notes ?? null,
            customRequest,
            estimatedDeliveryCost,
            paymentMethod: input.payment?.method ?? null,
            cashAmount: toCashAmount(input.payment),
            contactPhone: input.customRequest.contactPhone,
            createdAt,
            estimatedDeliveryAt,
            priceStatus: PriceStatus.PENDING,
            automaticConfirmationEnabled: true,
            statusHistory: {
              create: {
                fromStatus: null,
                toStatus: OrderStatus.PLACED,
                changedBy: input.createdBy,
              },
            },
          },
          tx,
        );

        const createdOutbox = createOutboxEvent<Prisma.InputJsonValue>(
          ORDER_EVENT_TYPES.ORDER_CREATED,
          formatOrderId(order.id),
          {
            orderId: formatOrderId(order.id),
            orderType: order.orderType,
            customerId: order.customerId,
            merchantId: null,
            status: order.status,
            fulfillmentType: order.fulfillmentType,
            items: [],
            total: null,
            estimatedDeliveryCost: estimatedDeliveryCost.toString(),
            estimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
            priceStatus: order.priceStatus,
            ...paymentEventFields({
              paymentMethod: input.payment?.method ?? null,
              cashAmount: toCashAmount(input.payment),
              total: null,
            }),
            currency: order.currency,
            address: order.address,
            customRequest,
            createdAt: order.createdAt.toISOString(),
          },
        );

        await this.persistOutboxEvent(tx, createdOutbox);
        await this.enqueueAutomaticAssignment(
          tx,
          order.id,
          input.createdBy,
          new Date(Date.now() + this.automaticAssignmentTiming.confirmationDelayMs),
        );
        this.logger.info(
          { orderId: order.id },
          'Custom delivery order created with delayed courier offers',
        );
        if (idempotency) {
          committedOrder = (await this.repository.findDetailedById(
            order.id,
            tx,
          )) as OrderWithHistory;
          await this.persistCreatedOrderResponse(tx, committedOrder, idempotency);
        }
        return order.id;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    const order = committedOrder ?? (await this.getOrderByIdOrThrow(orderId));
    this.publishRealtimeSnapshot(order, 'order.created');
    return order;
  }

  async assignCourier(input: AssignCourierInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;
    let cancelledOffers: CourierOfferRecord[] = [];

    await this.prisma
      .$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }

          this.ensureAssignmentAllowed(order, input);

          if (order.fulfillmentType === OrderFulfillmentType.PICKUP) {
            throw new HttpError(409, {
              title: 'Order cannot be assigned',
              detail: 'Pickup orders do not require courier assignment',
            });
          }

          const assignmentAllowed =
            order.orderType === OrderType.CUSTOM
              ? order.status === OrderStatus.PLACED
              : ASSIGNMENT_ALLOWED_STATUSES.includes(order.status);
          if (!assignmentAllowed) {
            throw new HttpError(409, {
              title: 'Order cannot be assigned',
              detail: `Order status ${order.status} does not allow assignment`,
            });
          }

          if (order.courierId) {
            throw new HttpError(409, {
              title: 'Order already assigned',
              detail: 'Courier is already assigned to this order',
            });
          }

          try {
            await this.repository.updateByIdAndVersion(
              orderId,
              input.expectedVersion,
              {
                courierId: input.courierId,
                status: OrderStatus.ASSIGNED,
                version: { increment: 1 },
                statusHistory: {
                  create: {
                    fromStatus: order.status,
                    toStatus: OrderStatus.ASSIGNED,
                    changedBy: input.assignedBy,
                  },
                },
              },
              tx,
            );
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
              throw new HttpError(409, {
                title: 'Version conflict',
                detail: 'Order has been modified, please reload',
              });
            }
            throw error;
          }

          const outbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_ASSIGNED,
            formatOrderId(orderId),
            {
              orderId: formatOrderId(orderId),
              courierId: input.courierId,
              courierUserId: input.courierUserId,
              customerId: order.customerId,
              merchantId: order.merchantId,
              ...(input.merchantUserId ? { merchantUserId: input.merchantUserId } : {}),
              orderType: order.orderType,
              fulfillmentType: order.fulfillmentType,
              items: order.items as Prisma.InputJsonValue,
              total: formatOrderTotal(order.total),
              ...paymentEventFields(order),
              currency: order.currency,
              assignedBy: input.assignedBy,
              assignedAt: new Date().toISOString(),
            },
          );

          await this.persistOutboxEvent(tx, outbox);
          cancelledOffers = await this.cancelPendingOffers(tx, orderId, new Date());
          await tx.automaticAssignmentJob.deleteMany({ where: { orderId } });

          this.logger.info({ orderId, courierId: input.courierId }, 'Courier assigned to order');
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      )
      .catch(rethrowAsVersionConflict);

    for (const offer of cancelledOffers) {
      this.publishCourierOfferClosed(offer);
    }
    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.assigned');
    return order;
  }

  async updateStatus(input: UpdateStatusInput): Promise<OrderWithHistory> {
    let changed = false;
    const orderId = input.orderId;
    let cancelledOffers: CourierOfferRecord[] = [];

    await this.prisma
      .$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }

          this.ensureActorCanMutate(order, input);
          // Authorized retries are no-ops, including an old expectedVersion.
          if (order.status === input.toStatus) {
            return;
          }

          const allowedStatuses = this.resolveAllowedTransitions(
            order.status,
            order.fulfillmentType,
            order.orderType,
          );
          if (!allowedStatuses.includes(input.toStatus)) {
            throw new HttpError(409, {
              title: 'Invalid transition',
              detail: `Cannot transition order from ${order.status} to ${input.toStatus}`,
            });
          }

          if (
            order.orderType === OrderType.CUSTOM &&
            input.toStatus === OrderStatus.PICKED_UP &&
            order.priceStatus !== PriceStatus.CONFIRMED
          ) {
            throw new HttpError(409, {
              title: 'Price confirmation required',
              detail: 'Custom order price must be confirmed before pickup',
            });
          }
          assertPaymentAllowsTransition(order, input.toStatus);

          try {
            await this.repository.updateByIdAndVersion(
              orderId,
              input.expectedVersion,
              {
                status: input.toStatus,
                version: { increment: 1 },
                statusHistory: {
                  create: {
                    fromStatus: order.status,
                    toStatus: input.toStatus,
                    changedBy: input.actorId,
                  },
                },
              },
              tx,
            );
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
              throw new HttpError(409, {
                title: 'Version conflict',
                detail: 'Order has been modified, please reload',
              });
            }
            throw error;
          }

          const outbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_STATUS_CHANGED,
            formatOrderId(orderId),
            {
              orderId: formatOrderId(orderId),
              fromStatus: order.status,
              toStatus: input.toStatus,
              changedBy: input.actorId,
              changedAt: new Date().toISOString(),
              customerId: order.customerId,
              merchantId: order.merchantId,
              courierId: order.courierId,
              ...(input.merchantUserId ? { merchantUserId: input.merchantUserId } : {}),
              ...(input.courierUserId ? { courierUserId: input.courierUserId } : {}),
              orderType: order.orderType,
              fulfillmentType: order.fulfillmentType,
              items: order.items as Prisma.InputJsonValue,
              total: formatOrderTotal(order.total),
              ...paymentEventFields(order),
              currency: order.currency,
            },
          );

          await this.persistOutboxEvent(tx, outbox);

          if (
            input.toStatus === OrderStatus.CONFIRMED &&
            order.fulfillmentType === OrderFulfillmentType.DELIVERY &&
            order.courierId === null
          ) {
            await this.enqueueAutomaticAssignment(tx, orderId, input.actorId, new Date());
          } else if (
            input.toStatus !== OrderStatus.PLACED &&
            input.toStatus !== OrderStatus.CONFIRMED
          ) {
            cancelledOffers = await this.cancelPendingOffers(tx, orderId, new Date());
            await tx.automaticAssignmentJob.deleteMany({ where: { orderId } });
          }

          changed = true;
          this.logger.info({ orderId, status: input.toStatus }, 'Order status updated');
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      )
      .catch(rethrowAsVersionConflict);

    for (const offer of cancelledOffers) {
      this.publishCourierOfferClosed(offer);
    }
    const order = await this.getOrderByIdOrThrow(orderId);
    this.ensureActorCanRead(order, input);
    if (changed) this.publishRealtimeSnapshot(order, 'order.updated');
    return order;
  }

  async updateEstimatedDelivery(input: UpdateEstimatedDeliveryInput): Promise<OrderWithHistory> {
    const estimatedDeliveryTime = input.estimatedDeliveryAt.getTime();
    if (!Number.isFinite(estimatedDeliveryTime)) {
      throw new HttpError(400, {
        title: 'Invalid estimated delivery',
        detail: 'Estimated delivery must be a valid date and time',
      });
    }
    if (estimatedDeliveryTime <= Date.now()) {
      throw new HttpError(400, {
        title: 'Invalid estimated delivery',
        detail: 'Estimated delivery must be later than the current time',
      });
    }

    const orderId = input.orderId;
    await this.prisma
      .$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }

          const updatedByRole = this.resolveEstimatedDeliveryUpdaterRole(order, input);
          if (isFinalOrderStatus(order.status)) {
            throw new HttpError(409, {
              title: 'Order cannot be updated',
              detail: `Order status ${order.status} does not allow changing the estimated delivery`,
            });
          }

          try {
            await this.repository.updateByIdAndVersion(
              orderId,
              input.expectedVersion,
              {
                estimatedDeliveryAt: input.estimatedDeliveryAt,
                version: { increment: 1 },
              },
              tx,
            );
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
              throw new HttpError(409, {
                title: 'Version conflict',
                detail: 'Order has been modified, please reload',
              });
            }
            throw error;
          }

          const updatedAt = new Date();
          await tx.orderEstimatedDeliveryHistory.create({
            data: {
              orderId,
              previousEstimatedDeliveryAt: order.estimatedDeliveryAt,
              estimatedDeliveryAt: input.estimatedDeliveryAt,
              changedBy: input.actorId,
              changedByRole: updatedByRole,
              changedAt: updatedAt,
            },
          });

          const payload = {
            orderId: formatOrderId(orderId),
            customerId: order.customerId,
            merchantId: order.merchantId,
            courierId: order.courierId,
            previousEstimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
            estimatedDeliveryAt: input.estimatedDeliveryAt.toISOString(),
            updatedBy: input.actorId,
            updatedByRole,
            updatedAt: updatedAt.toISOString(),
          } satisfies OrderEstimatedDeliveryUpdatedPayload;
          const outbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_ESTIMATED_DELIVERY_UPDATED,
            formatOrderId(orderId),
            payload,
          );
          await this.persistOutboxEvent(tx, outbox);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      )
      .catch(rethrowAsVersionConflict);

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.updated');
    return order;
  }

  async confirmCustomPrice(input: ConfirmCustomPriceInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;

    await this.prisma
      .$transaction(
        async tx => {
          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }

          if (order.orderType !== OrderType.CUSTOM) {
            throw new HttpError(409, {
              title: 'Price cannot be confirmed',
              detail: 'Price confirmation is only available for custom orders',
            });
          }

          const isAdmin = input.actorRoles.includes('ADMIN');
          const isAssignedCourier =
            input.actorRoles.includes('COURIER') &&
            input.courierId !== undefined &&
            input.courierId === order.courierId;
          if (!isAdmin && !isAssignedCourier) {
            throw new HttpError(403, {
              title: 'Forbidden',
              detail: 'Only the assigned courier or an admin can confirm the price',
            });
          }

          if (order.status !== OrderStatus.ASSIGNED) {
            throw new HttpError(409, {
              title: 'Price cannot be confirmed',
              detail: 'Custom order must be assigned and not yet picked up',
            });
          }

          const total = new Prisma.Decimal(input.total);
          try {
            await this.repository.updateByIdAndVersion(
              orderId,
              input.expectedVersion,
              {
                total,
                priceStatus: PriceStatus.CONFIRMED,
                version: { increment: 1 },
              },
              tx,
            );
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
              throw new HttpError(409, {
                title: 'Version conflict',
                detail: 'Order has been modified, please reload',
              });
            }
            throw error;
          }

          const outbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_PRICE_CONFIRMED,
            formatOrderId(orderId),
            {
              orderId: formatOrderId(orderId),
              customerId: order.customerId,
              courierId: order.courierId,
              total: total.toString(),
              currency: order.currency,
              priceStatus: PriceStatus.CONFIRMED,
              ...paymentEventFields({ ...order, total }),
              confirmedBy: input.actorId,
              confirmedAt: new Date().toISOString(),
            },
          );

          await this.persistOutboxEvent(tx, outbox);
          this.logger.info({ orderId, total: total.toString() }, 'Custom order price confirmed');
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      )
      .catch(rethrowAsVersionConflict);

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.price_confirmed');
    return order;
  }

  async addItems(input: AddOrderItemsInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;
    let paymentStatus: OrderPaymentStatus | undefined;

    await this.prisma
      .$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, {
              title: 'Order not found',
              detail: 'Order does not exist',
            });
          }

          this.ensureItemsUpdateAllowed(order, input);

          if (!ITEMS_UPDATE_ALLOWED_STATUSES.includes(order.status)) {
            throw new HttpError(409, {
              title: 'Order cannot be updated',
              detail: `Order status ${order.status} does not allow adding items`,
            });
          }
          if (order.version !== input.expectedVersion) {
            throw new HttpError(409, {
              title: 'Version conflict',
              detail: 'Order has been modified, please reload',
            });
          }

          // Earlier lines keep their price; only the added units are priced now (H07).
          const { items, addedLines } = appendOrderItems(order.items, input.items);
          const deliveryFee = order.deliveryFee ?? new Prisma.Decimal(0);
          const previousTotal = order.total ?? deliveryFee;
          const total = previousTotal.add(calculateItemsSubtotal(input.items));
          const preview = {
            orderId,
            version: order.version,
            currency: order.currency,
            addedLines,
            subtotal: total.sub(deliveryFee).toString(),
            deliveryFee: deliveryFee.toString(),
            total: total.toString(),
          };

          if (input.acceptedAmounts?.total === undefined && input.requireAcceptedAmounts) {
            throw acceptedAmountsRequiredError(preview, 'preview');
          }
          const changes: AmountChange[] = [];
          if (
            input.acceptedAmounts?.total !== undefined &&
            !new Prisma.Decimal(input.acceptedAmounts.total).equals(total)
          ) {
            changes.push({
              field: 'total',
              accepted: new Prisma.Decimal(input.acceptedAmounts.total).toString(),
              current: total.toString(),
            });
          }
          const acceptedCurrency = input.acceptedAmounts?.currency?.trim().toUpperCase();
          if (acceptedCurrency && acceptedCurrency !== order.currency) {
            changes.push({
              field: 'currency',
              accepted: acceptedCurrency,
              current: order.currency,
            });
          }
          if (changes.length > 0) throw amountsChangedError(changes, preview, 'preview');

          const payment = this.resolveItemsPayment(order, input, total);
          paymentStatus = derivePaymentStatus({ ...payment, total });

          await this.repository.updateByIdAndVersion(
            orderId,
            input.expectedVersion,
            {
              items,
              total,
              paymentMethod: payment.paymentMethod,
              cashAmount: payment.cashAmount,
              version: { increment: 1 },
            },
            tx,
          );

          const outbox = createOutboxEvent<Prisma.InputJsonValue>(
            ORDER_EVENT_TYPES.ORDER_ITEMS_UPDATED,
            formatOrderId(orderId),
            {
              orderId: formatOrderId(orderId),
              customerId: order.customerId,
              merchantId: order.merchantId,
              courierId: order.courierId,
              fulfillmentType: order.fulfillmentType,
              addedItems: addedLines as Prisma.InputJsonValue,
              items,
              previousTotal: previousTotal.toString(),
              total: total.toString(),
              deliveryFee: deliveryFee.toString(),
              ...paymentEventFields({ ...payment, total }),
              currency: order.currency,
              updatedBy: input.actorId,
              updatedByRole:
                input.actorRoles.includes('CUSTOMER') && input.actorId === order.customerId
                  ? 'CUSTOMER'
                  : input.actorRoles.includes('ADMIN')
                    ? 'ADMIN'
                    : 'MERCHANT',
              updatedAt: new Date().toISOString(),
            },
          );

          await this.persistOutboxEvent(tx, outbox);

          this.logger.info(
            { orderId, addedItems: input.items.length, paymentStatus },
            'Order items updated',
          );
        },
        // The advisory lock serializes writers; ReadCommitted makes the read after the lock see
        // the winner's commit, so a stale version is a 409 instead of a serialization failure.
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      )
      .catch(rethrowAsVersionConflict);

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.items_updated');
    return order;
  }

  /**
   * Cash stays as declared unless the customer sends a new amount with the change. When the
   * customer leaves it short the request is rejected; when the merchant or an admin grows the
   * total, the order keeps CASH_AMOUNT_PENDING until the customer updates the payment (H08).
   */
  private resolveItemsPayment(
    order: {
      customerId: number;
      paymentMethod: PaymentMethod | null;
      cashAmount: Prisma.Decimal | null;
    },
    input: AddOrderItemsInput,
    total: Prisma.Decimal,
  ): { paymentMethod: PaymentMethod | null; cashAmount: Prisma.Decimal | null } {
    const isCustomer = input.actorRoles.includes('CUSTOMER') && input.actorId === order.customerId;
    if (input.payment) {
      if (!isCustomer) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Only the customer can change the payment of an order',
        });
      }
      const cashAmount = toCashAmount(input.payment);
      if (cashAmount && cashAmount.lessThan(total)) throw cashAmountTooLowError(total);
      return { paymentMethod: input.payment.method, cashAmount };
    }

    const current = { paymentMethod: order.paymentMethod, cashAmount: order.cashAmount };
    if (isCustomer && derivePaymentStatus({ ...current, total }) === 'CASH_AMOUNT_PENDING') {
      throw cashAmountTooLowError(total);
    }
    return current;
  }

  /** Lets the customer settle CASH_AMOUNT_PENDING or change the method before handover. */
  async updatePayment(input: UpdatePaymentInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;
    let changed = false;

    await this.prisma
      .$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

          const order = await this.repository.findById(orderId, tx);
          if (!order) {
            throw new HttpError(404, { title: 'Order not found', detail: 'Order does not exist' });
          }
          const isOwner =
            input.actorRoles.includes('CUSTOMER') && order.customerId === input.actorId;
          if (!isOwner && !input.actorRoles.includes('ADMIN')) {
            throw new HttpError(403, {
              title: 'Forbidden',
              detail: 'Only the customer can change the payment of an order',
            });
          }
          if (!PAYMENT_UPDATE_ALLOWED_STATUSES.includes(order.status)) {
            throw new HttpError(409, {
              title: 'Payment cannot be updated',
              detail: `Order status ${order.status} does not allow changing the payment`,
              extensions: { code: 'PAYMENT_NOT_UPDATABLE' },
            });
          }

          const cashAmount = toCashAmount(input.payment);
          if (cashAmount && order.total && cashAmount.lessThan(order.total)) {
            throw cashAmountTooLowError(order.total);
          }
          const unchanged =
            order.paymentMethod === input.payment.method &&
            ((order.cashAmount === null && cashAmount === null) ||
              (order.cashAmount !== null &&
                cashAmount !== null &&
                order.cashAmount.equals(cashAmount)));
          if (unchanged) return;
          if (order.version !== input.expectedVersion) {
            throw new HttpError(409, {
              title: 'Version conflict',
              detail: 'Order has been modified, please reload',
            });
          }

          await this.repository.updateByIdAndVersion(
            orderId,
            input.expectedVersion,
            {
              paymentMethod: input.payment.method,
              cashAmount,
              version: { increment: 1 },
            },
            tx,
          );

          const updated = { paymentMethod: input.payment.method, cashAmount, total: order.total };
          await this.persistOutboxEvent(
            tx,
            createOutboxEvent<Prisma.InputJsonValue>(
              ORDER_EVENT_TYPES.ORDER_PAYMENT_UPDATED,
              formatOrderId(orderId),
              {
                orderId: formatOrderId(orderId),
                customerId: order.customerId,
                merchantId: order.merchantId,
                courierId: order.courierId,
                orderType: order.orderType,
                fulfillmentType: order.fulfillmentType,
                total: formatOrderTotal(order.total),
                currency: order.currency,
                ...paymentEventFields(updated),
                previousPaymentStatus: derivePaymentStatus(order),
                updatedBy: input.actorId,
                updatedAt: new Date().toISOString(),
              },
            ),
          );
          changed = true;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      )
      .catch(rethrowAsVersionConflict);

    const order = await this.getOrderByIdOrThrow(orderId);
    if (changed) this.publishRealtimeSnapshot(order, 'order.updated');
    return order;
  }

  async getOrderById(orderId: number): Promise<OrderWithHistory | null> {
    return this.repository.findDetailedById(orderId);
  }

  async deleteOrder(orderId: number): Promise<void> {
    const { order, deletedAt, cancelledOffers } = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

      const currentOrder = await this.repository.findDetailedById(orderId, tx);
      if (!currentOrder) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist',
        });
      }

      const deletionTimestamp = new Date();
      const offers = await this.cancelPendingOffers(tx, orderId, deletionTimestamp);
      await this.repository.deleteById(orderId, tx);

      const outbox = createOutboxEvent<Prisma.InputJsonValue>(
        ORDER_EVENT_TYPES.ORDER_DELETED,
        formatOrderId(orderId),
        {
          orderId: formatOrderId(orderId),
          customerId: currentOrder.customerId,
          merchantId: currentOrder.merchantId,
          courierId: currentOrder.courierId,
          status: currentOrder.status,
          deletedAt: deletionTimestamp.toISOString(),
        },
      );
      await this.persistOutboxEvent(tx, outbox);

      return {
        order: currentOrder,
        deletedAt: deletionTimestamp,
        cancelledOffers: offers,
      };
    });

    for (const offer of cancelledOffers) {
      this.publishCourierOfferClosed(offer);
    }
    this.publishRealtimeDeletion(order, deletedAt);
    this.logger.info({ orderId }, 'Order deleted');
  }

  async getOrderByIdOrThrow(orderId: number): Promise<OrderWithHistory> {
    const order = await this.repository.findDetailedById(orderId);
    if (!order) {
      throw new HttpError(404, {
        title: 'Order not found',
        detail: 'Order does not exist',
      });
    }
    return order;
  }

  async listOrders(filters: ListOrdersFilters): Promise<OrderListPage> {
    // The owner/role filter is part of every page's query, so a cursor cannot widen the scope.
    const where: Prisma.OrderWhereInput = {};
    if (filters.customerId) {
      where.customerId = filters.customerId;
    }
    if (filters.merchantId) {
      where.merchantId = filters.merchantId;
    }
    if (filters.courierId) {
      where.courierId = filters.courierId;
    }

    const scopeStatuses =
      filters.scope === 'active'
        ? canonicalOrderStatuses.filter(status => !isFinalOrderStatus(status))
        : filters.scope === 'history'
          ? canonicalOrderStatuses.filter(status => isFinalOrderStatus(status))
          : undefined;
    const statuses =
      filters.statuses && filters.statuses.length > 0
        ? scopeStatuses
          ? filters.statuses.filter(status => scopeStatuses.includes(status))
          : filters.statuses
        : scopeStatuses;
    if (statuses) {
      where.status = { in: statuses };
    }

    const take = Math.min(filters.limit ?? 25, 100);
    let after: OrderListPosition | undefined;
    if (filters.cursor) {
      const decoded = decodeOrderListCursor(filters.cursor);
      if ('legacyId' in decoded) {
        // Older clients send the last id; it must belong to the same owner scope.
        const anchor = await this.prisma.order.findFirst({
          where: {
            id: decoded.legacyId,
            ...(where.customerId ? { customerId: where.customerId } : {}),
            ...(where.merchantId ? { merchantId: where.merchantId } : {}),
            ...(where.courierId ? { courierId: where.courierId } : {}),
          },
          select: { id: true, createdAt: true },
        });
        if (!anchor) {
          throw new HttpError(400, {
            title: 'Invalid cursor',
            detail: 'The cursor is not valid for this list; start again without a cursor',
            extensions: { code: 'INVALID_CURSOR' },
          });
        }
        after = anchor;
      } else {
        after = decoded;
      }
    }

    const rows = await this.repository.list(where, { take: take + 1, after });
    const hasMore = rows.length > take;
    const orders = hasMore ? rows.slice(0, take) : rows;
    const last = orders[orders.length - 1];
    return {
      orders,
      hasMore,
      nextCursor: hasMore && last ? encodeOrderListCursor(last) : null,
    };
  }

  private ensureActorCanRead(
    order: { customerId: number; merchantId: number | null; courierId: number | null },
    input: UpdateStatusInput,
  ): void {
    // Authorize the actual snapshot returned after the transaction, even if ownership changed.
    if (
      input.actorRoles.includes('ADMIN') ||
      order.customerId === input.actorId ||
      (input.actorRoles.includes('MERCHANT') &&
        input.merchantId &&
        order.merchantId === input.merchantId) ||
      (input.actorRoles.includes('COURIER') &&
        input.courierId &&
        order.courierId === input.courierId)
    )
      return;
    throw new HttpError(403, { title: 'Forbidden', detail: 'Order is no longer accessible' });
  }

  private ensureActorCanMutate(
    order: {
      customerId: number;
      merchantId: number | null;
      courierId: number | null;
      status: OrderStatus;
    },
    input: UpdateStatusInput,
  ): void {
    if (input.actorRoles.includes('ADMIN')) {
      return;
    }

    // Customers may only withdraw their own order before the merchant accepts it.
    if (input.actorRoles.includes('CUSTOMER') && order.customerId === input.actorId) {
      if (
        input.toStatus === OrderStatus.CANCELED &&
        (order.status === OrderStatus.PLACED || order.status === OrderStatus.CANCELED)
      ) {
        return;
      }

      const actsAsStaff =
        (input.actorRoles.includes('MERCHANT') && order.merchantId === input.merchantId) ||
        (input.actorRoles.includes('COURIER') && order.courierId === input.courierId);
      if (!actsAsStaff && input.toStatus !== OrderStatus.CANCELED) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Customers can only cancel their own orders',
        });
      }
      if (!actsAsStaff) {
        throw new HttpError(409, {
          title: 'Order cannot be canceled',
          detail: 'Orders can only be canceled before the merchant confirms them',
        });
      }
    }

    if (input.actorRoles.includes('MERCHANT')) {
      if (input.merchantId === undefined || order.merchantId !== input.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Merchant cannot mutate orders for another merchant',
        });
      }
      return;
    }

    if (input.actorRoles.includes('COURIER')) {
      if (!input.courierId || order.courierId !== input.courierId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Courier cannot mutate orders not assigned to them',
        });
      }
      return;
    }

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Actor cannot mutate order status',
    });
  }

  private resolveEstimatedDeliveryUpdaterRole(
    order: { merchantId: number | null; courierId: number | null },
    input: UpdateEstimatedDeliveryInput,
  ): OrderEstimatedDeliveryUpdaterRole {
    const isAdmin = input.actorRoles.includes('ADMIN');
    const isOwningMerchant =
      input.actorRoles.includes('MERCHANT') &&
      input.merchantId !== undefined &&
      order.merchantId === input.merchantId;
    const isAssignedCourier =
      input.actorRoles.includes('COURIER') &&
      input.courierId !== undefined &&
      input.courierId !== null &&
      order.courierId === input.courierId;

    if (isAdmin) return 'ADMIN';
    if (isOwningMerchant) return 'MERCHANT';
    if (isAssignedCourier) return 'COURIER';

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Actor cannot update the estimated delivery for this order',
    });
  }

  private ensureItemsUpdateAllowed(
    order: { customerId: number; merchantId: number | null },
    input: AddOrderItemsInput,
  ): void {
    if (input.actorRoles.includes('ADMIN')) {
      return;
    }

    const customerAllowed =
      input.actorRoles.includes('CUSTOMER') && input.actorId === order.customerId;
    const merchantAllowed =
      input.actorRoles.includes('MERCHANT') &&
      input.merchantId !== undefined &&
      input.merchantId === order.merchantId;

    if (customerAllowed || merchantAllowed) {
      return;
    }

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only order owner, merchant or admin can add items to this order',
    });
  }

  private ensureAssignmentAllowed(
    order: { merchantId: number | null; orderType: OrderType },
    input: AssignCourierInput,
  ): void {
    if (input.actorRoles.includes('ADMIN')) {
      return;
    }

    if (order.orderType === OrderType.CUSTOM) {
      throw new HttpError(403, {
        title: 'Forbidden',
        detail: 'Only admins can assign custom delivery orders',
      });
    }

    if (input.actorRoles.includes('MERCHANT')) {
      if (input.merchantId === undefined || order.merchantId !== input.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Merchant cannot assign orders for another merchant',
        });
      }
      return;
    }

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only merchants or admins can assign orders',
    });
  }

  private publishRealtimeSnapshot(order: OrderWithHistory, event: string): void {
    const orderId = formatOrderId(order.id);
    const merchantId = order.merchantId;
    const payload: OrderRealtimePayload = {
      id: orderId,
      status: order.status,
      customerId: order.customerId,
      merchantId,
      courierId: order.courierId,
      version: order.version,
      updatedAt: order.updatedAt.toISOString(),
      estimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
      snapshot: {
        order,
        history: order.statusHistory,
        // Same shape as GET /orders/:id, including derived payment status, change and lines.
        response: presentOrder(order),
      },
    };

    this.gateway.emitToOrder(orderId, 'orders.updated', payload);
    this.gateway.emitToUser(order.customerId, event, payload);
    if (merchantId) {
      this.gateway.emitToMerchant(merchantId, event, payload);
    }
    if (order.courierId) {
      this.gateway.emitToCourier(order.courierId, event, payload);
    }
    this.gateway.emitToAdmins(event, payload);
  }

  private publishCourierOfferCreated(offer: CourierOfferRecord, order: OrderWithHistory): void {
    const now = new Date();
    const payload: CourierOfferRealtimePayload = {
      id: offer.id,
      orderId: formatOrderId(offer.orderId),
      courierId: offer.courierId,
      status: offer.status,
      round: offer.round,
      sequence: offer.sequence,
      merchantFavorite: offer.merchantFavorite,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      respondedAt: null,
      serverNow: now.toISOString(),
      snapshot: {
        offer,
        order,
      },
    };

    this.gateway.emitCourierOfferToCourier(offer.courierId, 'order.offer.created', payload);
  }

  private publishCourierOfferClosed(offer: CourierOfferRecord): void {
    const now = new Date();
    const payload: CourierOfferRealtimePayload = {
      id: offer.id,
      orderId: formatOrderId(offer.orderId),
      courierId: offer.courierId,
      status: offer.status,
      round: offer.round,
      sequence: offer.sequence,
      merchantFavorite: offer.merchantFavorite,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      respondedAt: offer.respondedAt?.toISOString() ?? null,
      serverNow: now.toISOString(),
    };

    this.gateway.emitCourierOfferToCourier(offer.courierId, 'order.offer.closed', payload);
  }

  private publishRealtimeDeletion(order: OrderWithHistory, deletedAt: Date): void {
    const orderId = formatOrderId(order.id);
    const merchantId = order.merchantId;
    const event = 'order.deleted';
    const payload: OrderRealtimePayload = {
      id: orderId,
      status: order.status,
      customerId: order.customerId,
      merchantId,
      courierId: order.courierId,
      version: order.version,
      updatedAt: deletedAt.toISOString(),
      estimatedDeliveryAt: order.estimatedDeliveryAt.toISOString(),
      snapshot: null,
      deleted: true,
      deletedAt: deletedAt.toISOString(),
    };

    this.gateway.emitToOrder(orderId, event, payload);
    this.gateway.emitToUser(order.customerId, event, payload);
    if (merchantId) {
      this.gateway.emitToMerchant(merchantId, event, payload);
    }
    if (order.courierId) {
      this.gateway.emitToCourier(order.courierId, event, payload);
    }
    this.gateway.emitToAdmins(event, payload);
  }

  private resolveAllowedTransitions(
    currentStatus: OrderStatus,
    fulfillmentType: OrderFulfillmentType,
    orderType: OrderType,
  ): OrderStatus[] {
    if (orderType === OrderType.CUSTOM) {
      return CUSTOM_ORDER_TRANSITIONS[currentStatus] ?? [];
    }

    const transitions =
      fulfillmentType === OrderFulfillmentType.PICKUP
        ? PICKUP_ORDER_TRANSITIONS
        : DELIVERY_ORDER_TRANSITIONS;

    return transitions[currentStatus] ?? [];
  }
}
