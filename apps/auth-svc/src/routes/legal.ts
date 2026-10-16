import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import type { PrismaClient } from '#prisma/client';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { env } from '../env';
import { createAuthenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { createRateLimiter } from '../middleware/rate-limit';
import { TokenService } from '../modules/auth/token-service';
import { LegalController } from '../modules/legal/legal-controller';
import {
  DELETION_REQUEST_PATH,
  type LegalConfig,
  PRIVACY_POLICY_PATH,
} from '../modules/legal/legal-pages';
import { UserService } from '../modules/users/user-service';

interface LegalDependencies {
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

export const resolveLegalConfig = (): LegalConfig | null => {
  const { LEGAL_BRAND_NAME, LEGAL_ENTITY_NAME, LEGAL_CONTACT_EMAIL } = env;
  if (!LEGAL_BRAND_NAME || !LEGAL_ENTITY_NAME || !LEGAL_CONTACT_EMAIL) {
    return null;
  }
  return {
    brandName: LEGAL_BRAND_NAME,
    entityName: LEGAL_ENTITY_NAME,
    contactEmail: LEGAL_CONTACT_EMAIL,
  };
};

/**
 * Public legal pages live at the root (not under /api/v1) so the URLs given
 * to Google Play stay short and stable. Admin endpoints follow the API prefix.
 */
export const registerLegalRoutes = (app: Express, deps: LegalDependencies): void => {
  const config = resolveLegalConfig();
  if (!config) {
    deps.logger.warn(
      'LEGAL_BRAND_NAME, LEGAL_ENTITY_NAME and LEGAL_CONTACT_EMAIL are not set; legal pages answer 503',
    );
  }

  const tokenService = new TokenService(deps.prisma, deps.logger);
  const controller = new LegalController(
    deps.prisma,
    deps.logger,
    new UserService(deps.prisma, deps.logger),
    tokenService,
    config,
  );
  const authenticate = createAuthenticate(tokenService);
  const deletionRequestLimiter = asRequestHandler(
    createRateLimiter(deps.redis, {
      keyPrefix: `${env.SERVICE_NAME}:account_deletion_request`,
      limit: 5,
      windowMs: 15 * 60 * 1000,
    }),
  );

  app.get(PRIVACY_POLICY_PATH, controller.privacyPolicy);
  app.get(DELETION_REQUEST_PATH, controller.deletionForm);
  app.post(
    DELETION_REQUEST_PATH,
    deletionRequestLimiter,
    asRequestHandler(controller.submitDeletionRequest),
  );

  const router = Router();
  router.get(
    '/account-deletion-requests',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(controller.listRequests),
  );
  router.patch(
    '/account-deletion-requests/:requestId',
    authenticate,
    authorize('auth.users:manage'),
    asRequestHandler(controller.resolveRequest),
  );
  app.use('/api/v1', router);
};
