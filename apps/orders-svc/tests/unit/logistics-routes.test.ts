import 'express-async-errors';
import express from 'express';
import request from 'supertest';
import pino from 'pino';
import Redis from 'ioredis-mock';
import type { Redis as RedisClient } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '#prisma/client';
import { createErrorHandler, type AuthenticatedUser } from '@apipedidos/shared';

import { AuthClient } from '../../src/modules/auth/auth-client';
import { logisticsError } from '../../src/modules/logistics/logistics-common';
import { registerLogisticsRoutes, type LogisticsServices } from '../../src/routes/logistics';
import { createApp } from '../../src/server';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const logger = pino({ level: 'silent' });

const users: Record<string, AuthenticatedUser> = {
  admin: { id: 1, role: 'ADMIN', roles: ['ADMIN'], permissions: [] },
  courier: { id: 401, role: 'COURIER', roles: ['COURIER'], permissions: [], courierId: 501 },
  otherCourier: { id: 402, role: 'COURIER', roles: ['COURIER'], permissions: [], courierId: 502 },
  customer: { id: 201, role: 'CUSTOMER', roles: ['CUSTOMER'], permissions: [] },
  merchant: { id: 301, role: 'MERCHANT', roles: ['MERCHANT'], permissions: [], merchantId: 101 },
};

const buildServices = () => ({
  imports: {
    listCarriers: vi.fn().mockResolvedValue([{ id: 1, code: 'FIXY', name: 'Fixy Logística', currency: 'PYG' }]),
    listImports: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    getImport: vi.fn().mockResolvedValue({ id: 7, sheetDate: '2026-10-29', status: 'DRAFT' }),
    createDraft: vi.fn().mockResolvedValue({ id: 7, status: 'DRAFT' }),
    setRowExcluded: vi.fn().mockResolvedValue({ id: 7 }),
    discard: vi.fn().mockResolvedValue({ id: 7, status: 'DISCARDED' }),
    confirm: vi.fn().mockResolvedValue({ routeIds: [9] }),
  },
  routes: {
    getRoute: vi.fn().mockResolvedValue({ id: 9, status: 'ASSIGNED' }),
    listRoutes: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    getCurrentRoute: vi.fn().mockResolvedValue({ data: null, openRouteIds: [] }),
    reassign: vi.fn().mockResolvedValue({ id: 9 }),
    receive: vi.fn().mockResolvedValue({ id: 9, status: 'IN_PROGRESS' }),
    close: vi.fn().mockResolvedValue({ routeId: 9 }),
    getSettlement: vi.fn().mockResolvedValue({ routeId: 9 }),
    previewSettlement: vi.fn().mockResolvedValue({ expectedAmount: 0 }),
    getHistory: vi.fn().mockResolvedValue([]),
    assertCanAccessRoute: vi.fn().mockResolvedValue(undefined),
    assertCanAccessShipment: vi.fn().mockResolvedValue(undefined),
    assertCanAccessCollection: vi.fn().mockResolvedValue(undefined),
  },
  execution: {
    recordAttempt: vi.fn().mockResolvedValue({ replayed: false, shipment: { id: 3, status: 'DELIVERED' } }),
    recordCollection: vi.fn().mockResolvedValue({ replayed: false, shipment: { id: 3 } }),
    voidCollection: vi.fn().mockResolvedValue({ id: 3 }),
  },
});

const buildApp = (user: keyof typeof users) => {
  const services = buildServices();
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  registerLogisticsRoutes(app, {
    logger,
    prisma: {} as PrismaClient,
    redis: new Redis() as unknown as RedisClient,
    authenticate: (req, _res, next) => {
      req.user = users[user];
      next();
    },
    authClient: new AuthClient(logger),
    services: services as unknown as LogisticsServices,
  });
  app.use(createErrorHandler(logger));
  return { app, services };
};

