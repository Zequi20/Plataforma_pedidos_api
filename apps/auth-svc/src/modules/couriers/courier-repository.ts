import type { Courier, Prisma, PrismaClient } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class CourierRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findById(id: number, client?: TransactionClient): Promise<Courier | null> {
    return this.db(client).courier.findUnique({ where: { id } });
  }

  findByUserId(userId: number, client?: TransactionClient): Promise<Courier | null> {
    return this.db(client).courier.findUnique({ where: { userId } });
  }

  createForUser(
    userId: number,
    metadata: Prisma.InputJsonValue | null,
    client?: TransactionClient
  ): Promise<Courier> {
    return this.db(client).courier.create({
      data: {
        userId,
        metadata
      }
    });
  }

  updateMetadata(id: number, metadata: Prisma.InputJsonValue | null, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.update({
      where: { id },
      data: { metadata }
    });
  }

  list(
    options: { take: number; cursor?: number },
    client?: TransactionClient
  ): Promise<Courier[]> {
    const cursor = options.cursor ? { id: options.cursor } : undefined;
    return this.db(client).courier.findMany({
      take: options.take,
      orderBy: { createdAt: 'desc' },
      ...(cursor
        ? {
            skip: 1,
            cursor
          }
        : {})
    });
  }

  deleteById(id: number, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.delete({ where: { id } });
  }

  ensureForUser(userId: number, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.upsert({
      where: { userId },
      update: {},
      create: { userId }
    });
  }
}
