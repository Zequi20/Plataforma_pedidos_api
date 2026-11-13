import type { Express, Request, RequestHandler } from 'express';
import { Router } from 'express';
import {
  CollectionMethod,
  DeliveryAttemptResult,
  DeliveryFailureReason,
  DeliveryRouteStatus,
  ShipmentImportStatus,
  type PrismaClient,
} from '#prisma/client';
import type { Redis } from 'ioredis';
import {
  createIdempotencyMiddleware,
  HttpError,
  LOGISTICS_CONTRACT_VERSION,
  logisticsContractPayload,
  type AuthenticatedUser,
  type Logger,
} from '@apipedidos/shared';
import { z } from 'zod';

import { env } from '../env';
import { NamespacedIdempotencyStore } from '../infra/idempotency-store';
import { ensurePermission } from '../middleware/ensure-permission';
import { createRateLimiter } from '../middleware/rate-limit';
import type { AuthClient } from '../modules/auth/auth-client';
import { ShipmentExecutionService } from '../modules/logistics/execution-service';
import { MAX_IMPORT_ROWS, ShipmentImportService } from '../modules/logistics/import-service';
import {
  CIVIL_DATE_PATTERN,
  logisticsError,
  toLogisticsActor,
  type LogisticsActor,
} from '../modules/logistics/logistics-common';
import { DeliveryRouteService } from '../modules/logistics/route-service';
import { businessDay, currentBusinessDay } from '../modules/orders/business-day';

export interface LogisticsServices {
  imports: ShipmentImportService;
  routes: DeliveryRouteService;
  execution: ShipmentExecutionService;
}

export interface LogisticsDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  authenticate: RequestHandler;
  authClient: AuthClient;
  services?: LogisticsServices;
}

const idSchema = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/)])
  .transform(value => Number(value))
  .refine(value => Number.isSafeInteger(value) && value > 0);

const cellSchema = z
  .union([z.string().max(2000), z.number().finite()])
  .nullable()
  .optional();

const civilDateSchema = z.string().regex(CIVIL_DATE_PATTERN, 'Expected a date as YYYY-MM-DD');

const rowSchema = z.object({
  rowNumber: z.number().int().positive(),
  trackingNumber: cellSchema,
  sourceOrder: cellSchema,
  remito: cellSchema,
  senderName: cellSchema,
  serviceName: cellSchema,
  recipientName: cellSchema,
  recipientPhone: cellSchema,
  address: cellSchema,
  locality: cellSchema,
  packages: cellSchema,
  weight: cellSchema,
  amountToCollect: cellSchema,
  latitude: cellSchema,
  longitude: cellSchema,
  notes: cellSchema,
});

const createImportSchema = z.object({
  carrierId: idSchema,
  sheetNumber: z.string().trim().min(1).max(60),
  sheetDate: civilDateSchema.nullable().optional(),
  sourceFormat: z.enum(['XLSX', 'XLS', 'CSV', 'PDF', 'JSON']),
  fileSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .transform(value => value.toLowerCase())
    .nullable()
    .optional(),
  declaredTotals: z
    .object({
      amount: z.number().int().nonnegative().nullable().optional(),
      shipments: z.number().int().nonnegative().nullable().optional(),
      packages: z.number().int().nonnegative().nullable().optional(),
      stops: z.number().int().nonnegative().nullable().optional(),
    })
    .nullable()
    .optional(),
  rows: z
    .array(rowSchema)
    .min(1)
    .max(MAX_IMPORT_ROWS)
    .superRefine((rows, ctx) => {
      const seen = new Set<number>();
      rows.forEach((row, index) => {
        if (seen.has(row.rowNumber)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, 'rowNumber'],
            message: 'rowNumber must be unique',
          });
        }
        seen.add(row.rowNumber);
      });
    }),
});

// Numbered pages (page + pageSize, with a total) for the portal tables; the cursor stays for clients
// that page forward only.
const pageSchema = z.coerce.number().int().positive().max(100_000).optional();
const pageSizeSchema = z.coerce.number().int().positive().max(100).optional();
const searchSchema = z.string().trim().min(1).max(60).optional();
const booleanQuerySchema = z
  .enum(['true', 'false'])
  .transform(value => value === 'true')
  .optional();

const listImportsQuerySchema = z.object({
  status: z.nativeEnum(ShipmentImportStatus).optional(),
  search: searchSchema,
  limit: z.coerce.number().int().positive().max(50).default(20),
  cursor: idSchema.optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});

const setRowExcludedSchema = z.object({ excluded: z.boolean() });

