import { createHash } from 'node:crypto';

import { OrderFulfillmentType, OrderStatus, Prisma, type PrismaClient } from '#prisma/client';
import type { Logger } from '@apipedidos/shared';

import {
  HttpError,
  ORDER_EVENT_TYPES,
  createOutboxEvent,
  type OutboxEvent as SharedOutboxEvent,
  type RoleName
} from '@apipedidos/shared';

import type { OrdersGateway, OrderRealtimePayload } from '../../ws/orders-gateway';
import { OrderRepository } from './order-repository';

const DELIVERY_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: [OrderStatus.CONFIRMED, OrderStatus.CANCELED],
  CONFIRMED: [OrderStatus.ASSIGNED, OrderStatus.CANCELED],
  ASSIGNED: [OrderStatus.PICKED_UP, OrderStatus.CANCELED],
  PICKED_UP: [OrderStatus.DELIVERED],
  DELIVERED: [],
  CANCELED: []
};

const PICKUP_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: [OrderStatus.CONFIRMED, OrderStatus.CANCELED],
  CONFIRMED: [OrderStatus.DELIVERED, OrderStatus.CANCELED],
  ASSIGNED: [],
  PICKED_UP: [],
  DELIVERED: [],
  CANCELED: []
};

const ASSIGNMENT_ALLOWED_STATUSES: OrderStatus[] = [OrderStatus.CONFIRMED];

const advisoryKey = (orderId: number | string): bigint => {
  const hash = createHash('sha256').update(orderId.toString()).digest('hex');
  const truncated = hash.slice(0, 15);
  return BigInt(`0x${truncated}`);
};

const serializeOrderItems = (items: OrderItemInput[]): Prisma.InputJsonValue =>
  items.map(item => ({
    productId: item.productId,
    sku: item.sku ?? null,
    name: item.name,
    quantity: item.quantity,
    unitPrice: item.unitPrice
  })) as Prisma.JsonArray;

const formatOrderId = (orderId: number | string): string => orderId.toString();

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