const importBody = {
  carrierId: 1,
  sheetNumber: '16523',
  sheetDate: '2026-10-29',
  sourceFormat: 'PDF',
  declaredTotals: { amount: 180000, shipments: 1, packages: 1 },
  rows: [
    {
      rowNumber: 1,
      trackingNumber: '700001',
      address: 'Calle Ficticia 1 0 - (501)',
      packages: 1,
      amountToCollect: '180000',
    },
  ],
};

const attemptBody = {
  clientOperationId: 'op-6a1f6f0e-6f0f',
  result: 'DELIVERED',
  occurredAt: '2026-11-11T14:00:00-03:00',
  collection: { amount: 180000 },
};

describe('logistics feature flag', () => {
  const build = (logisticsEnabled: boolean) =>
    createApp({
      logger,
      prisma: {} as PrismaClient,
      redis: new Redis() as unknown as RedisClient,
      gateway: {} as OrdersGateway,
      authClient: new AuthClient(logger),
      logisticsEnabled,
      logisticsServices: buildServices() as unknown as LogisticsServices,
    });

  it('does not expose logistics routes while disabled', async () => {
    const response = await request(build(false))
      .get('/api/v1/logistics/contract')
      .set('Authorization', 'Bearer courier-token');
    expect(response.status).toBe(404);
  });

  it('serves the contract when enabled, with permissions derived from the role', async () => {
    const response = await request(build(true))
      .get('/api/v1/logistics/contract')
      .set('Authorization', 'Bearer courier-token');
    expect(response.status).toBe(200);
    expect(response.body.schemaVersion).toBe(1);
    expect(response.body.failureReasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'RECIPIENT_ABSENT' })]),
    );
  });
});

describe('logistics permissions', () => {
  it.each(['customer', 'merchant'] as const)('rejects a %s on every logistics route', async user => {
    const { app, services } = buildApp(user);
    for (const [method, path] of [
      ['get', '/api/v1/logistics/routes'],
      ['get', '/api/v1/logistics/routes/current'],
      ['post', '/api/v1/logistics/imports'],
      ['post', '/api/v1/logistics/shipments/3/attempts'],
    ] as const) {
      const response = await request(app)[method](path).send({});
      expect(response.status).toBe(403);
    }
    expect(services.routes.listRoutes).not.toHaveBeenCalled();
    expect(services.imports.createDraft).not.toHaveBeenCalled();
  });

  it('keeps couriers out of sheet management', async () => {
    const { app, services } = buildApp('courier');
    for (const [method, path] of [
      ['get', '/api/v1/logistics/carriers'],
      ['post', '/api/v1/logistics/imports'],
      ['post', '/api/v1/logistics/imports/7/confirm'],
      ['patch', '/api/v1/logistics/routes/9'],
    ] as const) {
      const response = await request(app)[method](path).send({});
      expect(response.status).toBe(403);
    }
    expect(services.imports.confirm).not.toHaveBeenCalled();
  });

  it('passes the courier identity to the services', async () => {
    const { app, services } = buildApp('courier');
    await request(app).get('/api/v1/logistics/routes/current').expect(200);
    expect(services.routes.getCurrentRoute).toHaveBeenCalledWith({
      userId: 401,
      role: 'COURIER',
      courierId: 501,
    });
  });
});