// A sheet goes to one courier (`courierId`) or is split among several (`assignments`, one route
// per courier, each with the keys of the stops it takes).
const MAX_COURIERS_PER_SHEET = 20;
const stopAssignmentSchema = z.object({
  courierId: idSchema,
  stopKeys: z.array(z.string().min(1).max(1000)).min(1).max(2000),
});
const confirmImportSchema = z
  .object({
    courierId: idSchema.optional(),
    assignments: z.array(stopAssignmentSchema).min(1).max(MAX_COURIERS_PER_SHEET).optional(),
    businessDate: civilDateSchema.optional(),
    acceptTotalsMismatch: z.boolean().default(false),
    expectedVersion: z.number().int().nonnegative().optional(),
  })
  .refine(body => (body.courierId === undefined) !== (body.assignments === undefined), {
    message: 'Send either courierId or assignments',
    path: ['assignments'],
  })
  .refine(
    body => !body.assignments || new Set(body.assignments.map(item => item.courierId)).size === body.assignments.length,
    { message: 'Each courier can appear only once', path: ['assignments'] },
  );

const listRoutesQuerySchema = z.object({
  status: z.nativeEnum(DeliveryRouteStatus).optional(),
  businessDate: civilDateSchema.optional(),
  courierId: idSchema.optional(),
  search: searchSchema,
  finished: booleanQuerySchema,
  closedSince: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().positive().max(50).default(20),
  cursor: idSchema.optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});

const reassignRouteSchema = z.object({
  courierId: idSchema,
  expectedVersion: z.number().int().nonnegative().optional(),
});

const receiveRouteSchema = z.object({
  missingShipmentIds: z.array(idSchema).max(MAX_IMPORT_ROWS).default([]),
  expectedVersion: z.number().int().nonnegative().optional(),
});

// The device generates it before the first send; ":collection" is appended for the paired
// collection, so the id itself stays well under the 64 characters stored.
const clientOperationIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(48)
  .regex(/^[A-Za-z0-9._-]+$/);

const occurredAtSchema = z
  .string()
  .datetime({ offset: true })
  .transform(value => new Date(value));

const collectionSchema = z.object({
  amount: z.number().int().positive(),
  method: z.nativeEnum(CollectionMethod).default(CollectionMethod.CASH),
  note: z.string().trim().max(300).nullable().optional(),
});

const recordAttemptSchema = z.object({
  clientOperationId: clientOperationIdSchema,
  result: z.nativeEnum(DeliveryAttemptResult),
  reason: z.nativeEnum(DeliveryFailureReason).nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
  occurredAt: occurredAtSchema,
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  collection: collectionSchema.nullable().optional(),
});

const recordCollectionSchema = collectionSchema.extend({
  clientOperationId: clientOperationIdSchema,
  occurredAt: occurredAtSchema,
});

const voidCollectionSchema = z.object({ reason: z.string().trim().min(3).max(300) });

type AsyncRequestHandler = (...args: Parameters<RequestHandler>) => Promise<void>;

const wrapAsync = (handler: AsyncRequestHandler): RequestHandler => {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
};

const requireUser = (req: Request): AuthenticatedUser => {
  const user = (req as Request & { user?: AuthenticatedUser }).user;
  if (!user || typeof user.id !== 'number' || !Array.isArray(user.roles)) {
    throw new HttpError(401, { title: 'Unauthorized', detail: 'User session missing' });
  }
  return user;
};

const actorOf = (req: Request): LogisticsActor => toLogisticsActor(requireUser(req));

const param = (req: Request, name: string): number => {
  const parsed = idSchema.safeParse(req.params[name]);
  if (!parsed.success) {
    throw new HttpError(400, { title: 'Invalid request', detail: `${name} must be a positive id` });
  }
  return parsed.data;
};

const resolveBusinessDate = (requested: string | undefined, sheetDate: string | null): string => {
  const date = requested ?? sheetDate ?? currentBusinessDay(env.BUSINESS_TIME_ZONE).date;
  try {
    return businessDay(date, env.BUSINESS_TIME_ZONE).date;
  } catch {
    throw logisticsError(400, 'BUSINESS_DATE_INVALID', 'Invalid date', 'La fecha del recorrido no es válida.');
  }
};

/** The courier must exist in auth-svc; its user id lets notify-svc push the assignment. */
/** Resolves several couriers at once; any unknown one rejects the whole request. */
const resolveCouriers = async (
  authClient: AuthClient,
  courierIds: number[],
): Promise<Map<number, number | null>> => {
  const references = await authClient.lookupReferences({ courierIds });
  const users = new Map<number, number | null>();
  for (const courierId of courierIds) {
    const courier = references.couriers.find(candidate => candidate.id === courierId);
    if (!courier) {
      throw logisticsError(404, 'COURIER_NOT_FOUND', 'Courier not found', 'El repartidor no existe.', {
        courierId,
      });
    }
    users.set(courierId, courier.user?.id ?? null);
  }
  return users;
};

