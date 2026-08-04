import type { PrismaClient, Product } from '#prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { ProductService } from '../src/modules/products/product-service';

const product = (overrides: Partial<Product> = {}): Product =>
  ({
    id: 1,
    merchantId: 10,
    type: 'PRODUCT',
    sku: 'SKU-1',
    name: 'Producto',
    description: null,
    price: { toString: () => '1000' } as Product['price'],
    currency: 'PYG',
    available: true,
    availabilityStatus: 'AVAILABLE',
    metadata: null,
    createdAt: new Date('2026-08-01T12:00:00Z'),
    updatedAt: new Date('2026-08-01T12:00:00Z'),
    ...overrides,
  }) as Product;

describe('ProductService availability', () => {
  it('lists every customer-facing state while excluding inactive items', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = { product: { findMany } } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    await service.listProducts({
      merchantId: 10,
      customerCatalogVisibleOnly: true,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          merchantId: 10,
          availabilityStatus: { not: 'INACTIVE' },
        },
      }),
    );
  });

  it.each([
    ['PAUSED', false],
    ['OUT_OF_STOCK', false],
    ['INACTIVE', false],
    ['AVAILABLE', true],
  ] as const)('keeps %s synchronized with available=%s', async (availabilityStatus, available) => {
    const update = vi.fn().mockResolvedValue(product({ availabilityStatus, available }));
    const prisma = { product: { update } } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    await service.updateProduct({ id: 1, availabilityStatus });

    expect(update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { availabilityStatus, available },
    });
  });

  it('maps the legacy available=false input to PAUSED', async () => {
    const update = vi
      .fn()
      .mockResolvedValue(product({ availabilityStatus: 'PAUSED', available: false }));
    const prisma = { product: { update } } as unknown as PrismaClient;
    const service = new ProductService(prisma);

    await service.updateProduct({ id: 1, available: false });

    expect(update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { availabilityStatus: 'PAUSED', available: false },
    });
  });
});
