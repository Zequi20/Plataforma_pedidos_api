import type { PrismaClient } from '#prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { LookupService } from '../src/modules/internal/lookup-service';

describe('LookupService', () => {
  it('exposes the merchant automatic confirmation preference to internal consumers', async () => {
    const findMerchants = vi.fn().mockResolvedValue([
      {
        id: 101,
        name: 'Slow kitchen',
        contactEmail: null,
        deliveryCost: 0,
        isOpen: true,
        autoConfirmOrders: false,
        metadata: null,
      },
    ]);
    const prisma = {
      merchant: { findMany: findMerchants },
    } as unknown as PrismaClient;

    const result = await new LookupService(prisma).lookup({ merchantIds: [101] });

    expect(findMerchants).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ autoConfirmOrders: true }),
      }),
    );
    expect(result.merchants).toEqual([
      expect.objectContaining({ id: 101, autoConfirmOrders: false }),
    ]);
  });

  it('returns all couriers whose users are active and retain the courier role', async () => {
    const findCouriers = vi.fn().mockResolvedValue([
      {
        id: 501,
        name: 'Courier 1',
        userId: 401,
        user: {
          email: 'courier@example.com',
          nickname: null,
          phone: '+595981000001',
        },
      },
    ]);
    const prisma = {
      courier: { findMany: findCouriers },
    } as unknown as PrismaClient;

    const result = await new LookupService(prisma).lookup({ allCouriers: true });

    expect(findCouriers).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          user: {
            isActive: true,
            roles: {
              some: { role: { name: 'COURIER' } },
            },
          },
        },
      }),
    );
    expect(result.couriers).toEqual([
      {
        id: 501,
        name: 'Courier 1',
        user: {
          id: 401,
          email: 'courier@example.com',
          phone: '+595981000001',
        },
      },
    ]);
  });

  it('marks favorites for the requested merchant without excluding universal couriers', async () => {
    const couriers = [
      {
        id: 501,
        name: 'Favorite courier',
        userId: 401,
        user: { email: 'one@example.com', nickname: null, phone: null },
      },
      {
        id: 502,
        name: 'Global courier',
        userId: 402,
        user: { email: 'two@example.com', nickname: null, phone: null },
      },
    ];
    const findFavorites = vi.fn().mockResolvedValue([{ courierId: 501 }]);
    const prisma = {
      courier: { findMany: vi.fn().mockResolvedValue(couriers) },
      merchantFavoriteCourier: { findMany: findFavorites },
    } as unknown as PrismaClient;

    const result = await new LookupService(prisma).lookup({
      allCouriers: true,
      favoriteForMerchantId: 101,
    });

    expect(findFavorites).toHaveBeenCalledWith({
      where: {
        merchantId: 101,
        courier: {
          user: {
            isActive: true,
            roles: {
              some: { role: { name: 'COURIER' } },
            },
          },
        },
      },
      select: { courierId: true },
    });
    expect(
      result.couriers.map(courier => ({ id: courier.id, isFavorite: courier.isFavorite })),
    ).toEqual([
      { id: 501, isFavorite: true },
      { id: 502, isFavorite: false },
    ]);
  });

  it('keeps historical courier lookups permissive but validates assignment lookups', async () => {
    const findCouriers = vi.fn().mockResolvedValue([]);
    const prisma = {
      courier: { findMany: findCouriers },
    } as unknown as PrismaClient;
    const service = new LookupService(prisma);

    await service.lookup({ courierIds: [501] });
    expect(findCouriers).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: { in: [501] } } }),
    );

    await service.lookup({ courierIds: [501], operationalCouriersOnly: true });
    expect(findCouriers).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          id: { in: [501] },
          user: {
            isActive: true,
            roles: {
              some: { role: { name: 'COURIER' } },
            },
          },
        },
      }),
    );
  });
});