describe('logistics imports', () => {
  it('validates the sheet before creating a draft', async () => {
    const { app, services } = buildApp('admin');
    const duplicateRows = {
      ...importBody,
      rows: [importBody.rows[0], { ...importBody.rows[0] }],
    };
    for (const body of [{ ...importBody, rows: [] }, { ...importBody, sourceFormat: 'DOCX' }, duplicateRows]) {
      const response = await request(app).post('/api/v1/logistics/imports').send(body);
      expect(response.status).toBe(400);
    }
    expect(services.imports.createDraft).not.toHaveBeenCalled();
  });

  it('creates a draft as the admin', async () => {
    const { app, services } = buildApp('admin');
    const response = await request(app).post('/api/v1/logistics/imports').send(importBody);
    expect(response.status).toBe(201);
    expect(services.imports.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({ carrierId: 1, sheetNumber: '16523', sourceFormat: 'PDF' }),
      { userId: 1, role: 'ADMIN', courierId: null },
    );
  });

  it('confirms with the courier user id and the sheet date as business day', async () => {
    const { app, services } = buildApp('admin');
    const response = await request(app)
      .post('/api/v1/logistics/imports/7/confirm')
      .send({ courierId: 501, acceptTotalsMismatch: true });
    expect(response.status).toBe(201);
    expect(services.imports.confirm).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        assignments: [{ courierId: 501, courierUserId: 401, stopKeys: null }],
        businessDate: '2026-10-29',
        acceptTotalsMismatch: true,
      }),
      expect.objectContaining({ role: 'ADMIN' }),
    );
    expect(services.routes.getRoute).toHaveBeenCalledWith(9, expect.anything());
    expect(response.body.routeIds).toEqual([9]);
  });

  it('splits the sheet among several couriers, one route each', async () => {
    const { app, services } = buildApp('admin');
    services.imports.confirm.mockResolvedValueOnce({ routeIds: [9, 10] });
    const response = await request(app)
      .post('/api/v1/logistics/imports/7/confirm')
      .send({
        assignments: [
          { courierId: 501, stopKeys: ['a', 'b'] },
          { courierId: 502, stopKeys: ['c'] },
        ],
      });
    expect(response.status).toBe(201);
    expect(response.body.routeIds).toEqual([9, 10]);
    expect(services.imports.confirm).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        assignments: [
          { courierId: 501, courierUserId: 401, stopKeys: ['a', 'b'] },
          { courierId: 502, courierUserId: 402, stopKeys: ['c'] },
        ],
      }),
      expect.anything(),
    );
  });

  it('rejects ambiguous or repeated assignments before touching the import', async () => {
    const { app, services } = buildApp('admin');
    for (const body of [
      {},
      { courierId: 501, assignments: [{ courierId: 501, stopKeys: ['a'] }] },
      {
        assignments: [
          { courierId: 501, stopKeys: ['a'] },
          { courierId: 501, stopKeys: ['b'] },
        ],
      },
      { assignments: [{ courierId: 501, stopKeys: [] }] },
    ]) {
      const response = await request(app).post('/api/v1/logistics/imports/7/confirm').send(body);
      expect(response.status).toBe(400);
    }
    expect(services.imports.confirm).not.toHaveBeenCalled();
  });

  it('rejects an unknown courier before touching the import', async () => {
    const { app, services } = buildApp('admin');
    const response = await request(app)
      .post('/api/v1/logistics/imports/7/confirm')
      .send({ courierId: 999 });
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('COURIER_NOT_FOUND');
    expect(services.imports.confirm).not.toHaveBeenCalled();
  });

  it('rejects an impossible business date', async () => {
    const { app } = buildApp('admin');
    const response = await request(app)
      .post('/api/v1/logistics/imports/7/confirm')
      .send({ courierId: 501, businessDate: '2026-02-30' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('BUSINESS_DATE_INVALID');
  });

  it('returns business errors with their stable code', async () => {
    const { app, services } = buildApp('admin');
    services.imports.confirm.mockRejectedValueOnce(
      logisticsError(409, 'TOTALS_MISMATCH', 'Totals do not match', 'No coinciden', {
        mismatches: [{ field: 'amount', declared: 1, parsed: 2 }],
      }),
    );
    const response = await request(app)
      .post('/api/v1/logistics/imports/7/confirm')
      .send({ courierId: 501 });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'TOTALS_MISMATCH',
      type: 'urn:y4pido:problem:logistics-totals-mismatch',
      mismatches: [{ field: 'amount', declared: 1, parsed: 2 }],
    });
  });
});

