import type { RequestHandler } from 'express';

import { assertPermission, type Permission } from '@apipedidos/shared';

export const ensurePermission = (permission: Permission): RequestHandler => {
  return (req, _res, next) => {
    assertPermission(req.user, permission);
    next();
  };
};
