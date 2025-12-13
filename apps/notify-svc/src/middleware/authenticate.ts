import type { NextFunction, Request, Response } from 'express';

import {
  HttpError,
  type AuthenticatedUser,
  type Permission,
  type RoleName,
  listPermissionsForRoles
} from '@apipedidos/shared';

import type { AuthClient } from '../modules/auth/auth-client';

const resolveRoles = (payload: { roles?: string[]; role?: string }): RoleName[] => {
  if (payload.roles && payload.roles.length > 0) {
    return payload.roles as RoleName[];
  }

  if (payload.role) {
    return [payload.role as RoleName];
  }

  return ['CUSTOMER'];
};

const ALL_ROLES: RoleName[] = ['ADMIN', 'MERCHANT', 'COURIER', 'CUSTOMER'];
const KNOWN_PERMISSIONS = new Set<Permission>(listPermissionsForRoles(ALL_ROLES));

const resolvePermissions = (perms?: string[]): Permission[] => {
  if (!perms) {
    return [];
  }

  return perms.filter((permission): permission is Permission =>
    KNOWN_PERMISSIONS.has(permission as Permission)
  );
};

type RequestWithUser = Request & { user?: AuthenticatedUser };
type AuthenticateMiddleware = (req: Request, res: Response, next: NextFunction) => Promise<void>;

export const createAuthenticate = (authClient: AuthClient): AuthenticateMiddleware => {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.header('authorization');
    if (!header) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'Authorization header is required'
      });
    }

    const [scheme, token] = header.split(' ');
    if (!token || scheme.toLowerCase() !== 'bearer') {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'Invalid authorization header format'
      });
    }

    const result = await authClient.introspect(token);
    if (!result.active) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'Session is invalid or expired'
      });
    }

    const roles = resolveRoles(result);
    const primaryRole = roles[0] ?? 'CUSTOMER';
    const merchantId = result.merchantId ? Number(result.merchantId) : undefined;

    const request = req as RequestWithUser;

    request.user = {
      id: result.sub,
      role: primaryRole,
      roles,
      permissions: resolvePermissions(result.perms),
      email: result.email,
      merchantId: merchantId && Number.isFinite(merchantId) ? merchantId : undefined,
      courierId: result.courierId
    } satisfies AuthenticatedUser;

    next();
  };
};
