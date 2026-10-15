import type { Prisma } from '#prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { HttpError } from '@apipedidos/shared';

import type { MerchantProfile, MerchantService } from './merchant-service';

const merchantIdSchema = z.coerce.number().int().positive();

const metadataSchema = z.record(z.unknown()).nullable();

const createSchema = z.object({
  name: z.string().min(1).max(255),
  contactEmail: z.string().email().optional().nullable(),
  deliveryCost: z.coerce.number().nonnegative().optional(),
  isOpen: z.boolean().optional(),
  autoConfirmOrders: z.boolean().optional(),
  metadata: metadataSchema.optional(),
});

const updateSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    contactEmail: z.string().email().optional().nullable(),
    deliveryCost: z.coerce.number().nonnegative().optional(),
    isOpen: z.boolean().optional(),
    autoConfirmOrders: z.boolean().optional(),
    metadata: metadataSchema.optional(),
  })
  .refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

const listQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
});

export interface MerchantResponse {
  id: number;
  name: string;
  contactEmail: string | null;
  deliveryCost: number;
  isOpen: boolean;
  autoConfirmOrders: boolean;
  metadata: Prisma.JsonValue | null;
  createdAt: string;
  updatedAt: string;
}

const presentMerchant = (merchant: MerchantProfile): MerchantResponse => ({
  id: merchant.id,
  name: merchant.name,
  contactEmail: merchant.contactEmail ?? null,
  deliveryCost: merchant.deliveryCost,
  isOpen: merchant.isOpen,
  autoConfirmOrders: merchant.autoConfirmOrders,
  metadata: merchant.metadata ?? null,
  createdAt: merchant.createdAt.toISOString(),
  updatedAt: merchant.updatedAt.toISOString(),
});

type PublicMerchantResponse = Pick<
  MerchantResponse,
  'id' | 'name' | 'deliveryCost' | 'isOpen' | 'metadata'
>;

// Guests browsing the catalog only see what the storefront shows.
const presentPublicMerchant = (merchant: MerchantProfile): PublicMerchantResponse => ({
  id: merchant.id,
  name: merchant.name,
  deliveryCost: merchant.deliveryCost,
  isOpen: merchant.isOpen,
  metadata: merchant.metadata ?? null,
});

const presenterFor = (
  req: Request,
): ((merchant: MerchantProfile) => MerchantResponse | PublicMerchantResponse) =>
  req.user ? presentMerchant : presentPublicMerchant;

export class MerchantController {
  constructor(private readonly merchantService: MerchantService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const body = createSchema.parse(req.body);
    const merchant = await this.merchantService.createMerchant({
      name: body.name,
      contactEmail: body.contactEmail,
      deliveryCost: body.deliveryCost,
      isOpen: body.isOpen,
      autoConfirmOrders: body.autoConfirmOrders,
      metadata: body.metadata as Prisma.InputJsonValue | null | undefined,
    });

    res.status(201).json(presentMerchant(merchant));
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const merchantId = merchantIdSchema.parse(req.params.merchantId);
    const body = updateSchema.parse(req.body);
    const metadataIsOpen =
      body.metadata !== null && typeof body.metadata?.isOpen === 'boolean'
        ? body.metadata.isOpen
        : undefined;
    const merchant = await this.merchantService.updateMerchant(merchantId, {
      name: body.name,
      contactEmail: body.contactEmail,
      deliveryCost: body.deliveryCost,
      isOpen: body.isOpen ?? metadataIsOpen,
      autoConfirmOrders: body.autoConfirmOrders,
      metadata: body.metadata as Prisma.InputJsonValue | null | undefined,
    });

    res.status(200).json(presentMerchant(merchant));
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const query = listQuerySchema.parse(req.query);
    const merchants = await this.merchantService.listMerchants({
      limit: query.limit,
      cursor: query.cursor,
    });

    res.status(200).json({
      data: merchants.map(presenterFor(req)),
      cursor: merchants.length > 0 ? merchants[merchants.length - 1].id : null,
    });
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const merchantId = merchantIdSchema.parse(req.params.merchantId);
    const merchant = await this.merchantService.getMerchantById(merchantId);

    if (!merchant) {
      throw new HttpError(404, {
        title: 'Merchant not found',
        detail: 'Merchant does not exist',
      });
    }

    res.status(200).json(presenterFor(req)(merchant));
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const merchantId = merchantIdSchema.parse(req.params.merchantId);

    await this.merchantService.deleteMerchant(merchantId);
    res.status(204).send();
  };
}
