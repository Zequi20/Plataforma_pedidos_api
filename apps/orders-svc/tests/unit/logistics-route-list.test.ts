import { describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '#prisma/client';

import { DeliveryRouteService, routeSearchWhere } from '../../src/modules/logistics/route-service';

const admin = { userId: 1, role: 'ADMIN' as const, courierId: null };
const courier = { userId: 401, role: 'COURIER' as const, courierId: 501 };

type FindArgs = Prisma.DeliveryRouteFindManyArgs & { where: Prisma.DeliveryRouteWhereInput };

const buildService = (): {
  service: DeliveryRouteService;
  findArgs: () => FindArgs;
  count: ReturnType<typeof vi.fn>;
} => {
  const findMany = vi.fn<[FindArgs], Promise<unknown[]>>().mockResolvedValue([]);
  const count = vi.fn().mockResolvedValue(57);
  const prisma = { deliveryRoute: { findMany, count } } as unknown as PrismaClient;
  return {
    service: new DeliveryRouteService(prisma),
    findArgs: () => findMany.mock.calls[0][0],
    count,
  };
};

describe('route list pages', () => {
  it('returns a numbered page with the total of the same filter', async () => {
    const { service, findArgs, count } = buildService();
    const result = await service.listRoutes(admin, { limit: 20, page: 3, pageSize: 25, courierId: 7 });
    expect(result).toEqual({ data: [], nextCursor: null, total: 57, page: 3, pageSize: 25 });
    expect(findArgs()).toMatchObject({ skip: 50, take: 25, orderBy: { id: 'desc' } });
    expect(findArgs().where).toMatchObject({ courierId: 7 });
    expect(count).toHaveBeenCalledWith({ where: findArgs().where });
  });

  it('keeps couriers inside their own routes on every page', async () => {
    const { service, findArgs } = buildService();
    await service.listRoutes(courier, { limit: 20, page: 1, courierId: 999 });
    expect(findArgs().where.courierId).toBe(501);
  });

  it('filters finished routes as in progress with no guide left to do', async () => {
    const { service, findArgs } = buildService();
    await service.listRoutes(admin, { limit: 20, page: 1, finished: true });
    const { where } = findArgs();
    expect(where.status).toBe('IN_PROGRESS');
    expect(where.shipments).toEqual({ none: { status: { in: ['PENDING_RECEIPT', 'RECEIVED', 'FAILED'] } } });
  });

  it('keeps the cursor mode when no page is asked', async () => {
    const { service, findArgs, count } = buildService();
    const result = await service.listRoutes(admin, { limit: 20, cursor: 40 });
    expect(result).toEqual({ data: [], nextCursor: null });
    expect(findArgs()).toMatchObject({ take: 21, where: { id: { lt: 40 } } });
    expect(count).not.toHaveBeenCalled();
  });
});

describe('route search', () => {
  it('matches the sheet number and, for numbers, the route id', () => {
    expect(routeSearchWhere('#31')).toEqual({
      OR: [{ import: { sheetNumber: { contains: '#31', mode: 'insensitive' } } }, { id: 31 }],
    });
    expect(routeSearchWhere('165a')).toEqual({
      OR: [{ import: { sheetNumber: { contains: '165a', mode: 'insensitive' } } }],
    });
    expect(routeSearchWhere('99999999999').OR).toHaveLength(1);
  });
});
