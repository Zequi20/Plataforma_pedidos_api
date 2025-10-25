import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

import { HttpError, type AuthenticatedUser } from '@apipedidos/shared';

import { env } from '../env';

interface AccessPayload extends jwt.JwtPayload {
  sub: string;
  role: AuthenticatedUser['role'];
  permissions?: AuthenticatedUser['permissions'];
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

    req.user = {
      id: payload.sub,
      role: payload.role,
      permissions: payload.permissions ?? []
    } satisfies AuthenticatedUser;

    return next();
  } catch (error) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Invalid or expired access token'
    });
  }
};
