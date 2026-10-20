import type { Express, Request, RequestHandler } from 'express';
import { Router } from 'express';
import multer from 'multer';
import {
  CatalogItemType,
  ProductAvailabilityStatus,
  type PrismaClient,
  type Product,
} from '#prisma/client';
import type { Buffer as NodeBuffer } from 'node:buffer';
import type { Redis } from 'ioredis';
import type { Logger, AuthenticatedUser } from '@apipedidos/shared';
import { HttpError, createIdempotencyMiddleware } from '@apipedidos/shared';
import { z } from 'zod';

import { NamespacedIdempotencyStore } from '../infra/idempotency-store';
import { env } from '../env';
import { ensurePermission } from '../middleware/ensure-permission';
import { createRateLimiter } from '../middleware/rate-limit';
import type { AuthClient } from '../modules/auth/auth-client';
import {
  ProductService,
  type CreateProductInput,
  type ListProductsFilters,
  type UpdateProductInput,
} from '../modules/products/product-service';
import { availabilityFiltersForActor } from '../modules/products/product-visibility';
import {
  parseProductImportWorkbook,
  ProductImportParseError,
  type ProductImportParseResult,
} from '../modules/products/product-import-parser';
import {
  presentProduct,
  presentProducts,
  type ProductReferenceLookup,
} from '../modules/products/product-presenter';
import type { ProductsGateway } from '../ws/products-gateway';
import { catalogCurrencySchema } from '../modules/products/catalog-currency';
import { catalogMetadataSchema } from '../modules/products/catalog-metadata';

interface ProductsDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  authenticate: RequestHandler;
  authClient: AuthClient;
  gateway?: Pick<ProductsGateway, 'emitCatalogUpdated'>;
}

const numericIdSchema = z
  .union([z.coerce.number().int().positive(), z.string().regex(/^\d+$/)])
  .transform(value => Number(value));

const catalogItemTypeSchema = z.string().trim().toUpperCase().pipe(z.nativeEnum(CatalogItemType));
const productAvailabilityStatusSchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.nativeEnum(ProductAvailabilityStatus));
const optionalSkuSchema = z.preprocess(
  value => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
  z.string().trim().min(1).max(120).optional(),
);

const createProductSchema = z.object({
  merchantId: numericIdSchema,
  type: catalogItemTypeSchema.optional(),
  sku: optionalSkuSchema,
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  price: z.number().positive(),
  currency: catalogCurrencySchema,
  available: z.boolean().optional(),
  availabilityStatus: productAvailabilityStatusSchema.optional(),
  metadata: catalogMetadataSchema.optional(),
});

const updateProductSchema = createProductSchema
  .partial()
  .extend({
    merchantId: numericIdSchema.optional(),
    price: z.number().positive().optional(),
  })
  .refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

const listProductsQuerySchema = z.object({
  merchantId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .transform(value => (value === undefined ? undefined : Number(value))),
  type: catalogItemTypeSchema.optional(),
  available: z
    .union([z.string(), z.boolean()])
    .optional()
    .transform(value => {
      if (value === undefined) return undefined;
      if (typeof value === 'boolean') return value;
      return value.toLowerCase() === 'true';
    }),
  availabilityStatus: productAvailabilityStatusSchema.optional(),
  q: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  expand: z.union([z.string(), z.array(z.string())]).optional(),
});

type ProductExpandField = 'merchant';

const productExpandFields = new Set<ProductExpandField>(['merchant']);

const parseProductExpand = (value: unknown): Set<ProductExpandField> => {
  if (!value) {
    return new Set<ProductExpandField>();
  }

  const rawValues = (Array.isArray(value) ? value : String(value).split(',')).map(raw =>
    String(raw),
  );
  const expanded = new Set<ProductExpandField>();

  for (const raw of rawValues) {
    const normalized = raw.trim().toLowerCase();
    if (productExpandFields.has(normalized as ProductExpandField)) {
      expanded.add(normalized as ProductExpandField);
    }
  }

  return expanded;
};

