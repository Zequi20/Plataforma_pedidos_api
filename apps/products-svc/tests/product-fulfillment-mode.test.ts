import { Buffer } from 'node:buffer';

import type { PrismaClient, Product } from '#prisma/client';
import { Prisma } from '#prisma/client';
import { createErrorHandler, type AuthenticatedUser, type Logger } from '@apipedidos/shared';
import ExcelJS from 'exceljs';
import express, { type RequestHandler } from 'express';
import pino from 'pino';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { AuthClient } from '../src/modules/auth/auth-client';
import { parseProductImportWorkbook } from '../src/modules/products/product-import-parser';
import { presentProduct } from '../src/modules/products/product-presenter';
import { registerProductRoutes } from '../src/routes/products';

const merchant: AuthenticatedUser = {
  id: 301,
  role: 'MERCHANT',
  roles: ['MERCHANT'],
  permissions: ['products:create', 'products:update', 'products:read'],
  merchantId: 101,
};

const storedProduct = (metadata: unknown, type: Product['type'] = 'SERVICE'): Product => ({
  id: 1,
  merchantId: 101,
  catalogNumber: 1,
  type,
  sku: 'SKU-1',
  name: 'Servicio de prueba',
  description: null,
  price: new Prisma.Decimal(5000),
  currency: 'PYG',
  available: true,
  availabilityStatus: 'AVAILABLE',
  metadata: metadata as Prisma.JsonValue,
  createdAt: new Date('2026-10-19T12:00:00Z'),
  updatedAt: new Date('2026-10-19T12:00:00Z'),
});

const buildRedis = (): Redis => {
  const pipeline = {
    zadd: vi.fn(),
    zremrangebyscore: vi.fn(),
    zcard: vi.fn(),
    pexpire: vi.fn(),
    exec: vi.fn().mockResolvedValue([
      [null, 1],
      [null, 0],
      [null, 1],
      [null, 1],
    ]),
  };
  pipeline.zadd.mockReturnValue(pipeline);
  pipeline.zremrangebyscore.mockReturnValue(pipeline);
  pipeline.zcard.mockReturnValue(pipeline);
  pipeline.pexpire.mockReturnValue(pipeline);
  return { multi: vi.fn().mockReturnValue(pipeline) } as unknown as Redis;
};

const buildApp = () => {
  const app = express();
  app.use(express.json());
  const create = vi.fn(async ({ data }) => storedProduct(data.metadata));
  const update = vi.fn(async ({ data }) => storedProduct(data.metadata));
  const prisma = {
    $transaction: vi.fn(async callback => callback(prisma)),
    merchantCatalogCounter: { upsert: vi.fn().mockResolvedValue({ lastNumber: 1 }) },
    product: {
      create,
      update,
      findUnique: vi.fn(async () => storedProduct({ serviceMode: 'DELIVERY' })),
    },
  } as unknown as PrismaClient;
  const authenticate: RequestHandler = (req, _res, next) => {
    req.user = merchant;
    next();
  };
  const logger = pino({ level: 'silent' }) as unknown as Logger;
  registerProductRoutes(app, {
    logger,
    prisma,
    redis: buildRedis(),
    authenticate,
    authClient: {} as AuthClient,
  });
  app.use(createErrorHandler(logger));
  return { app, create, update };
};

const createBody = (metadata: Record<string, unknown>) => ({
  merchantId: 101,
  type: 'SERVICE',
  name: 'Servicio de prueba',
  price: 5000,
  currency: 'PYG',
  metadata,
});

