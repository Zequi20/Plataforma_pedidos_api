import { Prisma } from '#prisma/client';
import type { Merchant, MerchantMember, MerchantRole, PrismaClient } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class MerchantRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findById(id: number, client?: TransactionClient): Promise<Merchant | null> {
    return this.db(client).merchant.findUnique({ where: { id } });
  }

  create(
    data: {
      name: string;
      contactEmail?: string | null;
      deliveryCost?: Prisma.Decimal | number | string;
      isOpen?: boolean;
      autoConfirmOrders?: boolean;
      metadata?: Prisma.InputJsonValue | null;
    },
    client?: TransactionClient,
  ): Promise<Merchant> {
    return this.db(client).merchant.create({
      data: {
        name: data.name,
        contactEmail: data.contactEmail ?? null,
        deliveryCost: data.deliveryCost ?? 0,
        isOpen: data.isOpen ?? true,
        autoConfirmOrders: data.autoConfirmOrders ?? false,
        metadata: data.metadata ?? Prisma.JsonNull,
      },
    });
  }

  updateById(
    id: number,
    data: {
      name?: string;
      contactEmail?: string | null;
      deliveryCost?: Prisma.Decimal | number | string;
      isOpen?: boolean;
      autoConfirmOrders?: boolean;
      metadata?: Prisma.InputJsonValue | null;
    },
    client?: TransactionClient,
  ): Promise<Merchant> {
    const update: Prisma.MerchantUpdateInput = {};

    if (data.name !== undefined) {
      update.name = data.name;
    }

    if (data.contactEmail !== undefined) {
      update.contactEmail = data.contactEmail;
    }

    if (data.deliveryCost !== undefined) {
      update.deliveryCost = data.deliveryCost;
    }

    if (data.isOpen !== undefined) {
      update.isOpen = data.isOpen;
    }

    if (data.autoConfirmOrders !== undefined) {
      update.autoConfirmOrders = data.autoConfirmOrders;
    }

    if (data.metadata !== undefined) {
      update.metadata = data.metadata ?? Prisma.JsonNull;
    }

    return this.db(client).merchant.update({
      where: { id },
      data: update,
    });
  }

  list(
    options: { take: number; cursor?: number },
    client?: TransactionClient,
  ): Promise<Merchant[]> {
    const cursor = options.cursor ? { id: options.cursor } : undefined;
    return this.db(client).merchant.findMany({
      take: options.take,
      orderBy: { createdAt: 'desc' },
      ...(cursor
        ? {
            skip: 1,
            cursor,
          }
        : {}),
    });
  }

  deleteById(id: number, client?: TransactionClient): Promise<Merchant> {
    return this.db(client).merchant.delete({ where: { id } });
  }

  upsertMember(
    merchantId: number,
    userId: number,
    role: MerchantRole,
    client?: TransactionClient,
  ): Promise<MerchantMember> {
    return this.db(client).merchantMember.upsert({
      where: {
        userId,
      },
      create: {
        merchantId,
        userId,
        role,
      },
      update: {
        merchantId,
        role,
      },
    });
  }

  setMemberMerchant(
    merchantId: number,
    userId: number,
    defaultRole: MerchantRole,
    client?: TransactionClient,
  ): Promise<MerchantMember> {
    return this.db(client).merchantMember.upsert({
      where: {
        userId,
      },
      create: {
        merchantId,
        userId,
        role: defaultRole,
      },
      update: {
        merchantId,
      },
    });
  }

  removeMemberForUser(userId: number, client?: TransactionClient): Promise<Prisma.BatchPayload> {
    return this.db(client).merchantMember.deleteMany({
      where: { userId },
    });
  }
}
