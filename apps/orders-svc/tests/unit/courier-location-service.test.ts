import { OrderStatus, type PrismaClient } from '#prisma/client';
import type { AuthenticatedUser } from '@apipedidos/shared';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CourierLocationService } from '../../src/modules/tracking/courier-location-service';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const actor: AuthenticatedUser = {
  id: 401,
  role: 'COURIER',
  roles: ['COURIER'],
  permissions: ['orders:read', 'orders:update-status'],
  courierId: 501,
};

const customer: AuthenticatedUser = {
  id: 201,
  role: 'CUSTOMER',
  roles: ['CUSTOMER'],
  permissions: ['orders:read'],
};

const redisClients: Redis[] = [];

const createService = (): {
  service: CourierLocationService;
  redis: Redis;
  emitCourierLocationToOrder: ReturnType<typeof vi.fn>;
} => {
  const redis = new RedisMock() as unknown as Redis;
  redisClients.push(redis);
  const prisma = {
    order: {
      findUnique: vi.fn().mockResolvedValue({
        customerId: 201,
        merchantId: 101,
        courierId: 501,
        status: OrderStatus.ASSIGNED,
      }),
    },
  } as unknown as PrismaClient;
  const emitCourierLocationToOrder = vi.fn();
  const gateway = { emitCourierLocationToOrder } as unknown as OrdersGateway;

  return {
    service: new CourierLocationService(prisma, redis, gateway),
    redis,
    emitCourierLocationToOrder,
  };
};

afterEach(async () => {
  await Promise.all(redisClients.splice(0).map(redis => redis.quit()));
});

describe('CourierLocationService', () => {
  it('keeps the latest sample in Redis and emits it to the order room', async () => {
    const { service, redis, emitCourierLocationToOrder } = createService();
    const capturedAt = new Date();

    const result = await service.updateLocation(4101, actor, {
      latitude: -25.28646,
      longitude: -57.647,
      accuracyMeters: 8.4,
      capturedAt,
    });

    expect(result.accepted).toBe(true);
    expect(await redis.ttl('orders-svc:tracking:order:4101')).toBeGreaterThan(0);
    expect(emitCourierLocationToOrder).toHaveBeenCalledWith('4101', result.data);
    await expect(service.getLocation(4101, customer)).resolves.toEqual({ data: result.data });
  });

  it('atomically ignores samples older than the current Redis value', async () => {
    const { service, emitCourierLocationToOrder } = createService();
    const currentTime = new Date();

    const current = await service.updateLocation(4101, actor, {
      latitude: -25.28,
      longitude: -57.64,
      capturedAt: currentTime,
    });
    const stale = await service.updateLocation(4101, actor, {
      latitude: -25.29,
      longitude: -57.65,
      capturedAt: new Date(currentTime.getTime() - 1000),
    });

    expect(current.accepted).toBe(true);
    expect(stale.accepted).toBe(false);
    expect(stale.data.latitude).toBe(-25.28);
    expect(stale.data.longitude).toBe(-57.64);
    expect(emitCourierLocationToOrder).toHaveBeenCalledTimes(1);
  });

  it('removes the ephemeral location without touching PostgreSQL', async () => {
    const { service } = createService();

    await service.updateLocation(4101, actor, {
      latitude: -25.28646,
      longitude: -57.647,
      capturedAt: new Date(),
    });
    await service.clearLocation(4101);

    await expect(service.getLocation(4101, customer)).resolves.toEqual({ data: null });
  });
});
