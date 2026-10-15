import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import type { Permission } from '@apipedidos/shared';

import { env } from '../env';
import { createAuthenticate, createOptionalAuthenticate } from '../middleware/authenticate';
import { authenticateService } from '../middleware/authenticate-service';
import {
  authorize,
  authorizeCourierManagement,
  authorizeMerchantManagement,
} from '../middleware/authorize';
import { createRateLimiter } from '../middleware/rate-limit';
import { AuthController } from '../modules/auth/auth-controller';
import { GoogleIdTokenVerifier } from '../modules/auth/google-token-verifier';
import { PasswordResetService } from '../modules/auth/password-reset-service';
import { TokenService } from '../modules/auth/token-service';
import { RoleController } from '../modules/roles/role-controller';
import { RoleService } from '../modules/roles/role-service';
import { UserService } from '../modules/users/user-service';
import { UserController } from '../modules/users/user-controller';
import { MerchantController } from '../modules/merchants/merchant-controller';
import { MerchantService } from '../modules/merchants/merchant-service';
import { CourierController } from '../modules/couriers/courier-controller';
import { CourierService } from '../modules/couriers/courier-service';
import { FavoriteCourierController } from '../modules/couriers/favorite-courier-controller';
import { FavoriteCourierService } from '../modules/couriers/favorite-courier-service';
import { LookupController } from '../modules/internal/lookup-controller';
import { LookupService } from '../modules/internal/lookup-service';

interface AuthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
}

type AsyncLikeHandler = (req: Request, res: Response, next: NextFunction) => void | Promise<void>;

const asRequestHandler = (handler: AsyncLikeHandler): RequestHandler => {
  return (req, res, next) => {
    try {
      const maybePromise = handler(req, res, next);
      if (maybePromise instanceof Promise) {
        void maybePromise.catch(next);
      }
    } catch (error) {
      next(error);
    }
  };
};

