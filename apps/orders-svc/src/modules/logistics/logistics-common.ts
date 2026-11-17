import { createHash } from 'node:crypto';

import { Prisma, type PrismaClient } from '#prisma/client';
import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

export type LogisticsTransaction = Prisma.TransactionClient;

/**
 * Interactive transactions of the logistics module. Confirming a sheet writes every guide, stop and
 * audit entry at once, so Prisma's 5 s default is too tight for a large sheet or a slow database;
 * the advisory locks still serialize concurrent writers.
 */
export const LOGISTICS_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;

export const runInTransaction = <T>(
  prisma: PrismaClient,
  work: (tx: LogisticsTransaction) => Promise<T>,
): Promise<T> => prisma.$transaction(work, LOGISTICS_TRANSACTION_OPTIONS);

export interface LogisticsActor {
  userId: number;
  role: 'ADMIN' | 'COURIER';
  courierId: number | null;
}

/** Admin wins when a user has both roles: it may act on any route. */
export const toLogisticsActor = (user: AuthenticatedUser): LogisticsActor => {
  if (user.roles.includes('ADMIN')) {
    return { userId: user.id, role: 'ADMIN', courierId: user.courierId ?? null };
  }
  if (user.roles.includes('COURIER') && user.courierId) {
    return { userId: user.id, role: 'COURIER', courierId: user.courierId };
  }
  throw new HttpError(403, {
    title: 'Forbidden',
    detail: 'Only administrators and couriers can use logistics routes',
  });
};

export const requireAdmin = (actor: LogisticsActor): void => {
  if (actor.role !== 'ADMIN') {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only administrators can manage carrier sheets',
    });
  }
};

/** Couriers only reach their own routes; the route is reported as missing otherwise. */
export const assertRouteAccess = (actor: LogisticsActor, route: { courierId: number }): void => {
  if (actor.role === 'ADMIN') return;
  if (actor.courierId !== null && actor.courierId === route.courierId) return;
  throw new HttpError(403, {
    title: 'Forbidden',
    detail: 'This delivery route is assigned to another courier',
    extensions: { code: 'ROUTE_NOT_ACCESSIBLE' },
  });
};

const toKebab = (code: string): string => code.toLowerCase().replace(/_/g, '-');

/** Business error with a stable `extensions.code` the apps can branch on. */
export const logisticsError = (
  status: number,
  code: string,
  title: string,
  detail: string,
  extensions: Record<string, unknown> = {},
): HttpError =>
  new HttpError(status, {
    type: `urn:y4pido:problem:logistics-${toKebab(code)}`,
    title,
    detail,
    extensions: { code, ...extensions },
  });

export const notFound = (entity: string): HttpError =>
  logisticsError(404, `${entity.toUpperCase()}_NOT_FOUND`, 'Not found', `${entity} does not exist`);

export const advisoryKey = (namespace: string, id: number | string): bigint => {
  const hash = createHash('sha256').update(`${namespace}:${id}`).digest('hex');
  return BigInt(`0x${hash.slice(0, 15)}`);
};

export const lockFor = async (
  tx: LogisticsTransaction,
  namespace: 'logistics-import' | 'logistics-route' | 'logistics-shipment' | 'logistics-carrier',
  id: number,
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${advisoryKey(namespace, id)})`;
};

/** Stable hash of an operation body, to tell a retry from a different request with the same id. */
export const operationHash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const isUniqueViolation = (error: unknown): error is Prisma.PrismaClientKnownRequestError =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

export interface AuditEntry {
  entityType: 'IMPORT' | 'ROUTE' | 'SHIPMENT' | 'COLLECTION';
  entityId: number;
  routeId?: number | null;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  data?: Prisma.InputJsonValue;
}

export const writeAudit = async (
  tx: LogisticsTransaction,
  actor: LogisticsActor,
  entries: AuditEntry[],
): Promise<void> => {
  if (entries.length === 0) return;
  await tx.logisticsAuditLog.createMany({
    data: entries.map(entry => ({
      entityType: entry.entityType,
      entityId: entry.entityId,
      routeId: entry.routeId ?? null,
      action: entry.action,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus ?? null,
      actorUserId: actor.userId,
      actorRole: actor.role,
      ...(entry.data === undefined ? {} : { data: entry.data }),
    })),
  });
};

export const CIVIL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
