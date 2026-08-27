import { RoleName, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { RoleService } from '../src/modules/roles/role-service';
import { UserService } from '../src/modules/users/user-service';

const logger = { error: vi.fn() } as unknown as Logger;

describe('universal courier invariants', () => {
  it('rejects courier registration payloads that contain a merchant id', async () => {
    const service = new UserService({} as PrismaClient, logger);

    await expect(
      service.registerUser({
        email: 'courier@example.com',
        password: 'Sup3rS3cret!',
        role: RoleName.COURIER,
        merchantId: 42,
      }),
    ).rejects.toMatchObject({
      status: 400,
      detail: 'Courier users cannot be registered with a merchant association',
    });
  });

  it('rejects assigning the courier role while the user belongs to a merchant', async () => {
    const addRole = vi.fn();
    const createCourier = vi.fn();
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 20,
          roles: [],
          merchantMemberships: [{ merchantId: 42 }],
          courierProfile: null,
        }),
      },
      role: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 3, name: RoleName.COURIER }),
      },
      userRole: { upsert: addRole },
      courier: { upsert: createCourier },
    } as unknown as PrismaClient;
    const service = new RoleService(prisma, logger);

    await expect(service.assignRole(20, 'COURIER', 1)).rejects.toMatchObject({
      status: 409,
      detail: 'Remove the user merchant membership before assigning the courier role',
    });
    expect(addRole).not.toHaveBeenCalled();
    expect(createCourier).not.toHaveBeenCalled();
  });

  it('removes courier eligibility while retaining the profile for historical references', async () => {
    const now = new Date('2026-08-27T00:00:00.000Z');
    const courierProfile = { id: 7, userId: 20 };
    const findUser = vi
      .fn()
      .mockResolvedValueOnce({
        id: 20,
        email: 'courier@example.com',
        nickname: null,
        phone: null,
        isActive: true,
        roles: [
          { roleId: 3, role: { id: 3, name: RoleName.COURIER } },
          { roleId: 4, role: { id: 4, name: RoleName.CUSTOMER } },
        ],
        merchantMemberships: [],
        courierProfile,
        createdAt: now,
        updatedAt: now,
      })
      .mockResolvedValueOnce({
        id: 20,
        email: 'courier@example.com',
        nickname: null,
        phone: null,
        isActive: true,
        roles: [{ roleId: 4, role: { id: 4, name: RoleName.CUSTOMER } }],
        merchantMemberships: [],
        courierProfile,
        createdAt: now,
        updatedAt: now,
      });
    const removeRole = vi.fn().mockResolvedValue({});
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      user: { findUnique: findUser },
      role: { findUnique: vi.fn().mockResolvedValue({ id: 3, name: RoleName.COURIER }) },
      userRole: { delete: removeRole },
      courier: { delete: vi.fn() },
      outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaClient;
    const service = new RoleService(prisma, logger);

    const result = await service.removeRole(20, RoleName.COURIER, 1);

    expect(result.user.roles).toEqual([RoleName.CUSTOMER]);
    expect(result.user.courierId).toBeNull();
    expect(removeRole).toHaveBeenCalled();
    expect(prisma.courier.delete).not.toHaveBeenCalled();
  });
});
