import type { Courier, Prisma, PrismaClient } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;
export type CourierWithUser = Prisma.CourierGetPayload<{
  include: {
    user: {
      select: {
        email: true;
        isActive: true;
        phone: true;
      };
    };
  };
}>;

export class CourierRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findById(id: number, client?: TransactionClient): Promise<CourierWithUser | null> {
    return this.db(client).courier.findUnique({
      where: { id },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true }
        }
      }
    });
  }

  findByUserId(userId: number, client?: TransactionClient): Promise<CourierWithUser | null> {
    return this.db(client).courier.findUnique({
      where: { userId },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true }
        }
      }
    });
  }

  createForUser(
    userId: number,
    metadata: Prisma.InputJsonValue | null,
    client?: TransactionClient
  ): Promise<CourierWithUser> {
    return this.db(client).courier.create({
      data: {
        userId,
        metadata
      },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true }
        }
      }
    });
  }

  updateMetadata(
    id: number,
    metadata: Prisma.InputJsonValue | null,
    client?: TransactionClient
  ): Promise<CourierWithUser> {
    return this.db(client).courier.update({
      where: { id },
      data: { metadata },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true }
        }
      }
    });
  }

  list(
    options: { take: number; cursor?: number },
    client?: TransactionClient
  ): Promise<CourierWithUser[]> {
    const cursor = options.cursor ? { id: options.cursor } : undefined;
    return this.db(client).courier.findMany({
      take: options.take,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true }
        }
      },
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