const resolveCourier = async (
  authClient: AuthClient,
  courierId: number,
): Promise<{ courierUserId: number | null }> => {
  const references = await authClient.lookupReferences({ courierIds: [courierId] });
  const courier = references.couriers.find(candidate => candidate.id === courierId);
  if (!courier) {
    throw logisticsError(404, 'COURIER_NOT_FOUND', 'Courier not found', 'El repartidor no existe.');
  }
  return { courierUserId: courier.user?.id ?? null };
};

export const createLogisticsServices = (prisma: PrismaClient): LogisticsServices => ({
  imports: new ShipmentImportService(prisma),
  routes: new DeliveryRouteService(prisma),
  execution: new ShipmentExecutionService(prisma),
});

export const registerLogisticsRoutes = (app: Express, deps: LogisticsDependencies): void => {
  const router = Router();
  const services = deps.services ?? createLogisticsServices(deps.prisma);

  const idempotency = createIdempotencyMiddleware(
    new NamespacedIdempotencyStore(deps.prisma, deps.redis),
    {
      // A replay re-checks that the route is still the actor's (it may have been reassigned).
      beforeReplay: async req => {
        const actor = actorOf(req);
        if (req.params.routeId) {
          await services.routes.assertCanAccessRoute(param(req, 'routeId'), actor);
        } else if (req.params.shipmentId) {
          await services.routes.assertCanAccessShipment(param(req, 'shipmentId'), actor);
        } else if (req.params.collectionId) {
          await services.routes.assertCanAccessCollection(param(req, 'collectionId'), actor);
        }
      },
    },
  );

  const importLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:logistics:import`,
      limit: 20,
      windowMs: 60_000,
    }),
  );
  const mutateLimiter = wrapAsync(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:logistics:mutate`,
      limit: 240,
      windowMs: 60_000,
    }),
  );

  const read = [deps.authenticate, ensurePermission('logistics:read')];
  const manage = [deps.authenticate, ensurePermission('logistics:manage')];
  const execute = [deps.authenticate, ensurePermission('logistics:execute')];

  router.get('/logistics/contract', ...read, (_req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Logistics-Contract-Version', String(LOGISTICS_CONTRACT_VERSION));
    res.status(200).json(logisticsContractPayload());
  });

  router.get(
    '/logistics/carriers',
    ...manage,
    wrapAsync(async (_req, res) => {
      res.status(200).json({ data: await services.imports.listCarriers() });
    }),
  );

  router.get(
    '/logistics/imports',
    ...manage,
    wrapAsync(async (req, res) => {
      const query = listImportsQuerySchema.parse(req.query);
      res.status(200).json(await services.imports.listImports(actorOf(req), query));
    }),
  );

  router.post(
    '/logistics/imports',
    ...manage,
    importLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = createImportSchema.parse(req.body);
      const detail = await services.imports.createDraft(body, actorOf(req));
      res.status(201).json(detail);
    }),
  );

  router.get(
    '/logistics/imports/:importId',
    ...manage,
    wrapAsync(async (req, res) => {
      res.status(200).json(await services.imports.getImport(param(req, 'importId'), actorOf(req)));
    }),
  );

  router.get(
    '/logistics/imports/:importId/settlement',
    ...manage,
    wrapAsync(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await services.routes.getImportSettlement(param(req, 'importId'), actorOf(req)));
    }),
  );

  router.patch(
    '/logistics/imports/:importId/rows/:rowNumber',
    ...manage,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = setRowExcludedSchema.parse(req.body);
      const detail = await services.imports.setRowExcluded(
        param(req, 'importId'),
        param(req, 'rowNumber'),
        body.excluded,
        actorOf(req),
      );
      res.status(200).json(detail);
    }),
  );

  router.post(
    '/logistics/imports/:importId/discard',
    ...manage,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      res.status(200).json(await services.imports.discard(param(req, 'importId'), actorOf(req)));
    }),
  );

  router.post(
    '/logistics/imports/:importId/confirm',
    ...manage,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const actor = actorOf(req);
      const importId = param(req, 'importId');
      const body = confirmImportSchema.parse(req.body);
      const draft = await services.imports.getImport(importId, actor);
      const requested = body.assignments ?? [{ courierId: body.courierId!, stopKeys: null }];
      const users = await resolveCouriers(
        deps.authClient,
        requested.map(item => item.courierId),
      );
      const { routeIds } = await services.imports.confirm(
        importId,
        {
          assignments: requested.map(item => ({
            courierId: item.courierId,
            courierUserId: users.get(item.courierId) ?? null,
            stopKeys: item.stopKeys,
          })),
          businessDate: resolveBusinessDate(body.businessDate, draft.sheetDate),
          acceptTotalsMismatch: body.acceptTotalsMismatch,
          expectedVersion: body.expectedVersion,
        },
        actor,
      );
      // The first route, as before, plus every route of the sheet for split confirmations.
      res.status(201).json({ ...(await services.routes.getRoute(routeIds[0], actor)), routeIds });
    }),
  );

  router.get(
    '/logistics/routes',
    ...read,
    wrapAsync(async (req, res) => {
      const query = listRoutesQuerySchema.parse(req.query);
      res.status(200).json(await services.routes.listRoutes(actorOf(req), query));
    }),
  );

  router.get(
    '/logistics/routes/current',
    ...read,
    wrapAsync(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await services.routes.getCurrentRoute(actorOf(req)));
    }),
  );

  router.get(
    '/logistics/routes/:routeId',
    ...read,
    wrapAsync(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await services.routes.getRoute(param(req, 'routeId'), actorOf(req)));
    }),
  );

  router.patch(
    '/logistics/routes/:routeId',
    ...manage,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = reassignRouteSchema.parse(req.body);
      const { courierUserId } = await resolveCourier(deps.authClient, body.courierId);
      const route = await services.routes.reassign(
        param(req, 'routeId'),
        { courierId: body.courierId, courierUserId, expectedVersion: body.expectedVersion },
        actorOf(req),
      );
      res.status(200).json(route);
    }),
  );

  router.post(
    '/logistics/routes/:routeId/receipt',
    ...execute,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = receiveRouteSchema.parse(req.body ?? {});
      res
        .status(200)
        .json(await services.routes.receive(param(req, 'routeId'), body, actorOf(req)));
    }),
  );

  router.post(
    '/logistics/routes/:routeId/close',
    ...execute,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      res.status(200).json(await services.routes.close(param(req, 'routeId'), actorOf(req)));
    }),
  );

  router.get(
    '/logistics/routes/:routeId/settlement',
    ...read,
    wrapAsync(async (req, res) => {
      res.status(200).json(await services.routes.getSettlement(param(req, 'routeId'), actorOf(req)));
    }),
  );

  router.get(
    '/logistics/routes/:routeId/settlement/preview',
    ...read,
    wrapAsync(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res
        .status(200)
        .json(await services.routes.previewSettlement(param(req, 'routeId'), actorOf(req)));
    }),
  );

  router.get(
    '/logistics/routes/:routeId/history',
    ...read,
    wrapAsync(async (req, res) => {
      const data = await services.routes.getHistory({ routeId: param(req, 'routeId') }, actorOf(req));
      res.status(200).json({ data });
    }),
  );

  router.post(
    '/logistics/shipments/:shipmentId/attempts',
    ...execute,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = recordAttemptSchema.parse(req.body);
      const result = await services.execution.recordAttempt(
        param(req, 'shipmentId'),
        body,
        actorOf(req),
      );
      res.status(result.replayed ? 200 : 201).json({ data: result.shipment, replayed: result.replayed });
    }),
  );

  router.post(
    '/logistics/shipments/:shipmentId/collections',
    ...execute,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = recordCollectionSchema.parse(req.body);
      const result = await services.execution.recordCollection(
        param(req, 'shipmentId'),
        body,
        actorOf(req),
      );
      res.status(result.replayed ? 200 : 201).json({ data: result.shipment, replayed: result.replayed });
    }),
  );

  router.get(
    '/logistics/shipments/:shipmentId/history',
    ...read,
    wrapAsync(async (req, res) => {
      const data = await services.routes.getHistory(
        { shipmentId: param(req, 'shipmentId') },
        actorOf(req),
      );
      res.status(200).json({ data });
    }),
  );

  router.post(
    '/logistics/collections/:collectionId/void',
    ...execute,
    mutateLimiter,
    idempotency,
    wrapAsync(async (req, res) => {
      const body = voidCollectionSchema.parse(req.body);
      const shipment = await services.execution.voidCollection(
        param(req, 'collectionId'),
        body,
        actorOf(req),
      );
      res.status(200).json({ data: shipment });
    }),
  );

  app.use('/api/v1', router);
  deps.logger.info('Logistics routes enabled');
};
