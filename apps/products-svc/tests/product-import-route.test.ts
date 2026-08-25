import { Buffer } from 'node:buffer';

import type { PrismaClient } from '#prisma/client';
import { HttpError, type AuthenticatedUser, type Logger } from '@apipedidos/shared';
import ExcelJS from 'exceljs';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { AuthClient } from '../src/modules/auth/auth-client';
import { registerProductRoutes } from '../src/routes/products';

const buildWorkbookBuffer = async (sku = 'SKU-1'): Promise<Buffer> => {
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
  worksheet.addRow([sku, 'Product 1', '', 1000, 'PYG', true, 'PRODUCT', '']);

  return Buffer.from(await workbook.xlsx.writeBuffer());
};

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

  return {
    multi: vi.fn().mockReturnValue(pipeline),
    zrange: vi.fn().mockResolvedValue([]),
  } as unknown as Redis;
};

const buildApp = (actor: AuthenticatedUser) => {
  const app = express();
  const create = vi.fn().mockResolvedValue({});
  const prisma = {
    $transaction: vi.fn(async callback => callback(prisma)),
    merchantCatalogCounter: {
      upsert: vi.fn().mockResolvedValue({ lastNumber: 1 }),
    },
    product: {
      findMany: vi.fn().mockResolvedValue([]),
      create,
    },
  } as unknown as PrismaClient;
  const authenticate: RequestHandler = (req, _res, next) => {
    req.user = actor;
    next();
  };

  registerProductRoutes(app, {
    logger: { info: vi.fn() } as unknown as Logger,
    prisma,
    redis: buildRedis(),
    authenticate,
    authClient: {} as AuthClient,
  });

  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json(error.toProblem());
      return;
    }

    res.status(500).json({ message: 'Unexpected error' });
  };
  app.use(errorHandler);

  return { app, create };
};

describe('POST /products/import merchant resolution', () => {
  it('allows an unlinked administrator to select the target merchant', async () => {
    const { app, create } = buildApp({
      id: 1,
      role: 'ADMIN',
      roles: ['ADMIN'],
      permissions: [],
    });
    const file = await buildWorkbookBuffer();

    const response = await request(app)
      .post('/api/v1/products/import')
      .field('merchantId', '42')
      .attach('file', file, {
        filename: 'products.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ processed: 1, created: 1, failed: 0, errors: [] });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ merchantId: 42 }),
      }),
    );
  });

  it('preserves session-based imports without requiring a merchantId field', async () => {
    const { app, create } = buildApp({
      id: 2,
      role: 'MERCHANT',
      roles: ['MERCHANT'],
      permissions: [],
      merchantId: 7,
    });
    const file = await buildWorkbookBuffer();

    const response = await request(app)
      .post('/api/v1/products/import')
      .attach('file', file, {
        filename: 'products.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ merchantId: 7 }),
      }),
    );
  });

  it('generates a unique SKU when an imported row leaves it blank', async () => {
    const { app, create } = buildApp({
      id: 2,
      role: 'MERCHANT',
      roles: ['MERCHANT'],
      permissions: [],
      merchantId: 7,
    });
    const file = await buildWorkbookBuffer('');

    const response = await request(app)
      .post('/api/v1/products/import')
      .attach('file', file, {
        filename: 'products.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ processed: 1, created: 1, failed: 0, errors: [] });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        merchantId: 7,
        sku: expect.stringMatching(/^SKU-[0-9a-f-]{36}$/),
      }),
    });
  });

  it('prevents merchants from overriding their session scope', async () => {
    const { app, create } = buildApp({
      id: 3,
      role: 'MERCHANT',
      roles: ['MERCHANT'],
      permissions: [],
      merchantId: 7,
    });
    const file = await buildWorkbookBuffer();

    const response = await request(app)
      .post('/api/v1/products/import')
      .field('merchantId', '42')
      .attach('file', file, {
        filename: 'products.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ merchantId: 7 }),
      }),
    );
  });
});
