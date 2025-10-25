import { createHash } from 'crypto';

import {
  OrderStatus,
  Prisma,
  PrismaClient
} from '@prisma/client';
import type { Logger } from 'pino';

import { HttpError, ORDER_EVENT_TYPES, createOutboxEvent } from '@apipedidos/shared';

const advisoryKey = (orderId: string): bigint => {
  const hash = createHash('sha256').update(orderId).digest('hex');
  const truncated = hash.slice(0, 15);
  return BigInt(`0x${truncated}`);
};

interface OrderItemInput {
  sku?: string;
  name: string;
  quantity: number;
  price: number;
}

interface CreateOrderInput {
  merchantId: string;
  customerId: string;
  currency?: string;
  notes?: string;
  items: OrderItemInput[];
  createdBy: string;
}

interface AssignCourierInput {
  orderId: string;
  courierId: string;
  assignedBy: string;
}

interface UpdateStatusInput {
  orderId: string;
  expectedVersion: number;
  status: OrderStatus;
  changedBy: string;
}

export class OrderService {
  constructor(private readonly prisma: PrismaClient, private readonly logger: Logger) {}

  async createOrder(input: CreateOrderInput) {
    const total = input.items.reduce((sum, item) => {
      const price = new Prisma.Decimal(item.price);
      const line = price.mul(item.quantity);
      return sum.add(line);
    }, new Prisma.Decimal(0));

    return this.prisma.$transaction(async tx => {
      const order = await tx.order.create({
        data: {
          merchantId: input.merchantId,
          customerId: input.customerId,
          currency: input.currency ?? 'USD',
          notes: input.notes ?? null,
          totalAmount: total,
          statusHistory: {
            create: {
              status: OrderStatus.PENDING,
              changedBy: input.createdBy
            }
          },
          items: {
            create: input.items.map(item => ({
              sku: item.sku ?? null,
              name: item.name,
              quantity: item.quantity,
              price: new Prisma.Decimal(item.price)
            }))
          }
        },
        include: {
          items: true
        }
      });

      const outbox = createOutboxEvent(ORDER_EVENT_TYPES.ORDER_CREATED, order.id, {
        orderId: order.id,
        merchantId: order.merchantId,
        customerId: order.customerId,
        status: order.status,
        totalAmount: order.totalAmount.toString(),
        currency: order.currency
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });

      this.logger.info({ orderId: order.id }, 'Order created');
      return order;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  async assignCourier({ orderId, courierId, assignedBy }: AssignCourierInput) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(orderId)})`;

      const existingAssignment = await tx.orderAssignment.findUnique({
        where: { orderId }
      });

      if (existingAssignment) {
        throw new HttpError(409, {
          title: 'Order already assigned',
          detail: 'The order has already been assigned to a courier'
        });
      }

      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.DELIVERED) {
        throw new HttpError(409, {
          title: 'Order cannot be assigned',
          detail: `Order is ${order.status}`
        });
      }

      const updated = await tx.order.update({
        where: { id_version: { id: orderId, version: order.version } },
        data: {
          status: OrderStatus.ASSIGNED,
          version: { increment: 1 },
          statusHistory: {
            create: {
              status: OrderStatus.ASSIGNED,
              changedBy: assignedBy
            }
          },
          assignments: {
            create: {
              courierId
            }
          }
        },
        include: {
          assignments: true
        }
      });

      const outbox = createOutboxEvent(ORDER_EVENT_TYPES.ORDER_ASSIGNED, orderId, {
        orderId,
        courierId,
        assignedBy,
        assignedAt: new Date().toISOString()
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });

      this.logger.info({ orderId, courierId }, 'Courier assigned to order');
      return updated;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  async updateStatus({ orderId, expectedVersion, status, changedBy }: UpdateStatusInput) {
    return this.prisma.$transaction(async tx => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      if (order.version !== expectedVersion) {
        throw new HttpError(409, {
          title: 'Version conflict',
          detail: 'Order has been modified by another process'
        });
      }

      const updated = await tx.order.update({
        where: { id_version: { id: orderId, version: expectedVersion } },
        data: {
          status,
          version: { increment: 1 },
          statusHistory: {
            create: {
              status,
              changedBy
            }
          }
        }
      });

      const outbox = createOutboxEvent(ORDER_EVENT_TYPES.ORDER_STATUS_CHANGED, orderId, {
        orderId,
        previousStatus: order.status,
        status,
        changedBy,
        changedAt: new Date().toISOString()
      });

      await tx.outboxEvent.create({
        data: {
          id: outbox.id,
          aggregateId: outbox.aggregateId,
          eventType: outbox.eventType,
          payload: outbox.payload,
          status: outbox.status,
          occurredAt: outbox.occurredAt,
          processedAt: outbox.processedAt,
          retries: outbox.retries
        }
      });

      this.logger.info({ orderId, status }, 'Order status changed');
      return updated;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
    });
  }

  getOrderById(orderId: string) {
    return this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        assignments: true,
        statusHistory: true
      }
    });
  }
}
