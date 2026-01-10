import type { RequestHandler } from 'express';

import { HttpError } from '@apipedidos/shared';

import { env } from '../env';

export const authenticateService: RequestHandler = (req, _res, next) => {
  const expected = env.AUTH_SVC_API_KEY;
  if (!expected) {
    return next();
  }

  const header = req.header('authorization');
  if (!header) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Service authorization header missing'
    });
  }

  const [scheme, token] = header.split(' ');
  if (!token || scheme.toLowerCase() !== 'bearer' || token !== expected) {
    throw new HttpError(401, {
      title: 'Unauthorized',
      detail: 'Invalid service credentials'
    });
  }

  return next();
};
