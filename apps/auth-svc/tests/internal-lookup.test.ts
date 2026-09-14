import type { PrismaClient } from '#prisma/client';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { CourierPresenceStore } from '@apipedidos/shared';

import { LookupService } from '../src/modules/internal/lookup-service';

const createLookupService = async (
  prisma: PrismaClient,
  onlineCourierIds: number[] = [],
): Promise<LookupService> => {
  const redis = new Redis() as unknown as RedisClient;
  const presence = new CourierPresenceStore(redis);
  await Promise.all(
    onlineCourierIds.map(courierId =>
      presence.registerConnection(courierId, `test-connection-${String(courierId)}`),
    ),
  );

  return new LookupService(prisma, redis, { warn: vi.fn() } as unknown as Logger);
};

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
        members: [{ userId: 301 }],
      },
    ]);
    const prisma = {
      merchant: { findMany: findMerchants },
    } as unknown as PrismaClient;

    const service = await createLookupService(prisma);
    const result = await service.lookup({ merchantIds: [101] });

    expect(findMerchants).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ autoConfirmOrders: true }),
      }),
    );
    expect(result.merchants).toEqual([
      expect.objectContaining({ id: 101, autoConfirmOrders: false, userId: 301 }),
    ]);
  });

  it('returns only available couriers who are currently online', async () => {
    const findCouriers = vi.fn().mockResolvedValue([
      {
        id: 501,
        name: 'Courier 1',
        available: true,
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

    const service = await createLookupService(prisma, [501]);
    const result = await service.lookup({ allCouriers: true });

    expect(findCouriers).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          available: true,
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
        available: true,
        isOnline: true,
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
        available: true,
        userId: 401,
        user: { email: 'one@example.com', nickname: null, phone: null },
      },
      {
        id: 502,
        name: 'Global courier',
        available: true,
        userId: 402,
        user: { email: 'two@example.com', nickname: null, phone: null },
      },
    ];
    const findFavorites = vi.fn().mockResolvedValue([{ courierId: 501 }]);
    const prisma = {
      courier: { findMany: vi.fn().mockResolvedValue(couriers) },
      merchantFavoriteCourier: { findMany: findFavorites },
    } as unknown as PrismaClient;

    const service = await createLookupService(prisma, [501, 502]);
    const result = await service.lookup({
      allCouriers: true,
      favoriteForMerchantId: 101,
    });

    expect(findFavorites).toHaveBeenCalledWith({
      where: {
        merchantId: 101,
        courier: {
          available: true,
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
    const service = await createLookupService(prisma);

    await service.lookup({ courierIds: [501] });
    expect(findCouriers).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: { in: [501] } } }),
    );

    await service.lookup({ courierIds: [501], operationalCouriersOnly: true });
    expect(findCouriers).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          id: { in: [501] },
          available: true,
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

  it('fails closed when an eligible courier has no live connection', async () => {
    const findCouriers = vi.fn().mockResolvedValue([
      {
        id: 501,
        name: 'Offline courier',
        available: true,
        userId: 401,
        user: { email: 'offline@example.com', nickname: null, phone: null },
      },
    ]);
    const prisma = {
      courier: { findMany: findCouriers },
    } as unknown as PrismaClient;
    const service = await createLookupService(prisma);

    const result = await service.lookup({ allCouriers: true });

    expect(result.couriers).toEqual([]);
  });

  it('fails closed when courier presence cannot be read', async () => {
    const findCouriers = vi.fn().mockResolvedValue([
      {
        id: 501,
        name: 'Courier with unknown presence',
        available: true,
        userId: 401,
        user: { email: 'courier@example.com', nickname: null, phone: null },
      },
    ]);
    const prisma = {
      courier: { findMany: findCouriers },
    } as unknown as PrismaClient;
    const redis = {
      scard: vi.fn().mockRejectedValue(new Error('Redis unavailable')),
    } as unknown as RedisClient;
    const warn = vi.fn();
    const service = new LookupService(prisma, redis, { warn } as unknown as Logger);

    const result = await service.lookup({ allCouriers: true });

    expect(result.couriers).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
      'Failed to read courier presence; treating couriers as offline',
    );
  });
});
