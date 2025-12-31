import type { Express, Request, RequestHandler } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger, AuthenticatedUser } from '@apipedidos/shared';
import { HttpError } from '@apipedidos/shared';
import { z } from 'zod';

import { env } from '../env';
import { ensurePermission } from '../middleware/ensure-permission';
import { createRateLimiter } from '../middleware/rate-limit';
import {
  ProductService,
  type CreateProductInput,
  type ListProductsFilters,
  type UpdateProductInput
} from '../modules/products/product-service';
import { presentProduct, presentProducts } from '../modules/products/product-presenter';

interface ProductsDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  authenticate: RequestHandler;
}

const numericIdSchema = z.union([z.coerce.number().int().positive(), z.string().regex(/^\d+$/)]).transform(value =>
  Number(value)
);

const createProductSchema = z.object({
  merchantId: numericIdSchema,
  sku: z.string().min(1).max(120),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  price: z.number().positive(),
  currency: z.string().length(3),
  available: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional()
});

const updateProductSchema = createProductSchema
  .partial()
  .extend({
    merchantId: numericIdSchema.optional(),
    price: z.number().positive().optional()
  })
  .refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided'
  });

const listProductsQuerySchema = z.object({
  merchantId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .transform(value => (value === undefined ? undefined : Number(value))),
  available: z
    .union([z.string(), z.boolean()])
    .optional()
    .transform(value => {
      if (value === undefined) return undefined;
      if (typeof value === 'boolean') return value;
      return value.toLowerCase() === 'true';
    }),
  q: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional()
});

type AsyncRequestHandler = (
  ...args: Parameters<RequestHandler>
) => Promise<void>;

const wrapAsync = (handler: AsyncRequestHandler): RequestHandler => {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
};

type RequestWithMaybeUser = Request & { user?: unknown };

const isAuthenticatedUser = (value: unknown): value is AuthenticatedUser => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<AuthenticatedUser>;
  return typeof candidate.id === 'number' && Array.isArray(candidate.roles);
};

const requireActor = (req: RequestWithMaybeUser): AuthenticatedUser => {
  const actor = req.user;
  if (isAuthenticatedUser(actor)) {
    return actor;
  }

  throw new HttpError(401, {
    title: 'Unauthorized',
    detail: 'User session missing'
  });
};

const requireProductId = (params: { productId?: string }): number => {
  if (params.productId) {
    const id = Number(params.productId);
    if (Number.isInteger(id) && id > 0) {
      return id;
    }
  }

  throw new HttpError(400, {
    title: 'Invalid request',
    detail: 'Product identifier is required and must be a positive integer'
  });
};

const toCreateProductInput = (body: z.infer<typeof createProductSchema>): CreateProductInput => ({
  merchantId: body.merchantId,
  sku: body.sku,
  name: body.name,
  description: body.description,
  price: body.price,
  currency: body.currency.toUpperCase(),
  available: body.available,
  metadata: body.metadata
});

const toUpdateProductInput = (
  productId: number,
  body: z.infer<typeof updateProductSchema>
): UpdateProductInput => ({
  id: productId,
  merchantId: body.merchantId,
  sku: body.sku,
  name: body.name,
  description: body.description,
  price: body.price,
  currency: body.currency?.toUpperCase(),
  available: body.available,
  metadata: body.metadata
});

const toListFilters = (query: z.infer<typeof listProductsQuerySchema>): ListProductsFilters => ({
  merchantId: query.merchantId,
  available: query.available,
  query: query.q,
  limit: query.limit,
  cursor: query.cursor
});

export const registerProductRoutes = (app: Express, deps: ProductsDependencies): void => {
  const router = Router();
  const productService = new ProductService(deps.prisma);

  const createLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:create`,
      limit: 30,
      windowMs: 60_000
    })
  );

  const mutateLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:update`,
      limit: 60,
      windowMs: 60_000
    })
  );

  router.post(
    '/products',
    deps.authenticate,
    ensurePermission('products:create'),
    createLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const body = createProductSchema.parse(req.body);

      // Enforce merchant ownership for non-admins
      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== body.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot create products for another merchant'
        });
      }

      const product = await productService.createProduct(toCreateProductInput(body));
      res.status(201).json(presentProduct(product));
    })
  );

  router.get(
    '/products',
    deps.authenticate,
    ensurePermission('products:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const query = listProductsQuerySchema.parse(req.query);

      if (actor.role !== 'ADMIN' && actor.merchantId && !query.merchantId) {
        query.merchantId = actor.merchantId;
      }

      const filters = toListFilters(query);
      const products = await productService.listProducts(filters);

      res.status(200).json({
        data: presentProducts(products),
        cursor: products.length > 0 ? products[products.length - 1]?.id : null
      });
    })
  );

  router.get(
    '/products/:productId',
    deps.authenticate,
    ensurePermission('products:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);
      const product = await productService.getProductById(productId);

      if (!product) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist'
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== product.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot access products from another merchant'
        });
      }

      res.status(200).json(presentProduct(product));
    })
  );

  router.patch(
    '/products/:productId',
    deps.authenticate,
    ensurePermission('products:update'),
    mutateLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);
      const body = updateProductSchema.parse(req.body);

      const existing = await productService.getProductById(productId);
      if (!existing) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist'
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== existing.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot modify products from another merchant'
        });
      }

      const updated = await productService.updateProduct(toUpdateProductInput(productId, body));
      res.status(200).json(presentProduct(updated));
    })
  );

  router.delete(
    '/products/:productId',
    deps.authenticate,
    ensurePermission('products:update'),
    mutateLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);

      const existing = await productService.getProductById(productId);
      if (!existing) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist'
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== existing.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot delete products from another merchant'
        });
      }

      await productService.deleteProduct(productId);
      res.status(204).send();
    })
  );

  app.use('/api/v1', router);
};
