import type { PrismaClient, Product } from '#prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { ProductService } from '../src/modules/products/product-service';

const product = (overrides: Partial<Product> = {}): Product =>
  ({
    id: 1,
    merchantId: 10,
    catalogNumber: 4,
    type: 'PRODUCT',
    sku: 'SKU-1',
    name: 'Producto',
    description: null,
    price: { toString: () => '1000' } as Product['price'],
    currency: 'PYG',
    available: true,
    availabilityStatus: 'AVAILABLE',
    metadata: null,
    createdAt: new Date('2026-08-25T12:00:00Z'),
    updatedAt: new Date('2026-08-25T12:00:00Z'),
    ...overrides,
  }) as Product;

describe('merchant catalog numbering', () => {
  it('atomically allocates the next number when creating a product', async () => {
    const upsertCounter = vi.fn().mockResolvedValue({ merchantId: 10, lastNumber: 4 });
    const createProduct = vi.fn().mockResolvedValue(product());
    const transactionClient = {
      merchantCatalogCounter: { upsert: upsertCounter },
      product: { create: createProduct },
    };
    const prisma = {
      $transaction: vi.fn(async callback => callback(transactionClient)),
    } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    const created = await service.createProduct({
      merchantId: 10,
      sku: 'SKU-1',
      name: 'Producto',
      price: 1000,
      currency: 'PYG',
    });

    expect(upsertCounter).toHaveBeenCalledWith({
      where: { merchantId: 10 },
      create: { merchantId: 10, lastNumber: 1 },
      update: { lastNumber: { increment: 1 } },
    });
    expect(createProduct).toHaveBeenCalledWith({
      data: expect.objectContaining({
        merchantId: 10,
        catalogNumber: 4,
        sku: 'SKU-1',
      }),
    });
    expect(created.catalogNumber).toBe(4);
  });

  it('generates a unique SKU when the provided value is blank', async () => {
    const createProduct = vi.fn().mockResolvedValue(product());
    const transactionClient = {
      merchantCatalogCounter: {
        upsert: vi.fn().mockResolvedValue({ merchantId: 10, lastNumber: 4 }),
      },
      product: { create: createProduct },
    };
    const prisma = {
      $transaction: vi.fn(async callback => callback(transactionClient)),
    } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    await service.createProduct({
      merchantId: 10,
      sku: '   ',
      name: 'Producto sin SKU',
      price: 1000,
      currency: 'PYG',
    });

    expect(createProduct).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sku: expect.stringMatching(
          /^SKU-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
      }),
    });
  });

  it('allocates from the destination merchant counter when moving a product', async () => {
    const upsertCounter = vi.fn().mockResolvedValue({ merchantId: 20, lastNumber: 7 });
    const updateProduct = vi
      .fn()
      .mockResolvedValue(product({ merchantId: 20, catalogNumber: 7 }));
    const transactionClient = {
      merchantCatalogCounter: { upsert: upsertCounter },
      product: {
        findUnique: vi.fn().mockResolvedValue({ merchantId: 10 }),
        update: updateProduct,
      },
    };
    const prisma = {
      $transaction: vi.fn(async callback => callback(transactionClient)),
    } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    const updated = await service.updateProduct({ id: 1, merchantId: 20 });

    expect(upsertCounter).toHaveBeenCalledWith({
      where: { merchantId: 20 },
      create: { merchantId: 20, lastNumber: 1 },
      update: { lastNumber: { increment: 1 } },
    });
    expect(updateProduct).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { merchantId: 20, catalogNumber: 7 },
    });
    expect(updated.catalogNumber).toBe(7);
  });
});
