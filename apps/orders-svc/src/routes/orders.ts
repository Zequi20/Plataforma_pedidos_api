import { createHash } from 'node:crypto';

import type { Express, Request, RequestHandler } from 'express';
import { Router } from 'express';
import { OrderStatus, type PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from '@apipedidos/shared';
import { z } from 'zod';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { env } from '../env';
import { namespacedIdempotencyKey } from '../infra/idempotency-store';
import { ensurePermission } from '../middleware/ensure-permission';
import { createRateLimiter } from '../middleware/rate-limit';
import { presentOrder, presentOrders } from '../modules/orders/order-presenter';
import {
  OrderService,
  type AssignCourierInput,
  type CreateOrderInput,
  type ListOrdersFilters,
  type OrderItemInput,
  type UpdateStatusInput
} from '../modules/orders/order-service';
import type { OrdersGateway } from '../ws/orders-gateway';

interface OrdersDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  gateway: OrdersGateway;
  authenticate: RequestHandler;
}

const orderItemSchema = z.object({
  productId: z.number().int().positive(),
  sku: z.string().min(1).max(120).optional(),
  name: z.string().min(1).max(255),
  quantity: z.number().int().positive(),
  unitPrice: z.number().positive()
});

const numericIdSchema = z.union([z.coerce.number().int().positive(), z.string().regex(/^\d+$/)]).transform(value =>
  Number(value)
);

const createOrderSchema = z.object({
  merchantId: numericIdSchema,
  address: z.string().min(1).max(1024),
  items: z.array(orderItemSchema).min(1),
  currency: z.string().length(3).optional(),
  notes: z.string().max(1000).optional()
});

const assignCourierSchema = z.object({
  courierId: z.string().uuid(),
  expectedVersion: z.number().int().nonnegative()
});

const updateStatusSchema = z.object({
  toStatus: z.nativeEnum(OrderStatus),
  expectedVersion: z.number().int().nonnegative()
});

const listOrdersQuerySchema = z.object({
  status: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform(value => {
      if (!value) return undefined;
      const list = Array.isArray(value) ? value : value.split(',');
      const normalized = list
        .map(status => status.trim().toUpperCase())
        .filter(Boolean);

      const valid = normalized.filter(status =>
        Object.values(OrderStatus).includes(status as OrderStatus)
      ) as OrderStatus[];

      if (valid.length === 0) {
        return undefined;
      }
      return valid;
    }),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().regex(/^\d+$/).optional(),
  roleScope: z.enum(['customer', 'merchant', 'courier', 'admin']).optional()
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
  return typeof candidate.id === 'string' && Array.isArray(candidate.roles);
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

const requireOrderId = (params: { orderId?: string }): string => {
  if (params.orderId) {
    return params.orderId;
  }

  throw new HttpError(400, {
    title: 'Invalid request',
    detail: 'Order identifier is required'
  });
};

const persistIdempotencyRecord = async (
  prisma: PrismaClient,
  key: string | undefined,
  requestBody: unknown,
  responseBody: unknown,
  statusCode: number
): Promise<void> => {
  if (!key) {
    return;
  }

  const sanitized = key.trim();
  if (!sanitized) {
    return;
  }

  const namespacedKey = namespacedIdempotencyKey(sanitized);
  const requestHash = createHash('sha256').update(JSON.stringify(requestBody ?? {})).digest('hex');
  const bodyString = JSON.stringify(responseBody);
  const headers = {
    'content-type': 'application/json; charset=utf-8'
  } satisfies Record<string, string>;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await prisma.idempotencyKey.upsert({
    where: { key: namespacedKey },
    update: {
      requestHash,
      responseBody: bodyString,
      responseHeaders: headers,
      isBase64Encoded: false,
      statusCode,
      expiresAt
    },
    create: {
      key: namespacedKey,
      requestHash,
      responseBody: bodyString,
      responseHeaders: headers,
      isBase64Encoded: false,
      statusCode,
      expiresAt
    }
  });
};

const toCreateOrderInput = (body: z.infer<typeof createOrderSchema>, actor: AuthenticatedUser): CreateOrderInput => ({
  merchantId: body.merchantId,
  customerId: actor.id,
  address: body.address,
  items: body.items.map(item => ({
    productId: item.productId,
    sku: item.sku,
    name: item.name,
    quantity: item.quantity,
    unitPrice: item.unitPrice
  })) as OrderItemInput[],
  currency: body.currency?.toUpperCase(),
  notes: body.notes ?? null,
  createdBy: actor.id
});

const toAssignCourierInput = (
  orderId: string,
  body: z.infer<typeof assignCourierSchema>,
  actor: AuthenticatedUser
): AssignCourierInput => ({
  orderId,
  courierId: body.courierId,
  assignedBy: actor.id,
  expectedVersion: body.expectedVersion,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
  actorId: actor.id
});

const toUpdateStatusInput = (
  orderId: string,
  body: z.infer<typeof updateStatusSchema>,
  actor: AuthenticatedUser
): UpdateStatusInput => ({
  orderId,
  toStatus: body.toStatus,
  expectedVersion: body.expectedVersion,
  actorId: actor.id,
  actorRoles: actor.roles,
  merchantId: actor.merchantId,
  courierId: actor.courierId
});

const resolveListFilters = (
  query: z.infer<typeof listOrdersQuerySchema>,
  actor: AuthenticatedUser
): ListOrdersFilters => {
  const filters: ListOrdersFilters = {};
  const roleScope = query.roleScope ?? actor.role.toLowerCase();

  switch (roleScope) {
    case 'admin':
      if (!actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Only admins can query all orders'
        });
      }
      break;
    case 'customer':
      if (!actor.roles.includes('CUSTOMER') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query customer orders'
        });
      }
      filters.customerId = actor.id;
      break;
    case 'merchant':
      if (!actor.roles.includes('MERCHANT') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query merchant orders'
        });
      }
      if (!actor.merchantId) {
        throw new HttpError(400, {
          title: 'Merchant scope unavailable',
          detail: 'Merchant identifier missing from session'
        });
      }
      filters.merchantId = actor.merchantId;
      break;
    case 'courier':
      if (!actor.roles.includes('COURIER') && !actor.roles.includes('ADMIN')) {
        throw new HttpError(403, {
          title: 'Forbidden',
          detail: 'Not authorized to query courier orders'
        });
      }
      if (!actor.courierId) {
        throw new HttpError(400, {
          title: 'Courier scope unavailable',
          detail: 'Courier identifier missing from session'
        });
      }
      filters.courierId = actor.courierId;
      break;
    default:
      filters.customerId = actor.id;
      break;
  }

  if (query.status) {
    filters.statuses = query.status;
  }

  if (query.limit) {
    filters.limit = query.limit;
  }

  if (query.cursor) {
    filters.cursor = query.cursor;
  }

  return filters;
};

