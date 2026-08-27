import type { PrismaClient } from '#prisma/client';
import jwt from 'jsonwebtoken';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { env } from '../src/env';
import { TokenService } from '../src/modules/auth/token-service';

const logger = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

const staleCourierToken = (): string =>
  jwt.sign(
    {
      sub: 20,
      roles: ['COURIER'],
      role: 'COURIER',
      perms: ['orders:update-status'],
      email: 'courier@example.com',
      courierId: 7,
    },
    env.JWT_ACCESS_SECRET,
    {
      expiresIn: '15m',
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    },
  );

describe('access token introspection', () => {
  it('projects current database roles instead of trusting stale token claims', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 20,
          email: 'courier@example.com',
          isActive: true,
          roles: [{ role: { name: 'CUSTOMER' } }],
          merchantMemberships: [],
          courierProfile: { id: 7 },
        }),
      },
    } as unknown as PrismaClient;
    const service = new TokenService(prisma, logger);

    const result = await service.verifyAccessToken(staleCourierToken());

    expect(result).toMatchObject({
      active: true,
      payload: {
        sub: 20,
        roles: ['CUSTOMER'],
        role: 'CUSTOMER',
        courierId: null,
      },
    });
    expect(result.payload?.perms).not.toContain('orders:update-status');
  });

  it('invalidates access immediately when the user account is inactive', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 20, isActive: false }),
      },
    } as unknown as PrismaClient;
    const service = new TokenService(prisma, logger);

    await expect(service.verifyAccessToken(staleCourierToken())).resolves.toEqual({
      active: false,
    });
  });
});