describe('logistics execution', () => {
  it('validates an attempt before recording it', async () => {
    const { app, services } = buildApp('courier');
    for (const body of [
      { ...attemptBody, clientOperationId: 'short' },
      { ...attemptBody, clientOperationId: 'has spaces in it' },
      { ...attemptBody, occurredAt: 'yesterday' },
      { ...attemptBody, result: 'MAYBE' },
      { ...attemptBody, collection: { amount: 1500.5 } },
    ]) {
      const response = await request(app).post('/api/v1/logistics/shipments/3/attempts').send(body);
      expect(response.status).toBe(400);
    }
    expect(services.execution.recordAttempt).not.toHaveBeenCalled();
  });

  it('records an attempt with its collection (201) and reports a repeated one (200)', async () => {
    const { app, services } = buildApp('courier');
    const created = await request(app).post('/api/v1/logistics/shipments/3/attempts').send(attemptBody);
    expect(created.status).toBe(201);
    expect(created.body.replayed).toBe(false);
    expect(services.execution.recordAttempt).toHaveBeenCalledWith(
      3,
      expect.objectContaining({
        clientOperationId: 'op-6a1f6f0e-6f0f',
        result: 'DELIVERED',
        occurredAt: new Date('2026-11-11T17:00:00.000Z'),
        collection: { amount: 180000, method: 'CASH' },
      }),
      { userId: 401, role: 'COURIER', courierId: 501 },
    );

    services.execution.recordAttempt.mockResolvedValueOnce({ replayed: true, shipment: { id: 3 } });
    const replayed = await request(app).post('/api/v1/logistics/shipments/3/attempts').send(attemptBody);
    expect(replayed.status).toBe(200);
    expect(replayed.body.replayed).toBe(true);
  });

  it('receives a route with no missing packages by default', async () => {
    const { app, services } = buildApp('courier');
    await request(app).post('/api/v1/logistics/routes/9/receipt').send({}).expect(200);
    expect(services.routes.receive).toHaveBeenCalledWith(
      9,
      { missingShipmentIds: [] },
      expect.objectContaining({ courierId: 501 }),
    );
  });

  it('requires a reason to void a collection', async () => {
    const { app, services } = buildApp('courier');
    const response = await request(app).post('/api/v1/logistics/collections/4/void').send({ reason: '' });
    expect(response.status).toBe(400);
    expect(services.execution.voidCollection).not.toHaveBeenCalled();
  });

  it('rejects non-numeric ids', async () => {
    const { app } = buildApp('courier');
    const response = await request(app).get('/api/v1/logistics/routes/abc');
    expect(response.status).toBe(400);
  });
});

describe('logistics list pages', () => {
  it('passes numbered pages, search and attention filters to the routes list', async () => {
    const { app, services } = buildApp('admin');
    await request(app)
      .get('/api/v1/logistics/routes')
      .query({
        page: '2',
        pageSize: '25',
        search: ' 165 ',
        status: 'IN_PROGRESS',
        finished: 'true',
        closedSince: '2026-11-05T00:00:00.000Z',
      })
      .expect(200);
    expect(services.routes.listRoutes).toHaveBeenCalledWith(
      { userId: 1, role: 'ADMIN', courierId: null },
      expect.objectContaining({
        page: 2,
        pageSize: 25,
        search: '165',
        status: 'IN_PROGRESS',
        finished: true,
        closedSince: '2026-11-05T00:00:00.000Z',
      }),
    );
  });

  it('rejects page sizes and flags it does not understand', async () => {
    const { app, services } = buildApp('admin');
    for (const query of [{ pageSize: '500' }, { page: '0' }, { finished: 'yes' }, { closedSince: 'ayer' }]) {
      const response = await request(app).get('/api/v1/logistics/routes').query(query);
      expect(response.status).toBe(400);
    }
    expect(services.routes.listRoutes).not.toHaveBeenCalled();
  });

  it('passes numbered pages and search to the imports list', async () => {
    const { app, services } = buildApp('admin');
    await request(app).get('/api/v1/logistics/imports').query({ page: '3', pageSize: '10', search: '16523' }).expect(200);
    expect(services.imports.listImports).toHaveBeenCalledWith(
      { userId: 1, role: 'ADMIN', courierId: null },
      expect.objectContaining({ page: 3, pageSize: 10, search: '16523' }),
    );
  });
});
