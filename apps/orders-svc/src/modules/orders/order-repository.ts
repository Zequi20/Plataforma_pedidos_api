import { Prisma, PrismaClient, type OrderStatus } from '@prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private getClient(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  create(data: Prisma.OrderCreateArgs['data'], client?: TransactionClient) {
    return this.getClient(client).order.create({
      data
    });
  }

  findById(orderId: string, client?: TransactionClient) {
    return this.getClient(client).order.findUnique({ where: { id: orderId } });
  }

  findDetailedById(orderId: string, client?: TransactionClient) {
    return this.getClient(client).order.findUnique({
      where: { id: orderId },
      include: {
        statusHistory: {
          orderBy: { changedAt: 'asc' }
        }
      }
    });
  }

  updateByIdAndVersion(
    orderId: string,
    version: number,
    data: Prisma.OrderUpdateArgs['data'],
    client?: TransactionClient
  ) {
    return this.getClient(client).order.update({
      where: {
        id_version: {
          id: orderId,
          version
        }
      },
      data
    });
  }

  list(where: Prisma.OrderWhereInput, options: { take: number; cursor?: string }, client?: TransactionClient) {
    const db = this.getClient(client);
    return db.order.findMany({
      where,
      take: options.take,
      orderBy: { createdAt: 'desc' },
      ...(options.cursor
        ? {
            skip: 1,
            cursor: { id: options.cursor }
          }
        : {}),
      include: {
        statusHistory: {
          orderBy: { changedAt: 'asc' }
        }
      }
    });
  }
}
