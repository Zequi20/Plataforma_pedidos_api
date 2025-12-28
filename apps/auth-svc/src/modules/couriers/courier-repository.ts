import type { Courier, Prisma, PrismaClient } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class CourierRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findByUserId(userId: number, client?: TransactionClient): Promise<Courier | null> {
    return this.db(client).courier.findUnique({ where: { userId } });
  }

  ensureForUser(userId: number, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.upsert({
      where: { userId },
      update: {},
      create: { userId }
    });
  }
}
