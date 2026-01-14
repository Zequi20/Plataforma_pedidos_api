import type { Merchant, MerchantMember, MerchantRole, Prisma, PrismaClient } from '#prisma/client';

export type TransactionClient = PrismaClient | Prisma.TransactionClient;

export class MerchantRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private db(client?: TransactionClient): TransactionClient {
    return client ?? this.prisma;
  }

  findById(id: number, client?: TransactionClient): Promise<Merchant | null> {
    return this.db(client).merchant.findUnique({ where: { id } });
  }

  create(data: { name: string; contactEmail?: string | null; metadata?: Prisma.InputJsonValue }, client?: TransactionClient):
    Promise<Merchant> {
    return this.db(client).merchant.create({
      data: {
        name: data.name,
        contactEmail: data.contactEmail ?? null,
        metadata: data.metadata ?? null
      }
    });
  }

  updateById(
    id: number,
    data: { name?: string; contactEmail?: string | null; metadata?: Prisma.InputJsonValue | null },
    client?: TransactionClient
  ): Promise<Merchant> {
    const update: Prisma.MerchantUpdateInput = {};

    if (data.name !== undefined) {
      update.name = data.name;
    }

    if (data.contactEmail !== undefined) {
      update.contactEmail = data.contactEmail;
    }

    if (data.metadata !== undefined) {
      update.metadata = data.metadata;
    }

    return this.db(client).merchant.update({
      where: { id },
      data: update
    });
  }

  list(
    options: { take: number; cursor?: number },
    client?: TransactionClient
  ): Promise<Merchant[]> {
    const cursor = options.cursor ? { id: options.cursor } : undefined;
    return this.db(client).merchant.findMany({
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

  deleteById(id: number, client?: TransactionClient): Promise<Merchant> {
    return this.db(client).merchant.delete({ where: { id } });
  }

  upsertMember(
    merchantId: number,
    userId: number,
    role: MerchantRole,
    client?: TransactionClient
  ): Promise<MerchantMember> {
    return this.db(client).merchantMember.upsert({
      where: {
        userId
      },
      create: {
        merchantId,
        userId,
        role
      },
      update: {
        merchantId,
        role
      }
    });
  }
}
