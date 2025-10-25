import type { Express } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../env';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { createRateLimiter } from '../middleware/rate-limit';
import { AuthController } from '../modules/auth/auth-controller';
import { PasswordResetService } from '../modules/auth/password-reset-service';
import { TokenService } from '../modules/auth/token-service';
import { RoleController } from '../modules/roles/role-controller';
import { RoleService } from '../modules/roles/role-service';
import { UserService } from '../modules/users/user-service';

interface AuthDependencies {
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
}

export const registerAuthRoutes = (app: Express, deps: AuthDependencies) => {
  const router = Router();
  const userService = new UserService(deps.prisma, deps.logger);
  const tokenService = new TokenService(deps.prisma, deps.logger);
  const passwordResetService = new PasswordResetService(deps.prisma, deps.logger, tokenService);
  const authController = new AuthController(
    deps.prisma,
    deps.logger,
    userService,
    tokenService,
    passwordResetService
  );
  const roleService = new RoleService(deps.prisma, deps.logger);
  const roleController = new RoleController(roleService);

  const namespace = env.SERVICE_NAME;

  const loginRateLimiter = createRateLimiter(deps.redis, {
    keyPrefix: `${namespace}:login`,
    limit: 10,
    windowMs: 5 * 60 * 1000
  });

  const passwordResetLimiter = createRateLimiter(deps.redis, {
    keyPrefix: `${namespace}:password_reset`,
    limit: 5,
    windowMs: 15 * 60 * 1000
  });

  router.post('/auth/register', authController.register);
  router.post('/auth/login', loginRateLimiter, authController.login);
  router.post('/auth/refresh', authController.refresh);
  router.post('/auth/logout', authController.logout);
  router.post('/auth/password/reset/request', passwordResetLimiter, authController.requestPasswordReset);
  router.post('/auth/password/reset/confirm', authController.confirmPasswordReset);
  router.get('/auth/me', authenticate, authController.me);

  router.post(
    '/roles/assign',
    authenticate,
    authorize('auth.users:manage'),
    roleController.assign
  );

  router.get(
    '/roles',
    authenticate,
    authorize('auth.users:manage'),
    roleController.list
  );

  router.delete(
    '/roles/assign',
    authenticate,
    authorize('auth.users:manage'),
    roleController.remove
  );

  router.post('/introspect', authController.introspect);

  app.use('/api/v1', router);
};
