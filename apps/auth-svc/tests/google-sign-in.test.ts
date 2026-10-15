import { RoleName, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { UserService } from '../src/modules/users/user-service';

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;

const customerRole = { roleId: 4, role: { id: 4, name: RoleName.CUSTOMER } };

const userRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 30,
  email: 'ana@gmail.com',
  nickname: null,
  phone: null,
  passwordHash: 'hash',
  googleSub: null,
  isActive: true,
  deletedAt: null,
  roles: [customerRole],
  merchantMemberships: [],
  courierProfile: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
});

const identity = {
  googleSub: 'google-sub-1',
  email: 'ana@gmail.com',
  emailVerified: true,
  name: 'Ana Benítez',
};

describe('Google sign-in', () => {
  it('creates a customer account for a new Google identity', async () => {
    const create = vi.fn().mockResolvedValue({ id: 31 });
    const addRole = vi.fn().mockResolvedValue({});
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null) // by googleSub
      .mockResolvedValueOnce(null) // by email
      .mockResolvedValueOnce(
        userRecord({
          id: 31,
          passwordHash: null,
          googleSub: 'google-sub-1',
          nickname: 'Ana Benítez',
        }),
      );
    const prisma = {
      user: { findUnique, create },
      role: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 4, name: RoleName.CUSTOMER }) },
      userRole: { upsert: addRole },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const result = await service.signInWithGoogle(identity);

    expect(result.isNewUser).toBe(true);
    expect(result.profile.roles).toEqual([RoleName.CUSTOMER]);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: 'ana@gmail.com',
        passwordHash: null,
        googleSub: 'google-sub-1',
        nickname: 'Ana Benítez',
      }),
    });
    expect(addRole).toHaveBeenCalledTimes(1);
  });

  it('signs in an account already linked to the Google identity', async () => {
    const create = vi.fn();
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue(userRecord({ googleSub: 'google-sub-1' })),
        create,
      },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const result = await service.signInWithGoogle(identity);

    expect(result.isNewUser).toBe(false);
    expect(result.profile.id).toBe(30);
    expect(create).not.toHaveBeenCalled();
  });

  it('links Google to an existing password account with the same verified email', async () => {
    const update = vi.fn().mockResolvedValue({});
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(userRecord())
      .mockResolvedValueOnce(userRecord({ googleSub: 'google-sub-1', nickname: 'Ana Benítez' }));
    const prisma = { user: { findUnique, update, create: vi.fn() } } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    const result = await service.signInWithGoogle(identity);

    expect(result.isNewUser).toBe(false);
    expect(update).toHaveBeenCalledWith({
      where: { id: 30 },
      data: { googleSub: 'google-sub-1', nickname: 'Ana Benítez' },
    });
  });

  it('keeps an existing nickname when linking', async () => {
    const update = vi.fn().mockResolvedValue({});
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(userRecord({ nickname: 'Anita' }))
      .mockResolvedValueOnce(userRecord({ nickname: 'Anita', googleSub: 'google-sub-1' }));
    const prisma = { user: { findUnique, update } } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await service.signInWithGoogle(identity);

    expect(update).toHaveBeenCalledWith({
      where: { id: 30 },
      data: { googleSub: 'google-sub-1' },
    });
  });

  it('rejects unverified Google emails', async () => {
    const findUnique = vi.fn();
    const service = new UserService({ user: { findUnique } } as unknown as PrismaClient, logger);

    await expect(
      service.signInWithGoogle({ ...identity, emailVerified: false }),
    ).rejects.toMatchObject({ status: 403 });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects disabled accounts', async () => {
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue(userRecord({ googleSub: 'google-sub-1', isActive: false })),
      },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.signInWithGoogle(identity)).rejects.toMatchObject({ status: 403 });
  });

  it('refuses to relink an email that belongs to another Google identity', async () => {
    const update = vi.fn();
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(userRecord({ googleSub: 'google-sub-other' }));
    const prisma = { user: { findUnique, update } } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.signInWithGoogle(identity)).rejects.toMatchObject({ status: 409 });
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects password login for accounts without a password', async () => {
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(userRecord({ passwordHash: null })) },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.verifyCredentials('ana@gmail.com', 'whatever')).rejects.toMatchObject({
      status: 401,
    });
  });
});
