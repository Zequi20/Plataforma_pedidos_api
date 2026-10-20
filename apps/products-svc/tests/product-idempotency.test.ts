import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import pino from 'pino';
import ExcelJS from 'exceljs';
import { PrismaClient } from '#prisma/client';
import { HttpError } from '@apipedidos/shared';
import { registerProductRoutes } from '../src/routes/products';
import type { AuthClient } from '../src/modules/auth/auth-client';

const databaseUrl = process.env.IDEMPOTENCY_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('catalog idempotency PostgreSQL and HTTP', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const redis = new RedisMock() as unknown as Redis;
  const app = express();
  app.use(express.json());
  let merchantId = 101;
  const gateway = { emitCatalogUpdated: vi.fn() };
  registerProductRoutes(app, {
    prisma,
    redis,
    logger: pino({ level: 'silent' }),
    gateway,
    authClient: {} as AuthClient,
    authenticate: (req, _res, next) => {
      if (!req.header('x-user')) return next(new HttpError(401, { title: 'Unauthorized' }));
      req.user = {
        id: Number(req.header('x-user')),
        role: 'MERCHANT',
        roles: ['MERCHANT'],
        merchantId,
        permissions: ['products:create', 'products:update'],
      };
      next();
    },
  });
  app.use(
    (error: HttpError, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      res.status(error.status ?? 500).json({ title: error.message }),
  );
  const create = (user = 1) =>
    request(app)
      .post('/api/v1/products')
      .set('x-user', String(user))
      .set('idempotency-key', 'catalog')
      .send({ merchantId: 101, name: 'Fictitious item', price: 10, currency: 'PYG' });
  beforeAll(() => {
    const url = new URL(databaseUrl!);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/h01_h02_products_test');
  });
  beforeEach(async () => {
    await prisma.idempotencyKey.deleteMany();
    await prisma.product.deleteMany();
    await prisma.merchantCatalogCounter.deleteMany();
    await redis.flushall();
    merchantId = 101;
    vi.clearAllMocks();
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await redis.quit();
  });
  it('isolates users, restores from PostgreSQL, and checks current merchant ownership', async () => {
    const first = await create();
    expect(first.status).toBe(201);
    await redis.flushall();
    const retry = await create();
    expect(retry.body).toEqual(first.body);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(gateway.emitCatalogUpdated).toHaveBeenCalledTimes(1);
    expect((await create(2)).body.id).not.toBe(first.body.id);
    expect(await prisma.product.count()).toBe(2);
    merchantId = 102;
    expect((await create()).status).toBe(403);
    const anonymous = await request(app)
      .post('/api/v1/products')
      .set('idempotency-key', 'catalog')
      .send({});
    expect(anonymous.status).toBe(401);
  });
  it('fingerprints the uploaded file and resolved import merchant after multipart parsing', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Products');
    sheet.addRow([
      'sku',
      'name',
      'description',
      'price',
      'currency',
      'available',
      'type',
      'metadata',
    ]);
    sheet.addRow(['FICTITIOUS-1', 'Fictitious import', '', 12, 'PYG', true, 'PRODUCT', '']);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());
    const upload = (buffer: Buffer) =>
      request(app)
        .post('/api/v1/products/import')
        .set('x-user', '1')
        .set('idempotency-key', 'import')
        .attach('file', buffer, 'items.xlsx');
    const first = await upload(file);
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(1);
    expect((await upload(file)).headers['x-idempotent-replay']).toBe('true');
    sheet.addRow(['FICTITIOUS-2', 'Second item', '', 14, 'PYG', true, 'PRODUCT', '']);
    expect((await upload(Buffer.from(await workbook.xlsx.writeBuffer()))).status).toBe(409);
    merchantId = 102;
    expect((await upload(file)).status).toBe(409);
    expect(await prisma.product.count()).toBe(1);
  });
});
