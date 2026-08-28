import type { PrismaClient } from '#prisma/client';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { authorizeCourierManagement } from '../src/middleware/authorize';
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

const courierUser = (): AuthenticatedUser => ({
  id: 20,
  role: 'COURIER',
  roles: ['COURIER'],
  permissions: [],
  courierId: 7,
});

const adminUser = (): AuthenticatedUser => ({
  id: 1,
  role: 'ADMIN',
  roles: ['ADMIN'],
  permissions: ['auth.couriers:manage'],
});

const response = (): Response => {
  const json = vi.fn();
  const send = vi.fn();
  return {
    status: vi.fn().mockReturnValue({ json, send }),
  } as unknown as Response;
};

describe('universal courier management', () => {
  it('rejects legacy merchant tokens that still contain the old management permission', () => {
    const req = {
      user: {
        ...merchantUser(42),
        permissions: ['auth.couriers:manage'],
      },
    } as unknown as Request;

    expect(() =>
      authorizeCourierManagement(req, {} as Response, vi.fn() as NextFunction),
    ).toThrowError(
      expect.objectContaining({
        status: 403,
        detail: 'Only administrators can manage universal courier profiles',
      }),
    );
  });

  it('lists couriers without applying a merchant scope', async () => {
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
    });
  });

  it('does not require a merchant association to list the global courier pool', async () => {
    const listCouriers = vi.fn().mockResolvedValue([]);
    const controller = new CourierController({ listCouriers } as unknown as CourierService);
    const req = {
      query: {},
      user: merchantUser(),
    } as unknown as Request;

    await controller.list(req, response());

    expect(listCouriers).toHaveBeenCalledWith({ limit: undefined, cursor: undefined });
  });

  it('lets an administrator update the global courier profile', async () => {
    const updateCourier = vi.fn().mockResolvedValue({
      id: 7,
      user: { id: 20 },
    });
    const controller = new CourierController({ updateCourier } as unknown as CourierService);
    const actor = adminUser();
    const req = {
      params: { courierId: '7' },
      body: { name: 'Updated courier' },
      user: actor,
    } as unknown as Request;

    await controller.update(req, response());

    expect(updateCourier).toHaveBeenCalledWith(
      7,
      {
        name: 'Updated courier',
        metadata: undefined,
        available: undefined,
      },
      actor,
    );
  });

  it('passes the legacy availability aliases to the service for the own courier profile', async () => {
    const updateCourier = vi.fn().mockResolvedValue({
      id: 7,
      user: { id: 20 },
    });
    const controller = new CourierController({ updateCourier } as unknown as CourierService);
    const actor = courierUser();
    const req = {
      params: { courierId: '7' },
      body: { available: false, isOnline: false },
      user: actor,
    } as unknown as Request;

    await controller.update(req, response());

    expect(updateCourier).toHaveBeenCalledWith(
      7,
      { name: undefined, metadata: undefined, available: false },
      actor,
    );
  });

  it('allows couriers to change only their own availability', async () => {
    const now = new Date();
    const courier = {
      id: 7,
      userId: 20,
      name: 'Courier',
      available: true,
      metadata: null,
      createdAt: now,
      updatedAt: now,
      user: {
        email: 'courier@example.com',
        isActive: true,
        phone: null,
      },
    };
    const findUnique = vi.fn().mockResolvedValue(courier);
    const update = vi.fn().mockResolvedValue({ ...courier, available: false });
    const prisma = {
      courier: { findUnique, update },
    } as unknown as PrismaClient;
    const service = new CourierService(prisma, { error: vi.fn() } as unknown as Logger);

    const updated = await service.updateCourier(7, { available: false }, courierUser());

    expect(updated.available).toBe(false);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 7 }, data: { available: false } }),
    );

    await expect(
      service.updateCourier(7, { name: 'Unauthorized rename' }, courierUser()),
    ).rejects.toMatchObject({
      status: 403,
      detail: 'Couriers can only update their own availability',
    });

    await expect(
      service.updateCourier(
        7,
        { available: true },
        {
          ...courierUser(),
          id: 21,
          courierId: 8,
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('deletes a courier without applying a merchant scope', async () => {
    const deleteCourier = vi.fn().mockResolvedValue(undefined);
    const controller = new CourierController({ deleteCourier } as unknown as CourierService);
    const req = {
      params: { courierId: '7' },
      user: merchantUser(42),
    } as unknown as Request;

    await controller.remove(req, response());

    expect(deleteCourier).toHaveBeenCalledWith(7, 10);
  });

  it('lists only profiles whose users still have the courier role', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      courier: { findMany },
    } as unknown as PrismaClient;
    const repository = new CourierRepository(prisma);

    await repository.list({ take: 100 });

    expect(findMany).toHaveBeenCalledOnce();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          user: {
            roles: {
              some: { role: { name: 'COURIER' } },
            },
          },
        },
      }),
    );
  });

  it('rejects creating a courier from a merchant-associated user', async () => {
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
      service.createCourier({ userId: 20, name: 'Courier' }, 10),
    ).rejects.toMatchObject<HttpError>({
      status: 409,
      detail: 'Remove the user merchant membership before creating a courier profile',
    });
  });

  it('keeps a standalone courier user valid when deleting the courier role', async () => {
    const now = new Date();
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({
        id: 20,
        roles: [{ roleId: 1, role: { id: 1, name: 'COURIER' } }],
        merchantMemberships: [],
      })
      .mockResolvedValueOnce({
        id: 20,
        email: 'courier@example.com',
        nickname: null,
        phone: null,
        isActive: true,
        roles: [{ roleId: 2, role: { id: 2, name: 'CUSTOMER' } }],
        merchantMemberships: [],
        courierProfile: null,
        createdAt: now,
        updatedAt: now,
      });
    const findUniqueCourier = vi.fn().mockResolvedValue({ id: 7, userId: 20 });
    const addRole = vi.fn().mockResolvedValue({});
    const removeRole = vi.fn().mockResolvedValue({});
    const deleteCourier = vi.fn().mockResolvedValue({});
    const prisma = {
      $transaction: vi.fn(async callback => callback(prisma)),
      courier: {
        findUnique: findUniqueCourier,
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

    await service.deleteCourier(7, 10);

    expect(findUniqueCourier).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 7 },
      }),
    );
    expect(addRole).toHaveBeenCalled();
    expect(removeRole).toHaveBeenCalled();
    expect(deleteCourier).toHaveBeenCalledWith({ where: { id: 7 } });
  });
});
