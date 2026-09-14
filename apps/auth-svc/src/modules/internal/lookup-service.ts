import { RoleName, type Prisma, type PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { CourierPresenceStore } from '@apipedidos/shared';

export interface EntityReference {
  id: number;
  email?: string;
  nickname?: string;
  name?: string;
  phone?: string;
}

export interface MerchantReference {
  id: number;
  /** User that owns/represents the merchant profile for notifications. */
  userId?: number;
  name: string;
  contactEmail: string | null;
  deliveryCost: number;
  isOpen: boolean;
  autoConfirmOrders: boolean;
  metadata: Prisma.JsonValue | null;
  email?: string;
}

export interface CourierReference {
  id: number;
  name?: string;
  user?: EntityReference;
  available: boolean;
  isOnline: boolean;
  isFavorite?: boolean;
}

export interface LookupInput {
  userIds?: number[];
  merchantIds?: number[];
  courierIds?: number[];
  allCouriers?: boolean;
  operationalCouriersOnly?: boolean;
  favoriteForMerchantId?: number;
}

export interface LookupResult {
  users: EntityReference[];
  merchants: MerchantReference[];
  couriers: CourierReference[];
}

const uniqueIds = (ids: number[] | undefined): number[] => {
  if (!ids || ids.length === 0) {
    return [];
  }
  return Array.from(new Set(ids));
};

export class LookupService {
  private readonly courierPresence: CourierPresenceStore;

  constructor(
    private readonly prisma: PrismaClient,
    redis: Redis,
    private readonly logger: Logger,
  ) {
    this.courierPresence = new CourierPresenceStore(redis);
  }

  async lookup(input: LookupInput): Promise<LookupResult> {
    const userIds = uniqueIds(input.userIds);
    const merchantIds = uniqueIds(input.merchantIds);
    const courierIds = uniqueIds(input.courierIds);
    const operationalCouriersOnly = input.allCouriers || input.operationalCouriersOnly;
    const operationalUserWhere = {
      isActive: true,
      roles: {
        some: { role: { name: RoleName.COURIER } },
      },
    } as const;

    const [users, merchants, couriers, favoriteCouriers] = await Promise.all([
      userIds.length > 0
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, nickname: true, phone: true },
          })
        : Promise.resolve([]),
      merchantIds.length > 0
        ? this.prisma.merchant.findMany({
            where: { id: { in: merchantIds } },
            select: {
              id: true,
              name: true,
              contactEmail: true,
              deliveryCost: true,
              isOpen: true,
              autoConfirmOrders: true,
              metadata: true,
              members: {
                orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
                take: 1,
                select: { userId: true },
              },
            },
          })
        : Promise.resolve([]),
      input.allCouriers || courierIds.length > 0
        ? this.prisma.courier.findMany({
            where: input.allCouriers
              ? { available: true, user: operationalUserWhere }
              : {
                  id: { in: courierIds },
                  ...(operationalCouriersOnly
                    ? { available: true, user: operationalUserWhere }
                    : {}),
                },
            select: {
              id: true,
              name: true,
              available: true,
              userId: true,
              user: {
                select: { email: true, nickname: true, phone: true },
              },
            },
          })
        : Promise.resolve([]),
      input.favoriteForMerchantId && (input.allCouriers || courierIds.length > 0)
        ? this.prisma.merchantFavoriteCourier.findMany({
            where: {
              merchantId: input.favoriteForMerchantId,
              ...(operationalCouriersOnly
                ? { courier: { available: true, user: operationalUserWhere } }
                : { courierId: { in: courierIds } }),
            },
            select: { courierId: true },
          })
        : Promise.resolve([]),
    ]);

    let onlineCourierIds = new Set<number>();
    try {
      onlineCourierIds = await this.courierPresence.findOnlineCourierIds(
        couriers.map(courier => courier.id),
      );
    } catch (error) {
      this.logger.warn({ error }, 'Failed to read courier presence; treating couriers as offline');
    }

    const visibleCouriers = operationalCouriersOnly
      ? couriers.filter(courier => onlineCourierIds.has(courier.id))
      : couriers;

    const favoriteCourierIds = new Set(favoriteCouriers.map(favorite => favorite.courierId));

    return {
      users: users.map(user => ({
        id: user.id,
        email: user.email,
        nickname: user.nickname ?? undefined,
        phone: user.phone ?? undefined,
      })),
      merchants: merchants.map(merchant => ({
        id: merchant.id,
        userId: merchant.members?.[0]?.userId,
        name: merchant.name,
        contactEmail: merchant.contactEmail ?? null,
        deliveryCost: Number(merchant.deliveryCost),
        isOpen: merchant.isOpen,
        autoConfirmOrders: merchant.autoConfirmOrders,
        metadata: merchant.metadata ?? null,
        email: merchant.contactEmail ?? undefined,
      })),
      couriers: visibleCouriers.map(courier => ({
        id: courier.id,
        name: courier.name ?? undefined,
        available: courier.available,
        isOnline: courier.available && onlineCourierIds.has(courier.id),
        user: {
          id: courier.userId,
          email: courier.user.email,
          nickname: courier.user.nickname ?? undefined,
          phone: courier.user.phone ?? undefined,
        },
        ...(input.favoriteForMerchantId ? { isFavorite: favoriteCourierIds.has(courier.id) } : {}),
      })),
    };
  }
}
