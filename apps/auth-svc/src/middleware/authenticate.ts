import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';

import { HttpError, type AuthenticatedUser, type Permission, type RoleName } from '@apipedidos/shared';

import { env } from '../env';

interface AccessPayload extends jwt.JwtPayload {
  sub: number | string;
  role?: RoleName;
  roles?: RoleName[];
  perms?: Permission[];
  email?: string;
  merchantId?: string;
  courierId?: number | string;
}

export const authenticate: RequestHandler = (req, _res, next) => {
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

    const userId = typeof payload.sub === 'string' ? Number.parseInt(payload.sub, 10) : payload.sub;
    if (!Number.isFinite(userId)) {
      throw new Error('Invalid subject');
    }

    const merchantId =
      typeof payload.merchantId === 'string'
        ? Number(payload.merchantId)
        : payload.merchantId ?? undefined;

    const courierId =
      typeof payload.courierId === 'string'
        ? Number(payload.courierId)
        : payload.courierId ?? undefined;

    req.user = {
      id: userId,
      role: primaryRole,
      roles: roles.length > 0 ? roles : [primaryRole],
      permissions,
      email: payload.email,
      merchantId: Number.isFinite(merchantId) ? merchantId : undefined,
      courierId: Number.isFinite(courierId) ? courierId : undefined
    } satisfies AuthenticatedUser;

    return next();
  } catch (error) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Invalid or expired access token'
    });
  }
};
