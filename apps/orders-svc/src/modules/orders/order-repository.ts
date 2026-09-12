import { Prisma } from '#prisma/client';
import type { OrderOperationalMessage, OrderStatus, PrismaClient } from '#prisma/client';
import { ORDER_STATUS_COURIER_TRACKING_VALUES } from '@apipedidos/shared';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

const orderWithHistoryArgs = Prisma.validator<Prisma.OrderDefaultArgs>()({
  include: {
    statusHistory: {
      orderBy: { changedAt: 'asc' as const },
    },
  },
});

type OrderEntity = Prisma.OrderGetPayload<Prisma.OrderDefaultArgs>;
type OrderWithHistoryEntity = Prisma.OrderGetPayload<typeof orderWithHistoryArgs>;

export class OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  private normalizeOrderId(orderId: string | number): number {
    if (typeof orderId === 'number') {
      return orderId;
    }

    const parsed = Number(orderId);
    if (Number.isNaN(parsed)) {
      throw new TypeError(`Invalid order id: ${orderId}`);
    }

    return parsed;
  }

  create(
    data: Prisma.OrderCreateArgs['data'],
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderEntity> {
    return this.getClient(client).order.create({
      data,
    });
  }

  findById(orderId: number, client?: TransactionClient): Prisma.PrismaPromise<OrderEntity | null> {
    const id = this.normalizeOrderId(orderId);
    return this.getClient(client).order.findUnique({ where: { id } });
  }

  findDetailedById(
    orderId: number,
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderWithHistoryEntity | null> {
    const id = this.normalizeOrderId(orderId);
    return this.getClient(client).order.findUnique({
      where: { id },
      include: orderWithHistoryArgs.include,
    });
  }

  async countActiveAssignmentsByCourierIds(
    courierIds: number[],
    client?: TransactionClient,
  ): Promise<Map<number, number>> {
    if (courierIds.length === 0) {
      return new Map();
    }

    const assignments = await this.getClient(client).order.groupBy({
      by: ['courierId'],
      where: {
        courierId: { in: courierIds },
        status: { in: [...(ORDER_STATUS_COURIER_TRACKING_VALUES as readonly OrderStatus[])] },
      },
      _count: { _all: true },
    });

    return new Map(
      assignments.flatMap(assignment =>
        assignment.courierId === null
          ? []
          : [[assignment.courierId, assignment._count._all] as const],
      ),
    );
  }

  updateByIdAndVersion(
    orderId: number,
    version: number,
    data: Prisma.OrderUpdateArgs['data'],
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderEntity> {
    const id = this.normalizeOrderId(orderId);
    return this.getClient(client).order.update({
      where: {
        id_version: {
          id,
          version,
        },
      },
      data,
    });
  }

  deleteById(orderId: number, client?: TransactionClient): Prisma.PrismaPromise<OrderEntity> {
    const id = this.normalizeOrderId(orderId);
    return this.getClient(client).order.delete({ where: { id } });
  }

  list(
    where: Prisma.OrderWhereInput,
    options: { take: number; cursor?: number },
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderWithHistoryEntity[]> {
    const db = this.getClient(client);
    const cursor = options.cursor ? { id: this.normalizeOrderId(options.cursor) } : undefined;
    return db.order.findMany({
      where,
      take: options.take,
      orderBy: { createdAt: 'desc' },
      ...(cursor
        ? {
            skip: 1,
            cursor,
          }
        : {}),
      include: orderWithHistoryArgs.include,
    });
  }

  listOperationalMessages(
    orderId: number,
    options: { take: number; cursor?: number },
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderOperationalMessage[]> {
    const db = this.getClient(client);
    const id = this.normalizeOrderId(orderId);
    const cursor = options.cursor ? { id: this.normalizeOrderId(options.cursor) } : undefined;

    return db.orderOperationalMessage.findMany({
      where: { orderId: id },
      take: options.take,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      ...(cursor
        ? {
            skip: 1,
            cursor,
          }
        : {}),
    });
  }

  findOperationalMessageById(
    orderId: number,
    messageId: number,
    client?: TransactionClient,
  ): Prisma.PrismaPromise<OrderOperationalMessage | null> {
    return this.getClient(client).orderOperationalMessage.findFirst({
      where: {
        id: this.normalizeOrderId(messageId),
        orderId: this.normalizeOrderId(orderId),
      },
    });
  }
}
