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

const merchantScopeWhere = (merchantId?: number): Prisma.CourierWhereInput =>
  merchantId === undefined
    ? {}
    : {
        user: {
          merchantMemberships: {
            some: { merchantId },
          },
        },
      };

export class CourierRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findById(
    id: number,
    client?: TransactionClient,
    merchantId?: number,
  ): Promise<CourierWithUser | null> {
    return this.db(client).courier.findFirst({
      where: { id, ...merchantScopeWhere(merchantId) },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true },
        },
      },
    });
  }

  findByUserId(userId: number, client?: TransactionClient): Promise<CourierWithUser | null> {
    return this.db(client).courier.findUnique({
      where: { userId },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true },
        },
      },
    });
  }

  createForUser(
    userId: number,
    metadata: Prisma.InputJsonValue | null,
    name: string | null,
    client?: TransactionClient,
  ): Promise<CourierWithUser> {
    return this.db(client).courier.create({
      data: {
        userId,
        metadata,
        name,
      },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true },
        },
      },
    });
  }

  updateProfile(
    id: number,
    data: { metadata?: Prisma.InputJsonValue | null; name?: string | null },
    client?: TransactionClient,
  ): Promise<CourierWithUser> {
    const update: Prisma.CourierUpdateInput = {};

    if (data.metadata !== undefined) {
      update.metadata = data.metadata;
    }

    if (data.name !== undefined) {
      update.name = data.name;
    }

    return this.db(client).courier.update({
      where: { id },
      data: update,
      include: {
        user: {
          select: { email: true, isActive: true, phone: true },
        },
      },
    });
  }

  list(
    options: { take: number; cursor?: number; merchantId?: number },
    client?: TransactionClient,
  ): Promise<CourierWithUser[]> {
    const cursor = options.cursor ? { id: options.cursor } : undefined;
    return this.db(client).courier.findMany({
      where: merchantScopeWhere(options.merchantId),
      take: options.take,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: { email: true, isActive: true, phone: true },
        },
      },
      ...(cursor
        ? {
            skip: 1,
            cursor,
          }
        : {}),
    });
  }

  deleteById(id: number, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.delete({ where: { id } });
  }

  ensureForUser(userId: number, client?: TransactionClient): Promise<Courier> {
    return this.db(client).courier.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });
  }
}
