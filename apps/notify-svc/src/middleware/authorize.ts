import type { NextFunction, Request, Response } from 'express';

import { assertPermission, type AuthenticatedUser, type Permission } from '@apipedidos/shared';

type RequestWithUser = Request & { user?: AuthenticatedUser };

export const authorize =
  (permission: Permission) => (req: Request, _res: Response, next: NextFunction) => {
    assertPermission((req as RequestWithUser).user, permission);
    next();
  };