type AsyncRequestHandler = (...args: Parameters<RequestHandler>) => Promise<void>;

const wrapAsync = (handler: AsyncRequestHandler): RequestHandler => {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
};

const maxImportFileSizeBytes = 5 * 1024 * 1024;
const allowedImportMimeTypes = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
  'application/zip',
]);

const isXlsxFile = (file: Express.Multer.File): boolean =>
  file.originalname.toLowerCase().endsWith('.xlsx') &&
  (!file.mimetype || allowedImportMimeTypes.has(file.mimetype));

const productImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxImportFileSizeBytes,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    if (!isXlsxFile(file)) {
      callback(
        new HttpError(400, {
          title: 'Invalid import file',
          detail: 'Only .xlsx files are supported',
        }),
      );
      return;
    }

    callback(null, true);
  },
}).single('file');

const uploadProductImportFile: RequestHandler = (req, res, next) => {
  productImportUpload(req, res, error => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof multer.MulterError) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      next(
        new HttpError(status, {
          title: 'Invalid import file',
          detail:
            error.code === 'LIMIT_FILE_SIZE'
              ? 'The uploaded file exceeds the 5 MB limit'
              : error.message,
        }),
      );
      return;
    }

    next(error);
  });
};

const parseProductImportFile = async (buffer: NodeBuffer): Promise<ProductImportParseResult> => {
  try {
    return await parseProductImportWorkbook(buffer);
  } catch (error) {
    if (error instanceof ProductImportParseError) {
      throw new HttpError(400, {
        title: error.title,
        detail: error.detail,
      });
    }

    throw error;
  }
};

type RequestWithMaybeUser = Request & { user?: unknown };

const isAuthenticatedUser = (value: unknown): value is AuthenticatedUser => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<AuthenticatedUser>;
  return typeof candidate.id === 'number' && Array.isArray(candidate.roles);
};

// Anonymous visitors browse the catalog with the same visibility as a customer.
const GUEST_USER_ID = 0;

const guestActor = (): AuthenticatedUser => ({
  id: GUEST_USER_ID,
  role: 'CUSTOMER',
  roles: ['CUSTOMER'],
  permissions: ['products:read'],
});

const isGuest = (actor: AuthenticatedUser): boolean => actor.id === GUEST_USER_ID;

const requireActor = (req: RequestWithMaybeUser): AuthenticatedUser => {
  const actor = req.user;
  if (isAuthenticatedUser(actor)) {
    return actor;
  }

  throw new HttpError(401, {
    title: 'Unauthorized',
    detail: 'User session missing',
  });
};

const resolveImportMerchantId = (
  actor: AuthenticatedUser,
  requestedMerchantId: unknown,
): number => {
  const isAdmin = actor.roles.includes('ADMIN');
  const hasRequestedMerchantId =
    requestedMerchantId !== undefined &&
    requestedMerchantId !== null &&
    String(requestedMerchantId).trim().length > 0;

  if (isAdmin && hasRequestedMerchantId) {
    return numericIdSchema.parse(requestedMerchantId);
  }

  if (actor.merchantId) {
    return actor.merchantId;
  }

  throw new HttpError(400, {
    title: 'Invalid session',
    detail: isAdmin
      ? 'A merchantId is required when the administrator is not linked to a merchant'
      : 'Current session is not linked to a merchant',
  });
};

const importMerchantIdFromBody = (body: unknown): unknown => {
  if (!body || typeof body !== 'object' || !('merchantId' in body)) {
    return undefined;
  }

  return body.merchantId;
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
    detail: 'Product identifier is required and must be a positive integer',
  });
};

const buildReferenceMap = <T extends { id: number }>(items: T[]): Record<number, T> => {
  return items.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<number, T>,
  );
};

const toCreateProductInput = (body: z.infer<typeof createProductSchema>): CreateProductInput => ({
  merchantId: body.merchantId,
  type: body.type,
  sku: body.sku,
  name: body.name,
  description: body.description,
  price: body.price,
  currency: body.currency,
  available: body.available,
  availabilityStatus: body.availabilityStatus,
  metadata: body.metadata,
});