export const registerAuthRoutes = (app: Express, deps: AuthDependencies): void => {
  const router = Router();
  const userService = new UserService(deps.prisma, deps.logger);
  const tokenService = new TokenService(deps.prisma, deps.logger);
  const authenticate = createAuthenticate(tokenService);
  const optionalAuthenticate = createOptionalAuthenticate(tokenService);
  const passwordResetService = new PasswordResetService(deps.prisma, deps.logger, tokenService);
  const authController = new AuthController(
    deps.prisma,
    deps.logger,
    userService,
    tokenService,
    passwordResetService,
    new GoogleIdTokenVerifier(env.GOOGLE_CLIENT_IDS, deps.logger),
  );
  const userController = new UserController(deps.prisma, userService, tokenService);
  const roleService = new RoleService(deps.prisma, deps.logger);
  const roleController = new RoleController(roleService);
  const merchantService = new MerchantService(deps.prisma, deps.logger);
  const merchantController = new MerchantController(merchantService);
  const courierService = new CourierService(deps.prisma, deps.logger);
  const courierController = new CourierController(courierService);
  const favoriteCourierService = new FavoriteCourierService(deps.prisma);
  const favoriteCourierController = new FavoriteCourierController(favoriteCourierService);
  const lookupService = new LookupService(deps.prisma, deps.redis, deps.logger);
  const lookupController = new LookupController(lookupService);

  const namespace = env.SERVICE_NAME;

  const loginRateLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${namespace}:login`,
      limit: 10,
      windowMs: 5 * 60 * 1000,
    }),
  );

  const passwordResetLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${namespace}:password_reset`,
      limit: 5,
      windowMs: 15 * 60 * 1000,
    }),
  );

  const guestCatalogLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${namespace}:guest_catalog`,
      limit: 120,
      windowMs: 60 * 1000,
    }),
  );

  // Catalog reads work without a session so the app can be explored before signing up.
  const authorizeUnlessGuest =
    (permission: Permission): RequestHandler =>
    (req, res, next) => {
      if (req.user) {
        authorize(permission)(req, res, next);
        return;
      }

      guestCatalogLimiter(req, res, next);
    };

  const passwordResetConfirmLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${namespace}:password_reset_confirm`,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    }),
  );

  const registerRateLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${namespace}:register`,
      limit: 20,
      windowMs: 15 * 60 * 1000,
    }),
  );

  router.post(
    '/auth/register',
    registerRateLimiter,
    optionalAuthenticate,
    asRequestHandler(authController.register),
  );
  router.post('/auth/login', loginRateLimiter, asRequestHandler(authController.login));
  router.post('/auth/google', loginRateLimiter, asRequestHandler(authController.googleSignIn));
  router.post('/auth/refresh', asRequestHandler(authController.refresh));
  router.post('/auth/logout', asRequestHandler(authController.logout));
  router.post(
    '/auth/password/reset/request',
    passwordResetLimiter,
    asRequestHandler(authController.requestPasswordReset),
  );
  router.post(
    '/auth/password/reset/confirm',
    passwordResetConfirmLimiter,
    asRequestHandler(authController.confirmPasswordReset),
  );
  router.get('/auth/me', authenticate, asRequestHandler(authController.me));
  router.patch('/auth/me', authenticate, asRequestHandler(authController.updateMe));
  router.delete('/auth/me', authenticate, asRequestHandler(authController.deleteMe));

  router.get(
    '/users',
    authenticate,
    authorize('auth.users:read'),
    asRequestHandler(userController.list),
  );

  router.patch(
    '/users/:userId',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(userController.update),
  );

  router.patch(
    '/users/:userId/password',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(userController.updatePassword),
  );

  router.delete(
    '/users/:userId',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(userController.remove),
  );

  router.post(
    '/users/:userId/reactivate',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(userController.reactivate),
  );

  router.post(
    '/roles/assign',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(roleController.assign),
  );

  router.get(
    '/roles',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(roleController.list),
  );

  router.delete(
    '/roles/assign',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(roleController.remove),
  );

  router.post(
    '/merchants',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(merchantController.create),
  );

  router.get(
    '/merchants',
    optionalAuthenticate,
    authorizeUnlessGuest('auth.users:read'),
    asRequestHandler(merchantController.list),
  );

  router.get(
    '/merchants/:merchantId',
    optionalAuthenticate,
    authorizeUnlessGuest('auth.users:read'),
    asRequestHandler(merchantController.get),
  );

  router.patch(
    '/merchants/:merchantId',
    authenticate,
    authorizeMerchantManagement,
    asRequestHandler(merchantController.update),
  );

  router.delete(
    '/merchants/:merchantId',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(merchantController.remove),
  );

  router.get(
    '/merchants/:merchantId/favorite-couriers',
    authenticate,
    authorizeMerchantManagement,
    asRequestHandler(favoriteCourierController.list),
  );

  router.put(
    '/merchants/:merchantId/favorite-couriers/:courierId',
    authenticate,
    authorizeMerchantManagement,
    asRequestHandler(favoriteCourierController.add),
  );

  router.delete(
    '/merchants/:merchantId/favorite-couriers/:courierId',
    authenticate,
    authorizeMerchantManagement,
    asRequestHandler(favoriteCourierController.remove),
  );

  router.post(
    '/couriers',
    authenticate,
    authorizeCourierManagement,
    asRequestHandler(courierController.create),
  );

  router.get(
    '/couriers',
    authenticate,
    authorize('auth.couriers:read'),
    asRequestHandler(courierController.list),
  );

  router.get('/couriers/:courierId', authenticate, asRequestHandler(courierController.get));

  router.patch('/couriers/:courierId', authenticate, asRequestHandler(courierController.update));

  router.delete(
    '/couriers/:courierId',
    authenticate,
    authorizeCourierManagement,
    asRequestHandler(courierController.remove),
  );

  router.post('/internal/lookup', authenticateService, asRequestHandler(lookupController.lookup));

  router.post('/introspect', asRequestHandler(authController.introspect));

  app.use('/api/v1', router);
};
