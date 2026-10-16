import { RoleName, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { UserService } from '../src/modules/users/user-service';

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;

const courierRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 50,
  email: 'repartidor@example.com',
  nickname: 'Repartidor',
  phone: '0981123456',
  passwordHash: 'hash',
  googleSub: null,
  isActive: true,
  deletedAt: null,
  roles: [{ roleId: 3, role: { id: 3, name: RoleName.COURIER } }],
  merchantMemberships: [],
  courierProfile: { id: 9, name: 'Repartidor', available: true },
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
});

describe('admin account erasure', () => {
  it('anonymizes a courier account and its courier profile', async () => {
    const update = vi.fn().mockResolvedValue({});
    const courierUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(courierRecord()), update },
      courier: { updateMany: courierUpdateMany },
    } as unknown as PrismaClient;

    const deletedAt = await new UserService(prisma, logger).deleteAccountAsAdmin(50);

    expect(deletedAt).toBeInstanceOf(Date);
    expect(update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: expect.objectContaining({
        email: 'deleted-50@deleted.invalid',
        nickname: null,
        phone: null,
        passwordHash: null,
        googleSub: null,
        isActive: false,
      }),
    });
    expect(courierUpdateMany).toHaveBeenCalledWith({
      where: { userId: 50 },
      data: expect.objectContaining({ name: null, available: false }),
    });
  });

  it('returns null for an account that was already deleted', async () => {
    const update = vi.fn();
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue(courierRecord({ deletedAt: new Date() })),
        update,
      },
      courier: { updateMany: vi.fn() },
    } as unknown as PrismaClient;

    const deletedAt = await new UserService(prisma, logger).deleteAccountAsAdmin(50);

    expect(deletedAt).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });
});
