import type { Merchant, Prisma, PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';

import { HttpError } from '@apipedidos/shared';

import { MerchantRepository } from './merchant-repository';

export interface MerchantProfile {
  id: number;
  name: string;
  contactEmail: string | null;
  deliveryCost: number;
  isOpen: boolean;
  autoConfirmOrders: boolean;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMerchantInput {
  name: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  autoConfirmOrders?: boolean;
  metadata?: Prisma.InputJsonValue | null;
}

export interface UpdateMerchantInput {
  name?: string;
  contactEmail?: string | null;
  deliveryCost?: number;
  isOpen?: boolean;
  autoConfirmOrders?: boolean;
  metadata?: Prisma.InputJsonValue | null;
}

export interface ListMerchantsFilters {
  limit?: number;
  cursor?: number;
}

export class MerchantService {
  private readonly merchantRepository: MerchantRepository;

  constructor(
    prisma: PrismaClient,
    private readonly logger: Logger,
  ) {
    this.merchantRepository = new MerchantRepository(prisma);
  }

  private mapMerchant(record: Merchant): MerchantProfile {
    return {
      id: record.id,
      name: record.name,
      contactEmail: record.contactEmail ?? null,
      deliveryCost: Number(record.deliveryCost),
      isOpen: record.isOpen,
      autoConfirmOrders: record.autoConfirmOrders,
      metadata: record.metadata ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    } satisfies MerchantProfile;
  }

  async createMerchant(input: CreateMerchantInput): Promise<MerchantProfile> {
    try {
      const record = await this.merchantRepository.create({
        name: input.name,
        contactEmail: input.contactEmail,
        deliveryCost: input.deliveryCost,
        isOpen: input.isOpen,
        autoConfirmOrders: input.autoConfirmOrders,
        metadata: input.metadata ?? null,
      });

      return this.mapMerchant(record);
    } catch (error) {
      this.logger.error({ error }, 'Failed to create merchant');
      throw error;
    }
  }

  async updateMerchant(id: number, input: UpdateMerchantInput): Promise<MerchantProfile> {
    if (
      input.name === undefined &&
      input.contactEmail === undefined &&
      input.deliveryCost === undefined &&
      input.isOpen === undefined &&
      input.autoConfirmOrders === undefined &&
      input.metadata === undefined
    ) {
      throw new HttpError(400, {
        title: 'Invalid request',
        detail: 'At least one field must be provided',
      });
    }

    const existing = await this.merchantRepository.findById(id);
    if (!existing) {
      throw new HttpError(404, {
        title: 'Merchant not found',
        detail: 'Merchant does not exist',
      });
    }

    const updated = await this.merchantRepository.updateById(id, {
      name: input.name,
      contactEmail: input.contactEmail,
      deliveryCost: input.deliveryCost,
      isOpen: input.isOpen,
      autoConfirmOrders: input.autoConfirmOrders,
      metadata: input.metadata,
    });

    return this.mapMerchant(updated);
  }

  async getMerchantById(id: number): Promise<MerchantProfile | null> {
    const record = await this.merchantRepository.findById(id);
    return record ? this.mapMerchant(record) : null;
  }

  async listMerchants(filters: ListMerchantsFilters): Promise<MerchantProfile[]> {
    const take = Math.min(filters.limit ?? 20, 100);
    const records = await this.merchantRepository.list({
      take,
      cursor: filters.cursor,
    });

    return records.map(record => this.mapMerchant(record));
  }

  async deleteMerchant(id: number): Promise<void> {
    const existing = await this.merchantRepository.findById(id);
    if (!existing) {
      throw new HttpError(404, {
        title: 'Merchant not found',
        detail: 'Merchant does not exist',
      });
    }

    await this.merchantRepository.deleteById(id);
  }
}
