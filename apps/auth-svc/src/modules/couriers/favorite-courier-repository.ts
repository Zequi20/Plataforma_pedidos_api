import { RoleName, type Prisma, type PrismaClient } from '#prisma/client';

import type { TransactionClient } from './courier-repository';

export type FavoriteCourierWithCourier = Prisma.MerchantFavoriteCourierGetPayload<{
  include: {
    courier: {
      include: {
        user: {
          select: {
            email: true;
            isActive: true;
            phone: true;
          };
        };
      };
    };
  };
}>;

const favoriteCourierInclude = {
  courier: {
    include: {
      user: {
        select: {
          email: true,
          isActive: true,
          phone: true,
        },
      },
    },
  },
} as const;

export class FavoriteCourierRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  upsert(
    merchantId: number,
    courierId: number,
    client?: TransactionClient,
  ): Promise<FavoriteCourierWithCourier> {
    return this.db(client).merchantFavoriteCourier.upsert({
      where: {
        merchantId_courierId: { merchantId, courierId },
      },
      create: { merchantId, courierId },
      update: {},
      include: favoriteCourierInclude,
    });
  }

  remove(
    merchantId: number,
    courierId: number,
    client?: TransactionClient,
  ): Promise<Prisma.BatchPayload> {
    return this.db(client).merchantFavoriteCourier.deleteMany({
      where: { merchantId, courierId },
    });
  }

  list(
    merchantId: number,
    options: { take: number; cursor?: number },
    client?: TransactionClient,
  ): Promise<FavoriteCourierWithCourier[]> {
    return this.db(client).merchantFavoriteCourier.findMany({
      where: {
        merchantId,
        courier: {
          user: {
            isActive: true,
            roles: {
              some: { role: { name: RoleName.COURIER } },
            },
          },
        },
        ...(options.cursor ? { courierId: { lt: options.cursor } } : {}),
      },
      take: options.take,
      orderBy: { courierId: 'desc' },
      include: favoriteCourierInclude,
    });
  }
}
