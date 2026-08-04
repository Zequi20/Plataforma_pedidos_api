import type { NextFunction, Request, RequestHandler, Response } from 'express';

import {
  HttpError,
  listPermissionsForRoles,
  type AuthenticatedUser,
  type Permission,
  type RoleName,
} from '@apipedidos/shared';

import type { AuthClient, IntrospectResponse } from '../modules/auth/auth-client';

const ALL_ROLES: RoleName[] = ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'];
const KNOWN_PERMISSIONS = new Set<Permission>(listPermissionsForRoles(ALL_ROLES));

const isPermission = (value: string): value is Permission =>
  KNOWN_PERMISSIONS.has(value as Permission);

const coercePermissions = (perms?: string[]): Permission[] => {
  if (!perms) {
    return [];
  }

  return perms.filter(isPermission);
};

const coerceRoles = (payload: { roles?: string[]; role?: string }): RoleName[] => {
  if (payload.roles && payload.roles.length > 0) {
    return payload.roles as RoleName[];
  }

  if (payload.role) {
    return [payload.role as RoleName];
  }

  return ['CUSTOMER'];
};

export const authenticatedUserFromIntrospection = (
  introspection: IntrospectResponse,
): AuthenticatedUser | undefined => {
  if (!introspection.active) {
    return undefined;
  }

  const roles = coerceRoles(introspection);
  const primaryRole = roles[0] ?? 'CUSTOMER';
  const permissions = coercePermissions(introspection.perms);
  const merchantId = introspection.merchantId ? Number(introspection.merchantId) : undefined;

  return {
    id: introspection.sub,
    role: primaryRole,
    roles,
    permissions,
    email: introspection.email,
    merchantId: merchantId && Number.isFinite(merchantId) ? merchantId : undefined,
    courierId: introspection.courierId ?? undefined,
  };
};

export const createAuthenticate = (authClient: AuthClient): RequestHandler => {
  return (req: Request, _res: Response, next: NextFunction) => {
    void (async () => {
      const header = req.header('authorization');
      if (!header) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Authorization header is required',
        });
      }

      const [scheme, token] = header.split(' ');
      if (!token || scheme.toLowerCase() !== 'bearer') {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Invalid authorization header format',
        });
      }

      const introspection = await authClient.introspect(token);

      if (!introspection.active) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Session is no longer valid',
        });
      }

      const user = authenticatedUserFromIntrospection(introspection);
      if (!user) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Session is no longer valid',
        });
      }

      req.user = user;
      next();
    })().catch(next);
  };
};
