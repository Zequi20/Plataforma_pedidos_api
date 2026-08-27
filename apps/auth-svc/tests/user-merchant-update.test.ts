import type { PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { UserService } from '../src/modules/users/user-service';

const userRecord = (merchantId: number | null) => ({
  id: 20,
  email: 'user@example.com',
  nickname: 'User',
  phone: null,
  passwordHash: 'hash',
  isActive: true,
  roles: [],
  merchantMemberships:
    merchantId === null
      ? []
      : [
          {
            merchantId,
            merchant: {
              id: merchantId,
              name: `Merchant ${merchantId}`,
              contactEmail: null,
            },
          },
        ],
  courierProfile: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
});

const logger = { error: vi.fn() } as unknown as Logger;

describe('user merchant association updates', () => {
  it('changes the associated merchant without overwriting the membership role', async () => {
    const findUser = vi
      .fn()
      .mockResolvedValueOnce(userRecord(10))
      .mockResolvedValueOnce(userRecord(42));
    const upsertMember = vi.fn().mockResolvedValue({});
    const prisma = {
      user: { findUnique: findUser, update: vi.fn() },
      merchant: {
        findUnique: vi.fn().mockResolvedValue({ id: 42, name: 'Merchant 42' }),
      },
      merchantMember: { upsert: upsertMember, deleteMany: vi.fn() },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const updated = await service.updateUser(20, { merchantId: 42 });

    expect(upsertMember).toHaveBeenCalledWith({
      where: { userId: 20 },
      create: { merchantId: 42, userId: 20, role: 'OWNER' },
      update: { merchantId: 42 },
    });
    expect(updated.merchantId).toBe(42);
  });

  it('removes the current merchant association', async () => {
    const findUser = vi
      .fn()
      .mockResolvedValueOnce(userRecord(10))
      .mockResolvedValueOnce(userRecord(null));
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      user: { findUnique: findUser, update: vi.fn() },
      merchant: { findUnique: vi.fn() },
      merchantMember: { upsert: vi.fn(), deleteMany },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const updated = await service.updateUser(20, { merchantId: null });

    expect(deleteMany).toHaveBeenCalledWith({ where: { userId: 20 } });
    expect(updated.merchantId).toBeNull();
  });

  it('rejects associating a courier user with a merchant', async () => {
    const courierUser = {
      ...userRecord(null),
      roles: [{ roleId: 3, role: { id: 3, name: 'COURIER' } }],
      courierProfile: { id: 7, userId: 20 },
    };
    const findUser = vi.fn().mockResolvedValue(courierUser);
    const findMerchant = vi.fn();
    const prisma = {
      user: { findUnique: findUser, update: vi.fn() },
      merchant: { findUnique: findMerchant },
      merchantMember: { upsert: vi.fn(), deleteMany: vi.fn() },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.updateUser(20, { merchantId: 42 })).rejects.toMatchObject({
      status: 409,
      detail: 'Courier users cannot be associated with a merchant',
    });
    expect(findMerchant).not.toHaveBeenCalled();
  });

  it('allows associating a former courier whose profile is retained for history', async () => {
    const formerCourier = {
      ...userRecord(null),
      roles: [{ roleId: 4, role: { id: 4, name: 'CUSTOMER' } }],
      courierProfile: { id: 7, userId: 20 },
    };
    const updatedUser = {
      ...formerCourier,
      merchantMemberships: [
        {
          merchantId: 42,
          merchant: { id: 42, name: 'Merchant 42', contactEmail: null },
        },
      ],
    };
    const findUser = vi
      .fn()
      .mockResolvedValueOnce(formerCourier)
      .mockResolvedValueOnce(updatedUser);
    const upsertMember = vi.fn().mockResolvedValue({});
    const prisma = {
      user: { findUnique: findUser, update: vi.fn() },
      merchant: { findUnique: vi.fn().mockResolvedValue({ id: 42 }) },
      merchantMember: { upsert: upsertMember, deleteMany: vi.fn() },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const updated = await service.updateUser(20, { merchantId: 42 });

    expect(upsertMember).toHaveBeenCalled();
    expect(updated.merchantId).toBe(42);
    expect(updated.courierId).toBeNull();
  });
});
