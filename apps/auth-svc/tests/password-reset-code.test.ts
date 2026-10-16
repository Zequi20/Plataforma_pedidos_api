import { createHash } from 'node:crypto';

import type { PrismaClient } from '#prisma/client';
import bcrypt from 'bcrypt';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { PasswordResetService } from '../src/modules/auth/password-reset-service';
import type { TokenService } from '../src/modules/auth/token-service';

const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as unknown as Logger;
const user = { id: 40, email: 'ana@example.com', isActive: true };
const codeHash = (code: string): string =>
  createHash('sha256').update(`${user.id}:${code}`).digest('hex');

const buildPrisma = (overrides: Record<string, unknown> = {}) => {
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue(user),
      update: vi.fn().mockResolvedValue({}),
    },
    passwordResetToken: {
      create: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockResolvedValue({
        id: 9,
        userId: user.id,
        codeHash: codeHash('123456'),
        attempts: 0,
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    ...overrides,
  } as Record<string, unknown>;
  prisma.$transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma));
  return prisma as unknown as PrismaClient & typeof prisma;
};

const tokenService = { revokeAllForUser: vi.fn() } as unknown as TokenService;

describe('password reset by emailed code', () => {
  it('issues a 6-digit code, invalidates older requests and publishes it for email delivery', async () => {
    const prisma = buildPrisma();
    const service = new PasswordResetService(prisma, logger, tokenService);

    await service.requestReset('Ana@Example.com');

    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    const outboxPayload = vi.mocked(prisma.outboxEvent.create).mock.calls[0]?.[0].data.payload as {
      resetCode: string;
      email: string;
    };
    expect(outboxPayload.email).toBe(user.email);
    expect(outboxPayload.resetCode).toMatch(/^\d{6}$/);
    // The event reaches Redis, notify-svc and push logs; a reusable token must not ride along.
    expect(outboxPayload).not.toHaveProperty('resetToken');
    expect(prisma.passwordResetToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ codeHash: codeHash(outboxPayload.resetCode) }),
    });
  });

  it('does not issue codes for unknown or disabled accounts', async () => {
    const prisma = buildPrisma();
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ ...user, isActive: false });
    const service = new PasswordResetService(prisma, logger, tokenService);

    await service.requestReset(user.email);

    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('changes the password and revokes sessions with the right code', async () => {
    const prisma = buildPrisma();
    const service = new PasswordResetService(prisma, logger, tokenService);

    await service.confirmReset({ email: user.email, code: '123456', newPassword: 'N3wPassw0rd!' });

    const passwordUpdate = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
    expect(passwordUpdate?.where).toEqual({ id: user.id });
    await expect(
      bcrypt.compare('N3wPassw0rd!', passwordUpdate?.data.passwordHash as string),
    ).resolves.toBe(true);
    expect(tokenService.revokeAllForUser).toHaveBeenCalledWith(user.id, prisma);
  });

  it('rejects a wrong code after counting the attempt', async () => {
    const prisma = buildPrisma();
    const service = new PasswordResetService(prisma, logger, tokenService);

    await expect(
      service.confirmReset({ email: user.email, code: '654321', newPassword: 'N3wPassw0rd!' }),
    ).rejects.toMatchObject({ status: 400, title: 'Invalid code' });
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { id: 9, attempts: { lt: 5 } },
      data: { attempts: { increment: 1 } },
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('locks the code once the attempts are exhausted, even if the code is right', async () => {
    const prisma = buildPrisma();
    vi.mocked(prisma.passwordResetToken.updateMany).mockResolvedValueOnce({ count: 0 });
    const service = new PasswordResetService(prisma, logger, tokenService);

    await expect(
      service.confirmReset({ email: user.email, code: '123456', newPassword: 'N3wPassw0rd!' }),
    ).rejects.toMatchObject({ status: 400, title: 'Code expired' });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('answers the same for unknown emails and missing codes', async () => {
    const unknownEmail = buildPrisma();
    vi.mocked(unknownEmail.user.findUnique).mockResolvedValueOnce(null);
    const noCode = buildPrisma();
    vi.mocked(noCode.passwordResetToken.findFirst).mockResolvedValueOnce(null);

    for (const prisma of [unknownEmail, noCode]) {
      const service = new PasswordResetService(prisma, logger, tokenService);
      await expect(
        service.confirmReset({ email: user.email, code: '123456', newPassword: 'N3wPassw0rd!' }),
      ).rejects.toMatchObject({ status: 400, title: 'Code expired' });
    }
  });
});
