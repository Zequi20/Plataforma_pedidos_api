import { RoleName, type PrismaClient } from '#prisma/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { AuthController } from '../src/modules/auth/auth-controller';
import type { GoogleTokenVerifier } from '../src/modules/auth/google-token-verifier';
import type { PasswordResetService } from '../src/modules/auth/password-reset-service';
import type { TokenService } from '../src/modules/auth/token-service';
import { UserService } from '../src/modules/users/user-service';

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;

const role = (name: RoleName) => ({ roleId: 1, role: { id: 1, name } });

const userRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 40,
  email: 'cliente@example.com',
  nickname: 'Cliente',
  phone: '0981123456',
  passwordHash: 'hash',
  googleSub: 'google-sub-40',
  isActive: true,
  deletedAt: null,
  roles: [role(RoleName.CUSTOMER)],
  merchantMemberships: [],
  courierProfile: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
});

const createResponse = () => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
    send: vi.fn(() => res),
  };
  return res;
};

const customerSession = {
  id: 40,
  role: 'CUSTOMER' as const,
  roles: ['CUSTOMER' as const],
  permissions: [],
};

const buildController = (prisma: PrismaClient, verifier?: GoogleTokenVerifier) => {
  const tokenService = {
    issueTokens: vi.fn().mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh' }),
    revokeAllForUser: vi.fn().mockResolvedValue(undefined),
  } as unknown as TokenService;
  const controller = new AuthController(
    prisma,
    logger,
    new UserService(prisma, logger),
    tokenService,
    {} as PasswordResetService,
    verifier ?? ({ verify: vi.fn() } as GoogleTokenVerifier),
  );
  return { controller, tokenService };
};

describe('account deletion', () => {
  it('anonymizes the customer, revokes sessions and emits a deletion event', async () => {
    const update = vi.fn().mockResolvedValue({});
    const outboxCreate = vi.fn().mockResolvedValue({});
    const resetDelete = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(userRecord()), update },
      passwordResetToken: { deleteMany: resetDelete },
      outboxEvent: { create: outboxCreate },
    } as Record<string, unknown>;
    prisma.$transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma));
    const { controller, tokenService } = buildController(prisma as unknown as PrismaClient);
    const res = createResponse();

    await controller.deleteMe(
      { body: undefined, user: customerSession, get: () => undefined },
      res as never,
    );

    expect(res.statusCode).toBe(204);
    expect(update).toHaveBeenCalledWith({
      where: { id: 40 },
      data: expect.objectContaining({
        email: 'deleted-40@deleted.invalid',
        nickname: null,
        phone: null,
        passwordHash: null,
        googleSub: null,
        isActive: false,
        deletedAt: expect.any(Date),
      }),
    });
    expect(tokenService.revokeAllForUser).toHaveBeenCalledWith(40, prisma);
    expect(resetDelete).toHaveBeenCalledWith({ where: { userId: 40 } });
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'auth.user.deleted', aggregateId: '40' }),
    });
  });

  it('refuses self-deletion for staff accounts', async () => {
    const update = vi.fn();
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue(userRecord({ roles: [role(RoleName.COURIER)] })),
        update,
      },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.deleteOwnAccount(40)).rejects.toMatchObject({ status: 409 });
    expect(update).not.toHaveBeenCalled();
  });

  it('does not reactivate deleted accounts', async () => {
    const update = vi.fn();
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue(userRecord({ isActive: false, deletedAt: new Date() })),
        update,
      },
    } as unknown as PrismaClient;
    const service = new UserService(prisma, logger);

    await expect(service.activateUser(40)).rejects.toMatchObject({ status: 409 });
    expect(update).not.toHaveBeenCalled();
  });
});

describe('profile self-service', () => {
  it('updates nickname and phone for the session user', async () => {
    const update = vi.fn().mockResolvedValue({});
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(userRecord())
          .mockResolvedValueOnce(userRecord({ nickname: 'Ana', phone: '0991000000' })),
        update,
      },
    } as unknown as PrismaClient;
    const { controller } = buildController(prisma);
    const res = createResponse();

    await controller.updateMe(
      {
        body: { nickname: ' Ana ', phone: '0991000000' },
        user: customerSession,
        get: () => undefined,
      },
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect(update).toHaveBeenCalledWith({
      where: { id: 40 },
      data: { nickname: 'Ana', phone: '0991000000' },
    });
    expect(res.body).toMatchObject({ nickname: 'Ana', phone: '0991000000' });
  });
});

describe('public registration', () => {
  it('rejects anonymous attempts to register staff roles', async () => {
    const prisma = { $transaction: vi.fn() } as unknown as PrismaClient;
    const { controller } = buildController(prisma);

    for (const body of [
      { email: 'x@example.com', password: 'Sup3rS3cret!', role: 'ADMIN' },
      { email: 'x@example.com', password: 'Sup3rS3cret!', merchantId: 3 },
    ]) {
      await expect(
        controller.register({ body, get: () => undefined } as never, createResponse() as never),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('Google sign-in endpoint', () => {
  it('returns 201 with isNewUser for first-time Google users', async () => {
    const verifier = {
      verify: vi.fn().mockResolvedValue({
        sub: 'google-sub-50',
        email: 'nuevo@gmail.com',
        emailVerified: true,
        name: 'Nuevo',
      }),
    };
    const outboxCreate = vi.fn().mockResolvedValue({});
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(
            userRecord({ id: 50, email: 'nuevo@gmail.com', googleSub: 'google-sub-50' }),
          ),
        create: vi.fn().mockResolvedValue({ id: 50 }),
      },
      role: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 4, name: RoleName.CUSTOMER }) },
      userRole: { upsert: vi.fn().mockResolvedValue({}) },
      outboxEvent: { create: outboxCreate },
    } as Record<string, unknown>;
    prisma.$transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma));
    const { controller } = buildController(prisma as unknown as PrismaClient, verifier);
    const res = createResponse();

    await controller.googleSignIn(
      { body: { idToken: 'x'.repeat(40) }, get: () => undefined },
      res as never,
    );

    expect(verifier.verify).toHaveBeenCalledWith('x'.repeat(40));
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      isNewUser: true,
      user: { id: 50, email: 'nuevo@gmail.com', roles: ['CUSTOMER'] },
      tokens: { accessToken: 'access', refreshToken: 'refresh' },
    });
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'auth.user.registered',
        payload: expect.objectContaining({ provider: 'google' }),
      }),
    });
  });
});