export const registerOrderRoutes = (app: Express, deps: OrdersDependencies): void => {
  const router = Router();
  const orderService = new OrderService(deps.prisma, deps.logger, deps.gateway);

  const createOrderLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:orders:create`,
      limit: 20,
      windowMs: 60_000
    })
  );

  const mutateOrderLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:orders:mutate`,
      limit: 60,
      windowMs: 60_000
    })
  );

  router.post(
    '/orders',
    deps.authenticate,
    ensurePermission('orders:create'),
    createOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const body = createOrderSchema.parse(req.body);
      const order = await orderService.createOrder(toCreateOrderInput(body, actor));
      const response = presentOrder(order);

      await persistIdempotencyRecord(deps.prisma, req.header('idempotency-key'), req.body, response, 201);

      res.status(201).json(response);
    })
  );

  router.post(
    '/orders/:orderId/assign',
    deps.authenticate,
    ensurePermission('orders:assign'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = assignCourierSchema.parse(req.body);
      const order = await orderService.assignCourier(toAssignCourierInput(orderId, body, actor));
      res.status(200).json(presentOrder(order));
    })
  );

  router.patch(
    '/orders/:orderId/status',
    deps.authenticate,
    ensurePermission('orders:update-status'),
    mutateOrderLimiter,
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const body = updateStatusSchema.parse(req.body);
      const order = await orderService.updateStatus(toUpdateStatusInput(orderId, body, actor));
      res.status(200).json(presentOrder(order));
    })
  );

  router.get(
    '/orders',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const query = listOrdersQuerySchema.parse(req.query);
      const filters = resolveListFilters(query, actor);
      const orders = await orderService.listOrders(filters);
      res.status(200).json({
        data: presentOrders(orders),
        cursor: orders.length > 0 ? orders[orders.length - 1]?.id : null
      });
    })
  );

  router.get(
    '/orders/:orderId',
    deps.authenticate,
    ensurePermission('orders:read'),
    wrapAsync(async (req, res) => {
      const actor = requireActor(req);
      const orderId = requireOrderId(req.params);
      const order = await orderService.getOrderById(orderId);
      if (!order) {
        throw new HttpError(404, {
          title: 'Order not found',
          detail: 'Order does not exist'
        });
      }

      if (!actor.roles.includes('ADMIN')) {
        if (actor.merchantId && order.merchantId === actor.merchantId) {
          // allowed
        } else if (actor.courierId && order.courierId === actor.courierId) {
          // allowed
        } else if (order.customerId === actor.id) {
          // allowed
        } else {
          throw new HttpError(403, {
            title: 'Forbidden',
            detail: 'Order not accessible with current role'
          });
        }
      }

      res.status(200).json(presentOrder(order));
    })
  );

  app.use('/api/v1', router);
};