export interface OrderItemInput {
  productId: number;
  sku?: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface CreateOrderInput {
  merchantId: number;
  customerId: number;
  fulfillmentType: OrderFulfillmentType;
  address?: string | null;
  items: OrderItemInput[];
  currency?: string;
  notes?: string | null;
  createdBy: number;
}

export interface AssignCourierInput {
  orderId: number;
  courierId: number;
  assignedBy: number;
  expectedVersion: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  actorId: number;
}

export interface UpdateStatusInput {
  orderId: number;
  toStatus: OrderStatus;
  expectedVersion: number;
  actorId: number;
  actorRoles: RoleName[];
  merchantId?: number | null;
  courierId?: number | null;
}

export interface ListOrdersFilters {
  customerId?: number;
  merchantId?: number;
  courierId?: number;
  statuses?: OrderStatus[];
  limit?: number;
  cursor?: number;
}

export class OrderService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly gateway: OrdersGateway
  ) {
    this.repository = new OrderRepository(prisma);
  }

  private readonly repository: OrderRepository;

  private async persistOutboxEvent(tx: Prisma.TransactionClient, event: OrderOutboxEvent): Promise<void> {
    await tx.outboxEvent.create({
      data: {
        aggregateId: event.aggregateId,
        type: event.type,
        payload: event.payload,
        status: event.status,
        createdAt: new Date(event.createdAt),
        processedAt: event.processedAt ? new Date(event.processedAt) : null,
        retries: event.retries,
        error: null
      }
    });
  }

  async createOrder(input: CreateOrderInput): Promise<OrderWithHistory> {
    const total = input.items.reduce((sum, item) => {
      const price = new Prisma.Decimal(item.unitPrice);
      const line = price.mul(item.quantity);
      return sum.add(line);
    }, new Prisma.Decimal(0));
    const serializedItems = serializeOrderItems(input.items);

    const orderId = await this.prisma.$transaction(async tx => {
      const order = await this.repository.create(
        {
          customerId: input.customerId,
          merchantId: input.merchantId,
          courierId: null,
          fulfillmentType: input.fulfillmentType,
          status: OrderStatus.PLACED,
          items: serializedItems,
          total,
          currency: input.currency ?? 'PYG',
          address: input.address ?? null,
          notes: input.notes ?? null,
          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: OrderStatus.PLACED,
              changedBy: input.createdBy
            }
          }
        },
        tx
      );

      const outbox = createOutboxEvent<Prisma.InputJsonValue>(
        ORDER_EVENT_TYPES.ORDER_CREATED,
        formatOrderId(order.id),
        {
          orderId: formatOrderId(order.id),
          customerId: order.customerId,
          merchantId: order.merchantId,
          status: order.status,
          fulfillmentType: order.fulfillmentType,
          items: serializedItems,
          total: total.toString(),
          currency: order.currency,
          address: order.address,
          createdAt: order.createdAt.toISOString()
        }
      );

      await this.persistOutboxEvent(tx, outbox);

      this.logger.info({ orderId: order.id }, 'Order created');
      return order.id;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.created');
    return order;
  }

  async assignCourier(input: AssignCourierInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;

    await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

      const order = await this.repository.findById(orderId, tx);
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      this.ensureAssignmentAllowed(order, input);

      if (order.fulfillmentType === OrderFulfillmentType.PICKUP) {
        throw new HttpError(409, {
          title: 'Order cannot be assigned',
          detail: 'Pickup orders do not require courier assignment'
        });
      }

      if (!ASSIGNMENT_ALLOWED_STATUSES.includes(order.status)) {
        throw new HttpError(409, {
          title: 'Order cannot be assigned',
          detail: `Order status ${order.status} does not allow assignment`
        });
      }

      if (order.courierId) {
        throw new HttpError(409, {
          title: 'Order already assigned',
          detail: 'Courier is already assigned to this order'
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
                changedBy: input.assignedBy
              }
            }
          },
          tx
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new HttpError(409, {
            title: 'Version conflict',
            detail: 'Order has been modified, please reload'
          });
        }
        throw error;
      }

      const outbox = createOutboxEvent<Prisma.InputJsonValue>(ORDER_EVENT_TYPES.ORDER_ASSIGNED, formatOrderId(orderId), {
        orderId: formatOrderId(orderId),
        courierId: input.courierId,
        customerId: order.customerId,
        merchantId: order.merchantId,
        items: order.items as Prisma.InputJsonValue,
        total: order.total.toString(),
        currency: order.currency,
        assignedBy: input.assignedBy,
        assignedAt: new Date().toISOString()
      });

      await this.persistOutboxEvent(tx, outbox);

      this.logger.info({ orderId, courierId: input.courierId }, 'Courier assigned to order');
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
    });

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.assigned');
    return order;
  }

  async updateStatus(input: UpdateStatusInput): Promise<OrderWithHistory> {
    const orderId = input.orderId;

    await this.prisma.$transaction(async tx => {
      const order = await this.repository.findById(orderId, tx);
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      if (order.status === input.toStatus) {
        return;
      }

      const allowedStatuses = this.resolveAllowedTransitions(order.status, order.fulfillmentType);
      if (!allowedStatuses.includes(input.toStatus)) {
        throw new HttpError(409, {
          title: 'Invalid transition',
          detail: `Cannot transition order from ${order.status} to ${input.toStatus}`
        });
      }

      this.ensureActorCanMutate(order, input);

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
                changedBy: input.actorId
              }
            }
          },
          tx
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          throw new HttpError(409, {
            title: 'Version conflict',
            detail: 'Order has been modified, please reload'
          });
        }
        throw error;
      }

      const outbox = createOutboxEvent<Prisma.InputJsonValue>(ORDER_EVENT_TYPES.ORDER_STATUS_CHANGED, formatOrderId(orderId), {
        orderId: formatOrderId(orderId),
        fromStatus: order.status,
        toStatus: input.toStatus,
        changedBy: input.actorId,
        changedAt: new Date().toISOString(),
        customerId: order.customerId,
        merchantId: order.merchantId,
        courierId: order.courierId,
        items: order.items as Prisma.InputJsonValue,
        total: order.total.toString(),
        currency: order.currency
      });

      await this.persistOutboxEvent(tx, outbox);

      this.logger.info({ orderId, status: input.toStatus }, 'Order status updated');
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
    });

    const order = await this.getOrderByIdOrThrow(orderId);
    this.publishRealtimeSnapshot(order, 'order.updated');
    return order;
  }

  async getOrderById(orderId: number): Promise<OrderWithHistory | null> {
    return this.repository.findDetailedById(orderId);
  }

  async deleteOrder(orderId: number): Promise<void> {
    await this.repository.deleteById(orderId);
    this.logger.info({ orderId }, 'Order deleted');
  }

  async getOrderByIdOrThrow(orderId: number): Promise<OrderWithHistory> {
    const order = await this.repository.findDetailedById(orderId);
    if (!order) {
      throw new HttpError(404, {
        title: 'Order not found',
        detail: 'Order does not exist'
      });
    }
    return order;
  }

  async listOrders(filters: ListOrdersFilters): Promise<OrderWithHistory[]> {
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
    if (filters.statuses && filters.statuses.length > 0) {
      where.status = { in: filters.statuses };
    }

    const take = Math.min(filters.limit ?? 25, 100);

    return this.repository.list(where, { take, cursor: filters.cursor });
  }

  private ensureActorCanMutate(order: { merchantId: number; courierId: number | null }, input: UpdateStatusInput): void {
    if (input.actorRoles.includes('ADMIN')) {
      return;
    }

    if (input.actorRoles.includes('MERCHANT')) {
      if (input.merchantId === undefined || order.merchantId !== input.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Merchant cannot mutate orders for another merchant'
        });
      }
      return;
    }

    if (input.actorRoles.includes('COURIER')) {
      if (!input.courierId || order.courierId !== input.courierId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Courier cannot mutate orders not assigned to them'
        });
      }
      return;
    }

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Actor cannot mutate order status'
    });
  }

  private ensureAssignmentAllowed(order: { merchantId: number }, input: AssignCourierInput): void {
    if (input.actorRoles.includes('ADMIN')) {
      return;
    }

    if (input.actorRoles.includes('MERCHANT')) {
      if (input.merchantId === undefined || order.merchantId !== input.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Merchant cannot assign orders for another merchant'
        });
      }
      return;
    }

    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only merchants or admins can assign orders'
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
      snapshot: {
        order,
        history: order.statusHistory
      }
    };

    this.gateway.emitToOrder(orderId, 'orders.updated', payload);
    this.gateway.emitToUser(order.customerId, event, payload);
    this.gateway.emitToUser(merchantId, event, payload);
    if (order.courierId) {
      this.gateway.emitToUser(order.courierId, event, payload);
    }
  }

  private resolveAllowedTransitions(
    currentStatus: OrderStatus,
    fulfillmentType: OrderFulfillmentType
  ): OrderStatus[] {
    const transitions =
      fulfillmentType === OrderFulfillmentType.PICKUP
        ? PICKUP_ORDER_TRANSITIONS
        : DELIVERY_ORDER_TRANSITIONS;

    return transitions[currentStatus] ?? [];
  }
}
