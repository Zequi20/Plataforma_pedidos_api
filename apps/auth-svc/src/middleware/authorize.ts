import type { NextFunction, Request, Response } from 'express';

import { assertPermission, HttpError, type Permission } from '@apipedidos/shared';

export const authorize = (permission: Permission) =>
  (req: Request, _res: Response, next: NextFunction) => {
    assertPermission(req.user, permission);
    next();
  };

export const authorizeCourierManagement = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  assertPermission(req.user, 'auth.couriers:manage');

  if (!req.user?.roles.includes('ADMIN')) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Only administrators can manage universal courier profiles',
    });
  }

  next();
};

export const authorizeMerchantManagement = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  assertPermission(req.user, 'auth.merchants:manage');

  const actor = req.user;
  if (actor?.roles.includes('ADMIN')) {
    next();
    return;
  }

  const merchantId = Number(req.params.merchantId);
  const ownsMerchant =
    actor?.roles.includes('MERCHANT') &&
    Number.isSafeInteger(merchantId) &&
    merchantId > 0 &&
    actor.merchantId === merchantId;

  if (!ownsMerchant) {
    throw new HttpError(403, {
      title: 'Forbidden',
      detail: 'Merchant users can only manage their own merchant',
    });
  }

  next();
};
