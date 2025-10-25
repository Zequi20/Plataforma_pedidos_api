import type { NextFunction, Request, Response } from 'express';

import { assertPermission, type Permission } from '@apipedidos/shared';

export const authorize = (permission: Permission) =>
  (req: Request, _res: Response, next: NextFunction) => {
    assertPermission(req.user, permission);
    next();
  };