const toUpdateProductInput = (
  productId: number,
  body: z.infer<typeof updateProductSchema>,
): UpdateProductInput => ({
  id: productId,
  merchantId: body.merchantId,
  type: body.type,
  sku: body.sku,
  name: body.name,
  description: body.description,
  price: body.price,
  currency: body.currency,
  available: body.available,
  availabilityStatus: body.availabilityStatus,
  metadata: body.metadata,
});

const toListFilters = (query: z.infer<typeof listProductsQuerySchema>): ListProductsFilters => ({
  merchantId: query.merchantId,
  type: query.type,
  available: query.available,
  availabilityStatus: query.availabilityStatus,
  query: query.q,
  limit: query.limit,
  cursor: query.cursor,
});

const resolveProductReferences = async (
  products: Product[],
  expand: Set<ProductExpandField>,
  authClient: AuthClient,
): Promise<ProductReferenceLookup | undefined> => {
  if (!expand.has('merchant')) {
    return undefined;
  }

  const merchantIds = Array.from(new Set(products.map(product => product.merchantId)));
  if (merchantIds.length === 0) {
    return { merchants: {} };
  }

  const merchants = await authClient.lookupMerchants(merchantIds);
  return { merchants: buildReferenceMap(merchants) };
};

export const registerProductRoutes = (app: Express, deps: ProductsDependencies): void => {
  const router = Router();
  const productService = new ProductService(deps.prisma);

  const idempotency = createIdempotencyMiddleware(
    new NamespacedIdempotencyStore(deps.prisma, deps.redis),
    {
      fingerprint: req => ({
        body: req.body as unknown,
        file: req.file?.buffer.toString('base64'),
        importMerchantId:
          req.path === '/products/import'
            ? resolveImportMerchantId(requireActor(req), importMerchantIdFromBody(req.body))
            : undefined,
      }),
      beforeReplay: async (req, stored) => {
        const actor = requireActor(req);
        if (req.path === '/products/import') {
          resolveImportMerchantId(actor, importMerchantIdFromBody(req.body));
          return;
        }
        const saved = JSON.parse(stored.body || '{}') as { id?: number };
        const productId = Number(req.params.productId ?? saved.id);
        const product = await productService.getProductById(productId);
        if (!product) {
          if (req.method === 'DELETE' && stored.statusCode === 204) return;
          throw new HttpError(404, { title: 'Product not found' });
        }
        if (actor.role !== 'ADMIN' && actor.merchantId !== product.merchantId) {
          throw new HttpError(403, {
            title: 'Forbidden',
            detail: 'Product is no longer accessible',
          });
        }
      },
    },
  );
  const createLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:create`,
      limit: 30,
      windowMs: 60_000,
    }),
  );

  const guestLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:guest`,
      limit: 120,
      windowMs: 60_000,
    }),
  );

  const authenticateOrGuest: RequestHandler = (req, res, next) => {
    if (req.header('authorization')) {
      deps.authenticate(req, res, next);
      return;
    }

    req.user = guestActor();
    guestLimiter(req, res, next);
  };

  const mutateLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:update`,
      limit: 60,
      windowMs: 60_000,
    }),
  );

  const importLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:products:import`,
      limit: 10,
      windowMs: 60_000,
    }),
  );

  router.post(
    '/products',
    deps.authenticate,
    ensurePermission('products:create'),
    createLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const body = createProductSchema.parse(req.body);

      // Enforce merchant ownership for non-admins
      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== body.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot create products for another merchant',
        });
      }

      const product = await productService.createProduct(toCreateProductInput(body));
      deps.gateway?.emitCatalogUpdated({
        action: 'CREATED',
        merchantId: product.merchantId,
        productId: product.id,
        available: product.available,
        availabilityStatus: product.availabilityStatus,
        updatedAt: product.updatedAt.toISOString(),
      });
      res.status(201).json(presentProduct(product));
    }),
  );

  router.post(
    '/products/import',
    deps.authenticate,
    ensurePermission('products:create'),
    importLimiter,
    uploadProductImportFile,
    idempotency,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const merchantId = resolveImportMerchantId(actor, importMerchantIdFromBody(req.body));

      if (!req.file) {
        throw new HttpError(400, {
          title: 'Invalid import file',
          detail: 'A .xlsx file must be provided in the "file" form field',
        });
      }

      const parsed = await parseProductImportFile(req.file.buffer);
      const result = await productService.importProducts({
        merchantId,
        totalRows: parsed.totalRows,
        rows: parsed.rows,
        errors: parsed.errors,
      });

      if (result.created > 0) {
        deps.gateway?.emitCatalogUpdated({
          action: 'IMPORTED',
          merchantId,
          updatedAt: new Date().toISOString(),
        });
      }

      deps.logger.info(
        {
          actorId: actor.id,
          merchantId,
          processed: result.processed,
          created: result.created,
          failed: result.failed,
        },
        'Products imported from Excel',
      );

      res.status(200).json(result);
    }),
  );

  router.get(
    '/products',
    authenticateOrGuest,
    ensurePermission('products:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const query = listProductsQuerySchema.parse(req.query);
      // Merchant references carry contact data, so guests do not get them expanded.
      const expand = isGuest(actor)
        ? new Set<ProductExpandField>()
        : parseProductExpand(query.expand);

      if (actor.role !== 'ADMIN' && actor.merchantId && !query.merchantId) {
        query.merchantId = actor.merchantId;
      }

      const filters: ListProductsFilters = {
        ...toListFilters(query),
        ...availabilityFiltersForActor(actor, {
          available: query.available,
          availabilityStatus: query.availabilityStatus,
        }),
      };
      const products = await productService.listProducts(filters);
      const references = await resolveProductReferences(products, expand, deps.authClient);

      res.status(200).json({
        data: presentProducts(products, references),
        cursor: products.length > 0 ? products[products.length - 1]?.id : null,
      });
    }),
  );

  router.get(
    '/products/:productId',
    authenticateOrGuest,
    ensurePermission('products:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);
      const product = await productService.getProductById(productId);

      if (!product) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist',
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== product.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot access products from another merchant',
        });
      }

      res.status(200).json(presentProduct(product));
    }),
  );

  router.patch(
    '/products/:productId',
    deps.authenticate,
    ensurePermission('products:update'),
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);
      const body = updateProductSchema.parse(req.body);

      const existing = await productService.getProductById(productId);
      if (!existing) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist',
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== existing.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot modify products from another merchant',
        });
      }

      const updated = await productService.updateProduct(toUpdateProductInput(productId, body));
      deps.gateway?.emitCatalogUpdated({
        action: 'UPDATED',
        merchantId: updated.merchantId,
        productId: updated.id,
        available: updated.available,
        availabilityStatus: updated.availabilityStatus,
        updatedAt: updated.updatedAt.toISOString(),
      });
      res.status(200).json(presentProduct(updated));
    }),
  );

  router.delete(
    '/products/:productId',
    deps.authenticate,
    ensurePermission('products:update'),
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const productId = requireProductId(req.params);

      const existing = await productService.getProductById(productId);
      if (!existing) {
        throw new HttpError(404, {
          title: 'Product not found',
          detail: 'Product does not exist',
        });
      }

      if (actor.role !== 'ADMIN' && actor.merchantId && actor.merchantId !== existing.merchantId) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Cannot delete products from another merchant',
        });
      }

      const deleted = await productService.deleteProduct(productId);
      deps.gateway?.emitCatalogUpdated({
        action: 'DELETED',
        merchantId: deleted.merchantId,
        productId: deleted.id,
        available: false,
        availabilityStatus: 'INACTIVE',
        updatedAt: new Date().toISOString(),
      });
      res.status(204).send();
    }),
  );

  app.use('/api/v1', router);
};
