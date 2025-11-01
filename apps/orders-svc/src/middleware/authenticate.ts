import type { NextFunction, Request, Response } from 'express';

import { HttpError, type AuthenticatedUser, type RoleName } from '@apipedidos/shared';

import type { AuthClient } from '../modules/auth/auth-client';

const coerceRoles = (payload: { roles?: string[]; role?: string }): RoleName[] => {
  if (payload.roles && payload.roles.length > 0) {
    return payload.roles as RoleName[];
  }

  if (payload.role) {
    return [payload.role as RoleName];
  }

  return ['CUSTOMER'];
};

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

    const introspection = await authClient.introspect(token);

    if (!introspection.active) {
      throw new HttpError(401, {
        title: 'Unauthorized',
        detail: 'Session is no longer valid'
      });
    }

    const roles = coerceRoles(introspection);
    const primaryRole = roles[0] ?? 'CUSTOMER';

    req.user = {
      id: introspection.sub,
      role: primaryRole,
      roles,
      permissions: introspection.perms ?? [],
      email: introspection.email,
      merchantId: introspection.merchantId,
      courierId: introspection.courierId
    } satisfies AuthenticatedUser;

    next();
  };
};
