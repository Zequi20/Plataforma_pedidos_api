import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { MerchantController } from '../src/modules/merchants/merchant-controller';
import type { MerchantService } from '../src/modules/merchants/merchant-service';

const merchant = {
  id: 7,
  name: 'Almacén Doña Rosa',
  contactEmail: 'rosa@example.com',
  deliveryCost: 7000,
  isOpen: true,
  autoConfirmOrders: true,
  metadata: { category: 'Almacén' },
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const run = async (user?: Request['user']): Promise<unknown> => {
  const service = {
    listMerchants: vi.fn().mockResolvedValue([merchant]),
  } as unknown as MerchantService;
  const controller = new MerchantController(service);
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };

  await controller.list({ query: {}, user } as unknown as Request, res as unknown as Response);
  return res.json.mock.calls[0]?.[0];
};

describe('merchant listing for guests', () => {
  it('only exposes storefront fields without a session', async () => {
    const body = (await run()) as { data: Array<Record<string, unknown>> };

    expect(body.data[0]).toEqual({
      id: 7,
      name: 'Almacén Doña Rosa',
      deliveryCost: 7000,
      isOpen: true,
      metadata: { category: 'Almacén' },
    });
  });

  it('keeps the full profile for signed-in users', async () => {
    const body = (await run({
      id: 1,
      role: 'CUSTOMER',
      roles: ['CUSTOMER'],
      permissions: ['auth.users:read'],
    })) as { data: Array<Record<string, unknown>> };

    expect(body.data[0]).toMatchObject({
      contactEmail: 'rosa@example.com',
      autoConfirmOrders: true,
    });
  });
});
