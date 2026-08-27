import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { authorizeMerchantManagement } from '../src/middleware/authorize';
import { MerchantController } from '../src/modules/merchants/merchant-controller';
import type { MerchantService } from '../src/modules/merchants/merchant-service';

const makeRequest = (user: AuthenticatedUser, merchantId: number): Request =>
  ({
    params: { merchantId: String(merchantId) },
    user,
  }) as Request;

describe('merchant update authorization', () => {
  it('allows a merchant user to update their own merchant', () => {
    const req = makeRequest(
      {
        id: 10,
        role: 'MERCHANT',
        roles: ['MERCHANT'],
        permissions: [],
        merchantId: 42,
      },
      42,
    );
    const next = vi.fn() as NextFunction;

    authorizeMerchantManagement(req, {} as Response, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('rejects a merchant user updating another merchant', () => {
    const req = makeRequest(
      {
        id: 10,
        role: 'MERCHANT',
        roles: ['MERCHANT'],
        permissions: [],
        merchantId: 42,
      },
      99,
    );

    expect(() =>
      authorizeMerchantManagement(req, {} as Response, vi.fn() as NextFunction),
    ).toThrowError(
      expect.objectContaining<HttpError>({
        status: 403,
        detail: 'Merchant users can only manage their own merchant',
      }),
    );
  });

  it('allows an administrator to update any merchant', () => {
    const req = makeRequest(
      {
        id: 1,
        role: 'ADMIN',
        roles: ['ADMIN'],
        permissions: [],
      },
      99,
    );
    const next = vi.fn() as NextFunction;

    authorizeMerchantManagement(req, {} as Response, next);

    expect(next).toHaveBeenCalledOnce();
  });
});

describe('merchant status update compatibility', () => {
  it('maps metadata.isOpen to the canonical isOpen field', async () => {
    const updateMerchant = vi.fn().mockResolvedValue({
      id: 42,
      name: 'Merchant',
      contactEmail: null,
      deliveryCost: 0,
      isOpen: false,
      autoConfirmOrders: false,
      metadata: { isOpen: false },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const controller = new MerchantController({ updateMerchant } as unknown as MerchantService);
    const json = vi.fn();
    const res = {
      status: vi.fn().mockReturnValue({ json }),
    } as unknown as Response;
    const req = {
      params: { merchantId: '42' },
      body: { metadata: { isOpen: false } },
    } as Request;

    await controller.update(req, res);

    expect(updateMerchant).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        isOpen: false,
        metadata: { isOpen: false },
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('accepts the delayed automatic order flow preference', async () => {
    const updateMerchant = vi.fn().mockResolvedValue({
      id: 42,
      name: 'Merchant',
      contactEmail: null,
      deliveryCost: 0,
      isOpen: true,
      autoConfirmOrders: true,
      metadata: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const controller = new MerchantController({ updateMerchant } as unknown as MerchantService);
    const json = vi.fn();
    const res = {
      status: vi.fn().mockReturnValue({ json }),
    } as unknown as Response;
    const req = {
      params: { merchantId: '42' },
      body: { autoConfirmOrders: true },
    } as Request;

    await controller.update(req, res);

    expect(updateMerchant).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ autoConfirmOrders: true }),
    );
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ autoConfirmOrders: true }));
  });
});