describe('catalog fulfillment mode on write (H05)', () => {
  it('stores the canonical value for the legacy local alias', async () => {
    const { app, create } = buildApp();
    const response = await request(app)
      .post('/api/v1/products')
      .send(createBody({ service_mode: 'local', durationMinutes: 30 }));

    expect(response.status).toBe(201);
    expect(create.mock.calls[0]?.[0].data.metadata).toEqual({
      durationMinutes: 30,
      serviceMode: 'PICKUP',
    });
    expect(response.body.fulfillment).toEqual({
      mode: 'PICKUP',
      source: 'EXPLICIT',
      fulfillmentTypes: ['PICKUP'],
    });
  });

  it('rejects an explicit unknown value instead of enabling both modes', async () => {
    const { app, create } = buildApp();
    const response = await request(app)
      .post('/api/v1/products')
      .send(createBody({ serviceMode: 'anywhere' }));

    expect(response.status).toBe(400);
    expect(response.text).toContain('serviceMode');
    expect(create).not.toHaveBeenCalled();
  });

  it('normalizes the mode when a product is updated', async () => {
    const { app, update } = buildApp();
    const response = await request(app)
      .patch('/api/v1/products/1')
      .send({ metadata: { serviceMode: 'both' } });

    expect(response.status).toBe(200);
    expect(update.mock.calls[0]?.[0].data.metadata).toEqual({ serviceMode: 'BOTH' });
  });

  it('reports unknown modes as import row errors and normalizes aliases', async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Products');
    worksheet.addRow([
      'sku',
      'name',
      'description',
      'price',
      'currency',
      'available',
      'type',
      'metadata',
    ]);
    worksheet.addRow(['S-1', 'Local', '', 1000, 'PYG', true, 'SERVICE', '{"serviceMode":"local"}']);
    worksheet.addRow([
      'S-2',
      'Raro',
      '',
      1000,
      'PYG',
      true,
      'SERVICE',
      '{"serviceMode":"domicilio"}',
    ]);
    const result = await parseProductImportWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));

    expect(result.rows.map(row => [row.sku, row.metadata])).toEqual([
      ['S-1', { serviceMode: 'PICKUP' }],
    ]);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 3, field: 'metadata.serviceMode' }),
    ]);
  });
});

describe('catalog fulfillment mode on read (historical data)', () => {
  it.each([
    [
      { serviceMode: 'local' },
      { mode: 'PICKUP', source: 'EXPLICIT', fulfillmentTypes: ['PICKUP'] },
    ],
    [null, { mode: 'BOTH', source: 'DEFAULT', fulfillmentTypes: ['DELIVERY', 'PICKUP'] }],
    [{ serviceMode: 'anywhere' }, { mode: null, source: 'INVALID', fulfillmentTypes: [] }],
  ])('resolves %j without rewriting stored metadata', (metadata, fulfillment) => {
    const presented = presentProduct(storedProduct(metadata, 'PRODUCT'));
    expect(presented.fulfillment).toEqual(fulfillment);
    expect(presented.metadata).toEqual(metadata);
  });

  // The mode of a service says where it is performed; it is never ordered with a courier.
  it.each([
    [
      { serviceMode: 'DELIVERY' },
      { mode: 'DELIVERY', source: 'EXPLICIT', fulfillmentTypes: ['PICKUP'] },
    ],
    [null, { mode: 'BOTH', source: 'DEFAULT', fulfillmentTypes: ['PICKUP'] }],
    [{ serviceMode: 'anywhere' }, { mode: null, source: 'INVALID', fulfillmentTypes: [] }],
  ])('orders a service with %j only as pickup', (metadata, fulfillment) => {
    expect(presentProduct(storedProduct(metadata)).fulfillment).toEqual(fulfillment);
  });
});

describe('catalog currency (H12: Y4pido operates only in PYG)', () => {
  it('normalizes pyg and rejects other currencies on create and update', async () => {
    const { app, create, update } = buildApp();
    const created = await request(app)
      .post('/api/v1/products')
      .send({ ...createBody({}), currency: 'pyg' });
    expect(created.status).toBe(201);
    expect(create.mock.calls[0]?.[0].data.currency).toBe('PYG');

    const usd = await request(app)
      .post('/api/v1/products')
      .send({ ...createBody({}), currency: 'USD' });
    expect(usd.status).toBe(400);
    expect(usd.text).toContain('PYG');
    expect(create).toHaveBeenCalledTimes(1);

    const changed = await request(app).patch('/api/v1/products/1').send({ currency: 'USD' });
    expect(changed.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it('reports other currencies as import row errors', async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Products');
    worksheet.addRow([
      'sku',
      'name',
      'description',
      'price',
      'currency',
      'available',
      'type',
      'metadata',
    ]);
    worksheet.addRow(['C-1', 'Guaraníes', '', 1000, 'pyg', true, 'PRODUCT', '']);
    worksheet.addRow(['C-2', 'Dólares', '', 10, 'USD', true, 'PRODUCT', '']);
    const result = await parseProductImportWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));

    expect(result.rows.map(row => [row.sku, row.currency])).toEqual([['C-1', 'PYG']]);
    expect(result.errors).toEqual([expect.objectContaining({ row: 3, field: 'currency' })]);
  });
});
