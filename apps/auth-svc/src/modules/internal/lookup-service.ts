import type { Prisma, PrismaClient } from '#prisma/client';

export interface EntityReference {
  id: number;
  email?: string;
  name?: string;
  phone?: string;
}

export interface MerchantReference {
  id: number;
  name: string;
  contactEmail: string | null;
  metadata: Prisma.JsonValue | null;
  email?: string;
}

export interface CourierReference {
  id: number;
  name?: string;
  user?: EntityReference;
}

export interface LookupInput {
  userIds?: number[];
  merchantIds?: number[];
  courierIds?: number[];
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
  constructor(private readonly prisma: PrismaClient) {}

  async lookup(input: LookupInput): Promise<LookupResult> {
    const userIds = uniqueIds(input.userIds);
    const merchantIds = uniqueIds(input.merchantIds);
    const courierIds = uniqueIds(input.courierIds);

    const [users, merchants, couriers] = await Promise.all([
      userIds.length > 0
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, phone: true }
          })
        : Promise.resolve([]),
      merchantIds.length > 0
        ? this.prisma.merchant.findMany({
            where: { id: { in: merchantIds } },
            select: { id: true, name: true, contactEmail: true, metadata: true }
          })
        : Promise.resolve([]),
      courierIds.length > 0
        ? this.prisma.courier.findMany({
            where: { id: { in: courierIds } },
            select: {
              id: true,
              name: true,
              userId: true,
              user: {
                select: { email: true, phone: true }
              }
            }
          })
        : Promise.resolve([])
    ]);

    return {
      users: users.map(user => ({
        id: user.id,
        email: user.email,
        phone: user.phone ?? undefined
      })),
      merchants: merchants.map(merchant => ({
        id: merchant.id,
        name: merchant.name,
        contactEmail: merchant.contactEmail ?? null,
        metadata: merchant.metadata ?? null,
        email: merchant.contactEmail ?? undefined
      })),
      couriers: couriers.map(courier => ({
        id: courier.id,
        name: courier.name ?? undefined,
        user: {
          id: courier.userId,
          email: courier.user.email,
          phone: courier.user.phone ?? undefined
        }
      }))
    };
  }
}
