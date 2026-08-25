import {
  Prisma,
  type CatalogItemType,
  type PrismaClient,
  type Product,
  type ProductAvailabilityStatus,
} from '#prisma/client';
import { randomUUID } from 'node:crypto';

export interface CreateProductInput {
  merchantId: number;
  type?: CatalogItemType;
  sku?: string;
  name: string;
  description?: string;
  price: number;
  currency: string;
  available?: boolean;
  availabilityStatus?: ProductAvailabilityStatus;
  metadata?: Record<string, unknown>;
}

export interface UpdateProductInput {
  id: number;
  merchantId?: number;
  type?: CatalogItemType;
  sku?: string;
  name?: string;
  description?: string | null;
  price?: number;
  currency?: string;
  available?: boolean;
  availabilityStatus?: ProductAvailabilityStatus;
  metadata?: Record<string, unknown> | null;
}

export interface ListProductsFilters {
  merchantId?: number;
  type?: CatalogItemType;
  available?: boolean;
  availabilityStatus?: ProductAvailabilityStatus;
  customerCatalogVisibleOnly?: boolean;
  query?: string;
  limit?: number;
  cursor?: number;
}

export interface ImportProductRowInput {
  rowNumber: number;
  type?: CatalogItemType;
  sku?: string;
  name: string;
  description?: string;
  price: number;
  currency: string;
  available?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ProductImportError {
  row: number;
  sku?: string;
  field?: string;
  message: string;
}

export interface ImportProductsInput {
  merchantId: number;
  totalRows: number;
  rows: ImportProductRowInput[];
  errors?: ProductImportError[];
}

export interface ImportProductsResult {
  processed: number;
  created: number;
  failed: number;
  errors: ProductImportError[];
}

export class ProductService {
  constructor(private readonly prisma: PrismaClient) {}

  private resolveSku(sku: string | undefined): string {
    const providedSku = sku?.trim();
    return providedSku || `SKU-${randomUUID()}`;
  }

  private async allocateCatalogNumber(
    client: Prisma.TransactionClient,
    merchantId: number,
  ): Promise<number> {
    const counter = await client.merchantCatalogCounter.upsert({
      where: { merchantId },
      create: { merchantId, lastNumber: 1 },
      update: { lastNumber: { increment: 1 } },
    });

    return counter.lastNumber;
  }

  private resolveAvailability(
    availabilityStatus: ProductAvailabilityStatus | undefined,
    available: boolean | undefined,
  ): { available: boolean; availabilityStatus: ProductAvailabilityStatus } | undefined {
    if (availabilityStatus !== undefined) {
      return {
        available: availabilityStatus === 'AVAILABLE',
        availabilityStatus,
      };
    }

    if (available !== undefined) {
      return {
        available,
        availabilityStatus: available ? 'AVAILABLE' : 'PAUSED',
      };
    }

    return undefined;
  }

  private toMetadataInput(
    metadata: Record<string, unknown> | null | undefined,
  ): Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue | undefined {
    if (metadata === undefined) return undefined;
    if (metadata === null) return Prisma.DbNull;
    return metadata as Prisma.InputJsonValue;
  }

  async createProduct(input: CreateProductInput): Promise<Product> {
    const price = new Prisma.Decimal(input.price);
    const sku = this.resolveSku(input.sku);
    const availability = this.resolveAvailability(input.availabilityStatus, input.available) ?? {
      available: true,
      availabilityStatus: 'AVAILABLE' as const,
    };

    return this.prisma.$transaction(async tx => {
      const catalogNumber = await this.allocateCatalogNumber(tx, input.merchantId);

      return tx.product.create({
        data: {
          merchantId: input.merchantId,
          catalogNumber,
          type: input.type ?? 'PRODUCT',
          sku,
          name: input.name,
          description: input.description,
          price,
          currency: input.currency,
          ...availability,
          metadata: this.toMetadataInput(input.metadata),
        },
      });
    });
  }

  async listProducts(filters: ListProductsFilters): Promise<Product[]> {
    const where: Prisma.ProductWhereInput = {};

    if (filters.merchantId) {
      where.merchantId = filters.merchantId;
    }

    if (filters.type) {
      where.type = filters.type;
    }

    if (typeof filters.available === 'boolean') {
      where.available = filters.available;
    }

    if (filters.customerCatalogVisibleOnly) {
      where.availabilityStatus = { not: 'INACTIVE' };
    } else if (filters.availabilityStatus) {
      where.availabilityStatus = filters.availabilityStatus;
    }

    if (filters.query) {
      const q = filters.query.trim();
      if (q.length > 0) {
        where.OR = [
          { name: { contains: q, mode: 'insensitive' } },
          { sku: { contains: q, mode: 'insensitive' } },
        ];
      }
    }

    const take = Math.min(filters.limit ?? 20, 100);

    return this.prisma.product.findMany({
      where,
      take,
      orderBy: { createdAt: 'desc' },
      ...(filters.cursor ? { skip: 1, cursor: { id: filters.cursor } } : {}),
    });
  }

