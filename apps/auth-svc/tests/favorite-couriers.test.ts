import type { PrismaClient } from '#prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { FavoriteCourierService } from '../src/modules/couriers/favorite-courier-service';

const now = new Date('2026-08-26T12:00:00.000Z');

const courier = {
  id: 7,
  userId: 20,
  name: 'Universal courier',
  available: true,
  metadata: null,
  createdAt: now,
  updatedAt: now,
  user: {
    email: 'courier@example.com',
    phone: '+595981000001',
    isActive: true,
  },
};

const favorite = {
  merchantId: 42,
  courierId: courier.id,
  createdAt: now,
  updatedAt: now,
  courier,
};

describe('FavoriteCourierService', () => {
  it('upserts a favorite using the merchant and courier composite key', async () => {
    const upsert = vi.fn().mockResolvedValue(favorite);
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      merchant: { findUnique: vi.fn().mockResolvedValue({ id: 42 }) },
      courier: {
        findUnique: vi.fn().mockResolvedValue(courier),
        findFirst: vi.fn().mockResolvedValue(courier),
      },
      merchantFavoriteCourier: { upsert },
    } as unknown as PrismaClient;
    const service = new FavoriteCourierService(prisma);

    const result = await service.addFavorite(42, 7);

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { merchantId_courierId: { merchantId: 42, courierId: 7 } },
        create: { merchantId: 42, courierId: 7 },
        update: {},
      }),
    );
    expect(result).toMatchObject({
      merchantId: 42,
      favoritedAt: now,
      courier: { id: 7, isActive: true, user: { id: 20 } },
    });
  });

  it('rejects favoriting a courier profile that is no longer operational', async () => {
    const upsert = vi.fn();
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      merchant: { findUnique: vi.fn().mockResolvedValue({ id: 42 }) },
      courier: {
        findUnique: vi.fn().mockResolvedValue(courier),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      merchantFavoriteCourier: { upsert },
    } as unknown as PrismaClient;
    const service = new FavoriteCourierService(prisma);

    await expect(service.addFavorite(42, 7)).rejects.toMatchObject({
      status: 409,
      detail: 'Courier must have an active account and the COURIER role to be favorited',
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('keeps each merchant favorite list independently scoped', async () => {
    const findMany = vi.fn().mockResolvedValue([favorite]);
    const prisma = {
      merchant: { findUnique: vi.fn().mockResolvedValue({ id: 42 }) },
      merchantFavoriteCourier: { findMany },
    } as unknown as PrismaClient;
    const service = new FavoriteCourierService(prisma);

    const result = await service.listFavorites(42, { limit: 10, cursor: 9 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          merchantId: 42,
          courier: {
            user: {
              isActive: true,
              roles: {
                some: { role: { name: 'COURIER' } },
              },
            },
          },
          courierId: { lt: 9 },
        },
        take: 10,
        orderBy: { courierId: 'desc' },
      }),
    );
    expect(result).toHaveLength(1);
  });

  it('removes only the requested merchant-courier association and is idempotent', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = {
      merchant: { findUnique: vi.fn().mockResolvedValue({ id: 42 }) },
      merchantFavoriteCourier: { deleteMany },
    } as unknown as PrismaClient;
    const service = new FavoriteCourierService(prisma);

    await service.removeFavorite(42, 7);

    expect(deleteMany).toHaveBeenCalledWith({ where: { merchantId: 42, courierId: 7 } });
  });
});
