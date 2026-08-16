import type { PrismaClient } from '#prisma/client';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { CourierController } from '../src/modules/couriers/courier-controller';
import { CourierRepository } from '../src/modules/couriers/courier-repository';
import { CourierService } from '../src/modules/couriers/courier-service';

const merchantUser = (merchantId?: number): AuthenticatedUser => ({
  id: 10,
  role: 'MERCHANT',
  roles: ['MERCHANT'],
  permissions: [],
  merchantId,
});

const response = (): Response => {
  const json = vi.fn();
  const send = vi.fn();
  return {
    status: vi.fn().mockReturnValue({ json, send }),
  } as unknown as Response;
};

describe('courier merchant scope', () => {
  it('passes the authenticated merchant scope when listing couriers', async () => {
    const listCouriers = vi.fn().mockResolvedValue([]);
    const controller = new CourierController({ listCouriers } as unknown as CourierService);
    const req = {
      query: { limit: '100' },
      user: merchantUser(42),
    } as unknown as Request;

    await controller.list(req, response());

    expect(listCouriers).toHaveBeenCalledWith({
      limit: 100,
      cursor: undefined,
      merchantId: 42,
    });
  });

  it('rejects merchant management without an associated merchant', async () => {
    const controller = new CourierController({
      listCouriers: vi.fn(),
    } as unknown as CourierService);
    const req = {
      query: {},
      user: merchantUser(),
    } as unknown as Request;

    await expect(controller.list(req, response())).rejects.toMatchObject<HttpError>({
      status: 403,
      detail: 'A merchant association is required to manage couriers',
    });
  });

  it('passes the authenticated merchant scope when updating a courier', async () => {
    const updateCourier = vi.fn().mockResolvedValue({
      id: 7,
      user: { id: 20 },
    });
    const controller = new CourierController({ updateCourier } as unknown as CourierService);
    const req = {
      params: { courierId: '7' },
      body: { name: 'Updated courier' },
      user: merchantUser(42),
    } as unknown as Request;

    await controller.update(req, response());

    expect(updateCourier).toHaveBeenCalledWith(
      7,
      { name: 'Updated courier', metadata: undefined },
      42,
    );
  });

  it('passes the authenticated merchant scope when deleting a courier', async () => {
    const deleteCourier = vi.fn().mockResolvedValue(undefined);
    const controller = new CourierController({ deleteCourier } as unknown as CourierService);
    const req = {
      params: { courierId: '7' },
      user: merchantUser(42),
    } as unknown as Request;

    await controller.remove(req, response());

    expect(deleteCourier).toHaveBeenCalledWith(7, 10, 42);
  });

  it('filters repository queries by the merchant membership', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      courier: { findMany },
    } as unknown as PrismaClient;
    const repository = new CourierRepository(prisma);

    await repository.list({ take: 100, merchantId: 42 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          user: {
            merchantMemberships: {
              some: { merchantId: 42 },
            },
          },
        },
      }),
    );
  });

  it('rejects creation for a user from another merchant', async () => {
    const userRecord = {
      id: 20,
      roles: [],
      merchantMemberships: [{ merchantId: 99 }],
    };
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      user: {
        findUnique: vi.fn().mockResolvedValue(userRecord),
      },
    } as unknown as PrismaClient;
    const service = new CourierService(prisma, {
      error: vi.fn(),
    } as unknown as Logger);

    await expect(
      service.createCourier({ userId: 20, name: 'Courier' }, 10, 42),
    ).rejects.toMatchObject<HttpError>({
      status: 403,
      detail: 'Merchant users can only manage couriers from their own merchant',
    });
  });

  it('keeps a standalone courier user valid when deleting the courier role', async () => {
    const now = new Date();
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({
        id: 20,
        roles: [{ roleId: 1, role: { id: 1, name: 'COURIER' } }],
        merchantMemberships: [{ merchantId: 42, merchant: { id: 42 } }],
      })
      .mockResolvedValueOnce({
        id: 20,
        email: 'courier@example.com',
        nickname: null,
        phone: null,
        isActive: true,
        roles: [{ roleId: 2, role: { id: 2, name: 'CUSTOMER' } }],
        merchantMemberships: [{ merchantId: 42, merchant: { id: 42, name: 'Store' } }],
        courierProfile: null,
        createdAt: now,
        updatedAt: now,
      });
    const findFirst = vi.fn().mockResolvedValue({ id: 7, userId: 20 });
    const addRole = vi.fn().mockResolvedValue({});
    const removeRole = vi.fn().mockResolvedValue({});
    const deleteCourier = vi.fn().mockResolvedValue({});
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      courier: {
        findFirst,
        delete: deleteCourier,
      },
      user: { findUnique },
      role: {
        findUnique: vi.fn().mockResolvedValue({ id: 1, name: 'COURIER' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 2, name: 'CUSTOMER' }),
      },
      userRole: {
        upsert: addRole,
        delete: removeRole,
      },
      outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    } as unknown as PrismaClient;
    const service = new CourierService(prisma, {
      error: vi.fn(),
    } as unknown as Logger);

    await service.deleteCourier(7, 10, 42);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 7,
          user: {
            merchantMemberships: {
              some: { merchantId: 42 },
            },
          },
        }),
      }),
    );
    expect(addRole).toHaveBeenCalled();
    expect(removeRole).toHaveBeenCalled();
    expect(deleteCourier).toHaveBeenCalledWith({ where: { id: 7 } });
  });
});