  async getProductById(id: number): Promise<Product | null> {
    return this.prisma.product.findUnique({
      where: { id },
    });
  }

  async updateProduct(input: UpdateProductInput): Promise<Product> {
    const data: Prisma.ProductUpdateInput = {};

    if (input.type !== undefined) data.type = input.type;
    if (input.sku !== undefined) data.sku = input.sku;
    if (input.name !== undefined) data.name = input.name;
    if (input.description !== undefined) data.description = input.description;
    if (input.price !== undefined) data.price = new Prisma.Decimal(input.price);
    if (input.currency !== undefined) data.currency = input.currency;
    const availability = this.resolveAvailability(input.availabilityStatus, input.available);
    if (availability) {
      data.available = availability.available;
      data.availabilityStatus = availability.availabilityStatus;
    }
    if (input.metadata !== undefined) data.metadata = this.toMetadataInput(input.metadata);

    if (input.merchantId !== undefined) {
      return this.prisma.$transaction(async tx => {
        const current = await tx.product.findUnique({
          where: { id: input.id },
          select: { merchantId: true },
        });

        data.merchantId = input.merchantId;
        if (current && current.merchantId !== input.merchantId) {
          data.catalogNumber = await this.allocateCatalogNumber(tx, input.merchantId);
        }

        return tx.product.update({
          where: { id: input.id },
          data,
        });
      });
    }

    return this.prisma.product.update({
      where: { id: input.id },
      data,
    });
  }

  async deleteProduct(id: number): Promise<Product> {
    return this.prisma.product.delete({
      where: { id },
    });
  }

  async importProducts(input: ImportProductsInput): Promise<ImportProductsResult> {
    const errors: ProductImportError[] = [...(input.errors ?? [])];
    const candidates: ImportProductRowInput[] = [];
    const seenSkus = new Map<string, number>();

    for (const row of input.rows) {
      const sku = row.sku?.trim();
      if (!sku) {
        candidates.push({ ...row, sku: undefined });
        continue;
      }

      const normalizedSku = sku.toLowerCase();
      const firstRow = seenSkus.get(normalizedSku);

      if (firstRow !== undefined) {
        errors.push({
          row: row.rowNumber,
          sku,
          field: 'sku',
          message: `SKU is duplicated in the import file. First occurrence is row ${firstRow}`,
        });
        continue;
      }

      seenSkus.set(normalizedSku, row.rowNumber);
      candidates.push({ ...row, sku });
    }

    if (candidates.length === 0) {
      return {
        processed: input.totalRows,
        created: 0,
        failed: new Set(errors.map(error => error.row)).size,
        errors,
      };
    }

    const candidatesWithSku = candidates.filter(
      (row): row is ImportProductRowInput & { sku: string } => Boolean(row.sku),
    );
    const existingProducts =
      candidatesWithSku.length > 0
        ? await this.prisma.product.findMany({
            where: {
              OR: candidatesWithSku.map(row => ({
                sku: {
                  equals: row.sku,
                  mode: 'insensitive',
                },
              })),
            },
            select: {
              sku: true,
            },
          })
        : [];
    const existingSkus = new Set(existingProducts.map(product => product.sku.toLowerCase()));
    const rowsToCreate = candidates.filter(row => {
      if (!row.sku || !existingSkus.has(row.sku.toLowerCase())) {
        return true;
      }

      errors.push({
        row: row.rowNumber,
        sku: row.sku,
        field: 'sku',
        message: 'SKU already exists',
      });

      return false;
    });

    let created = 0;

    for (const row of rowsToCreate) {
      try {
        await this.createProduct({
          merchantId: input.merchantId,
          type: row.type,
          sku: row.sku,
          name: row.name,
          description: row.description,
          price: row.price,
          currency: row.currency,
          available: row.available,
          metadata: row.metadata,
        });
        created += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          errors.push({
            row: row.rowNumber,
            sku: row.sku,
            field: 'sku',
            message: 'SKU already exists',
          });
          continue;
        }

        throw error;
      }
    }

    return {
      processed: input.totalRows,
      created,
      failed: new Set(errors.map(error => error.row)).size,
      errors,
    };
  }
}
