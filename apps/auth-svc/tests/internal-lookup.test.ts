import type { PrismaClient } from '#prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { LookupService } from '../src/modules/internal/lookup-service';

describe('LookupService', () => {
  it('returns all couriers whose users are active when requested', async () => {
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
        where: { user: { isActive: true } },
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
});
