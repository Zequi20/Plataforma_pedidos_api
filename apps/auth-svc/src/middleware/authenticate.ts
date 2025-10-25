import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

import { HttpError, type AuthenticatedUser, type Permission, type RoleName } from '@apipedidos/shared';

import { env } from '../env';

interface AccessPayload extends jwt.JwtPayload {
  sub: string;
  role?: RoleName;
  roles?: RoleName[];
  perms?: Permission[];
  email?: string;
  merchantId?: string;
  courierId?: string;
}

export const authenticate = (req: Request, _res: Response, next: NextFunction) => {
  const header = req.header('authorization');
  if (!header) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Authorization header missing'
    });
  }

  const [scheme, token] = header.split(' ');
  if (!token || scheme.toLowerCase() !== 'bearer') {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Invalid authorization header format'
    });
  }

  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessPayload;

    const roles = payload.roles ?? (payload.role ? [payload.role] : []);
    const primaryRole: RoleName = payload.role ?? roles[0] ?? 'CUSTOMER';
    const permissions = payload.perms ?? [];

    req.user = {
      id: payload.sub,
      role: primaryRole,
      roles: roles.length > 0 ? roles : [primaryRole],
      permissions,
      email: payload.email,
      merchantId: payload.merchantId,
      courierId: payload.courierId
    } satisfies AuthenticatedUser;

    return next();
  } catch (error) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Invalid or expired access token'
    });
  }
};
