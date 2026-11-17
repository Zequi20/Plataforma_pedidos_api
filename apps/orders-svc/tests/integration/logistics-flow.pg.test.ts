// Logistics phase 1 against a dedicated PostgreSQL database through the real HTTP routes.
// Run with a migrated, disposable database:
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/logistics_test pnpm migrate
//   LOGISTICS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/logistics_test pnpm test
// External auth is the fetch double from tests/setup-env.ts.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { PrismaClient } from '#prisma/client';

import { createApp } from '../../src/server';
import { AuthClient } from '../../src/modules/auth/auth-client';
import { LogisticsDataEraser } from '../../src/modules/logistics/logistics-data-eraser';
import type { OrdersGateway } from '../../src/ws/orders-gateway';

const databaseUrl = process.env.LOGISTICS_TEST_DATABASE_URL;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

interface Fixture {
  sheet: {
    sheetNumber: string;
    sheetDate: string;
    declaredTotals: Record<string, number>;
  };
  rows: Record<string, unknown>[];
}

const fixture = JSON.parse(
  readFileSync(path.resolve(__dirname, '../fixtures/logistics/planilla-16523-anonimizada.json'), 'utf-8'),
) as Fixture;

describe.skipIf(!databaseUrl)('logistics phase 1 · PostgreSQL + HTTP', () => {
  const logger = pino({ level: 'silent' });
  const gateway = {
    emitToOrder: vi.fn(),
    emitToUser: vi.fn(),
    emitToMerchant: vi.fn(),
    emitToCourier: vi.fn(),
    emitToAdmins: vi.fn(),
    emitCourierOfferToCourier: vi.fn(),
  } as unknown as OrdersGateway;
  let prisma: PrismaClient;
  let redis: Redis;
  let app: ReturnType<typeof createApp>;
  let carrierId: number;

  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const admin = as('admin-token');
  const courier = as('courier-token');
  const otherCourier = as('other-courier-token');

  const importBody = (overrides: Record<string, unknown> = {}) => ({
    carrierId,
    sheetNumber: fixture.sheet.sheetNumber,
    sheetDate: fixture.sheet.sheetDate,
    sourceFormat: 'PDF',
    declaredTotals: fixture.sheet.declaredTotals,
    rows: fixture.rows,
    ...overrides,
  });

  const createDraft = (overrides: Record<string, unknown> = {}) =>
    request(app).post('/api/v1/logistics/imports').set(admin).send(importBody(overrides));

  const confirm = (importId: number, body: Record<string, unknown> = {}) =>
    request(app)
      .post(`/api/v1/logistics/imports/${importId}/confirm`)
      .set(admin)
      .send({ courierId: 501, ...body });

  const startRoute = async (): Promise<{ routeId: number; shipments: { id: number; amountToCollect: string; trackingNumber: string }[] }> => {
    const draft = await createDraft();
    expect(draft.status).toBe(201);
    const route = await confirm(draft.body.id);
    expect(route.status).toBe(201);
    const shipments = (route.body.stops as { shipments: { id: number; amountToCollect: string; trackingNumber: string }[] }[]).flatMap(
      stop => stop.shipments,
    );
    return { routeId: route.body.id as number, shipments };
  };

  const attempt = (shipmentId: number, body: Record<string, unknown>, headers = courier) =>
    request(app)
      .post(`/api/v1/logistics/shipments/${shipmentId}/attempts`)
      .set(headers)
      .send({ occurredAt: new Date().toISOString(), ...body });

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!LOOPBACK.has(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname)) {
      throw new Error(`Refusing to use ${url.hostname}${url.pathname} as a logistics test database`);
    }
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    redis = new RedisMock() as unknown as Redis;
    app = createApp({
      prisma,
      redis,
      logger,
      gateway,
      authClient: new AuthClient(logger),
      logisticsEnabled: true,
    });
    const carrier = await prisma.logisticsCarrier.findUniqueOrThrow({ where: { code: 'FIXY' } });
    carrierId = carrier.id;
  });

  beforeEach(async () => {
    await prisma.logisticsAuditLog.deleteMany();
    await prisma.routeSettlement.deleteMany();
    await prisma.collection.deleteMany();
    await prisma.deliveryAttempt.deleteMany();
    await prisma.shipment.deleteMany();
    await prisma.routeStop.deleteMany();
    await prisma.deliveryRoute.deleteMany();
    await prisma.shipmentImportRow.deleteMany();
    await prisma.shipmentImport.deleteMany();
    await prisma.outboxEvent.deleteMany();
    await prisma.idempotencyKey.deleteMany();
    await redis.flushall();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await redis?.quit();
  });

  it('imports sheet 16523 and builds one route with 113 stops', async () => {
    const draft = await createDraft();
    expect(draft.status).toBe(201);
    expect(draft.body.summary).toMatchObject({ totalRows: 115, rowsWithErrors: 0 });
    expect(draft.body.totals.mismatches).toEqual([]);
    expect(draft.body.canConfirm).toBe(true);

    const route = await confirm(draft.body.id);
    expect(route.status).toBe(201);
    expect(route.body).toMatchObject({ status: 'ASSIGNED', courierId: 501, businessDate: '2026-10-29' });
    expect(route.body.summary).toMatchObject({ shipments: 115, packages: 139, stops: 113, expectedAmount: '22641760' });

    const events = await prisma.outboxEvent.findMany({ where: { type: 'orders.logistics.route_assigned' } });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ courierId: 501, courierUserId: 401, shipmentCount: 115 });
    expect(JSON.stringify(events[0]?.payload)).not.toMatch(/Destinatario|Calle/);
  });

  it('never puts a guide on two open routes, even after the idempotency window', async () => {
    const draft = await createDraft();
    await confirm(draft.body.id).expect(201);

    const sameSheet = await createDraft();
    expect(sameSheet.status).toBe(409);
    expect(sameSheet.body.code).toBe('IMPORT_SHEET_ALREADY_EXISTS');

    // Another sheet number carrying the same guides, once every idempotency record is gone.
    await prisma.idempotencyKey.deleteMany();
    await redis.flushall();
    const otherSheet = await createDraft({ sheetNumber: '16524' });
    expect(otherSheet.status).toBe(201);
    expect(otherSheet.body.summary.rowsWithErrors).toBe(115);
    expect(otherSheet.body.rows[0].errors[0]).toMatchObject({ code: 'TRACKING_IN_OPEN_ROUTE' });
    const rejected = await confirm(otherSheet.body.id);
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('IMPORT_HAS_ERRORS');
    expect(await prisma.shipment.count()).toBe(115);
  });

  it('takes guides the carrier sends again after a failed day as retries', async () => {
    const { routeId, shipments } = await startRoute();
    const [delivered, failed, missing] = shipments as [
      (typeof shipments)[number],
      (typeof shipments)[number],
      (typeof shipments)[number],
    ];
    await request(app)
      .post(`/api/v1/logistics/routes/${routeId}/receipt`)
      .set(courier)
      .send({ missingShipmentIds: [missing.id] })
      .expect(200);
    await attempt(delivered.id, {
      clientOperationId: 'op-retry-deliver',
      result: 'DELIVERED',
      collection: { amount: Number(delivered.amountToCollect) },
    }).expect(201);
    await attempt(failed.id, { clientOperationId: 'op-retry-fail', result: 'FAILED', reason: 'RECIPIENT_ABSENT' }).expect(201);
    await request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(courier).expect(200);

    // The next sheet carries the same guides again.
    await prisma.idempotencyKey.deleteMany();
    await redis.flushall();
    const next = await createDraft({ sheetNumber: '16524' });
    expect(next.status).toBe(201);
    const rowOf = (trackingNumber: string) =>
      (next.body.rows as { rowNumber: number; normalized: { trackingNumber: string } | null; errors: { code: string }[]; warnings: { code: string; message: string }[] }[])
        .find(row => row.normalized?.trackingNumber === trackingNumber)!;
    expect(rowOf(delivered.trackingNumber).errors[0]).toMatchObject({ code: 'TRACKING_ALREADY_DELIVERED' });
    expect(rowOf(failed.trackingNumber).errors).toEqual([]);
    expect(rowOf(failed.trackingNumber).warnings).toContainEqual(
      expect.objectContaining({ code: 'TRACKING_RETRY', message: expect.stringContaining('destinatario ausente') }),
    );
    expect(rowOf(missing.trackingNumber).warnings).toContainEqual(
      expect.objectContaining({ code: 'TRACKING_RETRY', message: expect.stringContaining('no llegó al repartidor') }),
    );
    expect(next.body.summary.rowsWithErrors).toBe(1);

    // Only the delivered guide blocks; without it, the retries go out on a new route.
    await request(app)
      .patch(`/api/v1/logistics/imports/${next.body.id}/rows/${rowOf(delivered.trackingNumber).rowNumber}`)
      .set(admin)
      .send({ excluded: true })
      .expect(200);
    const retried = await confirm(next.body.id, { acceptTotalsMismatch: true });
    expect(retried.status).toBe(201);
    const again = await prisma.shipment.findFirstOrThrow({
      where: { trackingNumber: failed.trackingNumber, routeId: retried.body.id },
    });
    expect(again).toMatchObject({ retryNumber: 2, retryOfShipmentId: failed.id });
    expect(await prisma.shipment.count({ where: { trackingNumber: failed.trackingNumber } })).toBe(2);

    // While that new route is open, a third sheet cannot take the guide.
    const third = await createDraft({ sheetNumber: '16525' });
    expect(third.status).toBe(201);
    const thirdRow = (third.body.rows as { normalized: { trackingNumber: string } | null; errors: { code: string }[] }[])
      .find(row => row.normalized?.trackingNumber === failed.trackingNumber)!;
    expect(thirdRow.errors[0]).toMatchObject({ code: 'TRACKING_IN_OPEN_ROUTE' });
  });

  it('lets only one of two simultaneous confirmations create the route', async () => {
    const draft = await createDraft();
    const results = await Promise.all([confirm(draft.body.id), confirm(draft.body.id)]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(await prisma.deliveryRoute.count()).toBe(1);
    expect(await prisma.shipment.count()).toBe(115);
  });

  it('requires an explicit acceptance when the totals do not match', async () => {
    const draft = await createDraft({ rows: fixture.rows.slice(1) });
    const rejected = await confirm(draft.body.id);
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('TOTALS_MISMATCH');
    await confirm(draft.body.id, { acceptTotalsMismatch: true }).expect(201);
  });

  it('runs the courier day: receipt, attempts, collections, close and settlement', async () => {
    const { routeId, shipments } = await startRoute();
    const [first, second, third, missing] = shipments as [
      (typeof shipments)[number],
      (typeof shipments)[number],
      (typeof shipments)[number],
      (typeof shipments)[number],
    ];

    await request(app).get(`/api/v1/logistics/routes/${routeId}`).set(otherCourier).expect(403);
    const early = await attempt(first.id, { clientOperationId: 'op-early-0001', result: 'DELIVERED' });
    expect(early.body.code).toBe('ROUTE_NOT_RECEIVED');

    const receipt = await request(app)
      .post(`/api/v1/logistics/routes/${routeId}/receipt`)
      .set(courier)
      .send({ missingShipmentIds: [missing.id] });
    expect(receipt.status).toBe(200);
    expect(receipt.body.summary.byStatus).toMatchObject({ RECEIVED: 114, MISSING: 1 });

    const delivered = {
      clientOperationId: 'op-first-0001',
      result: 'DELIVERED',
      collection: { amount: Number(first.amountToCollect) },
    };
    const created = await attempt(first.id, delivered);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ status: 'DELIVERED', collectionStatus: 'COLLECTED' });
    const repeated = await attempt(first.id, { ...delivered, occurredAt: created.body.data.lastAttempt.occurredAt });
    expect(repeated.status).toBe(200);
    expect(repeated.body.replayed).toBe(true);
    expect(await prisma.collection.count({ where: { shipmentId: first.id } })).toBe(1);
    const reused = await attempt(first.id, { ...delivered, collection: { amount: 1000, note: 'otro' } });
    expect(reused.body.code).toBe('OPERATION_ID_REUSED');

    const mismatch = await attempt(second.id, {
      clientOperationId: 'op-second-0001',
      result: 'DELIVERED',
      collection: { amount: 1000 },
    });
    expect(mismatch.body.code).toBe('COLLECTION_NOTE_REQUIRED');
    await attempt(second.id, {
      clientOperationId: 'op-second-0002',
      result: 'DELIVERED',
      collection: { amount: 1000, note: 'Pagó una parte; el resto mañana' },
    }).expect(201);
    const wrong = await prisma.collection.findFirstOrThrow({ where: { shipmentId: second.id } });
    const voided = await request(app)
      .post(`/api/v1/logistics/collections/${wrong.id}/void`)
      .set(courier)
      .send({ reason: 'Monto mal cargado' });
    expect(voided.body.data.collectionStatus).toBe('PENDING');

    await attempt(third.id, { clientOperationId: 'op-third-0001', result: 'FAILED' }).expect(400);
    await attempt(third.id, {
      clientOperationId: 'op-third-0002',
      result: 'FAILED',
      reason: 'RECIPIENT_ABSENT',
    }).expect(201);

    const closed = await request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(courier);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      collectedAmount: first.amountToCollect,
      expectedAmount: String(Number(first.amountToCollect) + Number(second.amountToCollect)),
    });
    expect(closed.body.snapshot.counts).toMatchObject({ delivered: 2, missing: 1, returnPending: 112 });
    expect(closed.body.snapshot.toReturn).toContainEqual(
      expect.objectContaining({ shipmentId: third.id, reason: 'RECIPIENT_ABSENT' }),
    );

    const late = await attempt(shipments[10]!.id, { clientOperationId: 'op-late-0001', result: 'DELIVERED' });
    expect(late.body.code).toBe('ROUTE_CLOSED');
    const again = await request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(courier);
    expect(again.body.generatedAt).toBe(closed.body.generatedAt);
  });

  it('pages, searches and filters the route and import lists in the database', async () => {
    const { routeId } = await startRoute();
    const sheet = fixture.sheet.sheetNumber as string;
    const routes = (query: Record<string, string | number>, headers = admin) =>
      request(app).get('/api/v1/logistics/routes').query(query).set(headers);
    const totalOf = async (query: Record<string, string | number>, headers = admin) => {
      const response = await routes({ page: 1, pageSize: 10, ...query }, headers);
      expect(response.status).toBe(200);
      return response.body.total as number;
    };

    const first = await routes({ page: 1, pageSize: 1 });
    expect(first.body).toMatchObject({ total: 1, page: 1, pageSize: 1, nextCursor: null });
    expect(first.body.data[0].id).toBe(routeId);
    const beyond = await routes({ page: 2, pageSize: 1 });
    expect(beyond.body).toMatchObject({ total: 1, data: [] });

    // Search by a fragment of the sheet number, by route number, and a miss.
    expect(await totalOf({ search: sheet.slice(1, 4) })).toBe(1);
    expect(await totalOf({ search: `#${routeId}` })).toBe(1);
    expect(await totalOf({ search: 'no-existe' })).toBe(0);

    // A courier only ever sees their own routes, whatever courierId they send.
    expect(await totalOf({}, courier)).toBe(1);
    expect(await totalOf({ courierId: 501 }, otherCourier)).toBe(0);

    await request(app)
      .post(`/api/v1/logistics/routes/${routeId}/receipt`)
      .set(courier)
      .send({ missingShipmentIds: [] })
      .expect(200);
    expect(await totalOf({ status: 'IN_PROGRESS', finished: 'false' })).toBe(1);
    expect(await totalOf({ finished: 'true' })).toBe(0);

    // Every guide resolved: the route is waiting to be closed.
    await prisma.shipment.updateMany({ where: { routeId }, data: { status: 'DELIVERED' } });
    expect(await totalOf({ finished: 'true' })).toBe(1);
    expect(await totalOf({ status: 'IN_PROGRESS', finished: 'false' })).toBe(0);

    await request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(admin).send({}).expect(200);
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const inAnHour = new Date(Date.now() + 60 * 60_000).toISOString();
    expect(await totalOf({ status: 'CLOSED', closedSince: hourAgo })).toBe(1);
    expect(await totalOf({ status: 'CLOSED', closedSince: inAnHour })).toBe(0);

    const imports = await request(app)
      .get('/api/v1/logistics/imports')
      .query({ page: 1, pageSize: 5, search: sheet })
      .set(admin);
    expect(imports.body).toMatchObject({ total: 1, page: 1, pageSize: 5 });
    expect(imports.body.data[0]).not.toHaveProperty('rows');
    const drafts = await request(app).get('/api/v1/logistics/imports').query({ page: 1, status: 'DRAFT' }).set(admin);
    expect(drafts.body.total).toBe(0);
  });

  it('counts a collection racing the close or rejects it, never loses it', async () => {
    const { routeId, shipments } = await startRoute();
    await request(app).post(`/api/v1/logistics/routes/${routeId}/receipt`).set(courier).send({}).expect(200);
    const target = shipments[0]!;
    const [attemptResult, closeResult] = await Promise.all([
      attempt(target.id, {
        clientOperationId: 'op-race-0001',
        result: 'DELIVERED',
        collection: { amount: Number(target.amountToCollect) },
      }),
      request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(courier),
    ]);
    expect(closeResult.status).toBe(200);
    if (attemptResult.status === 201) {
      expect(closeResult.body.collectedAmount).toBe(target.amountToCollect);
    } else {
      expect(attemptResult.body.code).toBe('ROUTE_CLOSED');
      expect(closeResult.body.collectedAmount).toBe('0');
      expect(await prisma.collection.count()).toBe(0);
    }
  });

  it('keeps courier order figures untouched by logistics deliveries', async () => {
    const { routeId, shipments } = await startRoute();
    await request(app).post(`/api/v1/logistics/routes/${routeId}/receipt`).set(courier).send({}).expect(200);
    await attempt(shipments[0]!.id, {
      clientOperationId: 'op-figures-0001',
      result: 'DELIVERED',
      collection: { amount: Number(shipments[0]!.amountToCollect) },
    }).expect(201);
    const summary = await request(app).get('/api/v1/orders/courier/daily-summary').set(courier);
    expect(summary.status).toBe(200);
    expect(summary.body.deliveredCount).toBe(0);
  });

  it('splits a sheet among two couriers, each with their own route, and settles the sheet as a whole', async () => {
    const draft = await createDraft();
    expect(draft.status).toBe(201);
    const stops = draft.body.stops as { key: string; shipments: number }[];
    expect(stops.length).toBe(113);
    const half = Math.ceil(stops.length / 2);
    const firstKeys = stops.slice(0, half).map(stop => stop.key);
    const secondKeys = stops.slice(half).map(stop => stop.key);

    // A stop left out is refused and nothing is created.
    const incomplete = await request(app)
      .post(`/api/v1/logistics/imports/${draft.body.id}/confirm`)
      .set(admin)
      .send({ assignments: [{ courierId: 501, stopKeys: firstKeys }] });
    expect(incomplete.status).toBe(409);
    expect(incomplete.body.code).toBe('ASSIGNMENT_INVALID');
    expect(await prisma.deliveryRoute.count()).toBe(0);

    const split = await request(app)
      .post(`/api/v1/logistics/imports/${draft.body.id}/confirm`)
      .set(admin)
      .send({
        assignments: [
          { courierId: 501, stopKeys: firstKeys },
          { courierId: 502, stopKeys: secondKeys },
        ],
      });
    expect(split.status).toBe(201);
    const routeIds = split.body.routeIds as number[];
    expect(routeIds).toHaveLength(2);

    const [mine, theirs] = await Promise.all(
      routeIds.map(id => prisma.deliveryRoute.findUniqueOrThrow({ where: { id }, include: { stops: true, shipments: true } })),
    );
    expect(mine!.courierId).toBe(501);
    expect(theirs!.courierId).toBe(502);
    expect(mine!.stops.map(stop => stop.sequence).sort((a, b) => a - b)[0]).toBe(1);
    expect(theirs!.stops.map(stop => stop.sequence).sort((a, b) => a - b)[0]).toBe(1);
    expect(mine!.shipments.length + theirs!.shipments.length).toBe(115);
    expect(new Set(mine!.stops.map(stop => stop.addressKey))).toEqual(new Set(firstKeys));

    // Each courier only sees and works their own part.
    const current = await request(app).get('/api/v1/logistics/routes/current').set(courier);
    expect(current.body.data.id).toBe(routeIds[0]);
    await request(app).get(`/api/v1/logistics/routes/${routeIds[1]}`).set(courier).expect(403);
    const otherCurrent = await request(app).get('/api/v1/logistics/routes/current').set(otherCourier);
    expect(otherCurrent.body.data.id).toBe(routeIds[1]);

    const sheet = await request(app).get(`/api/v1/logistics/imports/${draft.body.id}`).set(admin);
    expect(sheet.body).toMatchObject({ status: 'CONFIRMED', routeId: routeIds[0], routeIds });

    // Close only the first part: the sheet settlement adds both and is not final yet.
    await request(app).post(`/api/v1/logistics/routes/${routeIds[0]}/receipt`).set(courier).send({}).expect(200);
    await request(app).post(`/api/v1/logistics/routes/${routeIds[0]}/close`).set(courier).expect(200);
    const partial = await request(app).get(`/api/v1/logistics/imports/${draft.body.id}/settlement`).set(admin);
    expect(partial.status).toBe(200);
    expect(partial.body.closed).toBe(false);
    expect(partial.body.routes.map((part: { final: boolean }) => part.final)).toEqual([true, false]);
    expect(partial.body.snapshot.counts.shipments).toBe(115);

    // Recipient data is erased per sheet only once every part has expired.
    const eraser = new LogisticsDataEraser(prisma, logger, 1);
    const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    expect((await eraser.sweep(later)).routes).toBe(0);
    await request(app).post(`/api/v1/logistics/routes/${routeIds[1]}/receipt`).set(otherCourier).send({}).expect(200);
    await request(app).post(`/api/v1/logistics/routes/${routeIds[1]}/close`).set(otherCourier).expect(200);
    const settled = await request(app).get(`/api/v1/logistics/imports/${draft.body.id}/settlement`).set(admin);
    expect(settled.body.closed).toBe(true);
    expect(settled.body.snapshot.counts.returnPending).toBe(115);
    expect((await eraser.sweep(later)).routes).toBe(2);
    expect(await prisma.shipment.count({ where: { recipientName: { not: null } } })).toBe(0);
  });

  it('erases recipient data after the retention period and keeps the settlement', async () => {
    const { routeId } = await startRoute();
    await request(app).post(`/api/v1/logistics/routes/${routeId}/receipt`).set(courier).send({}).expect(200);
    await request(app).post(`/api/v1/logistics/routes/${routeId}/close`).set(courier).expect(200);

    const eraser = new LogisticsDataEraser(prisma, logger, 1);
    expect(await eraser.sweep(new Date())).toEqual({ routes: 0, imports: 0 });
    const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    expect((await eraser.sweep(later)).routes).toBe(1);

    expect(await prisma.shipment.count({ where: { recipientName: { not: null } } })).toBe(0);
    expect(await prisma.shipment.count({ where: { addressText: { not: null } } })).toBe(0);
    const row = await prisma.shipmentImportRow.findFirstOrThrow();
    expect(row.raw).toEqual({ piiErased: true });
    const settlement = await request(app).get(`/api/v1/logistics/routes/${routeId}/settlement`).set(admin);
    expect(settlement.status).toBe(200);
    expect(settlement.body.snapshot.counts.shipments).toBe(115);
  });
});
