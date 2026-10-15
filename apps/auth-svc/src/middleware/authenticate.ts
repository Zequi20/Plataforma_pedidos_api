import type { RequestHandler } from 'express';

import { HttpError, type AuthenticatedUser, type RoleName } from '@apipedidos/shared';

import type { TokenService } from '../modules/auth/token-service';

export const createAuthenticate =
  (tokenService: TokenService): RequestHandler =>
  (req, _res, next) => {
    void (async () => {
      const header = req.header('authorization');
      if (!header) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Authorization header missing',
        });
      }

      const [scheme, token] = header.split(' ');
      if (!token || scheme.toLowerCase() !== 'bearer') {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Invalid authorization header format',
        });
      }

      const result = await tokenService.verifyAccessToken(token);
      if (!result.active || !result.payload) {
        throw new HttpError(401, {
          title: 'Unauthorized',
          detail: 'Invalid, expired or revoked access token',
        });
      }

      const payload = result.payload;
      const roles = payload.roles;
      const primaryRole: RoleName = payload.role ?? roles[0] ?? 'CUSTOMER';
      const userId = Number(payload.sub);
      const merchantId = payload.merchantId ?? undefined;
      const courierId = payload.courierId ?? undefined;

      req.user = {
        id: userId,
        role: primaryRole,
        roles: roles.length > 0 ? roles : [primaryRole],
        permissions: payload.perms,
        email: payload.email,
        merchantId: Number.isFinite(merchantId) ? Number(merchantId) : undefined,
        courierId: Number.isFinite(courierId) ? Number(courierId) : undefined,
      } satisfies AuthenticatedUser;

      next();
    })().catch(next);
  };

/**
 * Authenticates the request only when it carries an Authorization header, so public
 * endpoints can still tell anonymous callers apart from privileged ones.
 */
export const createOptionalAuthenticate = (tokenService: TokenService): RequestHandler => {
  const authenticate = createAuthenticate(tokenService);

  return (req, res, next) => {
    if (!req.header('authorization')) {
      next();
      return;
    }

    authenticate(req, res, next);
  };
};
