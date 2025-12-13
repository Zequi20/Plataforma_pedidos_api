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
